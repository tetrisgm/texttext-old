import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";

const fixture = process.env.TEXTTEXT_ACCOUNT_DELETION_FIXTURE;
const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getCurrentUser: session }));
vi.mock("@/auth", () => ({ isAuthConfigured: true }));

afterAll(async () => {
  if (fixture) {
    const { closeDatabaseConnections } = await import("@/lib/db/client");
    await closeDatabaseConnections();
  }
});

it.skipIf(!fixture)("closes all owned vaults and resumes scoped file cleanup after a staged failure", async () => {
  const root = process.env.TEXTTEXT_VAULT_ROOT!;
  const url = new URL(process.env.DATABASE_URL!);
  const stat = await fs.lstat(fixture!);
  if (!/^\/Users\/Shared\/texttext-account-deletion\.[a-zA-Z0-9]+$/.test(fixture!) ||
      !stat.isDirectory() || stat.isSymbolicLink() || url.hostname !== "localhost" ||
      url.pathname !== "/texttext_account_deletion" || url.searchParams.get("host") !== fixture ||
      root !== path.join(fixture!, "vault") || await fs.realpath(root) !== root ||
      process.env.TEXTTEXT_MEDIA_ROOT || process.env.MEDIA_ORIGIN) throw new Error("Dedicated deletion fixture required");
  const { db } = await import("@/lib/db/client");
  if (!db) throw new Error("Dedicated database required");
  const directory = await db.execute<{ data_directory: string }>(sql`show data_directory`);
  expect(directory.rows[0]?.data_directory).toBe(path.join(fixture!, "db"));
  const schema = await import("@/lib/db/schema");
  const store = await import("@/lib/store");
  const engine = await import("@/lib/vault/server-store");
  const deletion = await import("@/lib/account-deletion");
  const tokens = await import("@/lib/api-tokens");
  const { put } = await import("@/lib/media-storage");
  const { withWorkspaceMediaWrite } = await import("@/lib/workspace-media-write");
  const { databaseAuthorizationCodeStore, databaseOAuthTokenStore } = await import("@/lib/oauth");
  const { authorizeVaultWorkspaceOrScoped } = await import("@/app/api/vault/scoped-auth");

  const owner = randomUUID(), otherOwner = randomUUID();
  const [first, second, unrelated] = [randomUUID(), randomUUID(), randomUUID()].sort();
  const subject = "apple-deletion-fixture", linked = "google:deletion-fixture", email = "deletion@example.test";
  await db.insert(schema.users).values([
    { id: owner, appleSub: subject, username: "deleted-owner", email },
    { id: otherOwner, appleSub: "fixture-unrelated" },
  ]);
  await db.insert(schema.userIdentities).values([
    { userId: owner, subject, provider: "apple" }, { userId: owner, subject: linked, provider: "google" },
  ]);
  await db.insert(schema.blogs).values([
    { id: first, ownerId: owner, handle: "deletion-first", name: "First", createdAt: new Date(0) },
    { id: second, ownerId: owner, handle: "deletion-second", name: "Second" },
    { id: unrelated, ownerId: otherOwner, handle: "unrelated-vault", name: "Unrelated" },
  ]);

  async function seed(workspaceId: string, itemId: string, relativePath: string, actorUserId: string = owner, beforeCommit?: () => Promise<void>) {
    const document = emptyDocumentSnapshot();
    document.content.title = "Fixture note";
    document.content.body = "Fixture body with an ![asset](assets/photo.png)";
    const bytes = buildTextpack("Fixture", { document, markdown: `---\ntextTextId: ${itemId}\n---\n\n${document.content.body}`,
      files: { "assets/photo.png": new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) } });
    const result = await store.writeVaultTextpack({ root, workspaceId, itemId, relativePath, operationId: randomUUID(),
      baseRevision: null, bytes, actorType: "human", actorUserId, beforeCommit });
    if (result.status !== "written") throw new Error("Failed to create fixture file");
    return result;
  }
  const published = await seed(first, randomUUID(), "Published.textpack");
  await store.mutateVaultPublication({ root, workspaceId: first, itemId: published.itemId,
    operationId: randomUUID(), published: true, baseRevision: published.revision, actorUserId: owner, actorType: "human" });
  const trash = await seed(first, randomUUID(), "Trash me.textpack");
  await store.deleteVaultTextpack({ root, workspaceId: first, itemId: trash.itemId, basePath: trash.relativePath,
    baseRevision: trash.revision, operationId: randomUUID(), actorUserId: owner, actorType: "human" });
  await engine.ensureVaultFolders({ root, workspaceId: first }, ["Folder trash"]);
  await seed(first, randomUUID(), "Folder trash/Inside.textpack");
  const manifest = await store.listVaultTextpacks({ root, workspaceId: first });
  const folderId = manifest.folderIdentities.find(folder => folder.relativePath === "Folder trash")!.itemId;
  await store.trashVaultFolder({ root, workspaceId: first, relativePath: "Folder trash", folderId,
    baseManifestRevision: manifest.revision, operationId: randomUUID(), actorUserId: owner, actorType: "human" });
  const secondItem = await seed(second, randomUUID(), "Second.textpack");
  const untouched = await seed(unrelated, randomUUID(), "Untouched.textpack", otherOwner);
  const untouchedPath = path.join(root, unrelated, untouched.relativePath);
  const untouchedBytes = await fs.readFile(untouchedPath);
  const backupPath = path.join(fixture!, "independent-backup.textpack");
  await fs.writeFile(backupPath, untouchedBytes);
  await fs.symlink(backupPath, path.join(root, first, "external-link"));

  const [legacyFolder] = await db.insert(schema.folders).values({ blogId: first, name: "Blog", path: "blog" }).returning();
  const legacy = { blogId: first, folderId: legacyFolder.id, document: emptyDocumentSnapshot(), title: "Legacy" };
  const [, legacyPost] = await db.insert(schema.posts).values([
    { ...legacy, id: trash.itemId, slug: "also-retained-in-vault" },
    { ...legacy, slug: "legacy-only" },
  ]).returning();
  await db.insert(schema.vaultGrants).values([
    { workspaceId: first, scopeType: "item", scopeKey: published.itemId, invitedEmail: "other@example.test", userId: otherOwner, role: "viewer" },
    { workspaceId: unrelated, scopeType: "item", scopeKey: untouched.itemId, invitedEmail: email, userId: owner, role: "editor" },
  ]);

  const token = await tokens.createApiToken(owner, "Fixture token");
  const resource = "https://test.invalid/api/mcp";
  const now = new Date(), expires = new Date(Date.now() + 60_000);
  const code = { codeHash: randomUUID(), userId: owner, clientId: "fixture", redirectUri: "http://localhost/callback",
    codeChallenge: "challenge", scope: "sync" as const, resource, expiresAt: expires };
  const oauth = { familyId: randomUUID(), refreshTokenId: randomUUID(), refreshTokenHash: randomUUID(), userId: owner,
    clientId: "fixture", clientName: "Fixture", scope: "sync" as const, resource, now,
    accessTokenExpiresAt: expires, absoluteExpiresAt: expires, inactivityExpiresAt: expires };
  await databaseAuthorizationCodeStore.insert(code);
  const issued = await databaseOAuthTokenStore.issue(oauth);
  expect(await tokens.resolveApiToken(`Bearer ${issued.accessToken}`, resource)).toMatchObject({ userId: owner });
  expect(await store.readPublicVaultItem({ workspaceId: first, itemId: published.itemId })).not.toBeNull();
  expect(await store.readPublicVaultAsset({ workspaceId: first, itemId: published.itemId, assetPath: "assets/photo.png" })).not.toBeNull();

  const linkedAccount = await store.getUserIdBySub(linked);
  expect(linkedAccount).toBe(owner);
  session.mockResolvedValue({ sub: linked, userId: owner, email });
  const request = new Request("https://test.invalid/api/vault");
  expect(await authorizeVaultWorkspaceOrScoped(request, second)).toMatchObject({ actorUserId: owner });
  expect(await authorizeVaultWorkspaceOrScoped(request, unrelated)).toMatchObject({ actorUserId: owner });
  const summary = await deletion.getAccountDeletionSummary(linkedAccount!);
  expect(summary).toMatchObject({ sub: subject, workspaceName: "First", workspaceCount: 2,
    documents: 5, publishedDocuments: 1, collaborators: 1, apiTokens: 2 });
  const [ownedIndex] = await db.select().from(schema.vaultItemIndex).where(eq(schema.vaultItemIndex.workspaceId, first));
  expect(ownedIndex).toBeDefined();

  const mediaRoot = path.join(fixture!, "media");
  vi.stubEnv("TEXTTEXT_MEDIA_ROOT", mediaRoot);
  vi.stubEnv("MEDIA_ORIGIN", "https://test.invalid");
  const { POST: editorUpload } = await import("@/app/editor/upload/route");
  const { POST: syncUpload } = await import("@/app/api/sync/v1/files/[postId]/assets/route");

  function manualGate() {
    let open!: () => void;
    const wait = new Promise<void>(resolve => { open = resolve; });
    return { open, wait };
  }
  function stalledUpload(url: string, authorization?: string) {
    const form = new FormData();
    form.append("file", new File(["late upload"], "late.png", { type: "image/png" }));
    const request = new Request(url, { method: "POST", body: form, headers: authorization ? { authorization } : {} });
    const entered = manualGate(), release = manualGate();
    request.formData = async () => {
      entered.open();
      await release.wait;
      return form;
    };
    return { request, entered, release };
  }
  const editor = stalledUpload("https://test.invalid/editor/upload?handle=deletion-first");
  const sync = stalledUpload(`https://test.invalid/api/sync/v1/files/${legacyPost.id}/assets`, `Bearer ${token.raw}`);
  // The compatibility sync upload is available only in SQL mode. Pause it
  // after authorization, then restore the fixture's canonical file setting.
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", undefined);
  const pendingSync = syncUpload(sync.request, { params: Promise.resolve({ postId: legacyPost.id }) });
  onTestFinished(async () => { sync.release.open(); await Promise.allSettled([pendingSync]); });
  await Promise.race([sync.entered.wait, pendingSync.then(reply => { throw new Error(`Sync upload stopped at ${reply.status}`); })]);
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
  const pendingEditor = editorUpload(editor.request);
  onTestFinished(async () => { editor.release.open(); await Promise.allSettled([pendingEditor]); });
  await Promise.race([editor.entered.wait, pendingEditor.then(reply => { throw new Error(`Editor upload stopped at ${reply.status}`); })]);
  const mediaEntered = manualGate(), mediaRelease = manualGate();
  const activeMedia = withWorkspaceMediaWrite(first, "deletion-first", async () => {
    mediaEntered.open();
    await mediaRelease.wait;
    return put("documents/deletion-first/item/before-close.png", new Uint8Array([1]), { contentType: "image/png" });
  });
  await Promise.race([mediaEntered.wait, activeMedia]);

  const parked = path.join(fixture!, "displaced-second");
  const secondDirectory = path.join(root, second);
  await fs.rename(secondDirectory, parked);
  await fs.symlink(path.join(root, unrelated), secondDirectory, "dir");

  let onWriterEntered!: () => void;
  let releaseWriter!: () => void;
  const writerEntered = new Promise<void>(resolve => { onWriterEntered = resolve; });
  const writerCanFinish = new Promise<void>(resolve => { releaseWriter = resolve; });
  const pendingWriter = seed(first, randomUUID(), "In flight.textpack", owner, async () => {
    onWriterEntered();
    await writerCanFinish;
  });
  let interruptedPurge: Promise<boolean> | undefined;
  let closing: ReturnType<typeof deletion.closeAccount> | undefined;
  try {
    await Promise.race([writerEntered, pendingWriter]);
    closing = deletion.closeAccount(summary!);
    async function closeIsWaitingForMedia() {
      const probe = await db!.execute<{ waiting: boolean }>(sql`
        select exists (select 1 from pg_stat_activity
          where wait_event_type = 'Lock' and query like '%"blogs"%' and query ilike '%for no key update%') as waiting`);
      return probe.rows[0]?.waiting;
    }
    for (let attempt = 0; attempt < 100 && !await closeIsWaitingForMedia(); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(await closeIsWaitingForMedia()).toBe(true);
    mediaRelease.open();
    expect((await activeMedia).pathname).toMatch(/^documents\/deletion-first\//);
    await closing;
    const locks = path.join(root, first, ".texttext", "locks");
    vi.spyOn(console, "error").mockImplementation(() => {});
    interruptedPurge = deletion.resumeAccountDeletion(linked);
    for (let attempt = 0; attempt < 100 && (await fs.readdir(locks)).length < 2; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect((await fs.readdir(locks)).length).toBe(2);
    expect(await store.getUserIdBySub(linked)).toBeNull();
    expect((await authorizeVaultWorkspaceOrScoped(request, first) as Response).status).toBe(404);
    expect(await store.readPublicVaultItem({ workspaceId: first, itemId: published.itemId })).toBeNull();
  } finally {
    releaseWriter();
    mediaRelease.open();
    try {
      await pendingWriter;
      await activeMedia;
      await closing;
      if (interruptedPurge) expect(await interruptedPurge).toBe(false);
    } finally { vi.restoreAllMocks(); }
  }

  expect(await store.getUserIdBySub(linked)).toBeNull();
  expect(await store.getUserIdBySub(subject)).toBeNull();
  expect((await authorizeVaultWorkspaceOrScoped(request, second) as Response).status).toBe(404);
  expect((await authorizeVaultWorkspaceOrScoped(request, unrelated) as Response).status).toBe(404);
  expect(await store.readPublicVaultItem({ workspaceId: first, itemId: published.itemId })).toBeNull();
  expect(await store.readPublicVaultAsset({ workspaceId: first, itemId: published.itemId, assetPath: "assets/photo.png" })).toBeNull();
  expect(await tokens.resolveApiToken(`Bearer ${token.raw}`)).toBeNull();
  expect(await tokens.resolveApiToken(`Bearer ${issued.accessToken}`, resource)).toBeNull();
  expect((await db.select().from(schema.apiTokens).where(eq(schema.apiTokens.userId, owner))).every(row => row.revokedAt)).toBe(true);
  expect((await db.select().from(schema.oauthAuthorizationCodes).where(eq(schema.oauthAuthorizationCodes.userId, owner)))[0]?.consumedAt).toBeInstanceOf(Date);
  expect((await db.select().from(schema.oauthRefreshTokenFamilies).where(eq(schema.oauthRefreshTokenFamilies.userId, owner)))[0]?.revokedAt).toBeInstanceOf(Date);
  await expect(createClosedWorkspace()).rejects.toThrow();
  await expect(tokens.createApiToken(owner, "Race")).rejects.toThrow("unavailable");
  await expect(databaseAuthorizationCodeStore.insert({ ...code, codeHash: randomUUID() })).rejects.toThrow("unavailable");
  await expect(databaseOAuthTokenStore.issue({ ...oauth, familyId: randomUUID() })).rejects.toThrow("unavailable");
  await expect(store.ensureOwnerBlog({ sub: linked, email })).rejects.toBeInstanceOf(store.AccountDeletedError);
  expect(await store.findAccountTombstone(subject)).toMatchObject({ userId: owner, blogId: first, completedAt: null });
  expect(await store.findAccountTombstone(linked)).toMatchObject({ userId: owner, completedAt: null });

  expect(await fs.readdir(path.join(root, first))).toEqual([".texttext"]);
  expect((await fs.readdir(path.join(root, first, ".texttext"))).sort()).toEqual(["account-closed", "locks"]);
  await expect(engine.ensureVaultFolders({ root, workspaceId: first }, ["Stale writer"])).rejects.toThrow("closed");
  expect(await fs.readFile(untouchedPath)).toEqual(untouchedBytes);
  expect(await fs.readFile(backupPath)).toEqual(untouchedBytes);
  expect(await fs.readFile(path.join(parked, secondItem.relativePath))).not.toHaveLength(0);
  expect((await db.select().from(schema.deletedAccountWorkspaces).where(eq(schema.deletedAccountWorkspaces.userId, owner))).map(row => row.workspaceId).sort()).toEqual([first, second]);

  await fs.unlink(secondDirectory);
  await fs.rename(parked, secondDirectory);
  expect(await deletion.resumeAccountDeletion(linked)).toBe(true);
  expect(await deletion.resumeAccountDeletion(subject)).toBe(true);
  expect(await deletion.executeAccountDeletion(summary!)).toEqual({ closed: true, complete: true });
  editor.release.open();
  sync.release.open();
  expect((await pendingEditor).status).toBe(404);
  expect((await pendingSync).status).toBe(404);
  await expect(fs.lstat(path.join(mediaRoot, "objects/documents/deletion-first"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.lstat(path.join(mediaRoot, "objects/editor/media/deletion-first"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readdir(secondDirectory)).toEqual([".texttext"]);
  expect(await fs.readFile(untouchedPath)).toEqual(untouchedBytes);
  expect(await fs.readFile(backupPath)).toEqual(untouchedBytes);
  expect(await db.select().from(schema.users).where(eq(schema.users.id, owner))).toEqual([]);
  expect(await db.select().from(schema.vaultItemIndex).where(eq(schema.vaultItemIndex.workspaceId, first))).toEqual([]);
  expect(await db.select().from(schema.posts).where(eq(schema.posts.blogId, first))).toEqual([]);
  expect(await db.select().from(schema.blogs).where(eq(schema.blogs.id, unrelated))).toHaveLength(1);
  expect(await store.findAccountTombstone(subject)).toMatchObject({ completedAt: expect.any(Date), reopenedAt: null });
  expect(await store.findAccountTombstone(linked)).toMatchObject({ completedAt: expect.any(Date), reopenedAt: null });
  expect(await db.select().from(schema.actionAudit).where(eq(schema.actionAudit.actionName, "delete_account")))
    .toMatchObject([{ actorUserId: null, targetId: first }]);

  await store.clearAccountTombstone(linked);
  expect(await store.findAccountTombstone(linked)).toMatchObject({ completedAt: expect.any(Date), reopenedAt: expect.any(Date) });
  expect(await store.findAccountTombstone(subject)).toMatchObject({ reopenedAt: null });

  // A SQL-only workspace can still be removed by the same coordinator.
  const [legacyOwner] = await db.insert(schema.users).values({ appleSub: "legacy-deletion-fixture" }).returning();
  const [legacyWorkspace] = await db.insert(schema.blogs).values({ ownerId: legacyOwner.id, handle: "legacy-deletion", name: "Legacy" }).returning();
  const [legacyOnlyFolder] = await db.insert(schema.folders).values({ blogId: legacyWorkspace.id, name: "Blog", path: "blog" }).returning();
  await db.insert(schema.posts).values({ ...legacy, blogId: legacyWorkspace.id, folderId: legacyOnlyFolder.id, slug: "legacy-only", deletedAt: new Date() });
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", undefined);
  try {
    const legacySummary = await deletion.getAccountDeletionSummary(legacyOwner.id);
    expect(legacySummary).toMatchObject({ workspaceCount: 1, documents: 1, publishedDocuments: 0 });
    expect(await deletion.executeAccountDeletion(legacySummary!)).toEqual({ closed: true, complete: true });
  } finally { vi.unstubAllEnvs(); }
  expect(await db.select().from(schema.blogs).where(eq(schema.blogs.id, legacyWorkspace.id))).toEqual([]);

  const oldSubject = "legacy-pending-deletion-fixture", oldLinked = "google:legacy-pending-deletion-fixture";
  const [oldOwner] = await db.insert(schema.users).values({ appleSub: oldSubject }).returning();
  await db.insert(schema.userIdentities).values({ userId: oldOwner.id, subject: oldLinked, provider: "google" });
  const [oldFirst, oldSecond] = [randomUUID(), randomUUID()].sort();
  await db.insert(schema.blogs).values([
    { id: oldFirst, ownerId: oldOwner.id, handle: "old-first", name: "Legacy closed primary" },
    { id: oldSecond, ownerId: oldOwner.id, handle: "old-second", name: "Legacy open secondary" },
  ]);
  await seed(oldFirst, randomUUID(), "Old first.textpack", oldOwner.id);
  const oldSecondPack = await seed(oldSecond, randomUUID(), "Old second.textpack", oldOwner.id);
  await db.update(schema.blogs).set({ deletedAt: new Date() }).where(eq(schema.blogs.id, oldFirst));
  await db.insert(schema.deletedAccounts).values({ subHash: store.hashAccountSub(oldSubject),
    userId: oldOwner.id, blogId: oldFirst, handle: "old-first" });
  const oldParked = path.join(fixture!, "old-parked");
  const oldSecondDirectory = path.join(root, oldSecond);
  await fs.rename(oldSecondDirectory, oldParked);
  await fs.symlink(path.join(root, unrelated), oldSecondDirectory, "dir");
  const oldLogger = vi.spyOn(console, "error").mockImplementation(() => {});
  try { expect(await deletion.resumeAccountDeletion(oldSubject)).toBe(false); }
  finally { oldLogger.mockRestore(); }
  expect(await store.getVaultWorkspaceIdentity(oldSecond)).toBeNull();
  expect(await store.getUserIdBySub(oldLinked)).toBeNull();
  expect(await store.findAccountTombstone(oldLinked)).toMatchObject({ userId: oldOwner.id, completedAt: null });
  const promoted = await db.select().from(schema.deletedAccountWorkspaces).where(eq(schema.deletedAccountWorkspaces.userId, oldOwner.id));
  expect(promoted.map(workspace => workspace.workspaceId).sort()).toEqual([oldFirst, oldSecond]);
  expect(await fs.readFile(path.join(oldParked, oldSecondPack.relativePath))).not.toHaveLength(0);
  await fs.unlink(oldSecondDirectory);
  await fs.rename(oldParked, oldSecondDirectory);
  expect(await deletion.resumeAccountDeletion(oldLinked)).toBe(true);
  expect(await db.select().from(schema.users).where(eq(schema.users.id, oldOwner.id))).toEqual([]);
  expect(await fs.readdir(oldSecondDirectory)).toEqual([".texttext"]);
  expect(await fs.readFile(untouchedPath)).toEqual(untouchedBytes);

  function createClosedWorkspace() {
    return db!.insert(schema.blogs).values({ ownerId: owner, handle: "late-workspace", name: "Late workspace" });
  }
});
