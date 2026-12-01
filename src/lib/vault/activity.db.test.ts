import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { agentChangeContext } from "@/lib/agent-change-context.server";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";

describe.skipIf(process.env.TEXTTEXT_READING_DB_TEST !== "1")("canonical agent Activity", () => {
  let database: NonNullable<typeof import("@/lib/db/client").db>;
  let schema: typeof import("@/lib/db/schema");
  let store: typeof import("@/lib/store");
  let api: typeof import("./activity.server");
  const workspaceId = randomUUID(), actorUserId = randomUUID();
  let root: string;
  const context = () => ({ root, workspaceId, actorUserId, authorize: async () => true });
  const actor = { userId: actorUserId, connectionId: "test:agent", connectionName: "Fixture agent", runId: randomUUID(), actorType: "external_agent" as const };

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("Use scratch PostgreSQL");
    const { db } = await import("@/lib/db/client");
    database = db!;
    schema = await import("@/lib/db/schema");
    store = await import("@/lib/store");
    api = await import("./activity.server");
    root = await mkdtemp(join(tmpdir(), "texttext-activity-db-"));
    await database.insert(schema.users).values({ id: actorUserId, name: "Activity fixture" });
    await database.insert(schema.blogs).values({ id: workspaceId, handle: `activity-${workspaceId}`, name: "Activity fixture", ownerId: actorUserId });
  });
  afterAll(async () => {
    if (database) {
      await database.delete(schema.actionAudit).where(eq(schema.actionAudit.actorUserId, actorUserId));
      await database.delete(schema.blogs).where(eq(schema.blogs.id, workspaceId));
      await database.delete(schema.users).where(eq(schema.users.id, actorUserId));
    }
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function create(folder: string, body: string, decision = false) {
    const itemId = randomUUID(), path = `${folder}/Item.textpack`;
    const template = requireBuiltinTemplate(decision ? "texttext.decision" : "texttext.note");
    const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
    document.content.title = "Activity item";
    document.content.body = body;
    if (decision) document.content.fields = { status: "adopted", texttextRecordType: "decision", projectId: "example" };
    const request = { ...context(), itemId, operationId: randomUUID(), relativePath: path, baseRevision: null,
      bytes: buildTextpack("Activity item", { document, template,
        markdown: `---\ntextTextId: ${itemId}\ntitle: Activity item\n---\n\n${body}` }) };
    const saved = decision
      ? await agentChangeContext.run(actor, () => store.writeVaultTextpack({ ...request, actorType: "external_agent" }))
      : await store.writeVaultTextpack({ ...request, actorType: "human" });
    if (saved.status !== "written") throw Error("Fixture failed to write");
    return { itemId, path, revision: saved.revision };
  }
  async function edit(itemId: string, expectedRevision: string, body: string, by: "human" | "external_agent") {
    const run = () => store.mutateVaultDocument({ ...context(), itemId, operationId: randomUUID(), expectedRevision,
      mutation: { body }, actorType: by });
    const saved = by === "human" ? await run() : await agentChangeContext.run(actor, run);
    if (saved.status !== "written") throw Error("Fixture edit failed");
    return saved.revision;
  }
  async function read(itemId: string) {
    const current = await store.readVaultTextpack({ ...context(), itemId });
    const doc = readDocument(openPack(current!.bytes, current!.relativePath, current!.revision, itemId).file);
    return { doc, revision: current!.revision };
  }

  it("keeps later human text in ten runs and refuses overlapping edits", async () => {
    for (let index = 0; index < 10; index++) {
      const folder = `Project ${index}`;
      const item = await create(folder, "First. Keep old phrase here. Last.");
      const agent = await edit(item.itemId, item.revision, "First. Keep agent phrase here. Last.", "external_agent");
      const later = index % 2 ? "Human prefix. First. Keep agent phrase here. Last." : "First. Keep agent phrase here. Last. Human tail.";
      const human = await edit(item.itemId, agent, later, "human");
      const page = await api.listVaultActivity(context(), { folder });
      expect(page.entries).toMatchObject([{ name: "Fixture agent", itemId: item.itemId, currentHash: human,
        changes: [{ field: "body", before: "old", after: "agent" }], canUndo: true }]);
      const event = page.entries[0];
      const request = { id: event.id, action: "undo" as const, expectedHash: human };
      await api.changeVaultActivity(context(), request);
      expect((await read(item.itemId)).doc.content.body).toBe(later.replace("agent", "old"));
      expect(await api.changeVaultActivity(context(), request)).toEqual({ status: "already_reverted" });
    }
    const item = await create("Overlap", "First. Keep old phrase here. Last.");
    const changed = await edit(item.itemId, item.revision, "First. Keep agent phrase here. Last.", "external_agent");
    const latest = await edit(item.itemId, changed, "First. Keep human phrase here. Last.", "human");
    const event = (await api.listVaultActivity(context(), { folder: "Overlap" })).entries[0];
    await expect(api.changeVaultActivity(context(), { id: event.id, action: "undo", expectedHash: latest })).rejects.toThrow("changed");
    expect((await read(item.itemId)).doc.content.body).toContain("human phrase");
    expect((await api.listVaultActivity({ ...context(), authorize: async () => false }, { folder: "Overlap" })).entries).toEqual([]);
  }, 30000);

  it("records a guarded correction without removing the authored decision", async () => {
    const item = await create("Corrections", "A tentative direction", true);
    const { entries } = await api.listVaultActivity(context(), { folder: "Corrections" });
    expect(entries).toMatchObject([{ action: "created", name: "Fixture agent", canCorrect: true }]);
    await api.changeVaultActivity(context(), { id: entries[0].id, action: "correct", expectedHash: item.revision });
    const result = await read(item.itemId);
    expect(result.doc.content).toMatchObject({ body: "A tentative direction", fields: { texttextDecisionCorrection: true } });
    expect((await api.listVaultActivity(context(), { folder: "Corrections" })).entries).toMatchObject([{ canCorrect: false }]);
    const { recallProjectRecords } = await import("./project-memory-record-recall");
    const manifest = await store.listVaultTextpacks({ ...context(), includeModifiedDates: true });
    const projection = await store.readVaultItemIndex(context(), manifest.items.filter(row => row.itemId === item.itemId));
    expect(await recallProjectRecords(context(), { ...projection, projectId: "example", modifiedDates: manifest.modifiedDates ?? {},
      authorize: context().authorize, link: id => "/item/" + id })).toMatchObject({
      decisions: [], corrections: [{ statement: "A tentative direction", url: "/item/" + item.itemId }],
    });
  });
});
