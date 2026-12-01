import { createHash } from "node:crypto";
import type { WorkspaceToolInput } from "@/lib/ai/tools";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";
import { validateTemplateDefinition } from "@/lib/presentation/schema";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { mutateVaultDocument, readVaultTextpack, writeVaultTextpack } from "@/lib/store";
import { readVaultPublicationFromPack } from "./publication";

type Input = WorkspaceToolInput<"remember">;
type RecordType = Input["type"];
type RecordStatus = NonNullable<Input["status"]>;
const statuses: Record<RecordType, readonly RecordStatus[]> = {
  decision: ["accepted", "proposed", "declined"],
  task: ["todo", "in-progress", "done", "archived"],
  source: ["active", "archived"],
  instruction: ["active", "archived"],
  session_note: ["active", "archived"],
};
const fields = {
  type: "texttextRecordType",
  project: "projectId",
  topic: "topicKey",
} as const;
const heading: Record<RecordType, string> = {
  decision: "Decision", task: "Task", source: "Source", instruction: "Instruction", session_note: "Session note",
};
const digest = (parts: readonly string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// Decisions use the status vocabulary recognized by canonical decision history.
function statusField(type: RecordType, status: RecordStatus) {
  return type === "decision" ? ({ accepted: "adopted", proposed: "open", declined: "declined" } as Record<string, string>)[status] : status;
}

function recordTemplate(type: RecordType) {
  const note = requireBuiltinTemplate("texttext.note");
  const options = statuses[type].map(value => ({ value: statusField(type, value), label: value.replace("-", " ") }));
  return validateTemplateDefinition({
    ...note, id: "texttext.project-record." + type.replace("_", "-"), name: heading[type],
    fields: [
      { id: "statement", label: "Statement", type: "richtext", maxLength: 2000 },
      { id: "reason", label: "Reason", type: "richtext", maxLength: 2000 },
      { id: "source", label: "Source", type: "url" },
      { id: "status", label: type === "decision" ? "Decision status" : "Status", type: "enum", semantic: "status", options,
        ...(type === "task" && { workflow: { initial: "todo", completed: ["done", "archived"],
          transitions: ["todo", "in-progress", "done", "archived"].flatMap(from =>
            ["todo", "in-progress", "done", "archived"].filter(to => to !== from).map(to => ({ from, to })),
          ) } }),
      },
    ],
    item: {
      type: "stack", gap: "md", children: [
        { type: "text", bind: "content.title", role: "title" },
        { type: "badge", bind: "content.fields.status", variant: "pill" },
        { type: "prose", bind: "content.fields.statement" },
        { type: "prose", bind: "content.fields.reason", showWhen: "content.fields.reason" },
        { type: "facts", variant: "table", entries: [{ bind: "content.fields.source", label: "Source" }] },
        { type: "prose", bind: "content.body" },
      ],
    },
    ...(type === "decision" || type === "task" ? { collection: { ...note.collection, layout: "board", groupBy: "content.fields.status" } } : {}),
  });
}

type Context = {
  root: string;
  workspaceId: string;
  actorUserId: string;
  actorType: "external_agent" | "human";
  receiptOnly: boolean;
  folder: string;
  shared?: { projectId: string; connectionName: string; subagent?: string };
  authorize: (itemId: string, path: string) => Promise<void>;
};

export function projectMemoryRecordId(workspaceId: string, userId: string, input: Pick<Input, "project_id" | "type" | "topic_key">) {
  const seed = digest(["project-memory-record-v1", workspaceId, userId, input.project_id, input.type, input.topic_key]);
  return `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-8${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
}

export function sharedMemoryOperationId(userId: string, projectId: string, idempotencyKey: string) {
  return digest(["remember-shared-v1", userId, projectId, idempotencyKey]);
}

export function sharedProjectMemoryRecordId(workspaceId: string, input: Pick<Input, "project_id" | "type" | "topic_key">) {
  return projectMemoryRecordId(workspaceId, "shared-project-memory", input);
}

export function validateProjectMemoryRecord(input: Input) {
  if (input.status && !statuses[input.type].includes(input.status)) throw new Error("This status does not belong to the record type.");
}

export async function rememberProjectRecord(input: Input, context: Context) {
  validateProjectMemoryRecord(input);
  const { folder, authorize, shared, ...location } = context;
  if (shared && !["decision", "task", "instruction"].includes(input.type)) {
    throw new Error("Save sources and session notes to your private notebook.");
  }
  const itemId = shared ? sharedProjectMemoryRecordId(context.workspaceId, input)
    : projectMemoryRecordId(context.workspaceId, context.actorUserId, input);
  const operationId = shared ? sharedMemoryOperationId(context.actorUserId, input.project_id, input.idempotency_key)
    : digest(["remember-v1", context.actorUserId, input.idempotency_key]);
  const template = recordTemplate(input.type);
  const expectedPath = `${folder}/${heading[input.type]} ${itemId}.textpack`;
  const update = input.if_match_hash !== undefined;
  const patch = {
    statement: input.statement,
    ...(input.reason !== undefined && { reason: input.reason }),
    ...(input.source !== undefined && { source: input.source }),
    ...(input.status !== undefined && { status: statusField(input.type, input.status) }),
  };
  if (update) {
    const current = await readVaultTextpack({ ...location, itemId });
    if (!current) throw new Error("Read the existing project record before revising it.");
    await authorize(itemId, current.relativePath);
    if (readVaultPublicationFromPack(current.bytes)) throw new Error("This project record is published.");
    // A mismatched base can still be a lost response. Let the write journal
    // return that receipt or reject the stale base without applying a mutation.
    if (current.revision === input.if_match_hash) {
      const pack = openPack(current.bytes, current.relativePath, current.revision, itemId).file;
      const document = readDocument(pack);
      if (shared && (document.content.fields.texttextSharedMemory !== true ||
        !document.content.fields.texttextSharedAuthor)) {
        throw new Error("Only the original author can revise this shared topic through memory.");
      }
      if (document.presentation.template.id !== template.id ||
          document.content.fields[fields.type] !== input.type || document.content.fields[fields.project] !== input.project_id ||
          document.content.fields[fields.topic] !== input.topic_key || (document.content.fields.supersededBy || document.content.fields.texttextDecisionCorrection === true)) {
        throw new Error("This item cannot be revised as the current project record.");
      }
    }
    return mutateVaultDocument({ ...location, itemId, operationId, expectedRevision: input.if_match_hash!,
      mutation: { fields: patch }, ...(shared && { sharedMemoryProjectId: shared.projectId }), beforeCommit: path => authorize(itemId, path) });
  }

  await authorize(itemId, expectedPath);
  const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
  document.content.title = input.topic_key.replace(/[._-]+/g, " ");
  document.content.fields = {
    [fields.type]: input.type, [fields.project]: input.project_id, [fields.topic]: input.topic_key,
    status: statusField(input.type, statuses[input.type][0]), ...patch,
    ...(shared && { texttextSharedMemory: true, texttextSharedAuthor: context.actorUserId,
      texttextSharedConnection: shared.connectionName, ...(shared.subagent && { texttextSharedSubagent: shared.subagent }) }),
  };
  const markdown = `---\ntextTextId: ${itemId}\ntitle: ${JSON.stringify(document.content.title)}\n---\n`;
  return writeVaultTextpack({ ...location, itemId, relativePath: expectedPath, operationId, baseRevision: null,
    bytes: buildTextpack("Document", { document, markdown, template }), projectMemoryCreation: !shared,
    ...(shared && { sharedMemoryProjectId: shared.projectId }),
    beforeCommit: path => authorize(itemId, path) });
}
