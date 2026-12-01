import { authorizeVaultItemAtPath, authorizeVaultItemUsingMetadata } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { stopVaultPassage, VaultBusyError } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const deny = (status: number, error: string) => Response.json({ error }, { status, headers });

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string; itemId: string }> }) {
  const { workspaceId, itemId } = await context.params;
  const actor = await authorizeVaultItemUsingMetadata(request, workspaceId, itemId, "edit");
  if (actor instanceof Response) return actor;
  if (!actor.canUseHumanPresence) return deny(403, "A signed-in editor is required.");
  const body = await readBoundedJson<{ streamId?: unknown; nativeKey?: unknown }>(request, 1024);
  if ("error" in body) return deny(body.error === "too_large" ? 413 : 400, "Choose a current passage edit.");
  const streamId = body.value?.streamId, nativeKey = body.value?.nativeKey;
  if (nativeKey !== undefined && !actor.canAttributeNativeEditor) return deny(403, "A native app token is required.");
  if (nativeKey !== undefined && (typeof nativeKey !== "string" || nativeKey.length > 220)) return deny(400, "Choose a current passage edit.");
  if (typeof streamId !== "string" || !/^[a-f0-9]{64}$/.test(streamId)) return deny(400, "Choose a current passage edit.");

  const authorize = async (relativePath: string) => {
    const current = await authorizeVaultItemAtPath(request, workspaceId, itemId, relativePath, "edit");
    if (current instanceof Response) throw current;
    if (!current.canUseHumanPresence || current.actorUserId !== actor.actorUserId ||
        nativeKey !== undefined && !current.canAttributeNativeEditor) throw deny(403, "A signed-in editor is required.");
  };
  try {
    const result = await stopVaultPassage({ root: actor.root, workspaceId, itemId, streamId, authorize, signal: request.signal,
      ...(typeof nativeKey === "string" && { native: { actorUserId: actor.actorUserId, key: nativeKey } }) });
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof VaultBusyError) return deny(503, "The workspace is busy. Try Stop again.");
    return deny(404, "This passage edit is unavailable.");
  }
}
