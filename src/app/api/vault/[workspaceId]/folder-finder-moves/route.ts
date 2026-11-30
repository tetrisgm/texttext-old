import { createHash } from "node:crypto";
import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { moveVaultFinderFolder, VaultBusyError } from "@/lib/store";
import { validVaultFolderPath, validVaultItemId } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const folder = z.string().max(1000).refine(validVaultFolderPath);
const schema = z.object({
  operationId: z.uuid(),
  relativePath: folder,
  destination: folder,
  folderId: z.string().refine(validVaultItemId),
  baseManifestRevision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const readAccess = () => authorizeVaultWorkspaceOrScoped(request, workspaceId);
  const access = await readAccess();
  if (access instanceof Response) return access;
  if (!access.canManageShares || !access.fullAccess || !access.canAttributeNativeEditor || !request.headers.has("X-TextText-Account")) {
    return fail(403, "The workspace owner must connect TextText before moving folders in Finder.");
  }
  const decoded = await readBoundedJson(request, 8192);
  if ("error" in decoded) return fail(decoded.error === "too_large" ? 413 : 400, "Choose a valid folder and destination.");
  const body = schema.safeParse(decoded.value);
  if (!body.success) return fail(400, "Choose a valid folder and destination.");
  const operationId = createHash("sha256").update(`${access.actorUserId}:finder_folder_move:${body.data.operationId}`).digest("hex");
  try {
    const result = await moveVaultFinderFolder({
      ...body.data, operationId, root: access.root, workspaceId, actorUserId: access.actorUserId,
      authorize: async () => {
        request.signal.throwIfAborted();
        const latest = await readAccess();
        if (latest instanceof Response) throw latest;
        if (latest.actorUserId !== access.actorUserId || latest.root !== access.root ||
            !latest.canManageShares || !latest.fullAccess || !latest.canAttributeNativeEditor) {
          throw fail(403, "Workspace access changed.");
        }
      },
    });
    return Response.json({ status: result.status, relativePath: result.relativePath,
      folderId: body.data.folderId, operationId: body.data.operationId }, { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof VaultBusyError) return fail(503, "The workspace is busy. Try again shortly.");
    return fail(409, "The folder changed, the destination is occupied, or the move requires access review in TextText.");
  }
}
