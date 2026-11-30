import { createHash } from "node:crypto";
import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { createVaultFolderIntroduction } from "@/lib/store";
import { validVaultFolderPath, validVaultItemId } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });
const schema = z.object({
  relativePath: z.string().refine(validVaultFolderPath),
  folderId: z.string().refine(validVaultItemId),
  operationId: z.uuid(),
}).strict();

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const authorize = () => authorizeVaultWorkspaceOrScoped(request, workspaceId);
  const access = await authorize();
  if (access instanceof Response) return access;
  if (!access.fullAccess || !access.canEditContent || !access.canUseHumanPresence) return fail(403, "Workspace editing permission is required.");
  const decoded = await readBoundedJson(request, 8192);
  if ("error" in decoded) return fail(decoded.error === "too_large" ? 413 : 400, "Choose a workspace folder.");
  const parsed = schema.safeParse(decoded.value);
  if (!parsed.success) return fail(400, "Choose a workspace folder.");
  const { relativePath: folder, folderId, operationId: retry } = parsed.data;
  const itemId = retry.toLowerCase();
  const operationId = createHash("sha256").update(JSON.stringify([access.actorUserId, "folder_introduction", itemId])).digest("hex");
  try {
    const receipt = await createVaultFolderIntroduction({
      root: access.root, workspaceId, actorUserId: access.actorUserId, folder, folderId, operationId, itemId,
      signal: request.signal, beforeCommit: async () => {
        const current = await authorize();
        if (current instanceof Response) throw current;
        if (current.actorUserId !== access.actorUserId || !current.fullAccess || !current.canEditContent || !current.canUseHumanPresence) {
          throw fail(403, "Workspace access changed.");
        }
      },
    });
    if (receipt.status !== "written") return fail(409, "The folder changed. Reopen it before adding an introduction.");
    return Response.json(receipt, { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof Error && /already has an introduction|folder changed|Operation id was reused/i.test(error.message)) {
      return fail(409, "The folder changed or already has an introduction. Reopen it to see the current page.");
    }
    return fail(503, "The folder introduction could not be saved. Retry when connected.");
  }
}
