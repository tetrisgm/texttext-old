import { afterEach, describe, expect, it } from "vitest";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { folderPagePath } from "@/local-vault/folder-page";
import { renameDirectoryExclusively } from "@/sync/engine/exclusive-directory-rename";
import { folderTree } from "@/local-vault/folders";
import { listVaultTextpacks, promoteVaultPage, readVaultCollaboration, readVaultTextpack, writeVaultTextpack } from "./server-store";

const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

const workspaceId = "promotion-workspace", itemId = "stable-page-id", basePath = "Research/Page.textpack";
const destination = "Research/Field notes";
function bytes(body: string, id = itemId) {
  const document = emptyDocumentSnapshot();
  document.content.title = "Field notes";
  document.content.body = body;
  return buildTextpack("Field notes", { document, markdown: `---\ntextTextId: ${id}\n---\n\n${body}`,
    files: { "assets/exact.bin": Uint8Array.of(0, 13, 27, 255) } });
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "texttext-page-promotion-"));
  roots.push(root);
  const item = { root, workspaceId, itemId };
  const initial = bytes("Original 🦊");
  const old = await writeVaultTextpack({ ...item, relativePath: basePath, baseRevision: null, operationId: "write-original", bytes: initial });
  const current = bytes("Current 🦊");
  const saved = await writeVaultTextpack({ ...item, relativePath: basePath, baseRevision: old.revision!, operationId: "write-current", bytes: current });
  const source = path.join(root, workspaceId, basePath);
  const initialEpoch = (await readVaultCollaboration(item))?.epoch;
  return { root, item, old, initial, current, saved, source, initialEpoch };
}

describe("durable page promotion", () => {
  it.each(["Templates", "Recovered"])("promotes an ordinary page in %s", async folder => {
    const f = await fixture();
    const source = `${folder}/Normal note.textpack`;
    const target = `${folder}/Normal note`;
    const saved = await writeVaultTextpack({ ...f.item, itemId: "ordinary", relativePath: source, baseRevision: null,
      operationId: "named-folder-page", bytes: bytes("Ordinary note", "ordinary") });
    expect(saved.status).toBe("written");
    expect(await promoteVaultPage({ ...f.item, basePath: source, folder: target, itemId: "ordinary",
      baseRevision: saved.revision!, operationId: "promote-named-folder-page" })).toMatchObject({
      status: "moved", itemId: "ordinary", relativePath: folderPagePath(target, "ordinary"), revision: saved.revision,
    });
  });

  it("recovers a lost acknowledgement, preserving the item, exact bytes, history and collaboration", async () => {
    const f = await fixture();
    const audited = new Set<string>();
    let fail = true;
    const operation = { ...f.item, basePath, folder: destination, baseRevision: f.saved.revision!, operationId: "promote-once",
      audit: { actorUserId: "owner", actorType: "human" as const },
      onReceipt: async (receipt: { operationId: string }) => { if (fail) throw new Error("lost acknowledgement"); audited.add(receipt.operationId); },
    };
    await expect(promoteVaultPage(operation)).rejects.toThrow("lost acknowledgement");
    fail = false;
    const receipt = await promoteVaultPage(operation);
    expect(receipt).toEqual({ status: "moved", itemId, relativePath: folderPagePath(destination, itemId), revision: f.saved.revision });
    expect(await promoteVaultPage(operation)).toEqual(receipt);
    expect(audited.size).toBe(1);
    await expect(lstat(f.source)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readVaultTextpack(f.item))?.bytes).toEqual(Buffer.from(f.current));
    expect((await readVaultCollaboration(f.item))?.epoch).toBe(f.initialEpoch);
    expect(await readFile(path.join(f.root, workspaceId, ".texttext", "history", itemId, f.old.revision + ".textpack"))).toEqual(Buffer.from(f.initial));
    expect((await listVaultTextpacks(f.item)).items.map(i => i.relativePath)).toEqual([receipt.relativePath]);
    await expect(promoteVaultPage({ ...operation, folder: "Research/Other" })).rejects.toThrow("Operation id was reused");
  });

  it("preserves the source and an independently created folder on collision or stale hash", async () => {
    const f = await fixture();
    const operation = { ...f.item, basePath, folder: destination, baseRevision: f.saved.revision!, operationId: "promote" };
    expect((await promoteVaultPage({ ...operation, baseRevision: f.old.revision!, operationId: "stale" })).status).toBe("conflict");
    const folder = path.join(f.root, workspaceId, "Research", "FIELD NOTES");
    await mkdir(folder);
    await writeFile(path.join(folder, "existing.txt"), "Owner bytes");
    expect((await promoteVaultPage(operation)).status).toBe("conflict");
    expect(await readdir(path.dirname(folder))).toEqual(["FIELD NOTES", "Page.textpack"]);
    expect(await readFile(path.join(folder, "existing.txt"), "utf8")).toBe("Owner bytes");
    expect(await readFile(f.source)).toEqual(Buffer.from(f.current));
    expect(() => promoteVaultPage({ ...operation, folder: "Other Parent/Page" })).toThrow("new sibling");
  });
});

it("represents the folder landing page once and retains unrelated files with similar names", () => {
  const page = { path: folderPagePath("Field notes", itemId), itemId };
  const plain = { path: "Field notes/Folder page.textpack", itemId: "plain" };
  const misleading = { path: folderPagePath("Field notes", "not-its-id"), itemId: "other" };
  const folder = folderTree([page, plain, misleading]).folders[0];
  expect(folder.page).toBe(page);
  expect(folder.items).toEqual([misleading, plain]);
});

it("exclusive publication leaves a raced empty user directory untouched", async () => {
  const requested = await mkdtemp(path.join(tmpdir(), "texttext-promotion-collision-"));
  roots.push(requested);
  const root = await realpath(requested);
  const stage = path.join(root, "staged");
  const target = path.join(root, "folder");
  await Promise.all([mkdir(stage), mkdir(target)]);
  await writeFile(path.join(stage, "page.textpack"), "Exact bytes");
  const occupant = (await lstat(target)).ino;
  expect(await renameDirectoryExclusively(stage, target)).toBe(false);
  expect((await lstat(target)).ino).toBe(occupant);
  expect(await readdir(target)).toEqual([]);
  expect(await readFile(path.join(stage, "page.textpack"), "utf8")).toBe("Exact bytes");
});
