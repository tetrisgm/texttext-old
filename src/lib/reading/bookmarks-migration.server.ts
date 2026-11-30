import path from "node:path/posix";
import { listVaultTextpacks, readVaultTextpack, workspaceIdForHandle, writeVaultTextpack } from "@/lib/store";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { buildTextpack } from "@/lib/github/textpack";
import { validatePortableFolderPath } from "@/lib/vault/portable-folder-path";
import { openPack } from "@/local-vault/pack";
import { readDocument, writePayload } from "@/local-vault/model";
import { canonicalizeUrl, sha256 } from "./feed-identity";
import { buildBookmarksHtml, parseBookmarksHtml } from "./bookmarks-html";

export type ImportReport = { added: number; skipped: number; failed: number; folders: number; considered: number };

async function location(handle: string) {
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root) throw new Error("File storage is unavailable.");
  return { root, workspaceId: await workspaceIdForHandle(handle) };
}

async function savedBookmarks(where: Awaited<ReturnType<typeof location>>, items: Awaited<ReturnType<typeof listVaultTextpacks>>["items"], scope = "") {
  const bookmarks: Parameters<typeof buildBookmarksHtml>[0]["bookmarks"] = [];
  for (const entry of items) {
    if (scope && !entry.relativePath.startsWith(scope + "/")) continue;
    const item = await readVaultTextpack({ ...where, itemId: entry.itemId });
    if (!item || (scope && !item.relativePath.startsWith(scope + "/"))) continue;
    const file = openPack(item.bytes, item.relativePath, item.revision, item.itemId).file;
    const { content } = readDocument(file);
    const { sourceUrl, bookmarkAddedAt } = content.fields;
    if (typeof sourceUrl !== "string" || content.fields.texttextFeedSubscription ||
        content.fields.texttextFeedEntry || content.fields.texttextFeedPollEntry || content.fields.texttextFeedHistoryEntry) continue;
    const relative = scope ? path.relative(scope, item.relativePath) : item.relativePath;
    const folder = path.dirname(relative);
    const date = typeof bookmarkAddedAt === "string" ? new Date(bookmarkAddedAt) : null;
    bookmarks.push({ url: sourceUrl, title: content.title, description: content.subtitle, tags: content.tags,
      folder: folder === "." ? "" : folder, addedAt: date && Number.isFinite(+date) ? date : null });
  }
  return bookmarks;
}

export async function importBookmarksHtml(input: {
  handle: string; html: string; parentFolderPath: string; actor: { userId: string | null; actorType: "human" };
}): Promise<ImportReport> {
  const actorUserId = input.actor.userId;
  if (!actorUserId) throw new Error("Sign in to import bookmarks.");
  const parent = validatePortableFolderPath(input.parentFolderPath);
  const bookmarks = parseBookmarksHtml(input.html).slice(0, 500);
  const where = await location(input.handle);
  const manifest = await listVaultTextpacks(where);
  const urls = new Set((await savedBookmarks(where, manifest.items)).map(item => canonicalizeUrl(item.url)));
  const ids = new Set([...manifest.items, ...manifest.tombstones].map(item => item.itemId));
  const folders = new Set(manifest.folders);
  const report = { added: 0, skipped: 0, failed: 0, folders: 0, considered: bookmarks.length };
  const template = requireBuiltinTemplate("texttext.bookmark");
  for (const bookmark of bookmarks) {
    try {
      const url = new URL(bookmark.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid bookmark address.");
      const canonical = canonicalizeUrl(url.href);
      const seed = sha256(JSON.stringify(["bookmark-import", where.workspaceId, canonical]));
      const itemId = [seed.slice(0, 8), seed.slice(8, 12), "4" + seed.slice(13, 16), "8" + seed.slice(17, 20), seed.slice(20, 32)].join("-");
      if (ids.has(itemId) || urls.has(canonical)) { report.skipped++; continue; }
      const folder = validatePortableFolderPath([parent, bookmark.folder].filter(Boolean).join("/"));
      const safeTitle = bookmark.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").trim().replace(/^\.+/, "").slice(0, 80) || "Bookmark";
      const relativePath = path.join(folder, safeTitle + "-" + itemId.slice(0, 8) + ".textpack");
      const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
      document.content.title = bookmark.title;
      document.content.subtitle = bookmark.description ?? "";
      document.content.tags = bookmark.tags;
      document.content.body = bookmark.description ?? "";
      document.content.fields = { sourceUrl: url.href, ...(bookmark.addedAt ? { bookmarkAddedAt: bookmark.addedAt.toISOString() } : {}) };
      const payload = writePayload({ path: relativePath, hash: "", markdown: "---\ntextTextId: " + itemId + "\n---\n", assets: [] }, document);
      const result = await writeVaultTextpack({ ...where, actorUserId, actorType: "human", itemId, operationId: seed, relativePath,
        baseRevision: null, bytes: buildTextpack("Document", { document: JSON.parse(payload.documentJSON), markdown: payload.markdown, sourceUrl: url.href, template }) });
      if (result.status !== "written") { report.failed++; continue; }
      urls.add(canonical);
      ids.add(itemId);
      let current = parent;
      for (const part of bookmark.folder?.split("/") ?? []) {
        current = path.join(current, part);
        if (!folders.has(current)) { folders.add(current); report.folders++; }
      }
      report.added++;
    } catch { report.failed++; }
  }
  return report;
}

export async function exportBookmarksHtml(input: { handle: string; folderPath?: string | null }): Promise<string> {
  const where = await location(input.handle);
  const scope = validatePortableFolderPath(input.folderPath ?? "");
  const manifest = await listVaultTextpacks(where);
  return buildBookmarksHtml({ title: input.handle + " bookmarks", bookmarks: await savedBookmarks(where, manifest.items, scope) });
}
