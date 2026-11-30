import { z } from "zod";
import { authorizeVaultWorkspaceOrScoped, canSeeVaultItem } from "@/app/api/vault/scoped-auth";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { readVaultTextpack, readVaultTextpackPath } from "@/lib/store";
import { validVaultItemId, validVaultTextpackPath } from "@/lib/vault/folder-identity";
import { previewTextpack } from "@/lib/vault/pack-preview.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const schema = z.object({ items: z.array(z.object({
  id: z.string().refine(validVaultItemId),
  path: z.string().refine(validVaultTextpackPath),
}).strict()).max(24) }).strict();

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const authorize = () => authorizeVaultWorkspaceOrScoped(request, workspaceId);
  const access = await authorize();
  if (access instanceof Response) return access;
  const decoded = await readBoundedJson(request, 32_000);
  if ("error" in decoded) return Response.json({ error: "Invalid sidebar title request." }, { status: decoded.error === "too_large" ? 413 : 400, headers });
  const entries = schema.safeParse(decoded.value);
  if (!entries.success || new Set(entries.data.items.map(item => item.id)).size !== entries.data.items.length) {
    return Response.json({ error: "Invalid sidebar title request." }, { status: 400, headers });
  }
  const location = { root: access.root, workspaceId };
  const titles: { id: string; path: string; title: string }[] = [];
  for (const item of entries.data.items) {
    if (request.signal.aborted) return new Response(null, { status: 204, headers });
    if (!access.fullAccess && !canSeeVaultItem(access.grants, item.id, item.path)) continue;
    try {
      const pack = await readVaultTextpack({ ...location, itemId: item.id });
      if (!pack || pack.relativePath !== item.path) continue;
      const preview = await previewTextpack(pack.bytes, true);
      titles.push({ ...item, title: preview.title.slice(0, 240) });
    } catch { /* An unreadable pack falls back to its filename. */ }
  }
  const current = await authorize();
  if (current instanceof Response) return current;
  if (current.actorUserId !== access.actorUserId) return Response.json({ error: "Session changed." }, { status: 403, headers });
  const available = [];
  for (const item of titles) {
    if (!current.fullAccess) {
      if (!canSeeVaultItem(current.grants, item.id, item.path)) continue;
      try {
        const latest = await readVaultTextpackPath({ ...location, itemId: item.id });
        if (latest !== item.path) continue;
      } catch { continue; }
    }
    available.push({ path: item.path, title: item.title });
  }
  return Response.json({ titles: available }, { headers });
}
