import { createHash } from "node:crypto";
import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { createVaultFolder } from "@/lib/store";
import { validVaultFolderPath, validVaultItemId } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const schema = z.object({
  relativePath: z.string().max(1024).refine(validVaultFolderPath),
  operationId: z.uuid(),
  finderParentId: z.string().refine(value => value === "~" || validVaultItemId(value)).optional(),
}).strict();

const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const readAccess = () => authorizeVaultWorkspaceOrScoped(request, workspaceId);
  const access = await readAccess();
  if (access instanceof Response) return access;
  if (!access.fullAccess || !access.canEditContent || !access.canUseHumanPresence) return fail(403, "Workspace editing permission is required.");
  const decoded = await readBoundedJson(request, 5_000);
  if ("error" in decoded) return fail(decoded.error === "too_large" ? 413 : 400, "Choose a valid folder name and location.");
  const body = schema.safeParse(decoded.value);
  if (!body.success) return fail(400, "Choose a valid folder name and location.");
  const finderParentId = body.data.finderParentId;
  if (finderParentId !== undefined && (!access.canManageShares || !access.canAttributeNativeEditor || !request.headers.has("X-TextText-Account"))) {
    return fail(403, "The workspace owner must connect TextText before creating folders in Finder.");
  }
  try {
    const receipt = await createVaultFolder({
      root: access.root, workspaceId, relativePath: body.data.relativePath,
      operationId: createHash("sha256").update(`${access.actorUserId}:create_folder:${body.data.operationId}`).digest("hex"),
      ...(finderParentId !== undefined && { finderParentId: finderParentId === "~" ? null : finderParentId }),
      actorUserId: access.actorUserId, actorType: "human",
      beforeCommit: async () => {
        const latest = await readAccess();
        if (latest instanceof Response || latest.actorUserId !== access.actorUserId ||
            !latest.fullAccess || !latest.canEditContent || !latest.canUseHumanPresence) throw new Error("Workspace access changed.");
        if (finderParentId !== undefined && (!latest.canManageShares || !latest.canAttributeNativeEditor || latest.root !== access.root)) {
          throw fail(403, "Workspace access changed.");
        }
      },
    });
    return Response.json(receipt, { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    return fail(409, "Could not create this folder. Check that the parent still exists and this name is available.");
  }
}
