import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { sourceRoleLeaf } from "@/lib/presentation/template-source-role";
import { planFolderMove } from "./folder-move-plan";
import {
  createVaultTemplate, listVaultTemplateSources, listVaultTextpacks, moveVaultFolder,
  moveVaultTextpack, readVaultTextpack, writeVaultTextpack,
} from "./store";

const templateId = "custom.legacy-note";
const definition = (version: number) => ({ ...requireBuiltinTemplate("texttext.note"), id: templateId, version, name: "Legacy look" });

function pack(itemId: string, version: number, markedAs?: string) {
  const template = definition(version);
  const document = emptyDocumentSnapshot({ id: template.id, version });
  document.content.title = "Private source";
  return Buffer.from(buildTextpack("Document", { document, template, markdown: `---\ntextTextId: ${itemId}\n---\n\nPrivate source`,
    ...(markedAs && { files: { [sourceRoleLeaf(markedAs)]: new Uint8Array() } }) }));
}

async function withWorkspace(test: (root: string, workspaceId: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-legacy-template-"));
  try { await test(root, randomUUID()); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
}

it("keeps pre-marker v1 and v2 templates through file move, folder move and a paired vault restore", async () => {
  await withWorkspace(async (root, workspaceId) => {
    const location = { root, workspaceId, onReceipt: async () => {}, onFolderMove: async () => {} };
    const workspace = path.join(root, workspaceId);
    const v1 = randomUUID(), v2 = randomUUID();
    const one = pack(v1, 1), two = pack(v2, 2);
    await fs.mkdir(path.join(workspace, "Templates", "Versions"), { recursive: true });
    await fs.mkdir(path.join(workspace, "Archive"));
    await fs.writeFile(path.join(workspace, "Templates", "One.textpack"), one);
    await fs.writeFile(path.join(workspace, "Templates", "Versions", "Two.textpack"), two);
    const baseline = await listVaultTextpacks(location);
    const first = baseline.items.find(row => row.itemId === v1)!;
    await expect(moveVaultTextpack({ ...location, itemId: v1, operationId: "move-v1", basePath: first.relativePath,
      baseRevision: first.revision, relativePath: "Archive/One.textpack" })).resolves.toMatchObject({ status: "moved" });
    const beforeMove = await listVaultTextpacks(location);
    const plan = planFolderMove({ ...beforeMove, manifestRevision: beforeMove.revision, source: "Templates", destination: "Library", grants: [] });
    await moveVaultFolder({ ...location, plan, operationId: "move-library", actorUserId: "owner", actorType: "human", authorize: async () => {} });

    const copiedRoot = path.join(root, "restored");
    await fs.mkdir(copiedRoot);
    await fs.cp(workspace, path.join(copiedRoot, workspaceId), { recursive: true });
    const restored = { ...location, root: copiedRoot };
    const inventory = await listVaultTextpacks(restored);
    expect((await listVaultTemplateSources({ ...restored, items: inventory.items })).sort()).toEqual([
      "Archive/One.textpack", "Library/Versions/Two.textpack",
    ]);
    expect((await readVaultTextpack({ ...restored, itemId: v1 }))?.bytes).toEqual(one);
    expect((await readVaultTextpack({ ...restored, itemId: v2 }))?.bytes).toEqual(two);
    const second = inventory.items.find(row => row.itemId === v2)!;
    const remix = { ...restored, itemId: randomUUID(), operationId: "remix-v2",
      creation: { sourceItemId: v2, sourceHash: second.revision, remix: { templateId, templateVersion: 2, name: "Restored look" } },
      audit: { actorType: "human" as const, actorUserId: "owner" }, beforeCommit: async () => {} };
    await expect(createVaultTemplate({ ...remix, beforeSourceRead: async () => { throw new Error("Source access revoked"); } }))
      .rejects.toThrow("Source access revoked");
    await expect(createVaultTemplate({ ...remix,
      beforeSourceRead: async (_id, relativePath) => { expect(relativePath).toBe("Library/Versions/Two.textpack"); } }))
      .resolves.toMatchObject({ status: "written" });
  });
});

it("recovers a raw rename from the previous item index without admitting copied or similarly named files", async () => {
  await withWorkspace(async (root, workspaceId) => {
    const location = { root, workspaceId };
    const workspace = path.join(root, workspaceId);
    const sourceId = randomUUID();
    const original = pack(sourceId, 1);
    const sourcePath = "Templates/Original.textpack";
    await writeVaultTextpack({ ...location, itemId: sourceId, operationId: "legacy-seed", baseRevision: null, relativePath: sourcePath, bytes: original });
    await fs.mkdir(path.join(workspace, "Other", "Templates"), { recursive: true });
    await fs.rename(path.join(workspace, sourcePath), path.join(workspace, "Other/Renamed.textpack"));
    const fresh = [
      { path: "Templates.textpack", markedAs: undefined },
      { path: "Other/Templates/Copy.textpack", markedAs: undefined },
      { path: "Templates/Copied marker.textpack", markedAs: sourceId },
    ];
    for (const entry of fresh) {
      await fs.writeFile(path.join(workspace, entry.path), pack(randomUUID(), 1, entry.markedAs));
    }
    const manifest = await listVaultTextpacks(location);
    expect(await listVaultTemplateSources({ ...location, items: manifest.items })).toEqual(["Other/Renamed.textpack"]);
    expect(await listVaultTemplateSources({ ...location, items: manifest.items.filter(item => item.itemId !== sourceId) })).toEqual([]);
    expect((await readVaultTextpack({ ...location, itemId: sourceId }))?.bytes).toEqual(original);
  });
});
