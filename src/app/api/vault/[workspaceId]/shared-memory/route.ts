import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { validVaultItemId } from "@/lib/vault/folder-identity";
import { previewOwnSharedUndo, undoOwnSharedMemory } from "@/lib/vault/shared-memory-undo.server";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { listVaultTextpacks, readVaultItemIndex } from "@/lib/store";
import { readSharedMemoryControls, resolveSharedProject, saveSharedMemoryControls,
  sharedProjectMemoryAvailable, type SharedProject } from "@/lib/vault/shared-project-memory.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const unavailable = () => Response.json({ error: "Shared project memory is unavailable." }, { status: 404, headers });
type Params = { params: Promise<{ workspaceId: string }> };
const mode = z.enum(["off", "recall", "recall_save"]);
const change = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("preference"), mode }).strict(),
  z.object({ kind: z.literal("connection"), connectionId: z.uuid(), mode }).strict(),
  z.object({ kind: z.literal("undo"), activityId: z.guid(), expectedHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);

async function context(request: Request, workspaceId: string) {
  // Enrollment always requires a person in the account, never the bearer
  // whose permissions are being expanded.
  if (!sharedProjectMemoryAvailable() || request.headers.has("authorization")) return unavailable();
  const search = new URL(request.url).searchParams;
  const projectId = search.get("project"), folderId = search.get("folder");
  if (!(projectId && z.uuid().safeParse(projectId).success || folderId && validVaultItemId(folderId))) return unavailable();
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  const authorize = async () => {
    const next = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
    return !(next instanceof Response) && next.canUseHumanPresence && next.actorUserId === access.actorUserId;
  };
  try {
    const project = await resolveSharedProject({ root: access.root, workspaceId, projectId: projectId ?? undefined, folderId: folderId ?? undefined, beforeRead: authorize });
    return { project, authorize, userId: access.actorUserId };
  } catch { return unavailable(); }
}

async function privateRecords(project: SharedProject, signal: AbortSignal) {
  const manifest = await listVaultTextpacks(project);
  const candidates = manifest.items.filter(item => item.relativePath.startsWith(project.relativePath + "/"));
  const indexed = await readVaultItemIndex(project, candidates, signal);
  return { source: indexed.rows.filter(row => row.fields.texttextRecordType === "source").length,
    session_note: indexed.rows.filter(row => row.fields.texttextRecordType === "session_note").length,
    incomplete: indexed.incomplete || manifest.problems.some(row => row.relativePath.startsWith(project.relativePath + "/")) };
}

export async function GET(request: Request, params: Params) {
  const actor = await context(request, (await params.params).workspaceId);
  if (actor instanceof Response) return actor;
  try {
    const search = new URL(request.url).searchParams;
    const connectionId = search.get("connection"), activityId = search.get("activity");
    if (activityId && !z.guid().safeParse(activityId).success) return unavailable();
    if (connectionId && !z.uuid().safeParse(connectionId).success) return unavailable();
    const owner = actor.project.ownerId === actor.userId;
    const private_records = owner ? await privateRecords(actor.project, request.signal) : undefined;
    const undo = activityId ? await previewOwnSharedUndo(actor.project, actor.userId, activityId) : undefined;
    if (!await actor.authorize()) return unavailable();
    const settings = await readSharedMemoryControls(actor.project, actor.userId, connectionId ?? undefined);
    return Response.json({ ...settings, folder_id: actor.project.folderId, folder_path: actor.project.relativePath,
      is_owner: owner, ...(private_records && { private_records }), ...(activityId && { undo }) }, { headers });
  } catch { return unavailable(); }
}

export async function PUT(request: Request, params: Params) {
  const actor = await context(request, (await params.params).workspaceId);
  if (actor instanceof Response) return actor;
  const body = await readBoundedJson(request, 2048);
  const parsed = change.safeParse("value" in body ? body.value : null);
  if (!parsed.success) return Response.json({ error: "Choose a valid shared memory setting." }, { status: 400, headers });
  try {
    if (parsed.data.kind === "undo") {
      const result = await undoOwnSharedMemory(actor.project, actor.userId, parsed.data, actor.authorize, request.signal);
      return Response.json(result, { headers, status: result.status === "conflict" ? 409 : 200 });
    }
    if (parsed.data.kind === "owner" && parsed.data.enabled) {
      if (actor.userId !== actor.project.ownerId) return unavailable();
      const inventory = await privateRecords(actor.project, request.signal);
      if (inventory.incomplete || inventory.source || inventory.session_note) {
        return Response.json({ error: "Review the folder and move private sources and session notes before allowing shared memory.",
          private_records: inventory }, { status: 409, headers });
      }
    }
    return Response.json(await saveSharedMemoryControls(actor.project, actor.userId, parsed.data, actor.authorize), { headers });
  } catch (cause) {
    if (cause instanceof Error && /changed|later edits|before undoing/.test(cause.message)) {
      return Response.json({ error: "The shared record changed. Review the current version before undoing." }, { status: 409, headers });
    }
    return unavailable();
  }
}
