import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { NotebookInstructionsError, readNotebookInstructions, saveNotebookInstructions } from "@/lib/store";
import { validVaultFolderPath } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const body = z.object({
  text: z.string().trim().min(1).max(4000).refine(text => !text.includes("\0")).nullable(),
  expectedRevision: z.uuid().nullable(),
}).strict();
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

async function handle(request: Request, write: boolean) {
  const query = new URL(request.url).searchParams;
  const workspaceId = query.get("workspaceId");
  if (!workspaceId) return fail(400, "Choose a workspace.");
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  if (!access.canManageShares) return fail(403, "Only the workspace owner can manage notebook instructions.");

  const folderPath = query.get("folderPath");
  if (folderPath !== null && !validVaultFolderPath(folderPath)) return fail(404, "Notebook not found.");
  const target = { workspaceId, ownerId: access.actorUserId, root: access.root, folderPath };
  try {
    if (write) {
      const decoded = await readBoundedJson(request, 25000);
      if ("error" in decoded) return fail(decoded.error === "too_large" ? 413 : 400, "Provide instructions and their current revision.");
      const parsed = body.safeParse(decoded.value);
      if (!parsed.success) return fail(400, "Provide a valid revision and up to 4,000 characters of instructions.");
      return Response.json(await saveNotebookInstructions(target, parsed.data), { headers });
    }
    return Response.json(await readNotebookInstructions(target), { headers });
  } catch (error) {
    if (error instanceof NotebookInstructionsError) return fail(error.status, error.message);
    return fail(503, "Notebook instructions are unavailable.");
  }
}

export function GET(request: Request) { return handle(request, false); }
export function PUT(request: Request) { return handle(request, true); }
