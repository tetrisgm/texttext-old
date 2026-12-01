import { folderForItem } from "@/local-vault/folders";
import { validVaultFolderPath } from "@/lib/vault/folder-identity";
import { authorizeVaultWorkspaceOrScoped, canSeeVaultItem } from "@/app/api/vault/scoped-auth";
import { listVaultTextpacks, readVaultTextpackIdentity, searchVaultTextpacks, VaultBusyError } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const params = new URL(request.url).searchParams;
  const query = params.get("q") ?? "";
  const folder = params.get("folder");
  const mode = params.get("mode") ?? "literal";
  if (mode !== "literal" && mode !== "ranked") return Response.json({ error: "Choose literal or ranked search." }, { status: 400, headers });
  if (!query.trim() || query.length > 500) return Response.json({ error: "Enter a search query up to 500 characters." }, { status: 400, headers });
  if (folder && !validVaultFolderPath(folder)) return Response.json({ error: "Choose a valid folder." }, { status: 400, headers });
  const authorized = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (authorized instanceof Response) return authorized;
  try {
    const manifest = await listVaultTextpacks(authorized);
    const visible = manifest.items.filter(item => (folder === null || folderForItem(item.relativePath) === folder) &&
      (authorized.fullAccess || canSeeVaultItem(authorized.grants, item.itemId, item.relativePath)));
    const page = mode === "ranked" ? await searchVaultTextpacks(authorized, visible, query, request.signal, mode)
      : await searchVaultTextpacks(authorized, visible, query, request.signal);
    const paths = new Map(visible.map(item => [item.relativePath, item]));
    if (mode === "ranked" || !authorized.fullAccess) {
      const checks = await Promise.all(page.items.map(async item => {
        const entry = paths.get(item.path);
        const latest = entry && await readVaultTextpackIdentity({ ...authorized, itemId: entry.itemId });
        return latest?.relativePath === item.path && (mode !== "ranked" || latest.revision === entry?.revision);
      }));
      page.items = page.items.filter((_, i) => checks[i]);
      if (checks.includes(false)) page.truncated = true;
    }
    const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
    if (current instanceof Response) return current;
    if (request.signal.aborted) return new Response(null, { status: 204, headers });
    if (mode === "literal" && authorized.fullAccess && !current.fullAccess) {
      return Response.json({ ...page, items: [], truncated: true }, { headers });
    }
    return Response.json({ ...page, items: page.items.filter(item => {
      const entry = paths.get(item.path);
      return entry && (current.fullAccess || canSeeVaultItem(current.grants, entry.itemId, item.path));
    }) }, { headers });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 204, headers });
    return Response.json({ error: error instanceof VaultBusyError ? "Vault is busy" : "Search is unavailable" }, { status: 503, headers: { ...headers, "Retry-After": "1" } });
  }
}
