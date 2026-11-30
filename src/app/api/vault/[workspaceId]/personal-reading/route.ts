import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped, canSeeVaultItem } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { getVaultPersonalRead, listVaultTextpacks, readVaultTextpackPath, setVaultPersonalRead } from "@/lib/store";
import { validVaultItemId } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });
const id = z.string().refine(validVaultItemId);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), itemIds: z.array(id).max(200) }).strict(),
  z.object({ action: z.literal("set"), itemId: id, isRead: z.boolean() }).strict(),
]);

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  if (!access.canUseHumanPresence) return fail(403, "A signed-in app or browser is required.");
  const decoded = await readBoundedJson(request, 30_000);
  const body = schema.safeParse("value" in decoded ? decoded.value : null);
  if (!body.success) return fail(400, "Choose an item and read status.");
  try {
    const currentAccess = async () => {
      const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (current instanceof Response) throw current;
      if (!current.canUseHumanPresence || current.actorUserId !== access.actorUserId) throw fail(403, "Account access changed.");
      request.signal.throwIfAborted();
      return current;
    };
    if (body.data.action === "set") {
      const { itemId, isRead } = body.data;
      const relativePath = await readVaultTextpackPath({ root: access.root, workspaceId, itemId });
      const current = await currentAccess();
      if (!relativePath || !current.fullAccess && !canSeeVaultItem(current.grants, itemId, relativePath)) return fail(404, "Item not found.");
      await setVaultPersonalRead(workspaceId, access.actorUserId, itemId, isRead);
      return Response.json({ isRead }, { headers });
    }
    const requested = new Set(body.data.itemIds);
    // Query only this person's state. Visibility is checked again before it is returned.
    const readIds = await getVaultPersonalRead(workspaceId, access.actorUserId, [...requested]);
    if (!readIds.length || access.fullAccess) {
      const current = await currentAccess();
      if (!readIds.length || current.fullAccess) return Response.json({ readIds }, { headers });
    }
    const manifest = await listVaultTextpacks({ root: access.root, workspaceId });
    const current = await currentAccess();
    const allowed = new Set(manifest.items.filter(item => requested.has(item.itemId) &&
      (current.fullAccess || canSeeVaultItem(current.grants, item.itemId, item.relativePath))).map(item => item.itemId));
    return Response.json({ readIds: readIds.filter(itemId => allowed.has(itemId)) }, { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    return fail(503, "Reading status is unavailable. Try again.");
  }
}
