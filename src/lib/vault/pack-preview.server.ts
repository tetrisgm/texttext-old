import { unzipSync, strFromU8 } from "fflate";
import sharp from "sharp";
import { emptyDocumentSnapshot, validateDocumentSnapshot, type DocumentSnapshot } from "@/lib/documents/model";
import { parsePostMarkdownFile } from "@/lib/markdown-files";
import { PROJECTION_BASELINE_ENTRY, resolveProjection } from "@/lib/documents/projection-baseline";
import { readVaultPublicationFromPack } from "./publication";

type PreviewImage = { data: string; contentType: string };
export type VaultPreview = { metadataTruncated?: boolean; incompleteFields: string[]; document: DocumentSnapshot; title: string; excerpt: string; publishedAt?: string; cardBody?: string; sourceURL?: string; image?: PreviewImage; images?: PreviewImage[] };

/** No remote fetches or full asset transfer. Decode bounded local first-frame stills. */
export async function previewTextpack(bytes: Uint8Array, metadataOnly = false): Promise<VaultPreview> {
  if (bytes.length > 64 * 1024 * 1024) throw new Error("TextPack exceeds preview limit");
  let expanded = 0;
  let projectionBytes = 0;
  const metadata = unzipSync(bytes, { filter(entry) {
    if (entry.name === PROJECTION_BASELINE_ENTRY || entry.name.endsWith("/" + PROJECTION_BASELINE_ENTRY)) {
      projectionBytes += entry.originalSize;
      return projectionBytes <= 2 * 1024 * 1024;
    }
    if (!/(?:^|\/)(document\.json|text\.md)$/.test(entry.name)) return false;
    if ((expanded += entry.originalSize) > 4 * 1024 * 1024) throw new Error("TextPack metadata exceeds preview limit");
    return true;
  } });
  const documents = Object.keys(metadata).filter((key) => /(?:^|\/)document\.json$/.test(key));
  if (documents.length !== 1) throw new Error("TextPack requires one document");
  const prefix = documents[0].slice(0, -"document.json".length);
  const documentJSON = metadata[documents[0]];
  const document = validateDocumentSnapshot(JSON.parse(strFromU8(documentJSON)));
  const markdown = metadata[prefix + "text.md"];
  const parsed = markdown ? parsePostMarkdownFile(strFromU8(markdown)) : null;
  const projection = emptyDocumentSnapshot(document.presentation.template);
  projection.content.subtitle = document.content.subtitle?.slice(0, 300);
  let tags = document.content.tags;
  const markdownTags = parsed?.fields.tags;
  if (markdown && markdownTags && (markdownTags.length !== tags.length || markdownTags.some((tag, index) => tag !== tags[index]))) {
    const effective = resolveProjection({ markdown, documentJSON, baseline: metadata[prefix + PROJECTION_BASELINE_ENTRY] });
    if (effective.status === "document") tags = effective.document.content.tags;
    else if (effective.status === "legacy") tags = markdownTags;
  }
  projection.content.tags = tags.slice(0, 100);
  for (const [key, value] of Object.entries(document.content.fields).slice(0, 64)) {
    if (key.length > 120) continue;
    if (typeof value === "string") projection.content.fields[key] = value.slice(0, 2048);
    else if (typeof value === "number" || typeof value === "boolean" || value === null) projection.content.fields[key] = value;
  }
  const result: VaultPreview = {
    document: projection, incompleteFields: [],
    title: (parsed?.fields.title ?? document.content.title).slice(0, 240),
    excerpt: (parsed?.body ?? document.content.body).slice(0, 2000).replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 400),
  };
  const publication = readVaultPublicationFromPack(bytes);
  if (publication) result.publishedAt = publication.publishedAt;
  const incomplete: string[] = [];
  if ((parsed?.fields.title ?? document.content.title) !== result.title) incomplete.push("title");
  if (document.content.subtitle !== projection.content.subtitle) incomplete.push("subtitle");
  if ((parsed?.body ?? document.content.body) !== result.excerpt) incomplete.push("body");
  if (tags.length > 100) incomplete.push("tags");
  for (const [key, value] of Object.entries(document.content.fields)) {
    if (!Object.hasOwn(projection.content.fields, key) || projection.content.fields[key] !== value) incomplete.push(`content.fields.${key}`);
    if (incomplete.length > 2048) break;
  }
  result.incompleteFields = incomplete.length > 2048 ? ["*"] : incomplete;
  if (incomplete.length) result.metadataTruncated = true;
  projection.content.title = result.title; projection.content.body = result.excerpt;
  const source = document.content.fields.sourceUrl;
  if (typeof source === "string") {
    try { const url = new URL(source); if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) result.sourceURL = url.href; } catch { /* Optional metadata. */ }
  }
  if (metadataOnly) return result;
  result.cardBody = (parsed?.body ?? document.content.body).slice(0, 1200);
  const imageAssets = document.content.assets.filter(asset => asset.kind === "image");
  const featured = document.content.fields.texttextFeaturedImage;
  const asset = imageAssets.find(asset => asset.src === featured &&
    ((parsed?.body ?? document.content.body).includes(asset.src) || document.content.fields.cover === asset.src))
    ?? imageAssets[0];
  const reference = (entry: typeof asset) => entry?.poster || entry?.src;
  const safe = (value: string | undefined): value is string => Boolean(value && /^assets\/[A-Za-z0-9 _./-]+$/.test(value) && !value.split("/").includes(".."));
  const selected = [reference(asset), ...imageAssets.slice(0, 8).map(reference)].filter(safe);
  if (!selected.length) return result;
  try {
    const names = new Set(selected.map(value => prefix + value));
    let expandedImages = 0;
    const files = unzipSync(bytes, { filter(entry) {
      if (!names.has(entry.name) || entry.originalSize > 20 * 1024 * 1024 || expandedImages + entry.originalSize > 40 * 1024 * 1024) return false;
      expandedImages += entry.originalSize;
      return true;
    } });
    const thumbnail = async (value: string | undefined, maxSize: number): Promise<PreviewImage | undefined> => {
      if (!safe(value)) return undefined;
      const data = files[prefix + value];
      if (!data) return undefined;
      const ascii = (offset: number, length: number) => String.fromCharCode(...data.subarray(offset, offset + length));
      const raster = data[0] === 137 && ascii(1, 3) === "PNG" || data[0] === 255 && data[1] === 216 ||
        ["GIF87a", "GIF89a"].includes(ascii(0, 6)) || ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP";
      if (!raster) return undefined;
      try {
        const encoded = await sharp(data, { limitInputPixels: 16_000_000, pages: 1, autoOrient: true })
          .resize({ width: maxSize, height: maxSize, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
        return encoded.length <= 300 * 1024 ? { data: encoded.toString("base64"), contentType: "image/jpeg" } : undefined;
      } catch { return undefined; }
    };
    result.image = await thumbnail(reference(asset), 480);
    if (imageAssets.length > 1) {
      const images: PreviewImage[] = [];
      for (const entry of imageAssets.slice(0, 8)) {
        const preview = await thumbnail(reference(entry), 280);
        if (!preview) break;
        images.push(preview);
      }
      if (images.length > 1) result.images = images;
    }
    while (result.images?.length && Buffer.byteLength(JSON.stringify(result)) > 512 * 1024) {
      if (result.images.length <= 2) delete result.images;
      else result.images.pop();
    }
    if (Buffer.byteLength(JSON.stringify(result)) > 512 * 1024) delete result.image;
  } catch { /* A bad image must not hide the readable note or original file. */ }
  return result;
}
