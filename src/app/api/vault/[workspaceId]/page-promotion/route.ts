import { createHash } from "node:crypto";
import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { promoteVaultPage } from "@/lib/store";
import { validVaultFolderPath, validVaultItemId, validVaultTextpackPath } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  itemId: z.string().refine(validVaultItemId),
  operationId: z.uuid(),
  folder: z.string().refine(validVaultFolderPath),
  basePath: z.string().refine(validVaultTextpackPath),
  baseRevision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const authorize = () => authorizeVaultWorkspaceOrScoped(request, workspaceId);
  const access = await authorize();
  if (access instanceof Response) return access;
  if (!access.fullAccess || !access.canEditContent || !access.canUseHumanPresence) return fail(403, "Workspace editing permission is required.");
  const decoded = await readBoundedJson(request, 8_000);
  if ("error" in decoded) return fail(decoded.error === "too_large" ? 413 : 400, "Choose a valid new sibling folder.");
  const parsed = schema.safeParse(decoded.value);
  if (!parsed.success) return fail(400, "Choose a valid new sibling folder.");
  const operationId = createHash("sha256").update(`${access.actorUserId}:promote_page:${parsed.data.operationId}`).digest("hex");
  try {
    const receipt = await promoteVaultPage({
      ...parsed.data, operationId, root: access.root, workspaceId, actorUserId: access.actorUserId, actorType: "human",
      signal: request.signal,
      beforeCommit: async () => {
        const latest = await authorize();
        if (latest instanceof Response || latest.actorUserId !== access.actorUserId ||
            !latest.fullAccess || !latest.canEditContent || !latest.canUseHumanPresence) throw new Error("Workspace access changed.");
      },
    });
    if (receipt.status === "conflict") return fail(409, "The page changed or the folder name is already in use. Review both and try again.");
    return Response.json(receipt, { headers });
  } catch {
    return fail(409, "Could not turn this page into a folder. Check the current page and folder name.");
  }
}
