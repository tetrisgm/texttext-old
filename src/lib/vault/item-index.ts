import { strFromU8, unzipSync } from "fflate";
import { readDocument, readTemplate } from "@/local-vault/model";
import { isDecisionTemplate } from "@/lib/documents/decision-supersession";
import type { DocumentSnapshot } from "@/lib/documents/model";
import { PROJECTION_BASELINE_ENTRY } from "@/lib/documents/projection-baseline";
import { readVaultPublicationFromPack } from "./publication";

export type VaultIndexProjection = {
  title: string;
  body: string;
  markdown: string;
  fields: DocumentSnapshot["content"]["fields"];
  templateId: string;
  templateVersion: number;
  published: boolean;
  decisionTemplate: boolean;
  workflowStatusField?: string;
  workflowCompleted?: string[];
  truncated: boolean;
};

const MAX_TEXT_LENGTH = 32 * 1024;
const MAX_FIELDS_BYTES = 16 * 1024;

export function projectVaultItem(bytes: Uint8Array, path: string, revision: string): VaultIndexProjection | null {
  let expanded = 0;
  const entries = unzipSync(bytes, { filter(entry) {
    if (!["text.md", "document.json", "template.json", PROJECTION_BASELINE_ENTRY].includes(entry.name.split("/").at(-1)!)) return false;
    expanded += entry.originalSize;
    if (expanded > 8 * 1024 * 1024) throw new Error("TextPack metadata exceeds index limits");
    return true;
  } });
  const names = Object.keys(entries).filter(name => name.split("/").at(-1) === "text.md");
  if (names.length !== 1) return null;
  const prefix = names[0].slice(0, -"text.md".length);
  const read = (name: string) => entries[prefix + name] ? strFromU8(entries[prefix + name]) : null;
  const markdown = read("text.md")!;
  const file = { path, hash: revision, markdown, documentJSON: read("document.json"),
    templateJSON: read("template.json"), projectionJSON: read(PROJECTION_BASELINE_ENTRY) };
  const document = readDocument(file);
  let decisionTemplate = isDecisionTemplate(document.presentation.template.id);
  let workflowStatusField: string | undefined;
  let workflowCompleted: string[] | undefined;
  try {
    const template = readTemplate(file, document);
    const group = template.collection.layout === "board" ? template.collection.groupBy : undefined;
    decisionTemplate = isDecisionTemplate(document.presentation.template.id, template);
    const status = template.fields.find(field => field.type === "enum" && !field.multiple &&
      (group ? group === `content.fields.${field.id}` : field.semantic === "status"));
    if (status?.type === "enum") {
      workflowStatusField = status.id;
      workflowCompleted = status.workflow?.completed;
    }
  } catch { /* A document can remain searchable when its look is unavailable. */ }
  const trim = (text: string, limit: number) => text.slice(0, limit).replace(/[\u0000\uD800-\uDFFF]/gu, "");
  const fields: VaultIndexProjection["fields"] = {};
  let fieldBytes = 0;
  let truncated = markdown.length > MAX_TEXT_LENGTH || document.content.body.length > MAX_TEXT_LENGTH ||
    document.content.title.length > 300 || [markdown, document.content.body, document.content.title]
      .some(text => /[\u0000\uD800-\uDFFF]/u.test(text));
  // Prioritize scalar data used by memory and workflow even in documents with
  // large custom fields.
  const prioritized = new Set(["texttextRecordType", "texttextDecisionCorrection", "texttextSharedMemory", "texttextSharedAuthor", "texttextSharedConnection", "texttextSharedSubagent", "projectId", "topicKey", "statement", "status", "supersededBy", "reason", "source", "sourceUrl"]);
  const keys = Object.keys(document.content.fields).sort((a, b) => Number(prioritized.has(b)) - Number(prioritized.has(a)));
  for (const key of keys) {
    const value = document.content.fields[key];
    const field = JSON.stringify([key, value]);
    const size = Buffer.byteLength(field);
    if (fieldBytes + size > MAX_FIELDS_BYTES || /\\u(?:0000|d[89a-f][0-9a-f]{2})/i.test(field)) { truncated = true; continue; }
    fields[key] = value;
    fieldBytes += size;
  }
  return { title: trim(document.content.title, 300), body: trim(document.content.body, MAX_TEXT_LENGTH),
    markdown: trim(markdown, MAX_TEXT_LENGTH), fields, templateId: document.presentation.template.id,
    templateVersion: document.presentation.template.version, published: Boolean(readVaultPublicationFromPack(bytes)),
    decisionTemplate, ...(workflowStatusField && { workflowStatusField }),
    ...(workflowCompleted && { workflowCompleted }), truncated };
}
