import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { vaultFolderSignature } from "@/lib/vault/folder-identity";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { FOLDER_ID_MARKER } from "./folder-identities";
import { listVaultTextpacks, writeVaultTextpack } from "./store";

async function fixture(run: (root: string, workspaceId: string, workspace: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-folder-identities-"));
  const workspaceId = randomUUID();
  const workspace = path.join(root, workspaceId);
  try { await run(root, workspaceId, workspace); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
}

it("assigns legacy folders once, carries an empty child through a move, and retains the original over copies", async () => {
  await fixture(async (root, workspaceId, workspace) => {
    const location = { root, workspaceId };
    await fs.mkdir(path.join(workspace, "Source", "Empty"), { recursive: true });
    const baseline = await listVaultTextpacks(location);
    expect(baseline.folderIdentities).toEqual([
      { relativePath: "Source", itemId: expect.stringMatching(/^folder_[a-f0-9]{64}$/) },
      { relativePath: "Source/Empty", itemId: expect.stringMatching(/^folder_[a-f0-9]{64}$/) },
    ]);
    expect((await listVaultTextpacks(location)).revision).toBe(baseline.revision);
    const [parent, child] = baseline.folderIdentities.map(entry => entry.itemId);
    await fs.cp(path.join(workspace, "Source"), path.join(workspace, "Copy"), { recursive: true });
    await fs.rename(path.join(workspace, "Source"), path.join(workspace, "Moved"));
    const moved = await listVaultTextpacks(location);
    expect(moved.folderIdentities.filter(entry => entry.relativePath.startsWith("Moved"))).toEqual([
      { relativePath: "Moved", itemId: parent }, { relativePath: "Moved/Empty", itemId: child },
    ]);
    expect(new Set(moved.folderIdentities.map(entry => entry.itemId)).size).toBe(4);
    expect(await fs.readFile(path.join(workspace, "Copy", FOLDER_ID_MARKER), "utf8")).not.toBe(parent + "\n");
  });
});

it("keeps a copied subtree from taking the ID or grant signature of a missing folder", async () => {
  await fixture(async (root, workspaceId, workspace) => {
    const location = { root, workspaceId };
    const target = path.join(workspace, "Original");
    await fs.mkdir(target, { recursive: true });
    const [original] = (await listVaultTextpacks(location)).folderIdentities;
    const originalSignature = await vaultFolderSignature(root, workspaceId, "Original");
    await fs.cp(target, path.join(root, "raw-copy"), { recursive: true });
    await fs.rename(target, path.join(root, "retained-original"));
    await fs.rename(path.join(root, "raw-copy"), target);
    const [replacement] = (await listVaultTextpacks(location)).folderIdentities;
    expect(replacement.itemId).not.toBe(original.itemId);
    expect(await vaultFolderSignature(root, workspaceId, "Original")).not.toBe(originalSignature);
    await fs.rename(path.join(root, "retained-original"), path.join(workspace, "Restored"));
    expect((await listVaultTextpacks(location)).folderIdentities).toContainEqual({ relativePath: "Restored", itemId: original.itemId });
  });
});

it("recovers the recorded path from a whole-workspace backup and preserves a promoted page's ID", async () => {
  await fixture(async (root, workspaceId, workspace) => {
    const location = { root, workspaceId };
    const pageId = randomUUID();
    const folder = "Notebook";
    await fs.mkdir(path.join(workspace, folder), { recursive: true });
    const relativePath = `${folder}/Folder page ${pageId}.textpack`;
    const bytes = buildTextpack("Note", { document: emptyDocumentSnapshot(), markdown: `---\ntextTextId: ${pageId}\n---\n\nBody` });
    await writeVaultTextpack({ ...location, itemId: pageId, relativePath, bytes, baseRevision: null, operationId: "seed" });
    expect((await listVaultTextpacks(location)).folderIdentities).toEqual([{ relativePath: folder, itemId: pageId }]);
    await fs.cp(path.join(workspace, folder), path.join(workspace, "Unindexed copy"), { recursive: true });
    const restoredRoot = path.join(root, "restore");
    await fs.mkdir(restoredRoot);
    await fs.cp(workspace, path.join(restoredRoot, workspaceId), { recursive: true });
    const restored = await listVaultTextpacks({ root: restoredRoot, workspaceId });
    expect(restored.folderIdentities).toContainEqual({ relativePath: folder, itemId: pageId });
    expect(restored.folderIdentities.find(entry => entry.relativePath === "Unindexed copy")?.itemId).not.toBe(pageId);
    expect(await vaultFolderSignature(restoredRoot, workspaceId, folder)).not.toBe(await vaultFolderSignature(root, workspaceId, folder));
  });
});

it("does not follow or replace a symlink used as an identity marker", async () => {
  await fixture(async (root, workspaceId, workspace) => {
    const folder = path.join(workspace, "Alias");
    const externalFile = path.join(root, "owner-file");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(externalFile, "owner bytes");
    await fs.symlink(externalFile, path.join(folder, FOLDER_ID_MARKER));
    const manifest = await listVaultTextpacks({ root, workspaceId });
    expect(manifest.folders).toEqual(["Alias"]);
    expect(manifest.folderIdentities).toEqual([]);
    expect(manifest.problems).toContainEqual({ relativePath: "Alias", reason: "Invalid folder identity marker" });
    expect(await fs.readFile(path.join(folder, FOLDER_ID_MARKER), "utf8")).toBe("owner bytes");
  });
});
