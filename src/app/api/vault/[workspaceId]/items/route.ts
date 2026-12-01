import { listVaultTemplateSources } from "@/lib/store";
import { createHash } from "node:crypto";
import { authorizeVaultWorkspaceOrScoped, canSeeVaultFolder, canSeeVaultItem } from "@/app/api/vault/scoped-auth";
import { listVaultTextpacks, listVaultFolderViews, listVaultKeptFeedEntries, listVaultReadFeedEntries, waitVaultTextpacks, VaultBusyError } from "@/lib/store";
import { roleForVaultItem } from "@/lib/vault/grants";
import { FOLDER_IDENTITIES_HEADER } from "@/local-vault/shared-vaults";
import { resolveFolderView } from "@/local-vault/folder-view";
import { FOLDER_RECORD_QUERY_FIELD, readFolderRecordQuery } from "@/lib/documents/folder-record-query";
import { queryVaultFolderRecords } from "@/lib/vault/folder-record-query.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Manifest = Awaited<ReturnType<typeof listVaultTextpacks>>;
type Access = Exclude<Awaited<ReturnType<typeof authorizeVaultWorkspaceOrScoped>>, Response>;
function authorizedManifest(manifest: Manifest, access: Access, includeByteSizes: boolean, includeFolderIdentities: boolean) {
  const canCreateContent = access.fullAccess && access.canEditContent === true;
  const writableFolders = access.fullAccess ? [] : [...new Set(access.grants
    .filter(grant => grant.scope.type === "folder" && grant.role === "editor").map(grant => grant.scope.key))].sort();
  const entries = <T extends { itemId: string; relativePath: string }>(items: T[]) => items
    .filter(item => access.fullAccess || canSeeVaultItem(access.grants, item.itemId, item.relativePath))
    .map(item => ({ ...item, canEditContent: access.fullAccess ? canCreateContent : roleForVaultItem(access.grants, item.itemId, item.relativePath) === "editor" }));
  const items = entries(manifest.items).map(item => includeByteSizes ? { ...item, byteSize: manifest.byteSizes[item.itemId] } : item);
  const tombstones = entries(manifest.tombstones ?? []);
  const folders = (manifest.folders ?? []).filter(folder => access.fullAccess || canSeeVaultFolder(access.grants, folder));
  const visibleFolders = new Set(folders);
  const folderIdentities = includeFolderIdentities
    ? manifest.folderIdentities?.filter(entry => visibleFolders.has(entry.relativePath)) : undefined;
  const problems = access.fullAccess ? manifest.problems : [];
  const permissions = { fullAccess: access.fullAccess, canCreateContent, writableFolders,
    ...(access.canManageShares && access.fullAccess ? { manifestRevision: manifest.revision,
      syncCapabilities: ["folder-case-moves-v1", ...(includeFolderIdentities ? ["finder-structure-v1"] : [])] } : {}) };
  // Capabilities participate in the ETag even when no file bytes changed.
  const revision = createHash("sha256").update(JSON.stringify([access.fullAccess ? manifest.revision : null,
    items, tombstones, folders, folderIdentities, permissions])).digest("hex");
  return { items, tombstones, folders, ...(folderIdentities && { folderIdentities }), problems, revision, ...permissions };
}

// Batch requests queued for the same disk scan. Once the scan has the lock,
// a later request needs its own snapshot so it cannot miss a completed write.
// Authorization, grant projection and ETags remain per request.
const manifestScans = new Map<string, ReturnType<typeof listVaultTextpacks>>();
function scanManifest(location: Parameters<typeof listVaultTextpacks>[0]) {
  const key = JSON.stringify([location.root, location.workspaceId]);
  const current = manifestScans.get(key);
  if (current) return current;
  const closeBatch = () => {
    if (manifestScans.get(key) === scan) manifestScans.delete(key);
  };
  const scan = listVaultTextpacks(location, closeBatch).finally(closeBatch);
  manifestScans.set(key, scan);
  return scan;
}

export async function GET(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const authorized = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (authorized instanceof Response) return authorized;
  try {
    if (new URL(request.url).searchParams.has("templateSources")) {
      const visible = (manifest: Manifest, access: Access) => manifest.items.filter(item =>
        access.fullAccess || canSeeVaultItem(access.grants, item.itemId, item.relativePath));
      const items = visible(await scanManifest(authorized), authorized);
      const paths = new Set(await listVaultTemplateSources({ ...authorized, items }));
      const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (current instanceof Response) return current;
      const latest = new Map(visible(await scanManifest(current), current).map(item => [item.itemId, item]));
      return Response.json({ paths: items.filter(item => paths.has(item.relativePath) &&
        latest.get(item.itemId)?.relativePath === item.relativePath && latest.get(item.itemId)?.revision === item.revision)
        .map(item => item.relativePath) }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (new URL(request.url).searchParams.has("readFeedEntries")) {
      const manifest = await listVaultTextpacks(authorized);
      const permitted = manifest.items.filter(item => authorized.fullAccess || canSeeVaultItem(authorized.grants, item.itemId, item.relativePath));
      const entries = await listVaultReadFeedEntries({ ...authorized, items: permitted });
      const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (current instanceof Response) return current;
      if (request.signal.aborted) return new Response(null, { status: 204 });
      const currentItems = new Map((await listVaultTextpacks(current)).items.map(item => [item.itemId, item.relativePath]));
      const visible = entries.filter(entry => currentItems.get(entry.itemId) === entry.path &&
          (current.fullAccess || canSeeVaultItem(current.grants, entry.itemId, entry.path)))
        .map(entry => ({ hash: entry.hash, path: entry.path, revision: entry.revision,
          title: entry.title, source: entry.source, readAt: entry.readAt }));
      return Response.json({ hashes: visible.map(entry => entry.hash).sort(), entries: visible }, { headers: { "Cache-Control": "no-store" } });
    }
    if (new URL(request.url).searchParams.has("keptFeedEntries")) {
      const manifest = await listVaultTextpacks(authorized);
      const permitted = manifest.items.filter(item => authorized.fullAccess || canSeeVaultItem(authorized.grants, item.itemId, item.relativePath));
      const entries = await listVaultKeptFeedEntries({ ...authorized, items: permitted });
      const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (current instanceof Response) return current;
      if (request.signal.aborted) return new Response(null, { status: 204 });
      const currentItems = new Map((await listVaultTextpacks(current)).items.map(item => [item.itemId, item.relativePath]));
      const visible = entries.filter(entry => currentItems.get(entry.itemId) === entry.path &&
          (current.fullAccess || canSeeVaultItem(current.grants, entry.itemId, entry.path)))
        .map(entry => ({ hash: entry.hash, path: entry.path, title: entry.title, source: entry.source,
          keptAt: entry.keptAt, ...(entry.readAt ? { readAt: entry.readAt } : {}) }));
      return Response.json({ hashes: visible.map(entry => entry.hash).sort(), entries: visible }, { headers: { "Cache-Control": "no-store" } });
    }
    const viewParams = new URL(request.url).searchParams;
    const folder = viewParams.get("folderViews");
    if (folder !== null) {
      const queryOnly = viewParams.get("queryOnly") === "1";
      if (!authorized.fullAccess && !canSeeVaultFolder(authorized.grants, folder)) {
        return Response.json({ error: "Folder not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      const views = await listVaultFolderViews({ ...authorized, folder });
      const view = resolveFolderView(views.files, folder);
      const descriptor = readFolderRecordQuery(view?.document.content.fields[FOLDER_RECORD_QUERY_FIELD]);
      const queryManifest = descriptor ? await listVaultTextpacks({ ...authorized, includeModifiedDates: true }) : null;
      const query = descriptor && queryManifest ? await queryVaultFolderRecords(authorized, descriptor, queryManifest, {
        allows: item => authorized.fullAccess || canSeeVaultItem(authorized.grants, item.itemId, item.relativePath),
        allowsFolder: async path => authorized.fullAccess || canSeeVaultFolder(authorized.grants, path),
        signal: request.signal,
      }) : null;
      const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (current instanceof Response) return current;
      if (!current.fullAccess && !canSeeVaultFolder(current.grants, folder)) {
        return Response.json({ error: "Folder not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      if (request.signal.aborted) return new Response(null, { status: 204 });
      if (!query || !descriptor || !view) return Response.json(queryOnly ? { query: null } : views, { headers: { "Cache-Control": "no-store" } });
      const latest = await listVaultTextpacks(current);
      const final = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (final instanceof Response) return final;
      if (!final.fullAccess && !canSeeVaultFolder(final.grants, folder)) {
        return Response.json({ error: "Folder not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      const source = descriptor.source_folder_id && latest.folderIdentities.find(entry => entry.itemId === descriptor.source_folder_id);
      const sourceAvailable = !descriptor.source_folder_id || source && (final.fullAccess || canSeeVaultFolder(final.grants, source.relativePath));
      const currentItems = new Map(latest.items.map(item => [item.itemId, item]));
      const matching = sourceAvailable ? query.items.filter(item => {
        const candidate = currentItems.get(item.itemId);
        return candidate?.revision === item.revision && candidate.relativePath === item.relativePath &&
          (!source || item.relativePath.startsWith(source.relativePath + "/")) &&
          (final.fullAccess || canSeeVaultItem(final.grants, item.itemId, item.relativePath));
      }) : [];
      const projection = { viewHash: view.hash, itemIds: matching.slice(0, 100).map(item => item.itemId),
        incomplete: query.incomplete || matching.length > 100 };
      return Response.json({ ...(queryOnly ? {} : views), query: projection }, { headers: { "Cache-Control": "no-store" } });
    }
    const previous = request.headers.get("If-None-Match");
    const options = new URL(request.url).searchParams;
    const wait = Number(options.get("wait") ?? "0");
    const includeByteSizes = options.get("fileProvider") === "1";
    // Older native generation decoders enforce a closed manifest shape.
    const includeFolderIdentities = request.headers.get(FOLDER_IDENTITIES_HEADER) === "1";
    let manifest = await scanManifest(authorized);
    // Client ETags include permissions; the disk watcher takes the underlying
    // file revision. Do not pass the permission digest to it and spin on reads.
    if (authorized.fullAccess && previous === `"${authorizedManifest(manifest, authorized, includeByteSizes, includeFolderIdentities).revision}"` && wait > 0 && Number.isFinite(wait)) {
      manifest = await waitVaultTextpacks({ ...authorized, revision: manifest.revision, waitMs: Math.min(wait, 25) * 1000, signal: request.signal }, () => scanManifest(authorized));
    }
    const stillAuthorized = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
    if (stillAuthorized instanceof Response) return stillAuthorized;
    if (request.signal.aborted) return new Response(null, { status: 204 });
    // A scoped member receives only directly shared items or members of a
    // verified shared folder. The global problem list could name siblings.
    const visible = authorizedManifest(manifest, stillAuthorized, includeByteSizes, includeFolderIdentities);
    const etag = `"${visible.revision}"`;
    const headers = { ETag: etag, "Cache-Control": "private, no-cache", Vary: FOLDER_IDENTITIES_HEADER };
    if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
    return Response.json(visible, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof VaultBusyError ? "Vault is busy" : "Vault is unavailable" }, {
      status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "1" },
    });
  }
}
