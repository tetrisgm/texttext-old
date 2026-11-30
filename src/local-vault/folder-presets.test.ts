import { describe, expect, it } from "vitest";
import { FOLDER_PRESETS } from "./folder-presets";
import { createFolderViewPack, exportFolderDesign, parsePortableFolderDesign, readFolderView } from "./folder-view";
import { openPack } from "./pack";

describe("ready-to-use folder designs", () => {
  it.each(FOLDER_PRESETS)("stores $name as a complete ordinary TextPack", (template) => {
    const created = createFolderViewPack("My collection", template);
    const pack = openPack(created.bytes, created.path, "new");
    expect(readFolderView(pack.file)?.template).toEqual(template);
    expect(template.collection.filters).toEqual([]);
  });
  it.each(["notes", "bookmarks", "gallery", "publication"])("preserves %s behavior in an exported design", surface => {
    const preset = FOLDER_PRESETS.find(template => template.collection.surface === surface)!;
    expect(parsePortableFolderDesign(exportFolderDesign(preset)).collection.surface).toBe(surface);
  });
  it("stores feed source and chronological sorting in the portable folder design", () => {
    const feed = FOLDER_PRESETS.find(template => template.name === "Feed reader")!;
    const restored = parsePortableFolderDesign(exportFolderDesign(feed));
    expect(restored.collection.sort).toEqual([{ field: "content.fields.publishedAt", direction: "desc" }]);
    expect(JSON.stringify(restored.collection.item)).toContain("content.fields.feedTitle");
    expect(restored.collection.filters).toEqual([]);
  });
  it("offers distinct reading, contact sheet and reference layouts", () => {
    expect(FOLDER_PRESETS.map((template) => template.collection.layout)).toEqual(expect.arrayContaining(["board", "list", "cards", "index"]));
    expect(FOLDER_PRESETS.find(template => template.name === "Contact sheet")?.collection.columns).toBe(4);
  });
});
