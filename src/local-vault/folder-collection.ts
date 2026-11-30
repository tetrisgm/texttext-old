import { applyCollectionSpec } from "@/lib/documents/collection-query";
import { emptyDocumentSnapshot, type DocumentSnapshot } from "@/lib/documents/model";
import type { CollectionRenderSpec } from "@/lib/presentation/schema";
import type { VaultItem } from "./bridge";
import { folderForItem } from "./folders";

export type FolderPreview = { title: string; excerpt: string; publishedAt?: string; cardBody?: string; sourceURL?: string; document?: DocumentSnapshot; templateJSON?: string; metadataTruncated?: boolean; incompleteFields?: string[]; image?: { data: string; contentType: string }; images?: { data: string; contentType: string }[] };

const comparePaths = (left: string, right: string) => left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });

export function collectionMembers(items: VaultItem[], folder: string, excludedPath?: string): VaultItem[] {
  return items
    .filter((item) => item.path !== excludedPath && folderForItem(item.path) === folder)
    .sort((left, right) => comparePaths(left.path, right.path));
}

export function mergeFolderChildren(items: readonly VaultItem[], folders: readonly string[]) {
  const children: ({ path: string; item: VaultItem } | { path: string; item?: never })[] = [
    ...items.map(item => ({ path: item.path, item })),
    ...folders.map(path => ({ path })),
  ];
  return children.sort((left, right) => comparePaths(left.path, right.path));
}

export function queryFolderMembers(items: VaultItem[], previews: Record<string, FolderPreview>, spec: CollectionRenderSpec): VaultItem[] {
  if (spec.sort.some((sort) => ["createdAt", "updatedAt", "publishedAt"].includes(sort.field))) {
    throw new Error("Date sorting is not available for this folder yet. Showing all files in their existing order.");
  }
  const queriedFields = new Set([...spec.sort, ...spec.filters].map((entry) => entry.field));
  if (items.some((item) => {
    const preview = previews[item.path];
    return preview?.incompleteFields ? preview.incompleteFields.some((field) => field === "*" || queriedFields.has(field)) : preview?.metadataTruncated;
  })) throw new Error("Some folder details exceed the query limits. Showing all files without the requested sort or filters.");
  if (items.some((item) => !previews[item.path]?.document)) throw new Error("Some folder details could not be read. Showing all files without the requested sort or filters.");
  return applyCollectionSpec(items.map((item) => ({ ...item, title: previews[item.path].document!.content.title, fields: previews[item.path].document!.content.fields })), spec);
}

/** A display projection only. Original asset bytes never enter collection cards. */
export function collectionDocument(preview: FolderPreview | undefined, fallback: string, thumbnailURL?: string): DocumentSnapshot {
  const document = preview?.document || emptyDocumentSnapshot();
  const fields = { ...document.content.fields };
  // Built-in collection covers bind this field; never fetch the original
  // image URL while waiting for the bounded thumbnail.
  if (thumbnailURL) fields.cover = thumbnailURL;
  else delete fields.cover;
  return { ...document, content: { ...document.content, title: preview?.title || document.content.title || fallback,
    fields, body: preview?.excerpt || document.content.body, assets: thumbnailURL ? [{ id: "folder-thumbnail", kind: "image", src: thumbnailURL, alt: "" }] : [] } };
}

export function noteCardDocument(preview: FolderPreview | undefined, fallback: string): DocumentSnapshot {
  const document = collectionDocument(preview, fallback);
  const body = (preview?.cardBody ?? document.content.body)
    .replace(/!\[[^\]]*\]\((?:<[^>]+>|[^)]+)\)/g, "")
    // GFM treats a task marker with no label as plain list text. Keep the
    // TextPack untouched and give only the card preview a nonempty label.
    .replace(/^(\s*[-*+] \[[ xX]\])\s*$/gm, "$1 \u200b")
    .trim();
  return { ...document, content: { ...document.content, body } };
}
