import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { listApiTokens } from "@/lib/api-tokens";
import { resolveMcpScopeAccess } from "@/lib/mcp/scope-access";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { listVaultProjectBindings, projectNotebookPath, NotebookInstructionsError, readNotebookInstructions, readProjectMemoryPreference, saveNotebookInstructions, saveProjectMemoryPreference, vaultProjectNotebookFolder } from "@/lib/store";
import { readProjectMemoryNotebookRecall } from "@/lib/vault/project-memory-connection-activity";
import { validVaultFolderPath } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const ruleBody = z.object({
  text: z.string().trim().min(1).max(4000).refine(text => !text.includes("\0")).nullable(),
  expectedRevision: z.uuid().nullable(),
}).strict();
const memoryBody = z.object({ memoryPaused: z.boolean(), expectedRevision: z.uuid().nullable() }).strict();
const body = z.union([ruleBody, memoryBody]);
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
    if (query.get("list") === "1" && !write && folderPath === null) {
      const paths = await listVaultProjectBindings({ ...target, authorize: async () => {
        const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
        if (current instanceof Response || !current.canManageShares || current.actorUserId !== target.ownerId) {
          throw new NotebookInstructionsError(404, "Workspace not found.");
        }
      } });
      return Response.json({ paths }, { headers });
    }
    const isNotebook = folderPath !== null && await projectNotebookPath(target) === folderPath;
    const requestedPanel = !write && isNotebook && query.get("connections") === "1";
    const panelFolder = requestedPanel
      ? await vaultProjectNotebookFolder({ ...target, relativePath: folderPath }) : null;
    let rules;
    if (write) {
      const decoded = await readBoundedJson(request, 25000);
      if ("error" in decoded) return fail(decoded.error === "too_large" ? 413 : 400, "Provide instructions and their current revision.");
      const parsed = body.safeParse(decoded.value);
      if (!parsed.success) return fail(400, "Provide a valid notebook update and revision.");
      if ("memoryPaused" in parsed.data) {
        return Response.json(await saveProjectMemoryPreference(target, parsed.data), { headers });
      }
      rules = await saveNotebookInstructions(target, parsed.data);
    } else {
      rules = await readNotebookInstructions(target);
    }
    const memory = isNotebook ? await readProjectMemoryPreference(target) : undefined;
    if (requestedPanel && panelFolder && panelFolder.relativePath === folderPath) {
      const [tokens, lastNotebookRecall] = await Promise.all([
        listApiTokens(target.ownerId),
        readProjectMemoryNotebookRecall({ ...target, folderId: panelFolder.folderId }),
      ]);
      const connections = tokens.flatMap(token => {
        const access = resolveMcpScopeAccess(token.scopes?.split(/\s+/) ?? []);
        return access === "none" ? [] : [{
          name: token.name,
          status: token.authorizationExpired ? "Needs attention"
            : token.projectMemory?.enabled === false ? "Automatic memory off"
              : token.projectMemory?.startupAt ? "Automatic recall observed" : "On request",
          recallAt: token.projectMemory?.recallAt ?? null,
        }];
      }).slice(0, 50);
      const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (current instanceof Response || !current.canManageShares || current.actorUserId !== target.ownerId ||
          (await vaultProjectNotebookFolder({ ...target, relativePath: folderPath }))?.folderId !== panelFolder.folderId) {
        return fail(404, "Notebook not found.");
      }
      return Response.json({ ...rules, memory, connections, lastNotebookRecall }, { headers });
    }
    return Response.json({ ...rules, memory }, { headers });
  } catch (error) {
    if (error instanceof NotebookInstructionsError) return fail(error.status, error.message);
    return fail(503, "Notebook instructions are unavailable.");
  }
}

export function GET(request: Request) { return handle(request, false); }
export function PUT(request: Request) { return handle(request, true); }
