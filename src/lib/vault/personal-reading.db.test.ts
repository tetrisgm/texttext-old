import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inArray } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { createFeedSubscriptionPack } from "./rss";
import { openPack } from "@/local-vault/pack";

const authorization = vi.hoisted(() => new Map<string, object>());
vi.mock("@/app/api/vault/scoped-auth", async () => {
  const { roleForVaultItem } = await import("./grants");
  return {
    canSeeVaultItem: (...input: Parameters<typeof roleForVaultItem>) => roleForVaultItem(...input) !== null,
    authorizeVaultWorkspaceOrScoped: async (request: Request) =>
      authorization.get(request.headers.get("x-test-viewer") ?? "") ?? new Response(null, { status: 401 }),
  };
});

const enabled = process.env.TEXTTEXT_READING_DB_TEST === "1" && !!process.env.DATABASE_URL;
it.skipIf(!enabled)("stores independent viewer and workspace state without changing the shared file revision", async () => {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Local PostgreSQL only");
  const { db } = await import("@/lib/db/client");
  if (!db) throw new Error("Local PostgreSQL is unavailable");
  const { users, blogs, actionAudit } = await import("@/lib/db/schema");
  const { ensureVaultFolders } = await import("./server-store");
  const { getVaultPersonalRead, moveVaultTextpack, readVaultTextpack, writeVaultTextpack } = await import("@/lib/store");
  const { POST } = await import("@/app/api/vault/[workspaceId]/personal-reading/route");
  const root = await mkdtemp(join(tmpdir(), "texttext-personal-reading-"));
  const owner = randomUUID(), second = randomUUID(), otherOwner = randomUUID();
  const workspaceId = randomUUID(), otherWorkspaceId = randomUUID();
  const workspace = { root, workspaceId };
  const originalPath = "Reading/Feed source.textpack", movedPath = "Archive/Feed source.textpack";
  const { bytes } = createFeedSubscriptionPack({ feedURL: "https://example.com/feed", title: "Fixture", description: null, siteUrl: null, format: "rss" });
  const { itemId } = openPack(bytes, originalPath, "new");
  const auth = { ...workspace, actorUserId: owner, actorType: "human" as const };
  const available = (fullAccess: boolean, actorUserId: string, grants: object[] = []) =>
    ({ root, fullAccess, actorUserId, grants, canUseHumanPresence: true });
  const call = async (viewer: string, body: unknown, workspace: string = workspaceId) => POST(
    new Request("https://texttext.test/personal-reading", { method: "POST", headers: { "Content-Type": "application/json", "x-test-viewer": viewer },
      body: JSON.stringify(body) }), { params: Promise.resolve({ workspaceId: workspace }) });
  const get = async (viewer: string, workspace?: string) => {
    const response = await call(viewer, { action: "list", itemIds: [itemId] }, workspace);
    expect(response.status).toBe(200);
    return (await response.json()).readIds;
  };
  try {
    await db.insert(users).values([owner, second, otherOwner].map(id => ({ id, appleSub: `reading-${id}` })));
    await db.insert(blogs).values([{ id: workspaceId, ownerId: owner }, { id: otherWorkspaceId, ownerId: otherOwner }]
      .map(row => ({ ...row, handle: `reading-${row.id}`, name: "Synthetic private reading" })));
    await ensureVaultFolders(workspace, ["Reading", "Archive"]);
    const created = await writeVaultTextpack({ ...auth, operationId: randomUUID(), baseRevision: null, relativePath: originalPath, itemId, bytes });
    authorization.set("owner", available(true, owner));
    authorization.set("second", available(false, second, [{ id: randomUUID(), scope: { type: "item", key: itemId }, role: "viewer", folderSignature: null }]));
    authorization.set("no-grant", available(false, second));
    authorization.set("agent", { ...available(true, owner), canUseHumanPresence: false });
    const mark = { action: "set", itemId, isRead: true };
    expect((await call("no-grant", mark)).status).toBe(404);
    expect((await call("agent", mark)).status).toBe(403);
    expect((await call("owner", { ...mark, userId: second })).status).toBe(400);
    expect(await get("owner")).toEqual([]);
    expect(await get("second")).toEqual([]);
    expect((await call("second", mark)).status).toBe(200);
    expect(await get("second")).toEqual([itemId]);
    expect(await get("owner")).toEqual([]);
    expect(await get("no-grant")).toEqual([]);
    expect(await getVaultPersonalRead(otherWorkspaceId, second, [itemId])).toEqual([]);
    const saved = await readVaultTextpack({ ...workspace, itemId });
    expect(saved?.revision).toBe(created.revision);
    expect(Buffer.from(saved!.bytes)).toEqual(Buffer.from(bytes));

    const move = await moveVaultTextpack({ ...auth, itemId, operationId: randomUUID(), baseRevision: created.revision!,
      basePath: originalPath, relativePath: movedPath });
    expect(move.status).toBe("moved");
    expect(await get("second")).toEqual([itemId]);
    expect((await call("owner", mark)).status).toBe(200);
    expect((await call("second", { ...mark, isRead: false })).status).toBe(200);
    expect(await get("second")).toEqual([]);
    expect(await get("owner")).toEqual([itemId]);
    const final = await readVaultTextpack({ ...workspace, itemId });
    expect(final?.revision).toBe(move.revision);
    expect(Buffer.from(final!.bytes)).toEqual(Buffer.from(bytes));
    const audit = (await db.select().from(actionAudit).where(inArray(actionAudit.actorUserId, [owner, second])))
      .filter(event => event.actionName === "account.reading.updated");
    expect(audit).toHaveLength(3);
    expect(audit.every(event => event.targetType === "account" && event.targetId === event.actorUserId)).toBe(true);
  } finally {
    authorization.clear();
    await db.delete(actionAudit).where(inArray(actionAudit.actorUserId, [owner, second, otherOwner]));
    await db.delete(blogs).where(inArray(blogs.id, [workspaceId, otherWorkspaceId]));
    await db.delete(users).where(inArray(users.id, [owner, second, otherOwner]));
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
