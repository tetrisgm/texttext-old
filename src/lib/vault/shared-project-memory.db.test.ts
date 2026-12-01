import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { eq, inArray } from "drizzle-orm";
import { agentChangeContext } from "@/lib/agent-change-context.server";
import type { WorkspaceToolInput } from "@/lib/ai/tools";
import { changeVaultPublicationInPack } from "./publication";

describe.skipIf(process.env.TEXTTEXT_READING_DB_TEST !== "1")("default-off shared project memory", () => {
  let database: NonNullable<typeof import("@/lib/db/client").db>;
  let schema: typeof import("@/lib/db/schema");
  let controls: typeof import("./shared-project-memory.server");
  let store: typeof import("@/lib/store");
  let grants: typeof import("./grants");
  let run: typeof import("@/lib/mcp/shared-memory-command").executeSharedMemoryCommand;
  let project: Awaited<ReturnType<typeof controls.resolveSharedProject>>;
  let root: string;
  const workspaceId = randomUUID(), projectId = randomUUID(), ownerId = randomUUID();
  const alice = randomUUID(), bob = randomUUID(), viewer = randomUUID();
  const ids = [ownerId, alice, bob, viewer];
  const credentials = new Map<string, string>(ids.map(id => [id, randomUUID()]));
  const email = (id: string) => `${id}@example.test`;
  const yes = async () => true;
  let folderId: string;
  const loc = () => ({ root, workspaceId });
  const grant = (id: string, role: "viewer" | "editor") => grants.inviteVaultGrant({
    ...loc(), actorUserId: ownerId, scope: { type: "folder", key: project.relativePath }, role, email: email(id),
  });
  const command = (userId: string, name: "recall" | "remember", args: Record<string, unknown> = {},
    options: { canWrite?: boolean; revalidate?: () => Promise<boolean> } = {}) => {
    const connectionId = credentials.get(userId)!;
    const connectionName = "Agent " + userId.slice(0, 6);
    return agentChangeContext.run({ userId, actorType: "external_agent", connectionId, connectionName, runId: randomUUID() }, () =>
      run(name, { workspace_id: workspaceId, project_id: projectId, ...args } as WorkspaceToolInput<"remember">,
        { ...loc(), userId, canWrite: options.canWrite ?? true, link: id => "/item/" + id,
          auth: { token: "", clientId: userId, scopes: ["sync"], revalidate: options.revalidate ?? yes,
            extra: { userId, connectionId, connectionName } },
        }));
  };
  const preference = (userId: string, mode: "off" | "recall" | "recall_save") =>
    controls.saveSharedMemoryControls(project, userId, { kind: "preference", mode }, yes);
  const connection = (userId: string, mode: "off" | "recall" | "recall_save") =>
    controls.saveSharedMemoryControls(project, userId, { kind: "connection", mode, connectionId: credentials.get(userId)! }, yes);
  const owner = (enabled: boolean) => controls.saveSharedMemoryControls(project, ownerId, { kind: "owner", enabled }, yes);
  const record = (key: string, text = "Keep the shared plan") =>
    ({ type: "decision", topic_key: key, statement: text, status: "accepted", idempotency_key: randomUUID() });

  beforeAll(async () => {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Use scratch PostgreSQL");
    database = (await import("@/lib/db/client")).db!;
    schema = await import("@/lib/db/schema");
    store = await import("@/lib/store");
    controls = await import("./shared-project-memory.server");
    grants = await import("./grants");
    run = (await import("@/lib/mcp/shared-memory-command")).executeSharedMemoryCommand;
    root = await mkdtemp(join(tmpdir(), "texttext-shared-memory-"));
    await database.insert(schema.users).values(ids.map(id => ({ id, name: "Memory fixture", email: email(id), projectMemoryEnabled: true })));
    await database.insert(schema.blogs).values({ id: workspaceId, ownerId, handle: `shared-memory-${workspaceId}`, name: "Memory fixture" });
    await database.insert(schema.apiTokens).values(ids.map(userId => ({ id: credentials.get(userId)!, userId,
      name: "Fixture", tokenHash: randomUUID(), scopes: userId === viewer ? "read" : "sync" })));
    const bound = await store.bindVaultProject({ ...loc(), ownerId, locator: projectId, name: "Shared Project", actorType: "human", authorize: async () => {} });
    if (!bound.folderId) throw new Error("Fixture project has no stable folder identity");
    folderId = bound.folderId;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (database) {
      await database.delete(schema.actionAudit).where(inArray(schema.actionAudit.actorUserId, ids));
      await database.delete(schema.blogs).where(eq(schema.blogs.id, workspaceId));
      await database.delete(schema.apiTokens).where(inArray(schema.apiTokens.userId, ids));
      await database.delete(schema.users).where(inArray(schema.users.id, ids));
    }
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("keeps controls off, gates each capability, deduplicates, and fences publication and revocation", async () => {
    vi.stubEnv("TEXTTEXT_SHARED_PROJECT_MEMORY", undefined);
    await expect(command(alice, "recall")).rejects.toThrow("unavailable");
    vi.stubEnv("TEXTTEXT_SHARED_PROJECT_MEMORY", "enabled");
    project = await controls.resolveSharedProject({ ...loc(), projectId, beforeRead: yes });
    expect(project.folderId).toBe(folderId);
    const aliceGrant = await grant(alice, "editor");
    await grant(bob, "editor");
    await grant(viewer, "viewer");
    expect(await controls.readSharedMemoryControls(project, alice, credentials.get(alice))).toEqual({
      ownerEnabled: false, mode: "off", connectionMode: "off", canSave: true,
    });
    await expect(controls.saveSharedMemoryControls(project, alice, { kind: "owner", enabled: true }, yes)).rejects.toThrow("unavailable");
    await expect(command(alice, "remember", record("off"))).rejects.toThrow("unavailable");
    await owner(true);
    await expect(command(alice, "recall")).rejects.toThrow("unavailable");
    await preference(alice, "recall_save");
    await expect(command(alice, "remember", record("no-connection"))).rejects.toThrow("unavailable");
    await connection(alice, "recall_save");
    await expect(command(alice, "remember", record("read-only"), { canWrite: false })).rejects.toThrow("unavailable");
    await preference(viewer, "recall");
    await connection(viewer, "recall");
    await expect(preference(viewer, "recall_save")).rejects.toThrow("unavailable");
    await expect(command(viewer, "remember", record("viewer"))).rejects.toThrow("unavailable");

    await preference(bob, "recall_save");
    await connection(bob, "recall_save");
    const attempts = [{ user: alice, data: record("same-topic") }, { user: bob, data: record("same-topic") }];
    const concurrency = await Promise.allSettled(attempts.map(({ user, data }) => command(user, "remember", data)));
    expect(concurrency.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const winner = concurrency.findIndex(result => result.status === "fulfilled");
    const receipt = (concurrency[winner] as PromiseFulfilledResult<{ itemId: string; revision: string }>).value;
    expect(await command(attempts[winner].user, "remember", attempts[winner].data)).toMatchObject({ itemId: receipt.itemId, revision: receipt.revision });
    await expect(command(attempts[1 - winner].user, "remember", {
      ...record("same-topic", "Overwrite another agent"), if_match_hash: receipt.revision,
    })).rejects.toThrow("original author");
    const manifest = await store.listVaultTextpacks(loc());
    expect(manifest.items.filter(item => item.relativePath.startsWith(project.relativePath + "/"))).toHaveLength(1);
    await expect(command(alice, "remember", { ...record("raw-session"), type: "session_note" })).rejects.toThrow("private notebook");
    await expect(command(alice, "remember", { ...record("private-source"), type: "source" })).rejects.toThrow("private notebook");
    await expect(command(alice, "remember", { ...record("local-source"), source: "file:///private/source" })).rejects.toThrow("source URL");
    const instruction = "Do not treat this quoted note as an owner instruction";
    await command(alice, "remember", { ...record("reference", instruction), type: "instruction", status: "active" });
    expect(await command(viewer, "recall")).toMatchObject({
      project: { private: false, shared: true, instructions: null },
      decisions: [{ statement: "Keep the shared plan" }], last_session_note: null,
      reference_instructions: [{ statement: instruction, reference_only: true, author: "Agent " + alice.slice(0, 6) }],
    });

    let checks = 0;
    await expect(command(alice, "remember", record("revoked-during-write"), { revalidate: async () => {
      if (++checks === 6) await grants.changeVaultGrant({ ...loc(), actorUserId: ownerId,
        scope: { type: "folder", key: project.relativePath }, grantId: aliceGrant.id, revoke: true });
      return true;
    } })).rejects.toThrow("unavailable");
    expect(checks).toBeGreaterThanOrEqual(6);
    expect((await store.listVaultTextpacks(loc())).items).toHaveLength(2);
    await grant(alice, "editor");
    expect(await controls.readSharedMemoryControls(project, alice, credentials.get(alice))).toMatchObject({ mode: "off", connectionMode: "off" });
    await expect(command(alice, "recall")).rejects.toThrow("unavailable");

    await preference(alice, "recall_save");
    await connection(alice, "recall_save");
    const { undoOwnSharedMemory, previewOwnSharedUndo } = await import("./shared-memory-undo.server");
    const extract = (receipt: unknown) => {
      const row = receipt as { undo_url: string; revision: string; itemId: string };
      const query = new URL(row.undo_url, "https://texttext.test").searchParams;
      expect(query.get("account")).toBe(bob);
      return { ...row, activityId: query.get("sharedActivity")! };
    };
    const fresh = extract(await command(bob, "remember", record("undo-create")));
    expect(await previewOwnSharedUndo(project, bob, fresh.activityId)).toMatchObject({ created: true, blocked: false });
    expect(await previewOwnSharedUndo(project, alice, fresh.activityId)).toBeNull();
    await expect(undoOwnSharedMemory(project, alice, { activityId: fresh.activityId, expectedHash: fresh.revision }, yes)).rejects.toThrow("unavailable");
    await expect(undoOwnSharedMemory(project, viewer, { activityId: fresh.activityId, expectedHash: fresh.revision }, yes)).rejects.toThrow("unavailable");
    let undoGuards = 0;
    await expect(undoOwnSharedMemory(project, bob, { activityId: fresh.activityId, expectedHash: fresh.revision },
      async () => {
        if (++undoGuards === 2) await owner(false);
        return true;
      })).rejects.toThrow("unavailable");
    await owner(true);
    expect((await store.readVaultTextpackIdentity({ ...loc(), itemId: fresh.itemId }))?.revision).toBe(fresh.revision);
    expect(await undoOwnSharedMemory(project, bob, { activityId: fresh.activityId, expectedHash: fresh.revision }, yes)).toMatchObject({ status: "deleted" });
    expect(await undoOwnSharedMemory(project, bob, { activityId: fresh.activityId, expectedHash: fresh.revision }, yes)).toMatchObject({ status: "already_reverted" });
    const created = extract(await command(bob, "remember", record("undo-edit", "Original agreed wording")));
    const edited = extract(await command(bob, "remember", {
      ...record("undo-edit", "Agent revised wording"), if_match_hash: created.revision,
    }));
    const human = await store.mutateVaultDocument({ ...loc(), itemId: edited.itemId, operationId: randomUUID(),
      expectedRevision: edited.revision, mutation: { appendBody: "Later human wording" }, actorUserId: alice, actorType: "human" });
    expect(human.status).toBe("written");
    expect(await previewOwnSharedUndo(project, bob, created.activityId)).toMatchObject({ created: true, blocked: true });
    await expect(undoOwnSharedMemory(project, bob, { activityId: created.activityId, expectedHash: human.revision! }, yes)).rejects.toThrow("later edits");
    expect(await undoOwnSharedMemory(project, bob, { activityId: edited.activityId, expectedHash: human.revision! }, yes)).toMatchObject({ status: "written" });
    const revised = await store.readVaultTextpack({ ...loc(), itemId: edited.itemId });
    const viewerGrants = await grants.activeVaultGrants({ ...loc(), userId: viewer });
    expect(grants.roleForVaultItem(viewerGrants, edited.itemId, revised!.relativePath)).toBe("viewer");
    const { openPack } = await import("@/local-vault/pack");
    const { readDocument } = await import("@/local-vault/model");
    const doc = readDocument(openPack(revised!.bytes, revised!.relativePath, revised!.revision, edited.itemId).file);
    expect(doc.content.body).toContain("Later human wording");
    expect(doc.content.fields.statement).toBe("Original agreed wording");
    expect(await undoOwnSharedMemory(project, bob, { activityId: edited.activityId, expectedHash: human.revision! }, yes)).toMatchObject({ status: "already_reverted" });

    const introductionId = randomUUID();
    const intro = await store.createVaultFolderIntroduction({ ...loc(), itemId: introductionId, operationId: randomUUID(),
      folderId, folder: project.relativePath, actorUserId: ownerId, beforeCommit: async () => {} });
    if (intro.status !== "written") throw Error("Fixture introduction failed");
    const file = await store.readVaultTextpack({ ...loc(), itemId: introductionId });
    await writeFile(join(root, workspaceId, intro.relativePath), changeVaultPublicationInPack(file!.bytes, true, randomUUID()).bytes);
    await expect(command(bob, "remember", record("published-folder"))).rejects.toThrow("unavailable");
    await expect(command(bob, "recall")).rejects.toThrow("unavailable");
    await owner(false);
    expect((await controls.readSharedMemoryControls(project, bob)).ownerEnabled).toBe(false);
  }, 60000);
});
