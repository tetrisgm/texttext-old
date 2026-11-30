import { createHash } from "node:crypto";
import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { listVaultTextpacks, restoreVaultFolder, trashVaultFolder } from "@/lib/store";
import { validVaultFolderPath, validVaultItemId } from "@/lib/vault/folder-identity";
import { VaultFolderTrashConflict, VaultFolderTrashNotEmpty } from "@/sync/engine/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ workspaceId: string }> };
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });
const folderPath = z.string().refine(validVaultFolderPath);
const requestFields = {
  relativePath: folderPath,
  folderId: z.string().refine(validVaultItemId),
  operationId: z.uuid(),
};
const command = z.union([
  z.object({ ...requestFields, baseManifestRevision: z.string().regex(/^[a-f0-9]{64}$/), requireEmpty: z.boolean().optional() }).strict(),
  z.object({ ...requestFields, trashId: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);

async function owner(request: Request, workspaceId: string) {
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  return access.isOwner && access.canUseHumanPresence ? access : fail(403, "Workspace owner permission is required.");
}

export async function GET(request: Request, context: Context) {
  const { workspaceId } = await context.params;
  const access = await owner(request, workspaceId);
  if (access instanceof Response) return access;
  const parsed = folderPath.safeParse(new URL(request.url).searchParams.get("path"));
  if (!parsed.success) return fail(400, "Choose a workspace folder.");
  try {
    const manifest = await listVaultTextpacks(access);
    const current = await owner(request, workspaceId);
    if (current instanceof Response) return current;
    if (current.actorUserId !== access.actorUserId) return fail(403, "Workspace access changed.");
    const entry = manifest.folderIdentities.find(folder => folder.relativePath === parsed.data);
    if (!entry) return fail(409, "This folder changed. Refresh the workspace before trying again.");
    const itemCount = manifest.items.filter(item => item.relativePath.startsWith(`${entry.relativePath}/`)).length;
    return Response.json({ relativePath: entry.relativePath, folderId: entry.itemId, baseManifestRevision: manifest.revision, itemCount }, { headers });
  } catch {
    return fail(503, "Folder Trash is temporarily unavailable.");
  }
}

export async function POST(request: Request, context: Context) {
  const { workspaceId } = await context.params;
  const access = await owner(request, workspaceId);
  if (access instanceof Response) return access;
  const decoded = await readBoundedJson(request, 8192);
  if ("error" in decoded) return fail(decoded.error === "too_large" ? 413 : 400, "Invalid folder Trash request.");
  const parsed = command.safeParse(decoded.value);
  if (!parsed.success) return fail(400, "Invalid folder Trash request.");
  const restoring = "trashId" in parsed.data;
  const operationId = createHash("sha256").update(JSON.stringify([access.actorUserId, restoring ? "restore_folder" : "trash_folder", parsed.data.operationId.toLowerCase()])).digest("hex");
  const actor = {
    root: access.root, workspaceId, actorUserId: access.actorUserId, actorType: "human" as const,
    operationId, signal: request.signal, authorize: async () => {
      const current = await owner(request, workspaceId);
      if (current instanceof Response) throw current;
      if (current.actorUserId !== access.actorUserId) throw fail(403, "Workspace access changed.");
    },
  };
  try {
    const receipt = "trashId" in parsed.data
      ? await restoreVaultFolder({ ...parsed.data, ...actor })
      : await trashVaultFolder({ ...parsed.data, ...actor });
    return Response.json({ ...receipt, operationId: parsed.data.operationId }, { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof VaultFolderTrashNotEmpty) return fail(422, error.message);
    if (error instanceof VaultFolderTrashConflict) return fail(409, error.message);
    if (error instanceof Error && /Invalid |Operation id was reused/.test(error.message)) return fail(409, "The folder or operation changed. Refresh the workspace before retrying.");
    return fail(503, "The folder operation could not finish. Retry when connected.");
  }
}
