import { expect, test } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { planFolderMove } from "./folder-move-plan";
import { FOLDER_ID_MARKER } from "./folder-identities";
import { FOLDER_VIEW_FIELD } from "@/local-vault/folder-view";
import {
  createVaultFolder, deleteVaultTextpack, ensureVaultFolders, listVaultTextpacks, moveVaultFinderFolder,
  moveVaultTextpack, readVaultTextpack, writeVaultTextpack, type VaultMutationReceipt,
} from "./store";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-finder-structure-"));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

const actorUserId = "owner";
const authorize = async () => {};
const audit = { actorUserId, actorType: "human" as const };

test("Finder folder move checks the portable identity and snapshot, rejects access expansion, and replays safely", () => fixture(async root => {
  const receipts = new Map<string, VaultMutationReceipt>();
  const context = { root, workspaceId: "workspace",
    onReceipt: async (receipt: VaultMutationReceipt) => { receipts.set(receipt.operationId, receipt); },
    onFolderMove: async () => {},
  };
  await ensureVaultFolders(context, ["Source/Empty", "Destination"]);
  const manifest = await listVaultTextpacks(context);
  const folderId = manifest.folderIdentities.find(folder => folder.relativePath === "Source")!.itemId;
  const relativePath = "Source", destination = "Destination/Moved";
  const preparePlan: Parameters<typeof moveVaultFinderFolder>[0]["preparePlan"] = async (current, caseOnly) =>
    planFolderMove({ ...current, manifestRevision: current.revision, source: relativePath, destination, caseOnly, grants: [] });
  const command = { ...context, operationId: "finder-move", relativePath, destination, folderId, actorUserId,
    baseManifestRevision: manifest.revision, authorize, preparePlan };
  await expect(moveVaultFinderFolder({ ...command, folderId: "different-folder" })).rejects.toThrow("identity changed");
  await expect(moveVaultFinderFolder({ ...command, baseManifestRevision: "0".repeat(64) })).rejects.toThrow("identity changed");
  await expect(moveVaultFinderFolder({ ...command, preparePlan: async current =>
    planFolderMove({ ...current, manifestRevision: current.revision, source: relativePath, destination,
      grants: [{ id: "new-member", path: "Destination", signature: "signature", email: "reader@example.test", role: "viewer" }] }),
  })).rejects.toThrow("Review the additional folder access");
  const moved = await moveVaultFinderFolder(command);
  expect(moved).toEqual({ status: "folder_moved", relativePath: destination });
  expect(await moveVaultFinderFolder(command)).toEqual(moved);
  await expect(moveVaultFinderFolder({ ...command, destination: "Another" })).rejects.toThrow("Operation id was reused");
  const final = await listVaultTextpacks(context);
  expect(final.folderIdentities.find(folder => folder.itemId === folderId)?.relativePath).toBe(destination);
  expect(final.folders).toContain(`${destination}/Empty`);
  expect(receipts.size).toBe(1);
}));

test("Finder cannot create, move, or delete against a replaced parent identity", () => fixture(async root => {
  const context = { root, workspaceId: "workspace", onReceipt: async () => {} };
  await ensureVaultFolders(context, ["Parent", "Replacement"]);
  const manifest = await listVaultTextpacks(context);
  const wrong = manifest.folderIdentities.find(folder => folder.relativePath === "Replacement")!.itemId;
  const parent = manifest.folderIdentities.find(folder => folder.relativePath === "Parent")!.itemId;
  const folder = { ...context, audit, operationId: "finder-folder", relativePath: "Parent/New",
    finderParentId: parent, beforeCommit: authorize };
  await expect(createVaultFolder({ ...folder, finderParentId: wrong })).rejects.toThrow("parent changed");
  const original = path.join(root, "workspace", "Parent");
  const displaced = path.join(root, "workspace", "Displaced");
  await fs.rename(original, displaced);
  await fs.mkdir(original);
  await fs.copyFile(path.join(displaced, FOLDER_ID_MARKER), path.join(original, FOLDER_ID_MARKER));
  await expect(createVaultFolder(folder)).rejects.toThrow("parent changed");
  await fs.rm(original, { recursive: true });
  await fs.rename(displaced, original);
  const created = await createVaultFolder(folder);
  expect(created).toMatchObject({ status: "folder_created", folderId: expect.any(String) });
  expect(await createVaultFolder(folder)).toEqual(created);

  const itemId = "new-doc";
  const bytes = buildTextpack("New document", { document: emptyDocumentSnapshot(), markdown: `---\ntextTextId: ${itemId}\n---\n\nFile` });
  const creation = { ...context, audit, bytes, itemId, operationId: "finder-file", baseRevision: null,
    relativePath: "Parent/New.textpack", finderParentId: parent };
  await expect(writeVaultTextpack({ ...creation, finderParentId: wrong })).rejects.toThrow("parent changed");
  const result = await writeVaultTextpack(creation);
  expect(await writeVaultTextpack(creation)).toEqual(result);
  await expect(writeVaultTextpack({ ...creation, operationId: "other-request" })).rejects.toThrow("identity already exists");
  if (result.status !== "written") throw Error("Fixture creation failed");
  const command = { ...context, audit, itemId, basePath: creation.relativePath, baseRevision: result.revision };
  await expect(moveVaultTextpack({ ...command, operationId: "move-file", relativePath: "Replacement/Moved.textpack",
    finderParentId: parent })).rejects.toThrow("parent changed");
  await expect(deleteVaultTextpack({ ...command, operationId: "delete-file", finderParentId: wrong })).rejects.toThrow("parent changed");
  const saved = await readVaultTextpack({ ...context, itemId });
  expect(saved).not.toBeNull();
  expect(Buffer.from(saved!.bytes)).toEqual(Buffer.from(bytes));
}));

test("Finder organizes ordinary documents around folder names and protects marked metadata by role", () => fixture(async root => {
  const context = { root, workspaceId: "workspace", onReceipt: async () => {} };
  await ensureVaultFolders(context, ["Templates", "Recovered"]);
  const manifest = await listVaultTextpacks(context);
  const templates = manifest.folderIdentities.find(folder => folder.relativePath === "Templates")!.itemId;
  const recovered = manifest.folderIdentities.find(folder => folder.relativePath === "Recovered")!.itemId;
  const path = "Templates/Folder view.textpack", destination = "Recovered/Folder view.textpack";
  const itemId = "ordinary-note";
  const document = emptyDocumentSnapshot();
  const archive = (id: string) => buildTextpack("Note", { document, markdown: `---\ntextTextId: ${id}\n---\n\nNote` });
  const written = await writeVaultTextpack({ ...context, audit, itemId, operationId: "file-create",
    relativePath: path, baseRevision: null, finderParentId: templates, bytes: archive(itemId) });
  if (written.status !== "written") throw Error("Ordinary file creation failed");
  const entry = { ...context, audit, itemId, baseRevision: written.revision };
  await expect(moveVaultTextpack({ ...entry, operationId: "file-move", basePath: path,
    relativePath: destination, finderParentId: recovered })).resolves.toMatchObject({ status: "moved", relativePath: destination });
  await expect(deleteVaultTextpack({ ...entry, operationId: "file-delete", basePath: destination,
    finderParentId: recovered })).resolves.toMatchObject({ status: "deleted" });

  document.content.fields[FOLDER_VIEW_FIELD] = "v1";
  const view = await writeVaultTextpack({ ...context, audit, itemId: "design", operationId: "design-create",
    relativePath: "Recovered/Presentation.textpack", baseRevision: null, bytes: archive("design") });
  await expect(deleteVaultTextpack({ ...entry, itemId: "design", operationId: "design-delete", basePath: view.relativePath,
    baseRevision: view.revision!, finderParentId: recovered })).rejects.toThrow("workspace metadata");
}));
