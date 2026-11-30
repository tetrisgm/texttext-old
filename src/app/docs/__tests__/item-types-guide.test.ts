import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../item-types/page.tsx", import.meta.url), "utf8");
const copy = source.replace(/\s+/g, " ");
const presentation = readFileSync(new URL("../../../local-vault/FolderPresentation.tsx", import.meta.url), "utf8");
const library = readFileSync(new URL("../../../local-vault/LocalTemplateLibrary.tsx", import.meta.url), "utf8");
const editor = readFileSync(new URL("../../../components/document/UnifiedDocumentEditor.tsx", import.meta.url), "utf8");

describe("the item-type guide", () => {
  it("distinguishes applying a look from creating a separate document", () => {
    expect(editor).toContain("<span>Look</span>");
    for (const label of ["Apply look", "New from template"]) {
      expect(library).toContain(label);
      expect(copy).toContain(label);
    }
    expect(copy).toContain("keeps its content, assets, and links");
    expect(copy).toContain("keeps the version it was given");
  });

  it("covers the folder preview, guarded save and future-item default", () => {
    for (const label of ["Keep folder design", "Cancel preview", "Default for new items"]) {
      expect(presentation).toContain(label);
      expect(copy).toContain(label);
    }
    expect(copy).toContain("preview its current children");
  });

  it("covers portable folder designs and the supported agent connection guide", () => {
    for (const label of ["Export design", "Import design"]) {
      expect(presentation).toContain(label);
      expect(copy).toContain(label);
    }
    expect(copy).toContain("as a JSON file");
    expect(copy).toContain("before keeping it");
    expect(copy).toContain('href="/docs/ai"');
  });
});
