import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ session: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/session", () => ({ getCurrentUser: auth.session }));
vi.mock("@/lib/api-tokens", () => ({ resolveApiToken: auth.token }));
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));

const enabled = process.env.TEXTTEXT_READING_DB_TEST === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("owner-authored notebook instructions in local Postgres", () => {
  let db: NonNullable<typeof import("@/lib/db/client").db>;
  let schema: typeof import("@/lib/db/schema");
  let store: typeof import("./notebook-instructions.server");
  let root: string;
  const ownerId = randomUUID();
  const anotherOwnerId = randomUUID();
  const workspaceId = randomUUID();
  const uid = randomUUID();
  const target = (folderPath: string | null) => ({ ownerId, workspaceId, root, folderPath });

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("Only local Postgres is allowed");
    db = (await import("@/lib/db/client")).db!;
    schema = await import("@/lib/db/schema");
    store = await import("./notebook-instructions.server");
    root = await mkdtemp(path.join(os.tmpdir(), "texttext-notebook-instructions-"));
    await Promise.all(["Build", "Other", "Ordinary.textpack", "Projects/Release/Notes", "Projects/Design"].map(folder => mkdir(path.join(root, workspaceId, folder), { recursive: true })));
    await db.insert(schema.users).values([{ id: ownerId, projectMemoryEnabled: true }, { id: anotherOwnerId }]);
    await db.insert(schema.blogs).values({ id: workspaceId, ownerId, handle: `rules-${uid.slice(0, 16)}`, name: "Rules fixture" });
  });

  afterAll(async () => {
    if (db) {
      await db.delete(schema.actionAudit).where(eq(schema.actionAudit.actorUserId, ownerId));
      await db.delete(schema.blogs).where(eq(schema.blogs.id, workspaceId));
      await db.delete(schema.users).where(inArray(schema.users.id, [ownerId, anotherOwnerId]));
    }
    if (root) await rm(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("guards first saves and revisions, isolates overrides, preserves disable and excludes ordinary content", async () => {
    const read = store.readNotebookInstructions;
    const save = store.saveNotebookInstructions;
    const defaultText = "Include the release receipt.";
    const overrideText = "Link the lane receipt instead.";
    const defaults = await save(target(null), { text: defaultText, expectedRevision: null });
    expect(defaults).toMatchObject({ local: { scope: "workspace", folderPath: null, text: defaultText }, inherited: null });
    expect((await read(target("Build")))?.effective).toEqual(defaults.effective);

    const writes = await Promise.allSettled([
      save(target("Build"), { text: overrideText, expectedRevision: null }),
      save(target("Build"), { text: overrideText, expectedRevision: null }),
    ]);
    expect(writes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(writes.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    const override = await read(target("Build"), { requireMemoryOptIn: true });
    expect(override).toMatchObject({ local: { text: overrideText, folderPath: "Build", scope: "notebook" } });
    expect(override?.effective).toEqual(override?.local);
    expect((await read(target("Other")))?.effective).toEqual(defaults.effective);
    expect((await read(target(null)))?.effective).toEqual(defaults.effective);
    expect(await save(target("Build"), { text: overrideText, expectedRevision: override!.local!.revision })).toEqual(override);

    const disabled = await save(target("Build"), { text: null, expectedRevision: override!.local!.revision });
    expect(disabled).toMatchObject({ local: { text: null }, inherited: defaults.effective, effective: defaults.effective });
    await expect(save(target("Build"), { text: "Stale", expectedRevision: override!.local!.revision })).rejects.toMatchObject({ status: 409 });
    const restored = await save(target("Build"), { text: overrideText, expectedRevision: disabled.local!.revision });
    expect(restored?.effective?.text).toBe(overrideText);

    await expect(read({ ...target("Build"), ownerId: anotherOwnerId })).rejects.toMatchObject({ status: 404 });
    await expect(read(target("Missing"))).rejects.toMatchObject({ status: 404 });
    await expect(read(target("Ordinary.textpack"))).rejects.toMatchObject({ status: 404 });
    await db.update(schema.users).set({ projectMemoryEnabled: false }).where(eq(schema.users.id, ownerId));
    expect(await read(target("Build"), { requireMemoryOptIn: true })).toBeNull();
    expect((await read(target("Build")))?.effective).toEqual(restored.effective);

    const previous = path.join(root, workspaceId, "Build");
    await rename(previous, path.join(root, workspaceId, "Renamed"));
    await mkdir(previous);
    expect((await read(target("Build")))?.effective).toEqual(defaults.effective);
    expect((await read(target("Renamed")))?.effective).toMatchObject({ text: overrideText, folderPath: "Renamed" });

    const audit = await db.select().from(schema.actionAudit).where(eq(schema.actionAudit.actorUserId, ownerId));
    expect(audit).toHaveLength(4);
    expect(audit.every(row => row.actorType === "human" && row.outputSummary?.startsWith("revision "))).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(overrideText);
  });

  it("requires an owner session or first-party app token and applies the account fence", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    vi.stubEnv("AUTH_URL", "https://texttext.app");
    const route = await import("@/app/api/agent/notebook-instructions/route");
    const url = `https://texttext.app/api/agent/notebook-instructions?workspaceId=${workspaceId}&folderPath=Other`;
    const put = (headers: Record<string, string> = {}, body = { text: "Confirm this owner edit.", expectedRevision: null }) =>
      new Request(url, { method: "PUT", headers, body: JSON.stringify(body) });

    auth.session.mockResolvedValue(null);
    expect((await route.GET(new Request(url))).status).toBe(401);
    auth.session.mockResolvedValue({ userId: ownerId });
    expect((await route.PUT(put({ origin: "https://other.example" }))).status).toBe(403);
    expect((await route.PUT(put({ origin: "https://texttext.app", "X-TextText-Account": anotherOwnerId }))).status).toBe(403);

    auth.token.mockResolvedValue({ userId: ownerId, kind: "mcp", scopes: "sync" });
    const token = { authorization: "Bearer fixture-token" };
    expect((await route.GET(new Request(url, { headers: token }))).status).toBe(403);
    expect((await route.PUT(put(token))).status).toBe(403);

    auth.token.mockResolvedValue({ userId: ownerId, kind: "app", scopes: "sync" });
    const written = await route.PUT(put({ ...token, "X-TextText-Account": ownerId }));
    expect(written.status).toBe(200);
    expect(await written.json()).toMatchObject({ effective: { scope: "notebook", text: "Confirm this owner edit." } });
    expect((await route.PUT(put(token))).status).toBe(409);

    const read = await route.GET(new Request(url, { headers: { "X-TextText-Account": ownerId } }));
    expect(read.headers.get("cache-control")).toContain("no-store");
    expect(await read.json()).toMatchObject({ effective: { text: "Confirm this owner edit." } });
    auth.session.mockResolvedValue({ userId: anotherOwnerId });
    expect((await route.GET(new Request(url))).status).toBe(404);
  });

  it("guards notebook preference revisions independently of rules and account consent", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    vi.stubEnv("AUTH_URL", "https://texttext.app");
    const release = target("Projects/Release");
    const names = { release: "Projects/Release", nested: "Projects/Release/Notes", sibling: "Projects/Design" };
    await db.update(schema.users).set({ projectMemoryEnabled: true }).where(eq(schema.users.id, ownerId));
    const route = await import("@/app/api/agent/notebook-instructions/route");
    const resource = `https://texttext.app/api/agent/notebook-instructions?${new URLSearchParams({ workspaceId, folderPath: names.release })}`;
    const put = (body: object, headers: Record<string, string> = {}) => route.PUT(new Request(resource, {
      method: "PUT", headers: { Origin: "https://texttext.app", ...headers }, body: JSON.stringify(body),
    }));
    auth.session.mockResolvedValue({ userId: ownerId });
    const before = await store.readNotebookInstructions(release);
    expect(await (await route.GET(new Request(resource))).json()).toMatchObject({
      memory: { accountEnabled: true, paused: false, revision: null },
    });
    const pause = { memoryPaused: true, expectedRevision: null };
    auth.token.mockResolvedValue({ userId: ownerId, kind: "mcp", scopes: "sync" });
    expect((await put(pause, { Authorization: "Bearer connector" })).status).toBe(403);
    const results = await Promise.all([put(pause), put(pause)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const paused = await results.find(result => result.status === 200)!.json();
    expect(paused).toMatchObject({ accountEnabled: true, paused: true, revision: expect.any(String) });
    expect(await store.readProjectMemoryPreference(target(names.nested))).toEqual(paused);
    expect(await store.readProjectMemoryPreference(target(names.sibling))).toEqual({ accountEnabled: true, paused: false, revision: null });
    expect(await store.readNotebookInstructions(release, { requireMemoryOptIn: true })).toBeNull();
    expect(await store.readNotebookInstructions(release)).toEqual(before);
    await db.update(schema.users).set({ projectMemoryEnabled: false }).where(eq(schema.users.id, ownerId));
    const resumed = await put({ memoryPaused: false, expectedRevision: paused.revision });
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ accountEnabled: false, paused: false });
    expect(await store.readNotebookInstructions(release, { requireMemoryOptIn: true })).toBeNull();
    await db.update(schema.users).set({ projectMemoryEnabled: true }).where(eq(schema.users.id, ownerId));
    expect(await store.readNotebookInstructions(release, { requireMemoryOptIn: true })).toEqual(before);
    expect((await put({ memoryPaused: true, expectedRevision: paused.revision })).status).toBe(409);
  });

});
