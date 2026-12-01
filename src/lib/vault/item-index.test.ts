import { describe, expect, it } from "vitest";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { validateTemplateDefinition, type TemplateDefinition } from "@/lib/presentation/schema";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { projectVaultItem } from "./item-index";

function projection(template: TemplateDefinition) {
  const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
  document.content.title = "Indexed item";
  const bytes = buildTextpack("Indexed item", { document, template,
    markdown: "---\ntextTextId: a6020830-e51e-428d-b45b-adb7d329dc34\ntitle: Indexed item\n---\n" });
  return projectVaultItem(bytes, "Indexed item.textpack", "x");
}

describe("item index template metadata", () => {
  it("classifies canonical decisions separately from board entries", () => {
    expect(projection(requireBuiltinTemplate("texttext.decision"))).toMatchObject({
      decisionTemplate: true,
    });
    const note = requireBuiltinTemplate("texttext.note");
    const board = validateTemplateDefinition({
      ...note, id: "workspace.task-board",
      collection: { ...note.collection, layout: "board", groupBy: "content.fields.stage" },
      fields: [...note.fields, { id: "stage", type: "enum", label: "Stage", semantic: "status",
        options: [{ value: "review", label: "Review" }, { value: "shipped", label: "Shipped" }],
        workflow: { initial: "review", completed: ["shipped"], transitions: [{ from: "review", to: "shipped" }] } }],
    });
    expect(projection(board)).toMatchObject({
      decisionTemplate: false, workflowStatusField: "stage", workflowCompleted: ["shipped"],
    });
  });
});
