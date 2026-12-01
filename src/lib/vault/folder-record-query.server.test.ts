import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VaultIndexCandidate, VaultIndexedItem } from "./item-index.server";

const readIndex = vi.hoisted(() => vi.fn());
vi.mock("@/lib/store", () => ({ readVaultItemIndex: readIndex }));
import { queryVaultFolderRecords } from "./folder-record-query.server";

const location = { root: "/isolated/query-fixture", workspaceId: "workspace" };
const access = { allows: () => true, allowsFolder: async () => true };
const candidate = (index: number): VaultIndexCandidate => ({
  itemId: `item-${String(index).padStart(4, "0")}`,
  relativePath: `Source/Note ${index}.textpack`, revision: `revision-${index}`,
});
const row = (item: VaultIndexCandidate): VaultIndexedItem => ({
  ...item, title: "Note", body: "Preserved prose", markdown: "Preserved prose", fields: {},
  templateId: "texttext.note", templateVersion: 1, published: false,
  decisionTemplate: false, truncated: false,
});
const query = (items: VaultIndexCandidate[], modifiedDates: Record<string, number> = {}) =>
  queryVaultFolderRecords(location, { record_type: "note" }, { items, folderIdentities: [], modifiedDates }, access);

beforeEach(() => {
  readIndex.mockReset();
  // Model the production index's documented 500-candidate scan budget.
  readIndex.mockImplementation(async (_: unknown, candidates: VaultIndexCandidate[]) => ({
    rows: candidates.slice(0, 500).map(row), incomplete: candidates.length > 500,
  }));
});

describe("record query repeat identity and ordering", () => {
  it("calibrates identical input then preserves the bounded result across manifest enumeration", async () => {
    const items = Array.from({ length: 520 }, (_, index) => candidate(index));
    const modified = Object.fromEntries(items.map((item, index) => [item.itemId, index]));
    const first = await query(items, modified);
    expect(await query(items, modified)).toEqual(first);
    expect(await query([...items].reverse(), modified)).toEqual(first);
    expect(first.items).toHaveLength(500);
    expect(first.items[0].itemId).toBe("item-0519");
    expect(first.items.at(-1)?.itemId).toBe("item-0020");
    expect(first.incomplete).toBe(true);
    expect(items[0].itemId).toBe("item-0000");
  });

  it("uses stable identities for equal dates, retaining order after a path rename", async () => {
    const items = [candidate(3), candidate(1), candidate(2)];
    const original = await query(items);
    const renamed = await query([...items].reverse().map(item => ({ ...item, relativePath: `Elsewhere/${item.itemId}.textpack` })));
    expect(original.items.map(item => item.itemId)).toEqual(["item-0001", "item-0002", "item-0003"]);
    expect(renamed.items.map(item => item.itemId)).toEqual(original.items.map(item => item.itemId));
    expect(renamed.items.map(item => item.relativePath)).not.toEqual(original.items.map(item => item.relativePath));
  });

  it("authorizes source and items before they consume the bounded scan", async () => {
    const items = [candidate(1), candidate(2), { ...candidate(3), relativePath: "Other/Note.textpack" }];
    const manifest = { items, folderIdentities: [{ itemId: "source", relativePath: "Source" }] };
    const result = await queryVaultFolderRecords(location, { source_folder_id: "source" }, manifest,
      { ...access, allows: item => item.itemId !== "item-0002" });
    expect(result.items.map(item => item.itemId)).toEqual(["item-0001"]);
    expect(readIndex.mock.calls[0][1]).toEqual([items[0]]);
    readIndex.mockClear();
    expect(await queryVaultFolderRecords(location, { source_folder_id: "source" }, manifest,
      { ...access, allowsFolder: async () => false })).toEqual({ items: [], incomplete: false });
    expect(readIndex).not.toHaveBeenCalled();
  });
});
