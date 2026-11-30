import { createHash } from "node:crypto";
import { listVaultOpmlSources } from "@/lib/vault/rss-poll.server";
import { addVaultFeed } from "@/lib/mcp/vault-feeds";
import { publicFeedURL } from "@/lib/vault/rss";
import { validatePortableFolderPath } from "@/lib/vault/portable-folder-path";
import { addFeedConnection, FeedConnectionError, feedEndpointsForOwner } from "@/lib/reading/connections.server";
import { buildOpml, parseOpml } from "@/lib/reading/opml";
import { handleFrom, json, jsonError, readJson, requireOwner } from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET ?handle= -> the workspace's sources as OPML, grouped by parent folder. Owner only. */
export async function GET(request: Request) {
  const handle = handleFrom(request);
  if (!handle) return jsonError("Missing workspace handle", 400);
  const owner = await requireOwner(handle);
  if (!owner.ok) return owner.response;
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  const body = buildOpml({
    title: `${handle} reading`,
    sources: root ? await listVaultOpmlSources({ root, workspaceId: owner.blogId }) : (await feedEndpointsForOwner(handle)).map((connection) => ({
      title: connection.publisherTitle ?? connection.folderName,
      xmlUrl: connection.endpointUrl,
      htmlUrl: connection.siteUrl,
      folder: connection.folderPath.split("/").slice(0, -1).join("/") || "bookmarks",
    })),
  });
  return new Response(body, {
    headers: {
      "content-type": "text/x-opml; charset=utf-8",
      "content-disposition": `attachment; filename="${handle}-reading.opml"`,
      "cache-control": "no-store",
    },
  });
}

const IMPORT_LIMIT = 50;

/**
 * POST { handle, parentFolderPath, opml } -> follow each feed in the list
 * under the given folder. Bounded to IMPORT_LIMIT per request; each feed is
 * verified by fetching before it is added, and one that fails does not stop
 * the rest. Nothing is imported synchronously; polls are queued.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  const handle = handleFrom(request, body);
  if (!handle) return jsonError("Missing workspace handle", 400);
  const owner = await requireOwner(handle);
  if (!owner.ok) return owner.response;
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  const parentFolderPath = typeof body.parentFolderPath === "string" && body.parentFolderPath ? body.parentFolderPath : root ? "" : "bookmarks";
  if (typeof body.opml !== "string" || body.opml.length > 2_000_000) return jsonError("Missing OPML", 400);
  let entries;
  try {
    entries = parseOpml(body.opml);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Could not read the OPML", 400);
  }
  const considered = entries.slice(0, IMPORT_LIMIT);
  const results: Array<{ url: string; title: string | null; status: "added" | "existing" | "failed"; detail?: string; folderPath?: string }> = [];
  const existing = root ? await listVaultOpmlSources({ root, workspaceId: owner.blogId }) : [];
  for (const entry of considered) {
    try {
      if (root) {
        const folder = validatePortableFolderPath([parentFolderPath, entry.folder].filter(Boolean).join("/"));
        const url = publicFeedURL(entry.xmlUrl);
        const present = existing.some(source => source.folder === folder && source.xmlUrl === url);
        if (!present) {
          const key = createHash("sha256").update(JSON.stringify([folder, url])).digest("hex");
          const receipt = await addVaultFeed({ url, parent_path: folder, name: entry.title ?? new URL(url).hostname,
            idempotency_key: `opml-${key}` }, { root, workspaceId: owner.blogId, actorUserId: owner.ownerId,
            actorType: "human", authorize: async () => {
              const latest = await requireOwner(handle);
              if (!latest.ok || latest.blogId !== owner.blogId || latest.ownerId !== owner.ownerId) throw new Error("Workspace access changed.");
            } });
          if (receipt.status !== "written") throw new Error("The subscription file changed. Review it before retrying.");
        }
        results.push({ url, title: entry.title, status: present ? "existing" : "added", folderPath: folder });
        continue;
      }
      const added = await addFeedConnection({
        handle,
        parentFolderPath,
        endpointUrl: entry.xmlUrl,
        name: entry.title,
        actor: { userId: owner.ownerId, actorType: "human" },
        initialImportLimit: 25,
      });
      results.push({ url: entry.xmlUrl, title: entry.title, status: added.created ? "added" : "existing", folderPath: added.folder.path });
    } catch (error) {
      results.push({
        url: entry.xmlUrl,
        title: entry.title,
        status: "failed",
        detail: error instanceof FeedConnectionError ? error.message : error instanceof Error ? error.message : "failed",
      });
    }
  }
  return json({ results, skipped: Math.max(0, entries.length - considered.length) });
}
