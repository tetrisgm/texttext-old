import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES } from "@/lib/presentation/templates";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { boardItemDefault, createFolderViewPack, readFolderView, resolveFolderView, folderViewMembers, updateFolderViewPack, folderViewPath, folderDefaultPayload, readFolderItemDefault, exportFolderDesign, matchesPortableFolderDesign, parsePortableFolderDesign } from "./folder-view";
import { compileItemTypeBlueprint } from "@/lib/presentation/item-type-blueprint";
import { openPack } from "./pack";

const template = BUILTIN_TEMPLATES.find((entry) => entry.id === "texttext.gallery")!;
function fixture(folder = "Gallery") {
  const result = createFolderViewPack(folder, template);
  return openPack(result.bytes, result.path, "revision-1");
}

describe("file-backed folder views", () => {
  it("transfers column definitions and enum filters while excluding record-specific text and references", () => {
    const source = compileItemTypeBlueprint({
      name: "Project workflow",
      fields: [
        { id: "status", label: "Status", type: "enum", options: [{ value: "open", label: "Open" }] },
        { id: "source", label: "Source", type: "text" },
      ],
      collection: { layout: "board", groupBy: "status", views: [{
        id: "open", name: "Open", layout: "list", filters: [
          { field: "status", op: "eq", value: "open" },
          { field: "source", op: "contains", value: "private-note-id" },
        ],
      }] },
    }, { id: "portable-workflow" });
    const exported = exportFolderDesign({ ...source,
      item: { type: "text", bind: "content.title", role: "title", fallback: "https://private.test/source" },
      starter: { body: "private draft" },
      example: { title: "private title", body: "private contents", fields: { source: "https://private.test" }, tags: ["private-tag"] } });
    expect(exported).not.toContain("private");
    const imported = parsePortableFolderDesign(exported);
    expect(imported.collection.groupBy).toBe("content.fields.status");
    expect(imported.collection.views[0].filters).toEqual([{ field: "content.fields.status", op: "eq", value: "open" }]);
    const packed = createFolderViewPack("Separate project", imported);
    expect(readFolderView(openPack(packed.bytes, packed.path, "new").file)?.template).toEqual(imported);
  });
  it("exports a private design identity as a stable identity derived from public layout", () => {
    const privateId = "local.2b5924ef-0f74-4da4-a7fe-5b7f41d5376a";
    const alternateId = "local.d72c3af4-5bcd-4d09-8a6e-91fcc2206266";
    const source = { ...template, id: privateId, version: 4, starter: { body: "Private draft" } };
    const destination = { ...source, id: alternateId, version: 1, starter: { body: "Other private draft" } };
    const exported = exportFolderDesign(source);
    expect(exported).not.toContain(privateId.slice(6));
    expect(exported).not.toContain("Private draft");
    const portable = parsePortableFolderDesign(exported);
    expect(portable.id).toMatch(/^portable\.[0-9a-f]{64}$/);
    expect(portable.version).toBe(1);
    expect(exportFolderDesign(destination)).toBe(exported);
    expect(exportFolderDesign(portable)).toBe(exported);
    expect(parsePortableFolderDesign(JSON.stringify(source))).toEqual(portable);
    expect(matchesPortableFolderDesign(portable, destination, JSON.stringify(destination))).toBe(true);
    expect(matchesPortableFolderDesign(portable, source, JSON.stringify(destination))).toBe(false);
    expect(matchesPortableFolderDesign(portable, destination, JSON.stringify({ ...destination, name: "Different" }))).toBe(false);
  });
  it("creates a self-contained definition with a real identity and complete template", () => {
    const pack = fixture();
    const view = readFolderView(pack.file)!;
    expect(view.document.content.fields.texttextFolderView).toBe("v1");
    expect(view.template).toEqual(template);
    expect(pack.itemId).toBeTruthy();
    expect(fixture().itemId).not.toBe(pack.itemId);
    expect(resolveFolderView([pack.file], "Gallery")).toEqual(view);
    expect(resolveFolderView([pack.file], "")).toBeNull();
  });
  it("pins a portable board for new records using only the layout's initial status", () => {
    const source = compileItemTypeBlueprint({
      name: "Production",
      fields: [{
        id: "status", label: "Status", type: "enum",
        options: [{ value: "done", label: "Done" }, { value: "queued", label: "Queued" }],
        workflow: { initial: "queued", completed: ["done"], transitions: [{ from: "queued", to: "done" }] },
      }],
      starter: { body: "Private working copy", fields: { status: "done" } },
      collection: { layout: "board", groupBy: "status" },
    }, { id: "portable-production" });
    const portable = parsePortableFolderDesign(exportFolderDesign(source));
    const pack = createFolderViewPack("Second project", portable);
    const file = openPack(pack.bytes, pack.path, "revision-1").file;
    const view = readFolderView(file)!;
    const pinned = readFolderItemDefault(readFolderView({
      ...file, ...folderDefaultPayload(file, view, boardItemDefault(view.template)),
    }))?.template;
    expect(pinned?.id).toBe(portable.id);
    expect(pinned?.version).toBe(portable.version);
    expect(pinned?.starter).toEqual({ fields: { status: "queued" } });
    expect(exportFolderDesign(pinned!)).toBe(exportFolderDesign(portable));
    expect(boardItemDefault(template)).toBeNull();
  });
  it("never recognizes or hides an ordinary file by its name", () => {
    const pack = fixture();
    const plain = { ...pack.file, documentJSON: JSON.stringify(emptyDocumentSnapshot()) };
    expect(readFolderView(plain)).toBeNull();
    expect(readFolderView({ ...plain, documentJSON: "broken JSON" })).toBeNull();
    expect(folderViewMembers([plain], "Gallery")).toEqual([plain]);
    expect(resolveFolderView([], "Gallery")).toBeNull();
    expect(() => createFolderViewPack("Gallery", template, [plain])).toThrow("already occupies");
    expect(() => createFolderViewPack("Gallery", template, [{ path: "gallery/FOLDER VIEW.textpack" }])).toThrow("already occupies");
  });
  it("selects immediate members without mutating, renaming, or reidentifying them", () => {
    const pack = fixture(), view = readFolderView(pack.file)!;
    const member = Object.freeze({ path: "Gallery/Photo.textpack", title: "Photo", id: "original-id" });
    const children = Object.freeze([pack.file, member, { path: "Gallery/Nested/Photo.textpack" }, { path: "Other/Photo.textpack" }]);
    expect(folderViewMembers(children, "Gallery", view)).toEqual([member]);
    expect(folderViewMembers(children, "Gallery", view)[0]).toBe(member);
    expect(() => folderViewMembers(children, "Other", view)).toThrow("different folder");
  });
  it("rejects malformed recognized definitions, unmatched templates, and ambiguous views", () => {
    const pack = fixture();
    expect(() => readFolderView({ ...pack.file, templateJSON: null })).toThrow("missing");
    expect(() => readFolderView({ ...pack.file, templateJSON: "{}" })).toThrow();
    const document = JSON.parse(pack.file.documentJSON!);
    document.content.fields.texttextFolderView = "v2";
    expect(() => readFolderView({ ...pack.file, documentJSON: JSON.stringify(document) })).toThrow("unsupported");
    document.content.fields.texttextFolderView = "v1";
    document.presentation.template.id = "other";
    expect(() => readFolderView({ ...pack.file, documentJSON: JSON.stringify(document) })).toThrow("do not match");
    expect(() => resolveFolderView([pack.file, { ...pack.file, path: "Gallery/Alternate.textpack" }], "Gallery")).toThrow("multiple");
  });
  it("stages only the view file with its revision, preserving identity and opaque entries", () => {
    const pack = fixture();
    const opaque = new Uint8Array([1, 2, 3]);
    pack.entries[pack.prefix + "assets/cover.bin"] = opaque;
    pack.entries[pack.prefix + "extension.json"] = new TextEncoder().encode('{"keep":true}');
    pack.file.markdown += "\nAuthor-maintained explanation, with trailing spaces.  \n";
    pack.file.templateAuthoringSourceJSON = '{"obsolete":true}';
    pack.entries[pack.prefix + "template-source.json"] = new TextEncoder().encode(pack.file.templateAuthoringSourceJSON);
    const before = JSON.stringify(pack.file);
    const custom = { ...template, id: "custom.contact-sheet", collection: { ...template.collection, columns: 4 as const } };
    const update = updateFolderViewPack(pack, "revision-1", custom);
    const reopened = openPack(update.bytes, update.path, "revision-2");
    expect(update.path).toBe(pack.file.path);
    expect(update.expectedHash).toBe("revision-1");
    expect(reopened.itemId).toBe(pack.itemId);
    expect(reopened.file.markdown).toBe(pack.file.markdown);
    expect(JSON.parse(reopened.file.documentJSON!).content).toEqual(JSON.parse(pack.file.documentJSON!).content);
    expect(reopened.file.templateAuthoringSourceJSON).toBeNull();
    expect(reopened.entries[pack.prefix + "template-source.json"]).toBeUndefined();
    expect(readFolderView(reopened.file)?.template.collection.columns).toBe(4);
    expect(reopened.entries[pack.prefix + "assets/cover.bin"]).toEqual(opaque);
    expect(reopened.entries[pack.prefix + "extension.json"]).toEqual(pack.entries[pack.prefix + "extension.json"]);
    expect(JSON.stringify(pack.file)).toBe(before);
    expect(() => updateFolderViewPack(pack, "stale", custom)).toThrow("changed");
  });
  it("rejects paths outside an ordinary folder", () => {
    for (const path of ["../Other", "/absolute", "A//B", "A/./B", "A\\B", "A\u0000B"]) expect(() => folderViewPath(path)).toThrow();
    expect(folderViewPath("")).toBe("Folder view.textpack");
  });
  it("changes only the future-item default in the folder definition and rejects a stale revision", () => {
    const pack = fixture();
    pack.file.markdown += "\nAuthor-maintained appendix.  \n";
    const view = readFolderView(pack.file)!;
    const note = BUILTIN_TEMPLATES.find((entry) => entry.id === "texttext.note")!;
    const proposal = folderDefaultPayload(pack.file, view, note);
    const updated = readFolderView({ ...pack.file, ...proposal, hash: "revision-2" })!;
    expect(updated.template).toEqual(view.template);
    expect(updated.document.content.body).toBe(view.document.content.body);
    expect(readFolderItemDefault(updated)?.template).toEqual(note);
    expect(proposal.path).toBe(pack.file.path);
    expect(proposal.hash).toBe("revision-1");
    expect(proposal.markdown).toBe(pack.file.markdown);
    expect(proposal.templateJSON).toBe(pack.file.templateJSON);
    const removed = folderDefaultPayload({ ...pack.file, ...proposal, hash: "revision-2" }, updated, null);
    expect(readFolderItemDefault(readFolderView({ ...pack.file, ...removed, hash: "revision-3" })!)).toBeNull();
    expect(() => folderDefaultPayload({ ...pack.file, hash: "other" }, view, note)).toThrow("changed");
  });
});
