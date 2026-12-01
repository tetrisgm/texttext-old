import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { WORKSPACE_TOOL_DEFINITIONS } from "@/lib/ai/tools";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { runWorkspaceToolForSession } from "@/lib/mcp/tools";
import { vaultProjectFolderMatches } from "@/lib/store";
import { validVaultItemId } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const inputSchema = z.object({
  folderId: z.string().refine(validVaultItemId).nullable(),
  command: WORKSPACE_TOOL_DEFINITIONS.make_view.inputSchema,
}).strict();

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const actor = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (actor instanceof Response) return actor;
  if (!actor.canManageShares || !actor.actorSub) return Response.json({ error: "The workspace owner is required." }, { status: 403, headers });
  const decoded = await readBoundedJson(request, 8192);
  if ("error" in decoded) return Response.json({ error: "Invalid record view request." },
    { status: decoded.error === "too_large" ? 413 : 400, headers });
  const parsed = inputSchema.safeParse(decoded.value);
  if (!parsed.success || !parsed.data.command.query || !parsed.data.command.layout ||
      Boolean(parsed.data.command.folder_path) !== Boolean(parsed.data.folderId)) {
    return Response.json({ error: "Choose a folder, layout, and at least one record filter." }, { status: 400, headers });
  }
  const { folderId, command } = parsed.data;
  const revalidate = async () => {
    request.signal.throwIfAborted();
    const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
    return !(current instanceof Response) && current.canManageShares && current.actorUserId === actor.actorUserId &&
      (!folderId || await vaultProjectFolderMatches({ ...current, relativePath: command.folder_path, folderId }));
  };
  try {
    if (!await revalidate()) return Response.json({ error: "The folder moved or editing access changed." }, { status: 409, headers });
    const result = await runWorkspaceToolForSession("make_view", command, {
      sub: actor.actorSub, userId: actor.actorUserId, handle: actor.workspaceHandle, actorType: "human", revalidate,
    });
    if (result.isError || !result.structuredContent) {
      const message = result.content?.find(entry => entry.type === "text");
      return Response.json({ error: message?.text ?? "The record view could not be saved." }, { status: 409, headers });
    }
    if (!await revalidate()) return Response.json({ error: "Reopen the folder to verify its saved view." }, { status: 409, headers });
    return Response.json(result.structuredContent, { headers });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return new Response(null, { status: 204, headers });
    return Response.json({ error: "The record view could not be saved." }, { status: 503, headers });
  }
}
