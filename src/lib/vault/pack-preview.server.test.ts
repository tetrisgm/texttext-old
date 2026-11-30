import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import sharp from "sharp";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { stampProjectionBaseline, PROJECTION_BASELINE_ENTRY } from "@/lib/documents/projection-baseline";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";
import { previewTextpack } from "./pack-preview.server";

describe("TextPack folder previews", () => {
  it("uses effective preview tags and preserves the raw Markdown-only archive", async () => {
    const id = "tag-fixture";
    const document = emptyDocumentSnapshot();
    document.content.title = "Card";
    document.content.body = "Body retained.";
    document.content.tags = ["original"];
    const markdown = `---\ntextTextId: ${id}\ntitle: "Card"\ntags: ["original"]\n---\n\nBody retained.`;
    const documentJSON = JSON.stringify(document);
    const baseline = stampProjectionBaseline(id, markdown, documentJSON)!;
    expect(baseline).not.toBeNull();
    const pack = (text: string, json: string) => zipSync({
      "Card.textbundle/text.md": strToU8(text),
      "Card.textbundle/document.json": strToU8(json),
      ["Card.textbundle/" + PROJECTION_BASELINE_ENTRY]: baseline,
    });
    const compare = async (bytes: Uint8Array, tags: string[]) => {
      const original = bytes.slice();
      expect(readDocument(openPack(bytes, "Notes/Card.textpack", "", id).file).content.tags).toEqual(tags);
      expect((await previewTextpack(bytes, true)).document.content.tags).toEqual(tags);
      expect(bytes).toEqual(original);
    };
    await compare(pack(markdown.replace('["original"]', '["#Changed","changed"]'), documentJSON), ["changed"]);
    await compare(pack(markdown, JSON.stringify({ ...document, content: { ...document.content, tags: ["json-only"] } })), ["json-only"]);
    await compare(pack(markdown.replace('["original"]', "[]"), documentJSON), []);
  });
  it("reports only a valid publication marker for story filters", async () => {
    const document = emptyDocumentSnapshot({ id: "texttext.article", version: 1 });
    const publishedAt = "2026-10-01T10:00:00.000Z";
    const entries = { "document.json": strToU8(JSON.stringify(document)), "publication.json": strToU8(JSON.stringify({ schemaVersion: 1, status: "public", publishedAt, operationId: "release-1" })) };
    expect((await previewTextpack(zipSync(entries), true)).publishedAt).toBe(publishedAt);
    expect((await previewTextpack(zipSync({ ...entries, "publication.json": strToU8('{"status":"public"}') }), true)).publishedAt).toBeUndefined();
  });
  it("uses current markdown and a bounded still from embedded image bytes", async () => {
    const document = emptyDocumentSnapshot();
    document.content.title = "Old title"; document.content.body = "Old body";
    document.content.subtitle = "A line beneath the title";
    document.content.assets = [{ id: "photo", kind: "image", src: "assets/photo.png" }];
    const image = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#657183" } }).png().toBuffer();
    const bytes = zipSync({ "Document.textbundle/document.json": strToU8(JSON.stringify(document)), "Document.textbundle/text.md": strToU8('---\ntitle: "New title"\n---\n\nCurrent writing in the file.'), "Document.textbundle/assets/photo.png": image });
    const metadataOnly = await previewTextpack(bytes, true);
    expect(metadataOnly.image).toBeUndefined();
    expect(metadataOnly.document.content.title).toBe("New title");
    expect(metadataOnly.document.content.subtitle).toBe("A line beneath the title");
    const preview = await previewTextpack(bytes);
    expect(preview.document.content.title).toBe("New title");
    expect(preview.document.content.body).toBe("Current writing in the file.");
    expect(preview.document.content.subtitle).toBe("A line beneath the title");
    expect(preview.document.content.assets).toEqual([]);
    expect(preview.title).toBe("New title");
    expect(preview.excerpt).toBe("Current writing in the file.");
    expect(preview.image?.contentType).toBe("image/jpeg");
    const metadata = await sharp(Buffer.from(preview.image!.data, "base64")).metadata();
    expect(metadata.width).toBe(480); expect(metadata.height).toBe(320);
  });
  it("uses the selected story preview image without adding an article cover", async () => {
    const document = emptyDocumentSnapshot({ id: "texttext.article", version: 1 });
    document.content.assets = [
      { id: "first", kind: "image", src: "assets/first.png" },
      { id: "second", kind: "image", src: "assets/second.png" },
    ];
    document.content.body = "![First](assets/first.png)\n\n![Second](assets/second.png)";
    document.content.fields.texttextFeaturedImage = "assets/second.png";
    const first = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#356e9d" } }).png().toBuffer();
    const second = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#ba7740" } }).png().toBuffer();
    const entries = { "document.json": strToU8(JSON.stringify(document)), "assets/first.png": first, "assets/second.png": second };
    const selected = await previewTextpack(zipSync(entries));
    expect(selected.document.content.fields.cover).toBeUndefined();
    const pixel = await sharp(Buffer.from(selected.image!.data, "base64")).raw().toBuffer();
    expect(pixel[0]).toBeGreaterThan(pixel[2]);
    delete document.content.fields.texttextFeaturedImage;
    const fallback = await previewTextpack(zipSync({ ...entries, "document.json": strToU8(JSON.stringify(document)) }));
    expect(fallback.image?.data).not.toBe(selected.image?.data);
  });
  it("returns bounded, ordered stills for a multi-image Gallery TextPack", async () => {
    const document = emptyDocumentSnapshot({ id: "texttext.gallery", version: 1 });
    document.content.assets = [
      { id: "portrait", kind: "image", src: "assets/portrait.png" },
      { id: "landscape", kind: "image", src: "assets/landscape.png" },
    ];
    const portrait = await sharp({ create: { width: 80, height: 160, channels: 3, background: "#c53432" } }).png().toBuffer();
    const landscape = await sharp({ create: { width: 160, height: 80, channels: 3, background: "#2448bc" } }).png().toBuffer();
    const bytes = zipSync({ "document.json": strToU8(JSON.stringify(document)),
      "assets/portrait.png": portrait, "assets/landscape.png": landscape });
    expect((await previewTextpack(bytes, true)).images).toBeUndefined();
    const preview = await previewTextpack(bytes);
    expect(preview.images).toHaveLength(2);
    expect(await sharp(Buffer.from(preview.images![0].data, "base64")).metadata()).toMatchObject({ width: 80, height: 160 });
    expect(await sharp(Buffer.from(preview.images![1].data, "base64")).metadata()).toMatchObject({ width: 160, height: 80 });
    expect(preview.images?.every(image => image.contentType === "image/jpeg")).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThanOrEqual(512 * 1024);
  });
  it("keeps formatted card text in full previews while metadata scans stay compact", async () => {
    const document = emptyDocumentSnapshot();
    document.content.body = `${"Opening sentence. ".repeat(28)}\n\n- First point\n- Second point`;
    const bytes = zipSync({ "document.json": strToU8(JSON.stringify(document)) });
    const metadata = await previewTextpack(bytes, true);
    const full = await previewTextpack(bytes);
    expect(metadata.cardBody).toBeUndefined();
    expect(full.excerpt.length).toBeLessThanOrEqual(400);
    expect(full.cardBody).toContain("\n\n- First point\n- Second point");
  });
  it("reports incomplete query bindings without invalidating unrelated title or scalar fields", async () => {
    const document = emptyDocumentSnapshot();
    document.content.title = "A  title";
    document.content.fields.annotations = [{ quote: "Saved highlight" }];
    document.content.fields.description = "x".repeat(2049);
    document.content.fields.category = "  Research  notes  ";
    const preview = await previewTextpack(zipSync({ "document.json": strToU8(JSON.stringify(document)) }), true);
    expect(preview.incompleteFields).toEqual(["content.fields.annotations", "content.fields.description"]);
    expect(preview.metadataTruncated).toBe(true);
    expect(preview.document.content.title).toBe("A  title");
    expect(preview.document.content.fields.category).toBe("  Research  notes  ");
  });
  it("marks a clipped title and falls back to a wildcard for excessive omitted fields", async () => {
    const document = emptyDocumentSnapshot();
    document.content.title = "t".repeat(241);
    let preview = await previewTextpack(zipSync({ "document.json": strToU8(JSON.stringify(document)) }), true);
    expect(preview.incompleteFields).toEqual(["title"]);
    document.content.fields = Object.fromEntries(Array.from({ length: 2200 }, (_, index) => [`field${index}`, []]));
    preview = await previewTextpack(zipSync({ "document.json": strToU8(JSON.stringify(document)) }), true);
    expect(preview.incompleteFields).toEqual(["*"]);
  });
  it("does not fetch remote images and keeps text when image bytes are invalid", async () => {
    const document = emptyDocumentSnapshot();
    document.content.title = "Readable";
    document.content.fields.sourceUrl = "https://example.com/read";
    for (const src of ["https://example.com/image.png", "assets/invalid.png", "assets/../outside.png"]) {
      document.content.assets = [{ id: "photo", kind: "image", src }];
      const preview = await previewTextpack(zipSync({ "document.json": strToU8(JSON.stringify(document)), "assets/invalid.png": strToU8("not an image") }));
      expect(preview).toMatchObject({ title: "Readable", excerpt: "", sourceURL: "https://example.com/read" });
    }
  });
});
