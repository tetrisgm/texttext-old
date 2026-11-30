import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { folderPagePath } from "@/local-vault/folder-page";
import { deleteVaultTextpack, listVaultTextpacks, readVaultTextpack, restoreVaultTextpack, writeVaultTextpack } from "./store";

it.each(["Notes", "Templates", "Recovered"])("adds a single retryable introduction to %s while preserving the folder ID", async folder => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-folder-intro-"));
  const location = { root, workspaceId: "workspace" };
  try {
    await fs.mkdir(path.join(root, location.workspaceId, folder), { recursive: true });
    const before = await listVaultTextpacks(location);
    const folderId = before.folderIdentities[0].itemId;
    const create = (itemId: string, folderIntroductionId = folderId) => {
      const document = emptyDocumentSnapshot();
      document.content.title = folder;
      const bytes = buildTextpack("Note", { document, markdown: `---\ntextTextId: ${itemId}\n---\n\n` });
      return { ...location, itemId, bytes, folderIntroductionId, operationId: `create-${itemId}`,
        relativePath: folderPagePath(folder, itemId), baseRevision: null };
    };
    await expect(writeVaultTextpack(create("new", "stale-folder-id"))).rejects.toThrow("folder changed");
    const requests = [create("first"), create("second")];
    const outcomes = await Promise.allSettled(requests.map(request => writeVaultTextpack(request)));
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter(result => result.status === "rejected")).toMatchObject([{ reason: { message: "This folder already has an introduction." } }]);
    const accepted = outcomes.findIndex(result => result.status === "fulfilled");
    const request = requests[accepted];
    const result = outcomes[accepted];
    if (result.status !== "fulfilled") throw new Error("Missing introduction");
    expect(await writeVaultTextpack(request)).toEqual(result.value);
    expect((await listVaultTextpacks(location)).folderIdentities).toEqual(before.folderIdentities);
    const item = await readVaultTextpack({ ...location, itemId: request.itemId });
    expect(item).toMatchObject({ itemId: request.itemId, relativePath: request.relativePath });
    const deletion = await deleteVaultTextpack({ ...location, itemId: request.itemId, operationId: "delete-intro",
      basePath: request.relativePath, baseRevision: item!.revision });
    expect(deletion.status).toBe("deleted");
    expect(await writeVaultTextpack(create("replacement"))).toMatchObject({ status: "written" });
    await expect(restoreVaultTextpack({ ...location, itemId: request.itemId, operationId: "restore", relativePath: request.relativePath,
      basePath: request.relativePath, baseRevision: item!.revision })).rejects.toThrow("already has an introduction");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
