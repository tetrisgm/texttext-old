import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { MAX_OPML_JSON_BYTES } from "@/lib/reading/opml";
import { exportVaultFeedOpml, importVaultFeedOpml, VaultOpmlInputError } from "@/lib/vault/feed-opml.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
type Context = { params: Promise<{ workspaceId: string }> };
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

async function owner(request: Request, workspaceId: string) {
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  return access.canManageShares && access.fullAccess && access.canEditContent
    ? access : fail(403, "Only the workspace owner can import or export subscriptions.");
}

async function scope(request: Request, context: Context) {
  const { workspaceId } = await context.params;
  const access = await owner(request, workspaceId);
  if (access instanceof Response) return access;
  return { root: access.root, workspaceId, actorUserId: access.actorUserId, name: access.name, authorize: async () => {
    request.signal.throwIfAborted();
    const latest = await owner(request, workspaceId);
    if (latest instanceof Response) throw latest;
    if (latest.actorUserId !== access.actorUserId || latest.root !== access.root) throw fail(403, "Workspace access changed.");
  } };
}

export async function GET(request: Request, context: Context) {
  const access = await scope(request, context);
  if (access instanceof Response) return access;
  try {
    const opml = await exportVaultFeedOpml(access, `${access.name} subscriptions`);
    await access.authorize();
    return Response.json({ opml }, { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof VaultOpmlInputError) return fail(413, error.message);
    return fail(503, "Subscriptions could not be exported. Try again when connected.");
  }
}

export async function POST(request: Request, context: Context) {
  const access = await scope(request, context);
  if (access instanceof Response) return access;
  const body = await readBoundedJson<Record<string, unknown>>(request, MAX_OPML_JSON_BYTES);
  if ("error" in body) return fail(body.error === "too_large" ? 413 : 400, "Choose an OPML file up to 2 MB.");
  if (!body.value || Object.keys(body.value).length !== 2 ||
      typeof body.value.opml !== "string" || typeof body.value.folder !== "string") {
    return fail(400, "Choose an OPML file and a destination folder.");
  }
  try {
    return Response.json(await importVaultFeedOpml(access, { opml: body.value.opml, folder: body.value.folder }, request.signal), { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof VaultOpmlInputError) return fail(400, error.message);
    return fail(503, "Subscriptions could not be imported. Try again when connected.");
  }
}
