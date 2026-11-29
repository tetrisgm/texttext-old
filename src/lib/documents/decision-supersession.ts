import type { TemplateDefinition } from "@/lib/presentation/schema";

export function isDecisionTemplate(templateId: string, template?: TemplateDefinition) {
  if (templateId === "texttext.decision") return true;
  if (!template || template.id !== templateId || template.collection.groupBy !== "content.fields.status") return false;
  const status = template.fields.find(field => field.id === "status");
  return status?.type === "enum" && status.label === "Decision status" &&
    status.options.map(option => option.value).sort().join(",") === "adopted,declined,open";
}

export type DecisionReference = { id: string; path: string; title: string; hash: string };
export type DecisionHistory = {
  previous: DecisionReference[];
  next: DecisionReference | null;
  current: DecisionReference | null;
  candidates: DecisionReference[];
  hash: string;
  canSupersede: boolean;
};
