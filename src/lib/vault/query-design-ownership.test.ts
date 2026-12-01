import { describe, expect, it, vi } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import sharp from "sharp";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { encodeFolderRecordQuery, FOLDER_RECORD_QUERY_FIELD } from "@/lib/documents/folder-record-query";
import { compileItemTypeBlueprint } from "@/lib/presentation/item-type-blueprint";
import { createFolderViewPack, exportFolderDesign, parsePortableFolderDesign, readFolderView } from "@/local-vault/folder-view";
import { encodePack, openPack } from "@/local-vault/pack";
import { writePayload } from "@/local-vault/model";
import { projectVaultItem } from "./item-index";
import { previewTextpack } from "./pack-preview.server";
import type { VaultIndexCandidate } from "./item-index.server";

const readIndex = vi.hoisted(() => vi.fn());
vi.mock("@/lib/store", () => ({ readVaultItemIndex: readIndex }));
import { queryVaultFolderRecords } from "./folder-record-query.server";

it("keeps same-named assets in their source items and exports a query design without records or scope", async () => {
  const template = compileItemTypeBlueprint({ name: "Research gallery", fields: [],
    collection: { layout: "cards" } }, { id: "local.12345678-1234-4234-8234-123456789abc" });
  const files = new Map<string, Uint8Array>();
  const candidates: VaultIndexCandidate[] = [];
  for (const [index, color] of ["#d92325", "#164bd1"].entries()) {
    const itemId = `private-source-item-${index}`;
    const path = `Private source ${index}/Image.textpack`;
    const document = emptyDocumentSnapshot({ id: "texttext.gallery", version: 1 });
    document.content.title = `Private title ${index}`;
    document.content.body = `Private prose ${index}`;
    document.content.assets = [{ id: `private-asset-${index}`, kind: "image", src: "assets/shared.png" }];
    const image = await sharp({ create: { width: 12, height: 12, channels: 3, background: color } }).png().toBuffer();
    const bytes = zipSync({ "Item.textbundle/text.md": strToU8(`---\ntextTextId: ${itemId}\n---\n\n${document.content.body}`),
      "Item.textbundle/document.json": strToU8(JSON.stringify(document)), "Item.textbundle/assets/shared.png": image });
    files.set(path, bytes);
    candidates.push({ itemId, relativePath: path, revision: `private-revision-${index}` });
  }
  const originals = new Map([...files].map(([path, bytes]) => [path, bytes.slice()]));
  readIndex.mockImplementation(async (_: unknown, items: VaultIndexCandidate[]) => ({
    rows: items.map(item => ({ ...item, ...projectVaultItem(files.get(item.relativePath)!, item.relativePath, item.revision)! })), incomplete: false,
  }));
  const query = { record_type: "gallery" as const };
  const result = await queryVaultFolderRecords({ root: "/isolated/design-ownership", workspaceId: "private-workspace-id" }, query,
    { items: candidates, folderIdentities: [] }, { allows: () => true, allowsFolder: async () => true });
  expect(result.items.map(item => item.relativePath)).toEqual(candidates.map(item => item.relativePath));
  const first = await previewTextpack(files.get(result.items[0].relativePath)!);
  const repeat = await previewTextpack(files.get(result.items[0].relativePath)!);
  expect(repeat.image).toEqual(first.image); // known-identical calibration
  const second = await previewTextpack(files.get(result.items[1].relativePath)!);
  const pixels = await Promise.all([first, second].map(preview => sharp(Buffer.from(preview.image!.data, "base64")).raw().toBuffer()));
  expect(pixels[0][0]).toBeGreaterThan(pixels[0][2]);
  expect(pixels[1][2]).toBeGreaterThan(pixels[1][0]);
  expect(first.document.content.assets).toEqual([]);
  expect(second.document.content.assets).toEqual([]);

  const viewPack = createFolderViewPack("Query destination", template);
  const sourcePack = openPack(viewPack.bytes, viewPack.path, "view-revision");
  const view = readFolderView(sourcePack.file)!;
  view.document.content.fields[FOLDER_RECORD_QUERY_FIELD] = encodeFolderRecordQuery({ source_folder_id: "private-folder-id" });
  view.document.content.body = "Private query description";
  const queryPack = openPack(encodePack(sourcePack, writePayload(sourcePack.file, view.document)), viewPack.path, "query-revision");
  const savedQueryView = readFolderView(queryPack.file)!;
  expect(savedQueryView.document.content.fields[FOLDER_RECORD_QUERY_FIELD]).toContain("private-folder-id");
  const exported = exportFolderDesign(savedQueryView.template);
  for (const marker of ["private-source-item", "private-asset", "private-revision", "Private title", "Private prose", "private-workspace-id",
    "private-folder-id", "Private query description", "assets/shared.png", FOLDER_RECORD_QUERY_FIELD, "source_folder_id"]) {
    expect(exported).not.toContain(marker);
  }
  const imported = parsePortableFolderDesign(exported);
  expect(exportFolderDesign(imported)).toBe(exported);
  const importedPack = createFolderViewPack("Independent destination", imported);
  const reopened = openPack(importedPack.bytes, importedPack.path, "import-revision");
  expect(reopened.itemId).not.toBe(sourcePack.itemId);
  expect(readFolderView(reopened.file)?.document.content.fields[FOLDER_RECORD_QUERY_FIELD]).toBeUndefined();
  expect(Object.keys(unzipSync(importedPack.bytes)).some(path => path.includes("/assets/") || path.startsWith("assets/"))).toBe(false);
  for (const [path, bytes] of files) expect(bytes).toEqual(originals.get(path));
});
