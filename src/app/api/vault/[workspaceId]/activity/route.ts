import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { changeVaultActivity, listVaultActivity } from "@/lib/vault/activity.server";
import { validVaultFolderPath } from "@/lib/vault/folder-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ workspaceId: string }> };
const headers = { "Cache-Control": "private, no-store" };
// Durable audit receipts carry a hash formatted as a PostgreSQL UUID.
const activityId = z.guid();
const error = (status: number, message: string) => Response.json({ error: message }, { status, headers });

async function activityContext(request: Request, workspaceId: string) {
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  if (!access.isOwner || !access.canUseHumanPresence) return error(404, "Workspace not found.");
  const authorize = async () => {
    const latest = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
    return !(latest instanceof Response) && latest.actorUserId === access.actorUserId &&
      latest.isOwner && latest.canUseHumanPresence;
  };
  return { root: access.root, workspaceId, actorUserId: access.actorUserId, signal: request.signal, authorize };
}

export async function GET(request: Request, params: Params) {
  const { workspaceId } = await params.params;
  const context = await activityContext(request, workspaceId);
  if (context instanceof Response) return context;
  const query = new URL(request.url).searchParams;
  const cursorDate = query.get("before"), cursorId = query.get("id"), folder = query.get("folder");
  const cursor = cursorDate && cursorId && activityId.safeParse(cursorId).success && z.iso.datetime().safeParse(cursorDate).success
    ? { date: new Date(cursorDate), id: cursorId } : undefined;
  if ((cursorDate || cursorId) && !cursor || folder && !validVaultFolderPath(folder)) {
    return error(400, "Choose a valid Activity filter.");
  }
  try {
    const result = await listVaultActivity(context, { cursor, folder: folder || undefined });
    return await context.authorize() ? Response.json(result, { headers }) : error(404, "Workspace not found.");
  } catch {
    return error(503, "Activity could not be loaded. Try again.");
  }
}

export async function POST(request: Request, params: Params) {
  const { workspaceId } = await params.params;
  const context = await activityContext(request, workspaceId);
  if (context instanceof Response) return context;
  const body = await readBoundedJson(request, 2048);
  const decoded = z.object({ id: activityId, action: z.enum(["undo", "correct"]),
    expectedHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().safeParse("value" in body ? body.value : null);
  if (!decoded.success) return error(400, "Choose an Activity entry.");
  try {
    const result = await changeVaultActivity(context, decoded.data);
    return Response.json(result, { headers, status: result.status === "conflict" ? 409 : 200 });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if (/unavailable/.test(message)) return error(404, "This Activity entry is unavailable.");
    if (/changed|undo|decision|latest|reused/i.test(message)) return error(409, "The entry or document changed. Refresh Activity and review the current text.");
    return error(503, "Activity could not be updated. Try again.");
  }
}
