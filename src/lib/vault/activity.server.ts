import { createHash } from "node:crypto";
import { and, desc, eq, inArray, like, or, lt } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { actionAudit } from "@/lib/db/schema";
import { drainVaultMutationReceipts, mutateVaultDocument, readVaultRetainedTextpack, readVaultTextpack, readVaultTextpackIdentity } from "@/lib/store";
import { openPack } from "@/local-vault/pack";
import { readDocument, readTemplate } from "@/local-vault/model";
import { isDecisionTemplate } from "@/lib/documents/decision-supersession";
import { inverseTextChange } from "@/lib/agent-changes";
import { ACTIVITY_UNDO, ACTIVITY_WRITE, DECISION_CORRECTION, activityChanges, activityUndoMutation, readActivityRecord } from "./activity-record";
import { validVaultItemId } from "./folder-identity";

export type ActivityContext = {
  root: string; workspaceId: string; actorUserId: string;
  authorize: (itemId: string, path: string) => Promise<boolean>;
  signal?: AbortSignal;
};
const pageSize = 16;
const revisionLimit = 32 * 1024 * 1024;
const workspacePrefix = (workspaceId: string) => `${workspaceId}:`;
const validateId = (value: string) => /^(?:[0-9a-f]{8}-){1}(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

function itemFromTarget(workspaceId: string, value: string | null) {
  const prefix = workspacePrefix(workspaceId);
  const itemId = value?.startsWith(prefix) ? value.slice(prefix.length) : "";
  return validVaultItemId(itemId) ? itemId : null;
}
function document(bytes: Uint8Array, path: string, revision: string, itemId: string) {
  return readDocument(openPack(bytes, path, revision, itemId).file);
}
function sourceLink(value: unknown) {
  if (typeof value !== "string" || value.length > 1024) return undefined;
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* The source field may be ordinary text. */ }
  return undefined;
}
const safeOperation = (workspaceId: string, tag: string, id: string) =>
  createHash("sha256").update(JSON.stringify([workspaceId, tag, id])).digest("hex");

export async function listVaultActivity(context: ActivityContext, filter: { folder?: string; cursor?: { date: Date; id: string } }) {
  if (!db) throw new Error("Activity requires a database");
  const database = db;
  await drainVaultMutationReceipts(context);
  const cursor = filter.cursor;
  const raw = await database.select({ id: actionAudit.id, date: actionAudit.createdAt,
    target: actionAudit.targetId, metadata: actionAudit.inputSummary }).from(actionAudit)
    .where(and(eq(actionAudit.actionName, ACTIVITY_WRITE), like(actionAudit.targetId, workspacePrefix(context.workspaceId) + "%"),
      cursor ? or(lt(actionAudit.createdAt, cursor.date), and(eq(actionAudit.createdAt, cursor.date), lt(actionAudit.id, cursor.id))) : undefined))
    .orderBy(desc(actionAudit.createdAt), desc(actionAudit.id)).limit(pageSize + 1);
  const rows = raw.slice(0, pageSize);
  const undone = rows.length ? await database.select({ id: actionAudit.targetId }).from(actionAudit)
    .where(and(eq(actionAudit.actionName, ACTIVITY_UNDO), inArray(actionAudit.targetId, rows.map(row => row.id)))) : [];
  const reverted = new Set(undone.map(entry => entry.id));
  const targets = rows.flatMap(row => row.target ? [row.target] : []);
  const corrected = new Set(targets.length ? (await database.select({ target: actionAudit.targetId }).from(actionAudit)
    .where(and(eq(actionAudit.actionName, DECISION_CORRECTION), inArray(actionAudit.targetId, targets))))
    .map(row => row.target) : []);
  let budget = revisionLimit;
  const entries = [];
  for (const row of rows) {
    context.signal?.throwIfAborted();
    const itemId = itemFromTarget(context.workspaceId, row.target);
    const record = readActivityRecord(row.metadata);
    if (!itemId || !record) continue;
    const current = await readVaultTextpackIdentity({ ...context, itemId });
    if (!current || filter.folder && !current.relativePath.startsWith(filter.folder + "/") ||
        !await context.authorize(itemId, current.relativePath)) continue;
    const retained = async (revision: string) => {
      if (budget <= 0) return null;
      const bytes = await readVaultRetainedTextpack({ ...context, itemId, revision, maxBytes: budget });
      if (bytes) budget -= bytes.length;
      return bytes ? openPack(bytes, current.relativePath, revision, itemId).file : null;
    };
    let after = null, before = null, decision = false;
    try {
      const afterFile = await retained(record.afterRevision);
      if (afterFile) {
        after = readDocument(afterFile);
        decision = after.content.fields.texttextRecordType === "decision" || isDecisionTemplate(after.presentation.template.id);
        if (!decision) {
          try { decision = isDecisionTemplate(after.presentation.template.id, readTemplate(afterFile, after)); }
          catch { /* A missing look does not block comparison of the text. */ }
        }
      }
      const beforeFile = record.beforeRevision && await retained(record.beforeRevision);
      if (beforeFile) before = readDocument(beforeFile);
    } catch { /* An unreadable archive cannot provide a comparison. */ }
    const changes = before && after ? activityChanges(before, after) : [];
    const source = sourceLink(after?.content.fields.source ?? after?.content.fields.sourceUrl);
    const latest = await readVaultTextpackIdentity({ ...context, itemId });
    if (!latest || latest.revision !== current.revision || latest.relativePath !== current.relativePath ||
        !await context.authorize(itemId, latest.relativePath)) continue;
    entries.push({ id: row.id, itemId, date: row.date.toISOString(), name: record.name, path: current.relativePath,
      title: after?.content.title.slice(0, 300) || current.relativePath.split("/").at(-1) || "Document",
      action: record.beforeRevision ? "edited" as const : "created" as const, ...(source && { source }),
      changes: changes.map(({ field, before, after }) => {
        const span = inverseTextChange({ field: "body", before, after }, after);
        return { field, before: span.replacementText.slice(0, 1200), after: span.expectedText.slice(0, 1200) };
      }),
      reverted: reverted.has(row.id), canUndo: changes.length > 0 && !reverted.has(row.id),
      canCorrect: !corrected.has(row.target) && decision && after?.content.fields.texttextDecisionCorrection !== true,
      currentHash: current.revision });
  }
  const last = rows.at(-1);
  return { entries, cursor: raw.length > pageSize && last ? { date: last.date.toISOString(), id: last.id } : null };
}

export async function changeVaultActivity(context: ActivityContext, input: { id: string; action: "undo" | "correct"; expectedHash: string }) {
  if (!db) throw new Error("Activity requires a database");
  if (!validateId(input.id)) throw new Error("Activity entry is unavailable");
  const [row] = await db.select().from(actionAudit).where(and(eq(actionAudit.id, input.id), eq(actionAudit.actionName, ACTIVITY_WRITE))).limit(1);
  const itemId = itemFromTarget(context.workspaceId, row?.targetId ?? null);
  const record = readActivityRecord(row?.inputSummary ?? null);
  if (!itemId || !record) throw new Error("Activity entry is unavailable");
  const current = await readVaultTextpack({ ...context, itemId });
  if (!current || !await context.authorize(itemId, current.relativePath)) throw new Error("Activity entry is unavailable");
  const beforeCommit = async (path: string) => {
    if (!await context.authorize(itemId, path)) throw new Error("Activity access changed");
  };
  if (input.action === "correct") {
    return mutateVaultDocument({ ...context, itemId, actorType: "human", operationId: safeOperation(context.workspaceId, "correct", input.id),
      expectedRevision: input.expectedHash, mutation: {}, decisionCorrection: true, beforeCommit });
  }
  const [reverted] = await db.select({ result: actionAudit.outputSummary }).from(actionAudit)
    .where(and(eq(actionAudit.actionName, ACTIVITY_UNDO), eq(actionAudit.targetId, input.id))).limit(1);
  if (reverted) return { status: "already_reverted" as const };
  if (current.revision !== input.expectedHash || !record.beforeRevision) throw new Error("Read the latest item before undoing");
  const earlier = await readVaultRetainedTextpack({ ...context, itemId, revision: record.beforeRevision, maxBytes: revisionLimit });
  const later = earlier && await readVaultRetainedTextpack({ ...context, itemId, revision: record.afterRevision, maxBytes: revisionLimit - earlier.length });
  if (!earlier || !later) throw new Error("This edit's retained revisions are unavailable");
  const previous = document(earlier, current.relativePath, record.beforeRevision, itemId);
  const accepted = document(later, current.relativePath, record.afterRevision, itemId);
  const live = document(current.bytes, current.relativePath, current.revision, itemId);
  const mutation = activityUndoMutation(previous, accepted, live);
  if (!mutation.revertChanges?.length && !mutation.fields) throw new Error("This edit has no text changes that can be undone");
  return mutateVaultDocument({ ...context, itemId, actorType: "human", operationId: safeOperation(context.workspaceId, "undo", input.id),
    expectedRevision: input.expectedHash, mutation, undoActivityId: input.id, beforeCommit });
}
