import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";
import { and, eq } from "drizzle-orm";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { actionAudit, apiTokens, blogs, users, vaultItemIndex } from "@/lib/db/schema";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { activeVaultGrants, changeVaultGrant, inviteVaultGrant, roleForVaultItem } from "@/lib/vault/grants";
import { recordProjectMemoryNotebookRecall, readProjectMemoryNotebookRecall } from "@/lib/vault/project-memory-connection-activity";
import { readIndexedVaultItems } from "@/lib/vault/item-index.server";
import { authorizeSharedProjectMemory, readSharedMemoryControls, resolveSharedProject, saveSharedMemoryControls } from "@/lib/vault/shared-project-memory.server";
import * as store from "@/lib/store";
import { writeVaultTextpack as writeDirectoryPack } from "@/lib/vault/server-store";

const fixture = process.env.TEXTTEXT_PAIR_PROOF!;
assert.match(fixture, /^\/private\/tmp\/texttext-pair-proof\.[a-zA-Z0-9]+$/);
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1");
const restorePhase = process.argv[2] === "--restored";
const note = requireBuiltinTemplate("texttext.note");
const design = { ...note, id: "custom.backup-proof", version: 3, name: "Backup fixture design" };
const marker = "Preserve Unicode 🦊 and this image.";
const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV9sAAAAASUVORK5CYII=", "base64");
const itemId = "fixture-rich", sourceId = "fixture-design", viewId = "fixture-view", pendingId = "fixture-pending";
const archivedItemId = "fixture-archived", archiveParent = "Archive parent", archiveFolder = `${archiveParent}/Retained folder`;
const pendingOperation = "interrupted-publish";
const destination = "Shared/Recovered.textpack";
const baseline = "Original immutable history";
const guestEmail = "viewer@example.invalid";
const makePack = (id: string, body: string, template = note, type: "design" | "rich" | "note" = "note") => {
  const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
  document.content.title = "Paired fixture";
  document.content.body = body;
  if (type === "rich") document.content.assets = [{ id: "fixture-image", kind: "image", src: "assets/figure.png" }];
  if (type === "design") document.content.fields = { texttextFolderView: "v1", texttextFolderStandardLayout: "v1" };
  return buildTextpack("Fixture", { document, template, markdown: `---\ntextTextId: ${id}\n---\n\n${body}`,
    ...(type === "rich" ? { files: { "assets/figure.png": image } } : {}) });
};
const pendingBytes = makePack(pendingId, "Pending accepted bytes");
const actorType = "human" as const;
const projectId = "9e7dd338-d699-4a86-98d4-41e39a368b62";
const unavailableProjectId = "c843bc01-59dd-4226-b69a-16fa17395241";
const rulesText = "Review the current folder before changing it.";
const archivedRulesText = "Review retained evidence after restoring the folder.";
const allow = async () => true;
const authorize = async () => {};

async function main() {
  const postgres = await lstat(path.join(fixture, "postgres", "postmaster.pid"));
  assert(postgres.isFile());
  const postmaster = (await readFile(path.join(fixture, "postgres", "postmaster.pid"), "utf8")).split("\n");
  assert.equal(new URL(process.env.DATABASE_URL!).port, postmaster[3]);
  assert.match(new URL(process.env.DATABASE_URL!).pathname, restorePhase ? /^\/texttext_restore_drill_[0-9a-f]{20}$/ : /^\/paired_fixture$/);
  assert(db);
  const statePath = path.join(fixture, "expected.json");
  if (restorePhase) {
    const saved = JSON.parse(await readFile(statePath, "utf8"));
    const { workspaceId, actorUserId, viewerId, revisions, activeFolderGrant, liveItemGrant, archivedFolderGrant, archivedFolders, epoch } = saved;
    const root = process.argv[3];
    assert.match(path.basename(path.dirname(root)), /^texttext-pair-restore-/);
    const location = { root, workspaceId, actorUserId, actorType };
    assert.deepEqual(await store.getVaultPersonalRead(workspaceId, viewerId, [itemId]), [itemId]);
    assert.deepEqual(await store.getVaultPersonalRead(workspaceId, actorUserId, [itemId]), []);
    const active = await activeVaultGrants({ ...location, userId: viewerId });
    assert.deepEqual(active.map(row => row.id).sort(), [activeFolderGrant, liveItemGrant].sort());
    assert.equal(roleForVaultItem(active, "unrelated", "Shared/Allowed.textpack"), "editor");
    assert.equal(roleForVaultItem(active, "unrelated", "Stale/Denied.textpack"), null);
    assert.equal(roleForVaultItem(active, "unrelated", "Revoked/Denied.textpack"), null);
    const rich = await store.readVaultTextpack({ ...location, itemId });
    assert(rich && rich.revision === revisions.current && rich.relativePath === destination);
    assert.equal(createHash("sha256").update(rich.bytes).digest("hex"), saved.richHash);
    const target = { ...location, ownerId: actorUserId, folderPath: "Shared" };
    const binding = await store.resolveVaultProjectBinding({ ...target, locator: projectId, authorize });
    assert.equal(binding.status, "ready", "A restored live project must retain its folder identity");
    assert.equal(binding.folderId, saved.folderId);
    assert.equal(await readProjectMemoryNotebookRecall({ workspaceId, ownerId: actorUserId, folderId: saved.folderId }),
      saved.lastRecall);
    const replacement = await store.resolveVaultProjectBinding({ ...target, locator: unavailableProjectId, authorize });
    assert.equal(replacement.status, "conflict", "A same-path copy of a stale folder marker must not inherit its project");
    const replacementRules = await store.readNotebookInstructions({ ...target, folderPath: "Replaced identity" });
    assert.equal(replacementRules?.local, null);
    assert.equal((await store.readNotebookInstructions(target))?.effective?.revision, saved.rulesRevision);
    assert.equal((await store.readNotebookInstructions(target))?.effective?.text, rulesText);
    assert.deepEqual(await store.readProjectMemoryPreference(target), saved.privatePreference);
    assert.equal(await store.readNotebookInstructions(target, { requireMemoryOptIn: true }), null);
    const project = await resolveSharedProject({ ...target, projectId, beforeRead: allow });
    assert.deepEqual(await readSharedMemoryControls(project, viewerId, saved.connectionId),
      { ownerEnabled: true, mode: "recall_save", connectionMode: "recall_save", canSave: true });
    await authorizeSharedProjectMemory(project, { userId: viewerId, connectionId: saved.connectionId, canWrite: true, revalidate: allow }, true);
    await assert.rejects(readSharedMemoryControls(project, saved.revokedViewerId), /unavailable/);
    await db.delete(vaultItemIndex).where(eq(vaultItemIndex.workspaceId, workspaceId));
    const candidate = { itemId, relativePath: rich.relativePath, revision: rich.revision };
    const rebuilt = await readIndexedVaultItems({ workspaceId, candidates: [candidate],
      read: async id => {
        const file = await store.readVaultTextpack({ ...location, itemId: id });
        return file && { itemId: id, relativePath: file.relativePath, revision: file.revision, bytes: file.bytes };
      },
      current: async id => {
        const file = await store.readVaultTextpack({ ...location, itemId: id });
        return file && { itemId: id, relativePath: file.relativePath, revision: file.revision };
      },
    });
    assert.equal(rebuilt.incomplete, false);
    assert.equal(rebuilt.rows.length, 1);
    assert.equal(rebuilt.rows[0].body, marker);
    const pack = unzipSync(rich.bytes);
    const document = JSON.parse(Buffer.from(pack[Object.keys(pack).find(name => name.endsWith("/document.json"))!]).toString());
    assert.equal(document.content.body, marker);
    assert.deepEqual(document.presentation.template, { id: design.id, version: 3 });
    assert.deepEqual(Buffer.from(pack[Object.keys(pack).find(name => name.endsWith("/assets/figure.png"))!]), image);
    assert.equal((await store.readVaultCollaboration({ ...location, itemId }))?.epoch, epoch);
    const history = await readFile(path.join(root, workspaceId, ".texttext", "history", itemId, revisions.original + ".textpack"));
    assert.deepEqual(history, Buffer.from(makePack(itemId, baseline)));
    const template = await store.readVaultTemplate({ ...location, itemId: sourceId });
    assert(template?.templateJSON && JSON.parse(template.templateJSON).version === 3);
    assert.equal((await store.listVaultFolderViews({ ...location, folder: "Shared" })).files.length, 1);

    // A live manifest may rebuild the copied folder identity registry before a
    // person opens Trash. Both separate archive records must still restore.
    const closed = await store.listVaultTextpacks(location);
    assert(!closed.folders.includes(archiveParent));
    assert.equal(await store.readVaultTextpack({ ...location, itemId: archivedItemId }), null);
    assert.equal((await store.listVaultFolderTrash(location)).folders.length, 2);
    for (const entry of archivedFolders) {
      const restored = await store.restoreVaultFolder({ ...location, ...entry, operationId: randomUUID() });
      assert.equal(restored.status, "folder_restored");
      assert.equal(restored.folderId, entry.folderId);
    }
    const restoredFolders = await store.listVaultTextpacks(location);
    const archivedRules = await store.readNotebookInstructions({ ...target, folderPath: archiveFolder });
    assert.equal(archivedRules?.effective?.text, archivedRulesText);
    assert.equal(archivedRules?.effective?.revision, saved.archivedRulesRevision);
    assert.deepEqual(restoredFolders.folderIdentities.filter(folder => folder.relativePath.startsWith(archiveParent)),
      archivedFolders.flatMap((entry: { identities: { relativePath: string; itemId: string }[] }) => entry.identities).sort((a: { relativePath: string }, b: { relativePath: string }) => a.relativePath.localeCompare(b.relativePath)));
    const restoredArchive = await store.readVaultTextpack({ ...location, itemId: archivedItemId });
    assert(restoredArchive?.relativePath === `${archiveFolder}/Archived.textpack`);
    const carriedImage = Object.entries(unzipSync(restoredArchive.bytes)).find(([name]) => name.endsWith("/assets/figure.png"));
    assert.deepEqual(Buffer.from(carriedImage![1]), image);
    const restoredGrants = await activeVaultGrants({ ...location, userId: viewerId });
    assert.deepEqual(restoredGrants.map(row => row.id).sort(), [activeFolderGrant, liveItemGrant, archivedFolderGrant].sort());
    assert.equal(roleForVaultItem(restoredGrants, "unrelated", `${archiveFolder}/No grant here.textpack`), null);
    assert.equal(roleForVaultItem(restoredGrants, "unrelated", `${archiveFolder}/Empty/Allowed.textpack`), "editor");

    const replay = { ...location, itemId: pendingId, operationId: pendingOperation,
      relativePath: "Pending.textpack", baseRevision: null, bytes: pendingBytes };
    const once = await store.writeVaultTextpack(replay);
    assert.equal(once.status, "written");
    assert.deepEqual(await store.writeVaultTextpack(replay), once);
    const rows = await db.select().from(actionAudit).where(and(eq(actionAudit.actorUserId, actorUserId), eq(actionAudit.targetId, pendingId)));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].inputSummary, "operation " + pendingOperation);
    await assert.rejects(lstat(path.join(root, workspaceId, ".texttext", "pending", pendingOperation)), { code: "ENOENT" });
    console.log("Restored exact rich TextPack and image, template v3 and folder design, live and archived grants, nested folder Trash and identities, project binding, instructions, private and shared preferences, notebook recall timestamp, rebuilt index, history, collaboration epoch, and one replay audit.");
    return;
  }

  const [owner, viewer, revokedViewer] = await db.insert(users).values([
    { name: "Pair owner", projectMemoryEnabled: true }, { name: "Pair viewer", email: guestEmail },
    { name: "Revoked pair viewer", email: "revoked@example.invalid" },
  ]).returning();
  const [workspace] = await db.insert(blogs).values({ handle: "pair-fixture", name: "Recovery fixture", ownerId: owner.id }).returning();
  const root = path.join(fixture, "vault");
  const location = { root, workspaceId: workspace.id, actorUserId: owner.id, actorType };
  const request = { ...location, itemId, relativePath: "Original.textpack", baseRevision: null, operationId: randomUUID(), bytes: makePack(itemId, baseline) };
  const first = await store.writeVaultTextpack(request);
  assert.equal(first.status, "written");
  for (const relativePath of ["Shared", "Stale", "Revoked", archiveParent, archiveFolder, `${archiveFolder}/Empty`]) {
    await store.createVaultFolder({ ...location, operationId: randomUUID(), relativePath, beforeCommit: async () => {} });
  }
  const moved = await store.moveVaultTextpack({ ...location, itemId, operationId: randomUUID(), basePath: request.relativePath, baseRevision: first.revision!, relativePath: destination });
  assert.equal(moved.status, "moved");
  const updated = await store.writeVaultTextpack({ ...request, relativePath: destination, baseRevision: moved.revision, operationId: randomUUID(), bytes: makePack(itemId, marker, design, "rich") });
  assert.equal(updated.status, "written");
  const previousEpoch = (await store.readVaultCollaboration({ ...location, itemId }))?.epoch;
  assert.notEqual(previousEpoch, undefined);
  assert.equal((await store.deleteVaultTextpack({ ...location, itemId, operationId: randomUUID(), basePath: destination, baseRevision: updated.revision! })).status, "deleted");
  const restored = await store.restoreVaultTextpack({ ...location, itemId, operationId: randomUUID(), basePath: destination, baseRevision: updated.revision!, relativePath: destination });
  assert.equal(restored.status, "restored");
  const epoch = (await store.readVaultCollaboration({ ...location, itemId }))?.epoch;
  assert(epoch !== undefined && previousEpoch !== undefined && epoch > previousEpoch);
  await store.writeVaultTextpack({ ...request, itemId: sourceId, relativePath: "Templates/Backup Design.textpack", operationId: randomUUID(), bytes: makePack(sourceId, "", design) });
  await store.writeVaultTextpack({ ...request, itemId: viewId, relativePath: "Shared/Folder view.textpack", operationId: randomUUID(), bytes: makePack(viewId, "", design, "design") });
  const share = async (type: "item" | "folder", key: string) =>
    inviteVaultGrant({ ...location, scope: { type, key }, role: "editor", email: guestEmail });
  const liveItemGrant = await share("item", itemId);
  await store.setVaultPersonalRead(workspace.id, viewer.id, itemId, true);
  const activeFolderGrant = await share("folder", "Shared");
  const sharedRevoke = await inviteVaultGrant({ ...location, scope: { type: "folder", key: "Shared" }, role: "editor", email: revokedViewer.email! });
  const target = { ...location, ownerId: owner.id, folderPath: "Shared" };
  const manifest = await store.listVaultTextpacks(location);
  const folderId = manifest.folderIdentities.find(folder => folder.relativePath === "Shared")!.itemId;
  const binding = await store.bindVaultProject({ ...target, locator: projectId, folderId, authorize });
  assert.equal(binding.folderId, folderId);
  const notebook = { workspaceId: workspace.id, ownerId: owner.id, folderId };
  await recordProjectMemoryNotebookRecall(notebook);
  const lastRecall = await readProjectMemoryNotebookRecall(notebook);
  assert(lastRecall);
  const rules = await store.saveNotebookInstructions(target, { text: rulesText, expectedRevision: null });
  const privatePreference = await store.saveProjectMemoryPreference(target, { memoryPaused: true, expectedRevision: null });
  const connectionId = randomUUID();
  await db.insert(apiTokens).values({ id: connectionId, userId: viewer.id, name: "Fixture", tokenHash: randomUUID(), scopes: "sync" });
  const project = await resolveSharedProject({ ...target, projectId, beforeRead: allow });
  await saveSharedMemoryControls(project, owner.id, { kind: "owner", enabled: true }, allow);
  await saveSharedMemoryControls(project, viewer.id, { kind: "preference", mode: "recall_save" }, allow);
  await saveSharedMemoryControls(project, viewer.id, { kind: "connection", mode: "recall_save", connectionId }, allow);
  await saveSharedMemoryControls(project, revokedViewer.id, { kind: "preference", mode: "recall_save" }, allow);
  assert(await changeVaultGrant({ ...location, scope: sharedRevoke.scope, grantId: sharedRevoke.id, revoke: true }));
  const richRead = await store.readVaultTextpack({ ...location, itemId });
  assert(richRead);
  const richHash = createHash("sha256").update(richRead.bytes).digest("hex");
  await share("folder", "Stale");
  const stale = path.join(root, workspace.id, "Stale");
  await rename(stale, stale + " predecessor");
  await mkdir(stale);
  const revoked = await share("folder", "Revoked");
  assert(await changeVaultGrant({ ...location, scope: revoked.scope, grantId: revoked.id, revoke: true }));
  await store.writeVaultTextpack({ ...request, itemId: archivedItemId, relativePath: `${archiveFolder}/Archived.textpack`,
    operationId: randomUUID(), bytes: makePack(archivedItemId, marker, design, "rich") });
  const archivedFolderGrant = await share("folder", `${archiveFolder}/Empty`);
  const revokedArchiveGrant = await share("folder", archiveFolder);
  const archivedRules = await store.saveNotebookInstructions({ ...target, folderPath: archiveFolder },
    { text: archivedRulesText, expectedRevision: null });
  const archivedFolders = [];
  for (const relativePath of [archiveFolder, archiveParent]) {
    const current = await store.listVaultTextpacks(location);
    const identities = current.folderIdentities.filter(folder => folder.relativePath === relativePath || folder.relativePath.startsWith(`${relativePath}/`));
    const folderId = identities.find(folder => folder.relativePath === relativePath)!.itemId;
    const { trashId } = await store.trashVaultFolder({ ...location, relativePath, folderId, operationId: randomUUID(), baseManifestRevision: current.revision });
    archivedFolders.unshift({ relativePath, folderId, trashId, identities });
  }
  assert(await changeVaultGrant({ ...location, scope: revokedArchiveGrant.scope, grantId: revokedArchiveGrant.id, revoke: true }));
  await store.createVaultFolder({ ...location, operationId: randomUUID(), relativePath: "Replaced identity", beforeCommit: authorize });
  const replacementFolderId = (await store.listVaultTextpacks(location)).folderIdentities.find(folder => folder.relativePath === "Replaced identity")!.itemId;
  await store.bindVaultProject({ ...target, locator: unavailableProjectId, folderId: replacementFolderId, authorize });
  await store.saveNotebookInstructions({ ...target, folderPath: "Replaced identity" }, { text: "Retained only by the original directory.", expectedRevision: null });
  await assert.rejects(writeDirectoryPack({ ...location, itemId: pendingId, operationId: pendingOperation,
    relativePath: "Pending.textpack", baseRevision: null, bytes: pendingBytes,
    audit: { actorUserId: owner.id, actorType }, onReceipt: async () => { throw new Error("Lost reply at audit boundary"); },
  }), /Lost reply at audit boundary/);
  const original = path.join(root, workspace.id, "Replaced identity");
  const hiddenMarker = ".texttext-folder-id";
  const copiedMarker = await readFile(path.join(original, hiddenMarker));
  await rename(original, path.join(fixture, "outside-vault"));
  await mkdir(original);
  await writeFile(path.join(original, hiddenMarker), copiedMarker);
  const pending = path.join(root, workspace.id, ".texttext", "pending", pendingOperation);
  assert((await lstat(pending)).isDirectory());
  await writeFile(statePath, JSON.stringify({ workspaceId: workspace.id, actorUserId: owner.id, viewerId: viewer.id,
    revisions: { original: first.revision, current: restored.revision }, activeFolderGrant: activeFolderGrant.id, liveItemGrant: liveItemGrant.id,
    archivedFolderGrant: archivedFolderGrant.id, archivedFolders, epoch, folderId, richHash, privatePreference, lastRecall,
    rulesRevision: rules.effective?.revision, archivedRulesRevision: archivedRules.effective?.revision, connectionId, revokedViewerId: revokedViewer.id }), { mode: 0o600 });

  const directory = path.join(fixture, "backups");
  const older = path.join(directory, "texttext-20261128T000000Z-12345678.dump");
  await writeFile(older, "Older backup control", { mode: 0o600 });
  const databaseURL = process.env.DATABASE_URL!;
  const settings = { ...process.env, DATABASE_URL: databaseURL, TEXTTEXT_BACKUP_DIR: directory,
    TEXTTEXT_STORAGE_MIN_FREE_BYTES: "0", TEXTTEXT_BACKUP_MAX_BYTES: String(32 * 1024 ** 2) };
  const adminEnv = path.join(fixture, "admin.env"), backupEnv = path.join(fixture, "backup.env");
  const adminUrl = new URL(databaseURL); adminUrl.pathname = "/postgres";
  await writeFile(adminEnv, `DATABASE_URL=${adminUrl.href}\n`, { mode: 0o600 });
  await writeFile(backupEnv, Object.entries({ DATABASE_URL: databaseURL, TEXTTEXT_BACKUP_DIR: directory,
    PG_RESTORE: "pg_restore", LD_LIBRARY_PATH: ".", TEXTTEXT_BACKUP_MAX_BYTES: settings.TEXTTEXT_BACKUP_MAX_BYTES,
  }).map(([key, value]) => `${key}=${value}\n`).join(""), { mode: 0o600 });
  const { createBackup } = await import("../release/oracle/backup.mjs");
  const { restoreDrill } = await import("../release/oracle/restore-drill.mjs");
  await createBackup(settings, { pairedVault: root,
    writerState: (units: string[]) => { assert.deepEqual(units, ["texttext.service"]); return ["0"]; },
  });
  const proof = await restoreDrill({ scratch: true, paired: true, release: path.join(fixture, "scratch-release"), adminEnv, backupEnv,
    async verifyRestoredPair({ vaultRoot, databaseURL: restoredURL }: { vaultRoot: string; databaseURL: string }) {
      const child = spawnSync(process.execPath, ["--import", "tsx", process.argv[1], "--restored", vaultRoot], {
        env: { ...process.env, DATABASE_URL: restoredURL }, stdio: "inherit", timeout: 30_000,
      });
      assert.equal(child.status, 0);
    },
  });
  assert(proof);
  assert.equal(proof.grantsRebound, 2);
  assert.equal(proof.notebookRecovery, "verified");
  assert.equal(proof.notebookKeysRebound, 3);
  assert.equal(proof.liveFoldersRebound, 5);
  assert.equal(proof.scratchDatabaseRemoved, true);
  assert.equal(proof.scratchVaultRemoved, true);
  assert.equal(await readFile(older, "utf8"), "Older backup control");
  assert((await lstat(pending)).isDirectory(), "Original unreplayed operation was modified by the restore.");
  console.log(`Paired scratch database and vault removed. Restored ${proof.tables} tables, ${proof.vault?.files} vault files, ${proof.liveFoldersRebound} live folder identities, ${proof.notebookKeysRebound} notebook keys, and ${proof.grantsRebound} grants.`);
}

main().finally(closeDatabaseConnections).catch(error => { console.error(error); process.exitCode = 1; });
