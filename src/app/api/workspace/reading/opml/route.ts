import { readBoundedJson } from "@/lib/http/bounded-json";
import { exportVaultFeedOpml, importVaultFeedOpml, VaultOpmlInputError } from "@/lib/vault/feed-opml.server";
import { addFeedConnection, FeedConnectionError, feedEndpointsForOwner } from "@/lib/reading/connections.server";
import { buildOpml, MAX_OPML_BYTES, MAX_OPML_JSON_BYTES, parseOpml, type OpmlImportResult } from "@/lib/reading/opml";
import { handleFrom, json, jsonError, requireOwner } from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET ?handle= -> the workspace's sources as OPML, grouped by parent folder. Owner only. */
export async function GET(request: Request) {
  const handle = handleFrom(request);
  if (!handle) return jsonError("Missing workspace handle", 400);
  const owner = await requireOwner(handle);
  if (!owner.ok) return owner.response;
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  const body = root ? await exportVaultFeedOpml({ root, workspaceId: owner.blogId }, `${handle} reading`) : buildOpml({
    title: `${handle} reading`,
    sources: (await feedEndpointsForOwner(handle)).map((connection) => ({
      title: connection.publisherTitle ?? connection.folderName,
      xmlUrl: connection.endpointUrl,
      htmlUrl: connection.siteUrl,
      folder: connection.folderPath.split("/").slice(0, -1).join("/") || "bookmarks",
    })),
  });
  const current = await requireOwner(handle);
  if (!current.ok) return current.response;
  if (owner.ownerId !== current.ownerId || owner.blogId !== current.blogId) return jsonError("Workspace access changed.", 403);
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
  const parsed = await readBoundedJson<Record<string, unknown>>(request, MAX_OPML_JSON_BYTES);
  if ("error" in parsed || !parsed.value) return jsonError("Choose an OPML file up to 2 MB.", "error" in parsed && parsed.error === "too_large" ? 413 : 400);
  const body = parsed.value;
  const handle = handleFrom(request, body);
  if (!handle) return jsonError("Missing workspace handle", 400);
  const owner = await requireOwner(handle);
  if (!owner.ok) return owner.response;
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  const parentFolderPath = typeof body.parentFolderPath === "string" && body.parentFolderPath ? body.parentFolderPath : root ? "" : "bookmarks";
  if (typeof body.opml !== "string" || Buffer.byteLength(body.opml) > MAX_OPML_BYTES) return jsonError("Missing OPML", 400);
  if (root) {
    try {
      return json(await importVaultFeedOpml({ root, workspaceId: owner.blogId, actorUserId: owner.ownerId,
        authorize: async () => {
          const latest = await requireOwner(handle);
          if (!latest.ok) throw latest.response;
          if (latest.blogId !== owner.blogId || latest.ownerId !== owner.ownerId) throw jsonError("Workspace access changed.", 403);
        } }, { opml: body.opml, folder: parentFolderPath }, request.signal));
    } catch (error) {
      if (error instanceof Response) return error;
      return error instanceof VaultOpmlInputError ? jsonError(error.message, 400) :
        jsonError("Subscriptions could not be imported. Try again when connected.", 503);
    }
  }
  let entries;
  try {
    entries = parseOpml(body.opml);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Could not read the OPML", 400);
  }
  const considered = entries.slice(0, IMPORT_LIMIT);
  const results: OpmlImportResult["results"] = [];
  for (const entry of considered) {
    try {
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
