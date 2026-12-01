import { createHash } from "node:crypto";
import { z } from "zod";
import { authorizeVaultItemAtPath, authorizeVaultItemUsingMetadata, authorizeVaultWorkspaceOrScoped, canSeeVaultFolder, vaultFolderForPath } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { validVaultFolderPath, validVaultItemId } from "@/lib/vault/folder-identity";
import { STANDARD_BOARD_STATUSES } from "@/lib/presentation/agent-folder-view";
import { adoptVaultBoardStatus, VaultBusyError } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const inputSchema = z.object({
  operationId: z.uuid(), itemHash: hash, viewHash: hash, status: z.enum(STANDARD_BOARD_STATUSES),
  queryBoard: z.object({
    folderPath: z.string().refine(value => !value || validVaultFolderPath(value)),
    folderId: z.string().refine(validVaultItemId).nullable(),
  }).strict().refine(value => Boolean(value.folderPath) === Boolean(value.folderId)).optional(),
}).strict();
const errorResponse = (error: string, status: number) => Response.json({ error }, { status, headers });

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string; itemId: string }> }) {
  const { workspaceId, itemId } = await context.params;
  const parsed = await readBoundedJson<unknown>(request, 4096);
  if ("error" in parsed) return errorResponse("Invalid board move.", parsed.error === "too_large" ? 413 : 400);
  const input = inputSchema.safeParse(parsed.value);
  if (!input.success) return errorResponse("Choose the current note, board and destination status.", 400);
  try {
    const actor = await authorizeVaultItemUsingMetadata(request, workspaceId, itemId, "edit");
    if (actor instanceof Response) return actor;
    const { operationId, itemHash, viewHash, status, queryBoard } = input.data;
    const authorizeQueryBoard = async (boardPath: string, sourcePath?: string) => {
      const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (access instanceof Response) throw access;
      if (access.actorUserId !== actor.actorUserId || !access.canUseHumanPresence ||
          !access.fullAccess && (!canSeeVaultFolder(access.grants, boardPath) ||
            (sourcePath !== undefined && !canSeeVaultFolder(access.grants, sourcePath)))) {
        throw errorResponse("Board not found.", 404);
      }
      request.signal.throwIfAborted();
    };
    const beforeCommit = async (relativePath: string) => {
      const current = await authorizeVaultItemAtPath(request, workspaceId, itemId, relativePath, "edit");
      if (current instanceof Response) throw current;
      if (current.actorUserId !== actor.actorUserId || !current.canUseHumanPresence) throw errorResponse("A signed-in editor is required.", 403);
      if (!current.fullAccess) {
        const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
        if (access instanceof Response) throw access;
        if (access.actorUserId !== actor.actorUserId || !queryBoard && !canSeeVaultFolder(access.grants, vaultFolderForPath(relativePath))) {
          throw errorResponse("Board not found.", 404);
        }
      }
      request.signal.throwIfAborted();
    };
    await beforeCommit(actor.relativePath);
    if (queryBoard) await authorizeQueryBoard(queryBoard.folderPath);
    const key = createHash("sha256").update(JSON.stringify(["adopt-board-note", actor.actorUserId, operationId])).digest("hex");
    const result = await adoptVaultBoardStatus({
      root: actor.root, workspaceId, itemId, operationId: key, expectedRevision: itemHash,
      boardAdoption: { viewRevision: viewHash, status, ...(queryBoard && { queryBoard, authorizeQueryBoard }) },
      actorUserId: actor.actorUserId, actorType: "human", beforeCommit, signal: request.signal,
    });
    await beforeCommit(result.relativePath);
    return Response.json(result, { headers, status: result.status === "written" ? 200 : 409 });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof Error && error.name === "AbortError") return new Response(null, { status: 204, headers });
    if (error instanceof VaultBusyError) return errorResponse("The workspace is busy. Retry this board move.", 503);
    return errorResponse("The note or board changed. Reopen the board and try again.", 409);
  }
}
