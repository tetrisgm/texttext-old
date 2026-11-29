import { authorizeVaultItem, authorizeVaultItemAtPath } from "@/app/api/vault/scoped-auth";
import { DecisionSupersessionError, readVaultDecisionHistory, supersedeVaultDecision, VaultBusyError } from "@/lib/store";
import { isVaultMemoryPrivate } from "@/lib/vault/grants";
import { validVaultItemId } from "@/lib/vault/folder-identity";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { isUuid } from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ workspaceId: string; itemId: string }> };
const respond = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const fail = (error: string, status: number) => respond({ error }, status);

function failure(error: unknown) {
  if (error instanceof Response) return error;
  if (error instanceof DecisionSupersessionError) return fail(error.message, 409);
  if (error instanceof VaultBusyError) return fail("Notebook is busy. Retry shortly.", 503);
  if (error instanceof Error && /Operation id was reused|The item changed/.test(error.message)) return fail(error.message, 409);
  return fail("Decision history is temporarily unavailable.", 503);
}

async function access(request: Request, context: Context) {
  const { workspaceId, itemId } = await context.params;
  const initial = await authorizeVaultItem(request, workspaceId, itemId, "read");
  if (initial instanceof Response) return initial;
  if (!initial.canManageShares) return fail("Decision history is available to the private notebook owner.", 403);
  return { ...initial, allowed: async (id: string, path: string) => {
    const current = await authorizeVaultItemAtPath(request, workspaceId, id, path, "read");
    const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    return !(current instanceof Response) && current.canManageShares && current.actorUserId === initial.actorUserId &&
      Boolean(folder) && await isVaultMemoryPrivate(workspaceId, initial.actorUserId, folder, id);
  }};
}

export async function GET(request: Request, context: Context) {
  try {
    const auth = await access(request, context);
    if (auth instanceof Response) return auth;
    const result = await readVaultDecisionHistory({ ...auth, mayWrite: auth.canEditContent });
    if (!result || !await auth.allowed(auth.itemId, auth.relativePath)) return fail("Private decision not found.", 404);
    return respond(result);
  } catch (error) { return failure(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    const parsed = await readBoundedJson<unknown>(request, 1024);
    if ("error" in parsed) return fail("Invalid supersession request.", parsed.error === "too_large" ? 413 : 400);
    if (!parsed.value || typeof parsed.value !== "object") return fail("Invalid supersession request.", 400);
    const { replacementId, hash, operationId } = parsed.value as Record<string, unknown>;
    if (Object.keys(parsed.value).sort().join(",") !== "hash,operationId,replacementId" ||
        typeof replacementId !== "string" || !validVaultItemId(replacementId) ||
        typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash) || typeof operationId !== "string" || !isUuid(operationId)) {
      return fail("Invalid supersession request.", 400);
    }
    const auth = await access(request, context);
    if (auth instanceof Response) return auth;
    if (!auth.canEditContent) return fail("Editing permission is required.", 403);
    return respond(await supersedeVaultDecision({ ...auth, expectedRevision: hash, operationId, signal: request.signal,
      actorType: "human", decisionReplacement: { itemId: replacementId, allowed: auth.allowed } }));
  } catch (error) { return failure(error); }
}
