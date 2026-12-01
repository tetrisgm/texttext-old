import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";

const enabled = process.env.TEXTTEXT_READING_DB_TEST === "1";
describe.skipIf(!enabled)("PostgreSQL ranked file search", () => {
  let client: typeof import("@/lib/db/client");
  let schema: typeof import("@/lib/db/schema");
  let store: typeof import("@/lib/store");
  let ranked: typeof import("./item-index.server").rankIndexedVaultItems;
  let root: string;
  const actorUserId = randomUUID();
  const workspaceId = randomUUID();
  const fixture = {
    "near": "red blue red blue red blue",
    "tie-a": "red a long stretch of other words apart blue",
    "tie-b": "red a long stretch of other words apart blue",
    "substring": "reddish blueprint",
    "denied": "red blue red blue red blue red blue",
    "changed": "first signal",
  };
  const bytes = (id: string, body: string) => {
    const document = emptyDocumentSnapshot();
    document.content.title = id; document.content.body = body;
    return buildTextpack("Note", { document, markdown: `---\ntextTextId: ${id}\ntitle: ${id}\n---\n\n${body}` });
  };
  const location = () => ({ root, workspaceId });
  const relativePath = (id: string) => `Notes/${id}.textpack`;

  beforeAll(async () => {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Only local PostgreSQL is allowed.");
    client = await import("@/lib/db/client");
    schema = await import("@/lib/db/schema");
    store = await import("@/lib/store");
    ({ rankIndexedVaultItems: ranked } = await import("./item-index.server"));
    root = await mkdtemp(path.join(tmpdir(), "texttext-ranked-fixture-"));
    await client.db!.insert(schema.users).values({ id: actorUserId, name: "Search fixture" });
    await client.db!.insert(schema.blogs).values({ id: workspaceId, ownerId: actorUserId, handle: `rank-${workspaceId}`, name: "Search fixture" });
    for (const [itemId, body] of Object.entries(fixture)) {
      await store.writeVaultTextpack({ ...location(), itemId, relativePath: relativePath(itemId), bytes: bytes(itemId, body),
        operationId: randomUUID(), baseRevision: null, actorUserId, actorType: "human" });
    }
  });

  afterAll(async () => {
    if (client?.db) {
      await client.db.delete(schema.actionAudit).where(eq(schema.actionAudit.actorUserId, actorUserId));
      await client.db.delete(schema.blogs).where(eq(schema.blogs.id, workspaceId));
      await client.db.delete(schema.users).where(eq(schema.users.id, actorUserId));
      await client.closeDatabaseConnections();
    }
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("calibrates literal and ranked identical pairs, preserves literal matches, and ranks only supplied candidates", async () => {
    const { items } = await store.listVaultTextpacks(location());
    const candidates = items.filter(item => item.itemId !== "denied");
    const legacy = await store.searchVaultTextpacks(location(), candidates, "red blue");
    const explicit = await store.searchVaultTextpacks(location(), candidates, "red blue", undefined, "literal");
    const scan = await store.searchVaultTextpacks(location(), candidates.map(({ itemId, relativePath }) => ({ itemId, relativePath })), "red blue");
    expect(explicit).toEqual(legacy);
    expect(scan).toEqual(legacy);
    expect(legacy.items.map(hit => hit.title)).toContain("substring");
    let archives = 0;
    const run = () => ranked({
      workspaceId, candidates, query: "red blue",
      read: async itemId => { archives++; return store.readVaultTextpack({ ...location(), itemId }); },
      current: itemId => store.readVaultTextpackIdentity({ ...location(), itemId }),
    });
    const before = client.queriesIssued();
    const first = await run();
    const after = client.queriesIssued();
    expect(after - before).toBe(2);
    expect(await run()).toEqual(first);
    expect(client.queriesIssued() - after).toBe(2);
    expect(archives).toBe(0);
    expect(first.items.map(hit => hit.title)).toEqual(["near", "tie-a", "tie-b"]);
    expect(first).toMatchObject({ truncated: false, skippedCount: 0 });
    expect(first.items.every(hit => hit.snippet.length <= 240 && !hit.snippet.includes("<b>"))).toBe(true);
    expect((await store.searchVaultTextpacks(location(), candidates, "red & blue | !", undefined, "ranked")).items).toEqual(first.items);
    expect((await store.searchVaultTextpacks(location(), candidates, "& | !", undefined, "ranked")).items).toEqual([]);
  });

  it("marks both projection and candidate caps as incomplete", async () => {
    const itemId = "long";
    await store.writeVaultTextpack({ ...location(), itemId, relativePath: relativePath(itemId),
      bytes: bytes(itemId, "needle " + "filler ".repeat(5000)), actorUserId, actorType: "human",
      operationId: randomUUID(), baseRevision: null });
    const { items } = await store.listVaultTextpacks(location());
    const long = items.find(item => item.itemId === itemId)!;
    expect(await store.searchVaultTextpacks(location(), [long], "needle", undefined, "ranked")).toMatchObject({
      items: [{ path: long.relativePath }], truncated: true, skippedCount: 0,
    });
    let archives = 0;
    const before = client.queriesIssued();
    const capped = await ranked({
      workspaceId, query: "needle",
      candidates: [...Array.from({ length: 500 }, (_, i) => ({
        itemId: `missing-${i}`, relativePath: relativePath(`missing-${i}`), revision: "a".repeat(64),
      })), long],
      read: async () => { archives++; return null; }, current: async () => null,
    });
    expect(capped).toEqual({ items: [], truncated: true, skippedCount: 500 });
    expect(archives).toBe(500);
    expect(client.queriesIssued() - before).toBe(18);
  });

  it("rejects a stale visible hit, refreshes the changed pack and fills a cold row", async () => {
    const original = (await store.listVaultTextpacks(location())).items.find(item => item.itemId === "changed")!;
    await writeFile(path.join(root, workspaceId, original.relativePath), bytes("changed", "second signal"));
    expect(await store.searchVaultTextpacks(location(), [original], "first", undefined, "ranked"))
      .toEqual({ items: [], truncated: true, skippedCount: 1 });
    const current = (await store.listVaultTextpacks(location())).items.find(item => item.itemId === "changed")!;
    expect((await store.searchVaultTextpacks(location(), [current], "second", undefined, "ranked")).items[0].path).toBe(current.relativePath);
    await client.db!.delete(schema.vaultItemIndex).where(and(eq(schema.vaultItemIndex.workspaceId, workspaceId), eq(schema.vaultItemIndex.itemId, current.itemId)));
    expect(await store.searchVaultTextpacks(location(), [current], "second", undefined, "ranked")).toMatchObject({
      items: [{ path: current.relativePath }], truncated: false, skippedCount: 0,
    });
  });
});
