import { describe, expect, it } from "vitest";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { openPack } from "./pack";
import { readDocument } from "./model";
import { BUILTIN_TEMPLATES } from "@/lib/presentation/templates";
import { customTemplateStarterPack, templateStarterDocument } from "./template-starter";

describe("custom template creation", () => {
  it("seeds explicit starter writing and fields without copying preview content", () => {
    const source = emptyDocumentSnapshot(); source.content.body = "Private source writing";
    const template = { ...BUILTIN_TEMPLATES.find(value => value.id === "texttext.note")!, starter: { title: "Research", body: "## Findings\n\n## Questions\n\n## Sources", fields: { category: "Research" } } };
    const created = templateStarterDocument(source, template);
    expect(created.content).toMatchObject({ title: "Research", body: template.starter.body, fields: { category: "Research" }, assets: [], tags: [] });
    expect(source.content.body).toBe("Private source writing");
    expect(templateStarterDocument(source, { ...template, starter: undefined }).content.body).toBe("");
    // Edits/reopening use the saved snapshot; seeding never mutates it by reference.
    created.content.body = "User replaces the starter";
    expect(template.starter.body).toContain("Findings");
  });
  it("packages referenced starter images without copying the source record or unrelated assets", () => {
    const template = { ...BUILTIN_TEMPLATES.find(value => value.id === "texttext.note")!,
      starter: { title: "New note", body: "![diagram](assets/diagram.png)", fields: {} } };
    const source = { path: "Templates/Demo.textpack", hash: "f".repeat(64), markdown: "Private demo writing",
      assets: [{ filename: "diagram.png", data: "AQID", contentType: "image/png" },
        { filename: "private.png", data: "AgME", contentType: "image/png" }] };
    const prepared = customTemplateStarterPack(source, template);
    const result = openPack(prepared.bytes, "Research/New note.textpack", "");
    expect(readDocument(result.file).content.body).toBe(template.starter.body);
    expect(result.file.markdown).not.toContain(source.markdown);
    expect(Object.keys(result.entries).filter(path => path.includes("/assets/"))).toEqual(["Document.textbundle/assets/diagram.png"]);
  });
});
