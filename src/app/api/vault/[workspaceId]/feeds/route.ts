import { isUuid } from "@/lib/permissions";
import { changeVaultFeedChild, listVaultFeedChildren } from "@/lib/vault/rss-poll.server";
import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { discoverVaultFeeds, readVaultFeed, readVaultFeedEntry, VaultFeedError } from "@/lib/vault/rss-feed.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
type Context = { params: Promise<{ workspaceId: string }> };

export async function POST(request: Request, context: Context) {
  const { workspaceId } = await context.params;
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  if (!access.fullAccess) return Response.json({ error: "Workspace read access is required." }, { status: 403, headers });
  const body = await readBoundedJson<{ action?: unknown; address?: unknown; feedURL?: unknown; externalKey?: unknown; subscriptionId?: unknown; itemId?: unknown }>(request, 8192);
  if ("error" in body || !body.value) return Response.json({ error: "Choose a feed action." }, { status: 400, headers });
  const { action, subscriptionId, itemId } = body.value;
  if (action === "children" || action === "keep" || action === "dismiss") {
    if (typeof subscriptionId !== "string" || !isUuid(subscriptionId) ||
        (action !== "children" && (typeof itemId !== "string" || !isUuid(itemId)))) {
      return Response.json({ error: "Choose a saved feed article." }, { status: 400, headers });
    }
    if (action !== "children" && !access.canEditContent) {
      return Response.json({ error: "Editing permission is required." }, { status: 403, headers });
    }
    const beforeCommit = async () => {
      const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
      if (current instanceof Response) throw current;
      if (!current.fullAccess || current.actorUserId !== access.actorUserId || (action !== "children" && !current.canEditContent)) {
        throw Response.json({ error: "Workspace access changed." }, { status: 403, headers });
      }
    };
    try {
      if (action === "children") {
        const entries = await listVaultFeedChildren({ workspaceId, root: access.root }, subscriptionId, request.signal);
        await beforeCommit();
        return Response.json({ entries }, { headers });
      }
      const status = await changeVaultFeedChild({ workspaceId, root: access.root, subscriptionId, itemId: itemId as string,
        actorUserId: access.actorUserId, actorType: access.actorType, action, beforeCommit, signal: request.signal });
      return Response.json({ status }, { status: status === "missing" ? 404 : status === "conflict" ? 409 : 200, headers });
    } catch (error) {
      if (error instanceof Response) return error;
      return Response.json({ error: "The saved feed articles could not be updated. Retry later." }, { status: 503, headers });
    }
  }
  if (!(
    action === "discover" && typeof body.value.address === "string" ||
    action === "read" && typeof body.value.feedURL === "string" ||
    action === "entry" && typeof body.value.feedURL === "string" && typeof body.value.externalKey === "string"
  )) return Response.json({ error: "Choose a feed address to discover or read." }, { status: 400, headers });
  try {
    const result = body.value.action === "discover"
      ? await discoverVaultFeeds(body.value.address as string)
      : body.value.action === "entry"
        ? await readVaultFeedEntry(body.value.feedURL as string, body.value.externalKey as string)
        : await readVaultFeed(body.value.feedURL as string);
    // A shared grant or session may change while a publisher is being fetched.
    const current = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
    if (current instanceof Response) return current;
    if (!current.fullAccess || current.actorUserId !== access.actorUserId) {
      return Response.json({ error: "Workspace read access changed." }, { status: 403, headers });
    }
    if (request.signal.aborted) return new Response(null, { status: 204, headers });
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof VaultFeedError) return Response.json({ error: error.message }, { status: error.status, headers });
    return Response.json({ error: "The feed could not be read. Retry later." }, { status: 503, headers });
  }
}
