import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";
import {
  listVaultFolderTrash, listVaultTextpacks, listVaultTrash, readVaultCollaboration, readVaultTextpack,
  restoreVaultFolder, restoreVaultTextpack, trashVaultFolder, VaultFolderTrashNotEmpty, writeVaultTextpack,
} from "./store";
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let root: string;
const workspaceId = "workspace";
const itemId = "11111111-1111-4111-8111-111111111111";
const relativePath = "Parent/Notes";
const itemPath = `${relativePath}/Note.textpack`;
const onReceipt = vi.fn(async () => {});
const location = () => ({ root, workspaceId, onReceipt });
const actor = () => ({ ...location(), audit: { actorUserId: "owner", actorType: "human" as const }, authorize: async () => {} });
const livePath = () => path.join(root, workspaceId, relativePath);
const seed = async () => {
  await fs.mkdir(path.join(livePath(), "Empty"), { recursive: true });
  const document = emptyDocumentSnapshot();
  document.content.body = "Stored body";
  const bytes = buildTextpack("Note", { document, markdown: `---\ntextTextId: ${itemId}\n---\n\nStored body` });
  const written = await writeVaultTextpack({ ...location(), itemId, operationId: "seed", relativePath: itemPath, baseRevision: null, bytes });
  const manifest = await listVaultTextpacks(location());
  const folderId = manifest.folderIdentities.find(folder => folder.relativePath === relativePath)!.itemId;
  return { bytes, revision: written.revision!, command: { ...actor(), folderId, relativePath, operationId: "trash-test", baseManifestRevision: manifest.revision }, manifest };
};

beforeEach(async () => {
  onReceipt.mockClear();
  root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-folder-trash-"));
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

it("trashes and restores the same recursive folder IDs, item link and bytes across lost replies", async () => {
  const { bytes, revision, command, manifest } = await seed();
  const item = { ...location(), itemId };
  const old = await readVaultCollaboration(item);
  const receiptFailure = async () => { throw new Error("audit unavailable"); };

  await expect(trashVaultFolder({ ...command, onReceipt: receiptFailure })).rejects.toThrow("audit unavailable");
  const trash = await trashVaultFolder(command);
  expect(trash).toMatchObject({ status: "folder_trashed", folderId: command.folderId, itemCount: 1 });
  expect(await trashVaultFolder(command)).toEqual(trash);
  expect((await listVaultFolderTrash(location())).folders).toMatchObject([{ folderId: command.folderId, trashId: trash.trashId }]);
  expect((await listVaultTrash(location())).items).toEqual([]);
  expect(await readVaultTextpack(item)).toBeNull();
  const deleted = await listVaultTextpacks(location());
  expect(deleted.folders).toEqual(["Parent"]);
  expect(deleted.tombstones).toMatchObject([{ itemId, relativePath: itemPath, revision }]);
  await expect(restoreVaultTextpack({ ...item, basePath: itemPath, relativePath: itemPath, baseRevision: revision, operationId: "partial" })).rejects.toThrow("deleted file changed");
  expect(await writeVaultTextpack({ ...item, operationId: "stale-in-trash", relativePath: itemPath, baseRevision: revision, bytes })).toMatchObject({ status: "conflict", deleted: true });
  await expect(fs.lstat(livePath())).rejects.toMatchObject({ code: "ENOENT" });

  const restore = { ...actor(), relativePath, folderId: trash.folderId, trashId: trash.trashId, operationId: "restore-test" };
  await fs.mkdir(livePath());
  await fs.writeFile(path.join(livePath(), "conflict"), "keep this");
  await expect(restoreVaultFolder(restore)).rejects.toThrow("original location is occupied");
  expect(await fs.readFile(path.join(livePath(), "conflict"), "utf8")).toBe("keep this");
  expect((await listVaultFolderTrash(location())).folders).toHaveLength(1);
  await fs.rename(livePath(), path.join(root, workspaceId, "Parent", "Unrelated"));

  await expect(restoreVaultFolder({ ...restore, onReceipt: receiptFailure })).rejects.toThrow("audit unavailable");
  const restored = await restoreVaultFolder(restore);
  expect(restored.status).toBe("folder_restored");
  expect(await restoreVaultFolder(restore)).toEqual(restored);
  expect((await listVaultFolderTrash(location())).folders).toEqual([]);
  const live = await listVaultTextpacks(location());
  expect(live.folderIdentities.filter(folder => folder.relativePath.startsWith(relativePath))).toEqual(
    manifest.folderIdentities.filter(folder => folder.relativePath.startsWith(relativePath)),
  );
  const saved = (await readVaultTextpack(item))!;
  expect(saved).toMatchObject({ itemId, relativePath: itemPath });
  expect(saved.revision).not.toBe(revision);
  expect(readDocument(openPack(saved.bytes, saved.relativePath, saved.revision, itemId).file).content.body).toBe("Stored body");
  expect((await readVaultCollaboration(item))!.epoch).toBeGreaterThan(old!.epoch);
  expect(await writeVaultTextpack({ ...item, operationId: "stale-after-restore", relativePath: itemPath, baseRevision: revision, bytes })).toMatchObject({ status: "conflict" });
});

it("checks the subtree from the reviewed manifest and refuses nonrecursive deletion of contents", async () => {
  const { command } = await seed();
  await expect(trashVaultFolder({ ...command, requireEmpty: true })).rejects.toBeInstanceOf(VaultFolderTrashNotEmpty);
  await fs.mkdir(path.join(livePath(), "Created after review"));
  await expect(trashVaultFolder(command)).rejects.toThrow("workspace changed");
  const current = await listVaultTextpacks(location());
  const empty = `${relativePath}/Empty`;
  const folderId = current.folderIdentities.find(folder => folder.relativePath === empty)!.itemId;
  expect(await trashVaultFolder({ ...actor(), relativePath: empty, folderId, baseManifestRevision: current.revision, operationId: "empty", requireEmpty: true })).toMatchObject({ status: "folder_trashed", itemCount: 0 });
  await expect(trashVaultFolder({ ...actor(), relativePath: empty, folderId, baseManifestRevision: current.revision, operationId: "empty" })).rejects.toThrow("Operation id was reused");
});

it("resumes a published folder restore after interruption before a file index update", async () => {
  const { command } = await seed();
  const { trashId, folderId } = await trashVaultFolder(command);
  const restore = { ...actor(), relativePath, folderId, trashId, operationId: "recover-folder" };
  const rename = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).rename;
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (String(to).endsWith(`/items/${itemId}.json`)) {
      vi.mocked(fs.rename).mockImplementation(rename);
      throw new Error("interrupted file index");
    }
    return rename(from, to);
  });
  await expect(restoreVaultFolder(restore)).rejects.toThrow("interrupted file index");
  const published = await fs.readFile(path.join(root, workspaceId, itemPath));
  expect(await restoreVaultFolder(restore)).toMatchObject({ status: "folder_restored" });
  expect(await fs.readFile(path.join(root, workspaceId, itemPath))).toEqual(published);
});
