import { authorizeVaultWorkspaceOrScoped } from "@/app/api/vault/scoped-auth";
import { getVaultAccountProfile } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const access = await authorizeVaultWorkspaceOrScoped(request, workspaceId);
  if (access instanceof Response) return access;
  const headers = { "Cache-Control": "private, no-store" };
  if (!access.isOwner && !access.canUseHumanPresence) return Response.json({ error: "Workspace not found" }, { status: 404, headers });
  const profile = await getVaultAccountProfile(access.actorUserId);
  if (!profile) return Response.json({ error: "Account not found" }, { status: 404, headers });
  return Response.json({ accountId: access.actorUserId, email: profile.email, name: profile.name, identities: profile.identities, workspaceId, workspaceName: access.name }, { headers });
}
