import { setAccountProjectMemoryInTransaction } from "./vault/account-project-memory";
import { applyVaultItemIndexReceipt, deleteVaultItemIndexRows, indexProjection, rankIndexedVaultItems, readIndexedVaultItems, type VaultIndexCandidate } from "./vault/item-index.server";
import { ACTIVITY_UNDO, ACTIVITY_WRITE, DECISION_CORRECTION, vaultActivityReceiptId } from "./vault/activity-record";
export { readNotebookInstructions, saveNotebookInstructions, NotebookInstructionsError, projectNotebookPath, readProjectMemoryPreference, saveProjectMemoryPreference } from "./vault/notebook-instructions.server";
import { coordinateFolderMove, previewFolderMoveMetadata, verifyFolderCaseUncommitted } from "./vault/folder-move-metadata";
import { folderMovePlanHash, type planFolderMove } from "@/sync/engine/folder-move-plan";
import { freezeFolderMoveReview } from "./vault/folder-move-review";
import type { FolderMoveIntent } from "@/sync/engine/folder-move-operation";
import { provisionFileWorkspace } from "@/lib/vault/provision-workspace";
import { validatedLookSource } from "./presentation/template-library";
import { searchVaultMarkdown, searchVaultPack } from "./vault/pack-search.server";
import { folderPagePath } from "@/local-vault/folder-page";
import { buildTextpack } from "./github/textpack";
// Fresh file vault access shares the application's content boundary. Callers
// must authorize the workspace and supply its trusted server root first.
import {
  createVaultTemplate as createDirectoryTemplate,
  retireVaultTemplate as retireDirectoryTemplate,
  setVaultFolderTemplate as setDirectoryFolderTemplate,
  createVaultFolder as createDirectoryFolder,
  readVaultProjectFolder as readDirectoryProjectFolder,
  resolveVaultProjectBinding as resolveDirectoryProjectBinding,
  resolveVaultProjectBindingId as resolveDirectoryProjectBindingId,
  vaultProjectFolderUnpublished as directoryProjectFolderUnpublished,
  bindVaultProject as bindDirectoryProject,
  listVaultProjectBindings as listDirectoryProjectBindings,
  vaultProjectFolderMatches as directoryProjectFolderMatches,
  vaultProjectNotebookFolder as directoryProjectNotebookFolder,
  moveVaultFolder as moveDirectoryFolder,
  moveVaultFolderCase as moveDirectoryFolderCase,
  recoverVaultFolderCase as recoverDirectoryFolderCase,
  folderCaseRequestHash,
  boardMoveStatusDigest,
  readVaultTextpack as readDirectoryTextpack,
  readVaultRetainedTextpack as readDirectoryRetainedTextpack,
  drainVaultMutationReceipts as drainDirectoryMutationReceipts,
  readVaultTextpackPath as readDirectoryTextpackPath,
  readVaultTextpackIdentity as readDirectoryTextpackIdentity,
  readVaultCollaboration as readDirectoryCollaboration,
  readVaultPresence as readDirectoryPresence,
  mutateVaultItemComments as mutateDirectoryItemComments,
  mutateVaultPublication as mutateDirectoryPublication,
  joinVaultPresence as joinDirectoryPresence,
  updateVaultPresence as updateDirectoryPresence,
  leaveVaultPresence as leaveDirectoryPresence,
  pushVaultCollaboration as pushDirectoryCollaboration,
  mutateVaultDocument as mutateDirectoryDocument,
  advanceVaultPassage as advanceDirectoryPassage,
  stopVaultPassage as stopDirectoryPassage,
  waitVaultCollaboration as waitDirectoryCollaboration,
  readVaultTemplate as readDirectoryTemplate,
  listVaultRecovery as listDirectoryRecovery,
  readVaultRecovery as readDirectoryRecovery,
  listVaultFolderViews as listDirectoryFolderViews,
  listVaultKeptFeedEntries as listDirectoryKeptFeedEntries,
  listVaultReadFeedEntries as listDirectoryReadFeedEntries,
  listVaultTextpacks as listDirectoryTextpacks,
  waitVaultTextpacks as waitDirectoryTextpacks,
  moveVaultTextpack as moveDirectoryTextpack,
  moveVaultFinderFolder as moveDirectoryFinderFolder,
  promoteVaultPage as promoteDirectoryPage,
  deleteVaultTextpack as deleteDirectoryTextpack,
  trashVaultFolder as trashDirectoryFolder,
  restoreVaultFolder as restoreDirectoryFolder,
  listVaultFolderTrash as listDirectoryFolderTrash,
  restoreVaultTextpack as restoreDirectoryTextpack,
  listVaultTrash as listDirectoryTrash,
  writeVaultTextpack as writeDirectoryTextpack,
  writeVaultBinaryEntry as writeDirectoryBinaryEntry,
  type VaultLocation,
  type VaultWrite,
  type VaultMutationReceipt,
  type VaultEntryMutation,
} from "./vault/server-store";
import { readVaultItemCommentsFromPack, type VaultCommentActor, type VaultCommentMutation } from "./vault/item-comments";
import { publishedVaultAsset, publishedVaultView, readVaultPublicationFromPack } from "./vault/publication";
export { VaultBusyError, VaultBinaryEntryConflictError, VaultCollaborationEpochError, VaultCollaborationRecoveryError, VaultPresenceSessionError } from "./vault/server-store";
export type { VaultPresencePeer } from "./vault/server-store";
export type { VaultLocation, VaultWrite, VaultWriteResult, VaultEntryMutation, VaultEntryResult } from "./vault/server-store";
import { documentFromStarter } from "./documents/starter";
import { agentTextChanges } from "@/lib/agent-changes";
import type { TimelineFilter, TimelinePage } from "@/lib/workspace/timeline";
import { retentionHolds, vaultPersonalRead } from "./db/schema";
import { agentChangeContext } from "@/lib/agent-change-context.server";
import { agentChangeCte } from "@/lib/agent-change-sql.server";
import { agentChanges } from "./db/schema";
// Content access for the app. This is the ONLY content access point: routes and
// the editor go through here. Postgres (Drizzle + Neon) is the sole backing
// store; the demo seed that once served every read path without a database was
// removed 2026-08-14, so a missing DATABASE_URL now fails loudly instead of
// quietly serving fixture content.

const NO_DATABASE = "TextText requires DATABASE_URL";

function folderMoveCoordinator(root: string) {
  return { onReceipt: recordVaultReceipt, onFolderMove: (intent: FolderMoveIntent, phase: "reserve" | "complete" | "abort") => coordinateFolderMove(root, intent, phase) };
}

function vaultActivityActor(actorUserId: string, actorType: string): VaultLocation["activityActor"] {
  const actor = agentChangeContext.getStore();
  if (actorType === "human" || actor?.userId !== actorUserId) return undefined;
  const name = actor.connectionName?.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 120);
  return { name: name || (actor.actorType === "ai" ? "Workspace assistant" : "Connected agent") };
}

// The file receipt is a durable audit outbox. Deterministic audit IDs let a
// restarted writer replay it without duplicate audit rows or stale index updates.
async function recordVaultReceipt(receipt: VaultMutationReceipt, readAcceptedBytes?: () => Promise<Uint8Array | null>): Promise<void> {
  if (!db) throw new Error(NO_DATABASE);
  const id = vaultActivityReceiptId(receipt.workspaceId, receipt.operationId);
  const result = receipt.result;
  if ("trashId" in result) {
    await db.transaction(async tx => {
      const inserted = await tx.insert(actionAudit).values({
        id, actorUserId: receipt.actorUserId, actorType: receipt.actorType,
        actionName: result.status === "folder_trashed" ? "vault.folder.trash" : "vault.folder.restore",
        targetType: "folder", targetId: `${receipt.workspaceId}:${result.folderId}`,
        inputSummary: `operation ${receipt.operationId}`, outputSummary: `folder ${result.relativePath}`,
      }).onConflictDoNothing({ target: actionAudit.id }).returning({ id: actionAudit.id });
      if (inserted.length && receipt.trashedItemIds) await deleteVaultItemIndexRows(tx, receipt.workspaceId, receipt.trashedItemIds);
    });
    return;
  }
  await db.transaction(async tx => {
    const activityAction = receipt.activity ? ACTIVITY_WRITE : receipt.undoActivityId ? ACTIVITY_UNDO : receipt.decisionCorrection ? DECISION_CORRECTION : undefined;
    const inserted = await tx.insert(actionAudit).values({
      id,
      actorUserId: receipt.actorUserId,
      actorType: receipt.actorType,
      actionName: activityAction ?? receipt.actionName ?? ({ written: "vault.write", conflict: "vault.preserve_conflict", moved: "vault.move", deleted: "vault.delete", restored: "vault.restore", folder_created: "vault.folder.create", folder_moved: "vault.folder.move" })[result.status],
      targetType: receipt.undoActivityId ? "agent_change" : (result.status === "folder_created" || result.status === "folder_moved") ? "folder" : "item",
      targetId: receipt.undoActivityId ?? ((result.status === "folder_created" || result.status === "folder_moved") ? `${receipt.workspaceId}:${result.relativePath}` : receipt.actionName || activityAction ? `${receipt.workspaceId}:${result.itemId}` : result.itemId),
      inputSummary: receipt.activity ? JSON.stringify({ ...receipt.activity, afterRevision: "revision" in result ? result.revision : null }) : `operation ${receipt.operationId}${receipt.boardMoves?.length ? ` workflow ${receipt.boardMoves.join(" ")}` : ""}`,
      outputSummary: (result.status === "folder_created" || result.status === "folder_moved") ? `folder ${result.relativePath}` : `revision ${result.revision ?? "none"}`,
    }).onConflictDoNothing({ target: actionAudit.id }).returning({ id: actionAudit.id });
    if (!inserted.length || !(result.status === "written" || result.status === "restored" || result.status === "deleted")) return;
    const bytes = await readAcceptedBytes?.();
    const projection = bytes && result.revision ? indexProjection(bytes, result.relativePath, result.revision) : null;
    if (result.revision && (bytes || result.status === "deleted")) {
      await applyVaultItemIndexReceipt(tx, receipt.workspaceId, result.itemId, result.revision, projection, result.status === "deleted");
    }
  });
}

export async function readVaultHumanBoardMoveTimes(
  workspaceId: string,
  items: { id: string; field: string; value: string }[],
) {
  if (!db) throw new Error(NO_DATABASE);
  if (!items.length) return new Map<string, string>();
  const digests = new Map(items.map(({ id, field, value }) =>
    [`${workspaceId}:${id}`, boardMoveStatusDigest(field, value)]));
  const rows = await db.selectDistinctOn([actionAudit.targetId], {
    target: actionAudit.targetId, summary: actionAudit.inputSummary, time: actionAudit.createdAt,
  }).from(actionAudit).where(and(
    eq(actionAudit.actionName, "vault.board.move"), eq(actionAudit.actorType, "human"),
    eq(actionAudit.targetType, "item"), inArray(actionAudit.targetId, [...digests.keys()]),
  )).orderBy(actionAudit.targetId, desc(actionAudit.createdAt), desc(actionAudit.id));
  const times = new Map<string, string>();
  for (const { target, summary, time } of rows) {
    if (!target || !summary) continue;
    const digest = digests.get(target);
    if (digest && summary.split(" workflow ")[1]?.split(" ").includes(digest)) {
      times.set(target.slice(workspaceId.length + 1), time.toISOString());
    }
  }
  return times;
}

export function writeVaultTextpack(input: Omit<VaultWrite, "onReceipt" | "audit" | "feedSnapshot"> & {
  actorUserId: string;
  actorType: "human" | "external_agent";
}) {
  if (!db) throw new Error(NO_DATABASE);
  return writeDirectoryTextpack({ ...input,
    audit: { actorUserId: input.actorUserId, actorType: input.actorType },
    ...folderMoveCoordinator(input.root), activityActor: vaultActivityActor(input.actorUserId, input.actorType),
  });
}

export function writeVaultFeedSnapshot(input: Omit<VaultWrite, "onReceipt" | "audit" | "feedSnapshot"> & {
  actorUserId: string;
  feedSnapshot: NonNullable<VaultWrite["feedSnapshot"]>;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return writeDirectoryTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: "external_agent" }, ...folderMoveCoordinator(input.root) });
}

/** Page the active canonical workspaces without opening any private files here. */
export async function listVaultFeedPollWorkspaces(after?: string) {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db.select({ workspaceId: blogs.id, actorUserId: blogs.ownerId }).from(blogs)
    .where(and(isNull(blogs.deletedAt), isNotNull(blogs.ownerId), after ? gt(blogs.id, after) : undefined))
    .orderBy(blogs.id).limit(8);
  return rows.flatMap(row => row.actorUserId ? [{ ...row, actorUserId: row.actorUserId }] : []);
}

export async function isVaultFeedPollOwner(workspaceId: string, actorUserId: string) {
  if (!db) return false;
  const [workspace] = await db.select({ id: blogs.id }).from(blogs)
    .where(and(eq(blogs.id, workspaceId), eq(blogs.ownerId, actorUserId), isNull(blogs.deletedAt))).limit(1);
  return Boolean(workspace);
}

export function writeVaultBinaryEntry(input: Omit<Parameters<typeof writeDirectoryBinaryEntry>[0], "onReceipt" | "audit"> & {
  actorUserId: string; actorType: "human" | "external_agent";
}) {
  if (!db) throw new Error(NO_DATABASE);
  return writeDirectoryBinaryEntry({ ...input,
    audit: { actorUserId: input.actorUserId, actorType: input.actorType },
    ...folderMoveCoordinator(input.root),
  });
}

export function readVaultCollaboration(input: Omit<VaultLocation, "onReceipt"> & { itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryCollaboration({ ...input, ...folderMoveCoordinator(input.root) });
}
export function readVaultPresence(input: Omit<VaultLocation, "onReceipt"> & { itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryPresence({ ...input, ...folderMoveCoordinator(input.root) });
}
export async function listVaultItemComments(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; limit?: number; after?: string | null;
}) {
  if (!db) throw new Error(NO_DATABASE);
  const item = await readDirectoryTextpack({ ...input, ...folderMoveCoordinator(input.root) });
  return item ? { ...readVaultItemCommentsFromPack(item.bytes, input.itemId, input.limit, input.after),
    relativePath: item.relativePath, revision: item.revision } : null;
}
export function mutateVaultItemComments(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; operationId: string; mutation: VaultCommentMutation; actor: VaultCommentActor;
  beforeCommit?: (relativePath: string) => Promise<void>; signal?: AbortSignal;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return mutateDirectoryItemComments({ ...input, ...folderMoveCoordinator(input.root) });
}
export async function readVaultPublication(input: Omit<VaultLocation, "onReceipt"> & { itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  const item = await readDirectoryTextpack({ ...input, ...folderMoveCoordinator(input.root) });
  return item ? { itemId: input.itemId, relativePath: item.relativePath, revision: item.revision,
    publication: readVaultPublicationFromPack(item.bytes) } : null;
}
export function mutateVaultPublication(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; operationId: string; baseRevision: string; published: boolean;
  actorUserId: string; actorType: "human" | "external_agent";
  beforeCommit?: (relativePath: string) => Promise<void>; signal?: AbortSignal;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return mutateDirectoryPublication({ ...input,
    audit: { actorUserId: input.actorUserId, actorType: input.actorType },
    ...folderMoveCoordinator(input.root) });
}
/** Public file-vault reads use only the current TextPack and its explicit marker.
 * The private archive, comments, source metadata and unbound fields never leave
 * the store. Every request rechecks the live workspace and current pack. */
export async function readPublicVaultItem(input: { workspaceId: string; itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root || !await getVaultWorkspaceIdentity(input.workspaceId)) return null;
  const item = await readDirectoryTextpack({ root, ...input, ...folderMoveCoordinator(root) });
  if (!item) return null;
  try { return publishedVaultView(item.bytes, input.workspaceId, input.itemId); }
  catch { return null; }
}
export async function readPublicVaultAsset(input: { workspaceId: string; itemId: string; assetPath: string }) {
  if (!db) throw new Error(NO_DATABASE);
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root || !await getVaultWorkspaceIdentity(input.workspaceId)) return null;
  const item = await readDirectoryTextpack({ root, workspaceId: input.workspaceId, itemId: input.itemId, ...folderMoveCoordinator(root) });
  if (!item) return null;
  try { return publishedVaultAsset(item.bytes, input.workspaceId, input.itemId, input.assetPath); }
  catch { return null; }
}
type PresenceIdentity = {
  itemId: string; clientId: string; principal: string; epoch: number;
  awarenessClientId: number; sessionExpiresAt: number; userName: string;
  color: string; role: "editor" | "viewer";
  beforeCommit?: (relativePath: string) => Promise<void>;
};
export function joinVaultPresence(input: Omit<VaultLocation, "onReceipt"> & PresenceIdentity & { recentActivity?: { kind: "read" | "edit"; revision: string; awareness: string | null } }) {
  if (!db) throw new Error(NO_DATABASE);
  return joinDirectoryPresence({ ...input, ...folderMoveCoordinator(input.root) });
}
export function updateVaultPresence(input: Omit<VaultLocation, "onReceipt"> & PresenceIdentity & { awareness: string | null }) {
  if (!db) throw new Error(NO_DATABASE);
  return updateDirectoryPresence({ ...input, ...folderMoveCoordinator(input.root) });
}
export function leaveVaultPresence(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; clientId: string; principal: string; epoch: number; beforeCommit?: (relativePath: string) => Promise<void>;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return leaveDirectoryPresence({ ...input, ...folderMoveCoordinator(input.root) });
}
export function waitVaultCollaboration(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; epoch: number; seq: number; waitMs: number; signal?: AbortSignal;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return waitDirectoryCollaboration({ ...input, ...folderMoveCoordinator(input.root) });
}
export function pushVaultCollaboration(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; operationId: string; epoch: number; updates?: string[]; recoveryUpdate?: string; externalBody?: string; externalPath?: string;
  actorUserId: string; actorType: "human" | "external_agent";
  beforeCommit?: (relativePath: string) => Promise<void>; signal?: AbortSignal;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return pushDirectoryCollaboration({ ...input,
    audit: { actorUserId: input.actorUserId, actorType: input.actorType },
    ...folderMoveCoordinator(input.root),
  });
}

export function listVaultRecovery(input: Omit<VaultLocation, "onReceipt"> & { path?: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return listDirectoryRecovery(input);
}
export function readVaultRecovery(input: Omit<VaultLocation, "onReceipt"> & { id: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryRecovery(input);
}

export function readVaultTextpack(input: Omit<VaultLocation, "onReceipt"> & { itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryTextpack({ ...input, ...folderMoveCoordinator(input.root) });
}

export async function getVaultPersonalRead(workspaceId: string, actorUserId: string, itemIds: readonly string[]) {
  if (!db) throw new Error(NO_DATABASE);
  if (!itemIds.length) return [];
  const rows = await db.select({ id: vaultPersonalRead.itemId }).from(vaultPersonalRead)
    .where(and(eq(vaultPersonalRead.workspaceId, workspaceId), eq(vaultPersonalRead.userId, actorUserId),
      inArray(vaultPersonalRead.itemId, [...itemIds])));
  return rows.map(row => row.id);
}

export async function setVaultPersonalRead(workspaceId: string, actorUserId: string, itemId: string, isRead: boolean) {
  if (!db) throw new Error(NO_DATABASE);
  await db.transaction(async tx => {
    const changed = isRead
      ? await tx.insert(vaultPersonalRead).values({ workspaceId, userId: actorUserId, itemId })
          .onConflictDoNothing().returning({ id: vaultPersonalRead.itemId })
      : await tx.delete(vaultPersonalRead).where(and(eq(vaultPersonalRead.workspaceId, workspaceId),
          eq(vaultPersonalRead.userId, actorUserId), eq(vaultPersonalRead.itemId, itemId)))
          .returning({ id: vaultPersonalRead.itemId });
    if (changed.length) await tx.insert(actionAudit).values({
      actorUserId, actorType: "human", actionName: "account.reading.updated", targetType: "account", targetId: actorUserId,
    });
  });
}

export function readVaultTextpackPath(input: Omit<VaultLocation, "onReceipt"> & { itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryTextpackPath({ ...input, ...folderMoveCoordinator(input.root) });
}

export function readVaultTextpackIdentity(input: Omit<VaultLocation, "onReceipt"> & { itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryTextpackIdentity({ ...input, ...folderMoveCoordinator(input.root) });
}

export async function readVaultPreview(input: Omit<VaultLocation, "onReceipt"> & { itemId: string; metadataOnly?: boolean; maxBytes?: number }) {
  if (!db) throw new Error(NO_DATABASE);
  const item = await readDirectoryTextpack({ ...input, ...folderMoveCoordinator(input.root), includeDates: true });
  if (!item || (input.maxBytes !== undefined && item.bytes.byteLength > input.maxBytes)) return null;
  const { previewTextpack } = await import("./vault/pack-preview.server");
  return { ...await previewTextpack(item.bytes, input.metadataOnly), sourceBytes: item.bytes.byteLength,
    createdAt: item.createdAt?.toISOString(), updatedAt: item.updatedAt?.toISOString() };
}

export function listVaultFolderViews(input: Omit<VaultLocation, "onReceipt"> & { folder: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return listDirectoryFolderViews({ ...input, ...folderMoveCoordinator(input.root) });
}

export function listVaultKeptFeedEntries(input: Omit<VaultLocation, "onReceipt"> & { items: readonly { itemId: string; relativePath: string }[] }) {
  if (!db) throw new Error(NO_DATABASE);
  return listDirectoryKeptFeedEntries({ ...input, ...folderMoveCoordinator(input.root) });
}

export function listVaultReadFeedEntries(input: Omit<VaultLocation, "onReceipt"> & { items: readonly { itemId: string; relativePath: string }[] }) {
  if (!db) throw new Error(NO_DATABASE);
  return listDirectoryReadFeedEntries({ ...input, ...folderMoveCoordinator(input.root) });
}

export function readVaultTemplate(input: Omit<VaultLocation, "onReceipt"> & { itemId: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryTemplate({ ...input, ...folderMoveCoordinator(input.root) });
}

export function listVaultTextpacks(input: Omit<VaultLocation, "onReceipt"> & { includeModifiedDates?: boolean }, beforeScan?: () => void) {
  if (!db) throw new Error(NO_DATABASE);
  return listDirectoryTextpacks({ ...input, ...folderMoveCoordinator(input.root) }, beforeScan);
}

export function drainVaultMutationReceipts(input: Omit<VaultLocation, "onReceipt">) {
  return drainDirectoryMutationReceipts({ ...input, ...folderMoveCoordinator(input.root) });
}

/** Private activity reads authorize the item before opening its durable history. */
export function readVaultRetainedTextpack(input: Omit<VaultLocation, "onReceipt"> & { itemId: string; revision: string; maxBytes: number }) {
  return readDirectoryRetainedTextpack(input);
}

/** Candidates must come from a currently authorized workspace manifest. */
export function readVaultItemIndex(input: Omit<VaultLocation, "onReceipt">, candidates: readonly VaultIndexCandidate[], signal?: AbortSignal, options?: { refresh: true }) {
  return readIndexedVaultItems({ workspaceId: input.workspaceId, candidates, signal, refresh: options?.refresh,
    read: itemId => readVaultTextpack({ ...input, itemId }),
    current: itemId => readVaultTextpackIdentity({ ...input, itemId }),
  });
}

/** Search authorized candidates, falling back to the file scan for incomplete projections. */
export async function searchVaultTextpacks(input: Omit<VaultLocation, "onReceipt">, items: readonly (Omit<VaultIndexCandidate, "revision"> & { revision?: string })[], query: string, signal?: AbortSignal, mode: "literal" | "ranked" = "literal") {
  if (!db) throw new Error(NO_DATABASE);
  if (mode === "ranked") {
    const candidates = items.filter((item): item is VaultIndexCandidate => typeof item.revision === "string");
    const result = await rankIndexedVaultItems({ ...input, candidates, query, signal,
      read: itemId => readVaultTextpack({ ...input, itemId }),
      current: itemId => readVaultTextpackIdentity({ ...input, itemId }),
    });
    if (candidates.length !== items.length) {
      result.truncated = true;
      result.skippedCount += items.length - candidates.length;
    }
    return result;
  }
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return { items: [], truncated: false, skippedCount: 0 };
  if (items.every((item): item is VaultIndexCandidate => typeof item.revision === "string")) {
    const indexed = await readVaultItemIndex(input, items, signal);
    if (!indexed.incomplete) {
      const hits = indexed.rows.flatMap(row => {
        const match = searchVaultMarkdown(row.markdown, row.relativePath, terms);
        return match ? [{ path: row.relativePath, ...match }] : [];
      });
      return { items: hits.slice(0, 100), truncated: hits.length > 100, skippedCount: 0 };
    }
  }
  const results: { path: string; title: string; snippet: string }[] = [];
  let remainingBytes = 256 * 1024 * 1024;
  let skippedCount = 0;
  let truncated = items.length > 5_000;
  for (const item of items.slice(0, 5_000)) {
    if (signal?.aborted) throw new DOMException("Search canceled", "AbortError");
    const pack = await readDirectoryTextpack({ ...input, itemId: item.itemId, ...folderMoveCoordinator(input.root) });
    if (!pack || pack.relativePath !== item.relativePath) { skippedCount++; continue; }
    if (pack.bytes.length > 64 * 1024 * 1024) { skippedCount++; continue; }
    if (pack.bytes.length > remainingBytes) { truncated = true; break; }
    remainingBytes -= pack.bytes.length;
    try {
      const match = searchVaultPack(pack.bytes, pack.relativePath, terms);
      if (match) results.push({ path: pack.relativePath, ...match });
    } catch { skippedCount++; }
    if (results.length > 100) { truncated = true; break; }
  }
  return { items: results.slice(0, 100), truncated, skippedCount };
}

export function waitVaultTextpacks(input: Omit<VaultLocation, "onReceipt"> & {
  revision: string; waitMs: number; signal?: AbortSignal;
}, scan?: () => ReturnType<typeof listVaultTextpacks>) {
  if (!db) throw new Error(NO_DATABASE);
  return waitDirectoryTextpacks({ ...input, ...folderMoveCoordinator(input.root) }, scan);
}

type AuditedVaultEntry = Omit<VaultEntryMutation, "onReceipt" | "audit"> & {
  actorUserId: string; actorType: "human" | "external_agent";
};

export function moveVaultTextpack(input: AuditedVaultEntry & { relativePath: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return moveDirectoryTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

export function promoteVaultPage(input: AuditedVaultEntry & { folder: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return promoteDirectoryPage({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

export function createVaultFolderIntroduction(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; operationId: string; folderId: string; folder: string;
  actorUserId: string; beforeCommit: () => Promise<void>; signal?: AbortSignal;
}) {
  const document = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
  document.content.title = input.folder.split("/").at(-1) ?? "Introduction";
  const bytes = buildTextpack("Introduction", { document, markdown: `---\ntextTextId: ${JSON.stringify(input.itemId)}\n---\n\n` });
  return writeVaultTextpack({ ...input, bytes, actorType: "human", baseRevision: null,
    relativePath: folderPagePath(input.folder, input.itemId), folderIntroductionId: input.folderId });
}

export function deleteVaultTextpack(input: AuditedVaultEntry) {
  if (!db) throw new Error(NO_DATABASE);
  return deleteDirectoryTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

export function listVaultTrash(input: Omit<VaultLocation, "onReceipt">) {
  if (!db) throw new Error(NO_DATABASE);
  return listDirectoryTrash({ ...input, ...folderMoveCoordinator(input.root) });
}
export function restoreVaultTextpack(input: AuditedVaultEntry & { relativePath: string }) {
  if (!db) throw new Error(NO_DATABASE);
  return restoreDirectoryTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

type FolderTrashActor = FolderMoveActor & { actorType: "human" | "external_agent"; receiptOnly?: boolean; signal?: AbortSignal };

async function authorizeFolderTrashOwner(input: FolderMoveActor) {
  await input.authorize?.();
  const workspace = await getVaultWorkspaceIdentity(input.workspaceId);
  if (workspace?.ownerId !== input.actorUserId) throw new Error("Only the workspace owner can use folder Trash.");
}

export function trashVaultFolder(input: FolderTrashActor & import("@/sync/engine/store").VaultFolderTrashRequest) {
  if (!db) throw new Error(NO_DATABASE);
  return trashDirectoryFolder({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType },
    ...folderMoveCoordinator(input.root), authorize: () => authorizeFolderTrashOwner(input) });
}

export function restoreVaultFolder(input: FolderTrashActor & import("@/sync/engine/store").VaultFolderRestoreRequest) {
  if (!db) throw new Error(NO_DATABASE);
  return restoreDirectoryFolder({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType },
    ...folderMoveCoordinator(input.root), authorize: () => authorizeFolderTrashOwner(input) });
}

export async function listVaultFolderTrash(input: FolderMoveActor) {
  if (!db) throw new Error(NO_DATABASE);
  await authorizeFolderTrashOwner(input);
  const entries = await listDirectoryFolderTrash({ ...input, ...folderMoveCoordinator(input.root) });
  await authorizeFolderTrashOwner(input);
  return entries;
}

import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  ilike,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { cache } from "react";
import { onceInRead } from "@/lib/request-scope";
import {
  BLOG_FOLDER_PATH,
  DEFAULT_FILE_REPRESENTATION,
  isPublishedPublicPost,
  readingTimeMinForWordCount,
  wordCountForMarkdown,
} from "./content";
import type {
  Blog,
  BlogHomeView,
  BookmarkCaptureAsset,
  BookmarkCapture,
  CaptureStatus,
  Folder,
  FolderMode,
  FileRepresentation,
  LinkRef,
  Post,
  ItemKind,
} from "./content";
import {
  auditCteFrom,
  auditInsertQuery,
  recordAction,
  type AuditActorType,
  type AuditEntry,
} from "./audit";
import { getBlogCore, getBlogCoreByUsername } from "./blog-core";
import { folderModeForPostType } from "./markdown-files";
import { holdInsertCte, holdInsertQuery, holdReleaseQuery } from "./reading/holds";
import { db, executeAtomicBatch } from "./db/client";
import {
  actionAudit,
  apiTokens,
  appHealthReports,
  blogs,
  collabPresence,
  collabState,
  collabUpdates,
  collaborators,
  contentReports,
  deletedAccounts,
  deviceLinks,
  documentCapabilityLinks,
  documentResponses,
  documentTemplates,
  feedReceipts,
  folders,
  idempotencyKeys,
  itemComments,
  posts,
  publicUrlTombstones,
  userIdentities,
  users,
  verificationTokens,
  workspaceAiConfigs,
  githubInstallations,
  notificationChannels,
  readingPreferences,
  readingSummaries,
  readingSummaryState,
} from "./db/schema";
import { bodyOf, revisionCteFrom, revisionPruneCteFrom, type RevisionWriter, type SupersededVersion } from "./revisions";
import { listItemAssetReferences } from "./item-assets";
import { localizeRemoteMarkdownImages } from "./markdown-images";
import {
  roleForTarget,
  accessibleFolderIdsForUser,
  accessiblePostIdsForUser,
  type AccessUser,
} from "./permissions";
import {
  blogWorkspacePostPath,
  RESERVED_USERNAMES,
  USERNAME_RE,
  cleanUsername,
  slugifyUsername,
} from "./public-paths";
import {
  classifySlugCandidates,
  isSafePostSlug,
  resolvableSlugAliases,
  sanitizePostSlug,
} from "./post-slug";
import { RESERVED_HANDLES, TENANT_HANDLE_RE } from "./tenants";
import {
  captureGeneration,
  completeCaptureGeneration,
  completedCaptureGeneration,
  failCaptureGeneration,
  finalizeCaptureGeneration,
  publicBookmarkCapture,
  retainCaptureGeneration,
  stageCaptureGeneration,
  startCaptureGeneration,
  type BookmarkCaptureGeneration,
} from "./bookmark-capture-generation";
import {
  AGENT_CONNECTION_CHECK_PROMPT,
} from "./agent-integrations";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AccountLinkRequiredError } from "./account-link-required";
import { normalizeTag, normalizeTags } from "./tags";
import {
  documentFromLegacyPost,
  legacyProjectionFromDocument,
  legacyTemplateId,
} from "./documents/legacy";
import {
  emptyDocumentSnapshot,
  requireDocumentSnapshot,
  validateDocumentSnapshot,
  type DocumentSnapshot,
  type DocumentVisibility,
  type TemplateReference,
  documentFieldValueSchema,
  type DocumentFieldValue,
} from "./documents/model";
import { resolveDocumentVisibility } from "./documents/visibility";
import {
  getBuiltinTemplate,
  BUILTIN_TEMPLATES,
  templateExperience,
} from "./presentation/templates";
import {
  validateTemplateDefinition,
  type TemplateDefinition,
} from "./presentation/schema";
import {
  inspectAuthoringSource,
  type AuthoringSource,
  type AuthoringSourceState,
} from "./presentation/authoring-source";
import { compileItemTypeBlueprint, type ItemTypeBlueprint } from "./presentation/item-type-blueprint";
import type {
  TemplateLibraryEntry,
  TemplateLibraryImpact,
  TemplateLibraryVersion,
} from "./presentation/template-library";

type PostRow = typeof posts.$inferSelect;
type ItemCommentRow = typeof itemComments.$inferSelect;
type PostFolderRow = Pick<PostRow, "id" | "folderId" | "type">;
type PostListRow = Pick<
  PostRow,
  | "id"
  | "origin"
  | "blogId"
  | "folderId"
  | "representation"
  | "visibility"
  | "templateId"
  | "templateVersion"
  | "type"
  | "slug"
  | "title"
  | "excerpt"
  | "accent"
  | "cover"
  | "coverCaption"
  | "coverHeight"
  | "tags"
  | "videoUrl"
  | "venue"
  | "duration"
  | "captureStatus"
  | "status"
  | "pinned"
  | "starred"
  | "publishedAt"
  | "createdAt"
  | "updatedAt"
  | "wordCount"
> & {
  filed?: boolean;
  collectionFields: Post["collectionFields"];
  collectionAssets: Post["collectionAssets"];
  bodyPreview: string | null;
  capture: BookmarkCapture | null;
  captureUrl: string | null;
  captureTitle: string | null;
  captureDescription: string | null;
  captureScreenshotUrl: string | null;
  linkLabel: string | null;
  linkHref: string | null;
};
type BlogRow = {
  handle: string;
  username: string | null;
  name: string;
  tagline: string | null;
  accent: string | null;
  bioLine: string | null;
  homeLayout: string | null;
  readingRetentionDays?: number | null;
  author: string | null;
};
export type BlogPatch = {
  name?: string;
  handle?: string;
  accent?: string | null;
  tagline?: string | null;
  bioLine?: string | null;
  homeLayout?: BlogHomeView;
  username?: string;
};
type AdjacentPostLink = Pick<Post, "id" | "folderId" | "slug" | "title">;
export type AdjacentPublishedPosts = {
  previous: AdjacentPostLink | null;
  next: AdjacentPostLink | null;
};
type BlogEditRecord = {
  id: string;
  handle: string;
  name: string;
  ownerId: string | null;
};
type StoreUser = {
  sub: string;
  name?: string;
  email?: string;
};

type ItemCommentAnchorField = "title" | "excerpt" | "body";
type ItemCommentAnchor = {
  field: ItemCommentAnchorField;
  exactQuote: string;
  start?: number;
  end?: number;
  /** Base64-encoded Y.RelativePosition values. Offsets remain quote fallbacks. */
  startRelative?: string;
  endRelative?: string;
};
type ItemCommentActor = {
  actorUserId: string | null;
  actorType: AuditActorType;
};
type ItemCommentActorContext = {
  actorUserId?: string | null;
  actorType: AuditActorType;
  actorName?: string | null;
};
type ItemCommentMutationOptions = {
  /** Override the default comment audit so an external command can preserve
   * its own attributed action name inside the mutation's atomic statement. */
  audit?: AuditEntry;
};
export type ItemComment = {
  id: string;
  itemId: string;
  parentId: string | null;
  body: string;
  anchor: ItemCommentAnchor | null;
  author: ItemCommentActor;
  authorName: string | null;
  editedBy: ItemCommentActor | null;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedBy: ItemCommentActor | null;
  createdAt: string;
  updatedAt: string;
};
type ItemCommentListOptions = {
  /** Omit to include both open and resolved comments. */
  resolved?: boolean;
  /** Omit to include top-level comments and replies; null selects roots. */
  parentId?: string | null;
};
type CreateItemCommentInput = {
  itemId: string;
  parentId?: string | null;
  body: string;
  anchor?: ItemCommentAnchor | null;
};
type CreateItemCommentRequest = CreateItemCommentInput & {
  actor: ItemCommentActorContext;
};
type UpdateItemCommentInput = {
  body?: string;
  /** null removes an existing anchor; omission preserves it. */
  anchor?: ItemCommentAnchor | null;
};
type SetItemCommentResolvedInput = {
  itemId: string;
  commentId: string;
  resolved: boolean;
};
type SetItemCommentResolvedRequest = SetItemCommentResolvedInput & {
  actor: ItemCommentActorContext;
};

type DocumentCapabilityRole = "viewer" | "commenter" | "editor";
type DocumentCapability = {
  id: string;
  itemId: string;
  role: DocumentCapabilityRole;
  label: string | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};
export type ResolvedDocumentCapability = DocumentCapability & {
  handle: string;
};
type CreatedDocumentCapability = DocumentCapability & {
  token: string;
};

const DEFAULT_HOME_LAYOUT: BlogHomeView = "list";

function toISODate(value: Date | string | null): string | undefined {
  if (!value) return undefined;
  const iso = typeof value === "string" ? value : value.toISOString();
  return iso.slice(0, 10);
}

function readingTimeForWordCount(wordCount: number | null): number | undefined {
  return wordCount == null ? undefined : readingTimeMinForWordCount(wordCount);
}

function mapPost(row: PostRow): Post {
  const wordCount = row.wordCount ?? wordCountForMarkdown(row.body);
  const legacyPost: Post = {
    id: row.id,
    representation: row.representation,
    visibility: row.visibility,
    template: { id: row.templateId, version: row.templateVersion },
    type: row.type,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt ?? undefined,
    // A null accent means "inherit the blog accent"; an empty string is an
    // explicit opt-out. Preserve the distinction (see postAccent in content.ts).
    accent: row.accent ?? undefined,
    cover: row.cover ?? undefined,
    coverCaption: row.coverCaption ?? undefined,
    coverHeight: row.coverHeight ?? undefined,
    gallery: row.gallery ?? undefined,
    links: row.links ?? undefined,
    tags: normalizeTags(row.tags),
    videoUrl: row.videoUrl ?? undefined,
    venue: row.venue ?? undefined,
    duration: row.duration ?? undefined,
    body: row.body,
    wordCount,
    readingTime: readingTimeMinForWordCount(wordCount),
    captureStatus: cleanCaptureStatus(row.captureStatus),
    capture: publicBookmarkCapture(row.capture),
    date: toISODate(row.publishedAt ?? row.createdAt),
    status: row.status,
    pinned: row.pinned,
    starred: row.starred,
    origin: row.origin === "feed" ? "feed" : "manual",
    folderId: row.folderId ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    revision: row.revision ?? undefined,
  };
  const document = requireDocumentSnapshot(
    row.document,
    `Persisted item ${row.id}`,
  );
  return {
    ...legacyPost,
    document,
    visibility: row.visibility,
    template: document.presentation.template,
  };
}

function compactCapture(row: PostListRow): BookmarkCapture | undefined {
  if (row.capture) return publicBookmarkCapture(row.capture);
  const capture: Partial<BookmarkCapture> = {
    url: row.captureUrl ?? undefined,
    title: row.captureTitle ?? undefined,
    description: row.captureDescription ?? undefined,
    screenshotUrl: row.captureScreenshotUrl ?? undefined,
  };
  return Object.values(capture).some(Boolean)
    ? (capture as BookmarkCapture)
    : undefined;
}

function compactLinks(row: PostListRow): LinkRef[] | undefined {
  if (!row.linkHref) return undefined;
  return [{ label: row.linkLabel ?? row.linkHref, href: row.linkHref }];
}

function mapPostList(row: PostListRow): Post {
  return {
    id: row.id,
    representation: row.representation,
    visibility: row.visibility,
    template: { id: row.templateId, version: row.templateVersion },
    collectionFields: row.collectionFields,
    collectionAssets: row.collectionAssets,
    type: row.type,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt ?? undefined,
    accent: row.accent ?? undefined,
    cover: row.cover ?? undefined,
    coverCaption: row.coverCaption ?? undefined,
    coverHeight: row.coverHeight ?? undefined,
    tags: normalizeTags(row.tags),
    links: compactLinks(row),
    videoUrl: row.videoUrl ?? undefined,
    venue: row.venue ?? undefined,
    duration: row.duration ?? undefined,
    body: row.bodyPreview ?? "",
    bodyPreview: row.bodyPreview ?? undefined,
    wordCount: row.wordCount ?? undefined,
    readingTime: readingTimeForWordCount(row.wordCount),
    captureStatus: cleanCaptureStatus(row.captureStatus),
    capture: compactCapture(row),
    date: toISODate(row.publishedAt ?? row.createdAt),
    status: row.status,
    pinned: row.pinned,
    starred: row.starred,
    origin: row.origin === "feed" ? "feed" : "manual",
    filed: row.filed,
    folderId: row.folderId ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function withoutPersonalWorkspaceMetadata(post: Post): Post {
  if (post.starred === undefined && post.filed === undefined) return post;
  const publicPost = { ...post };
  delete publicPost.starred;
  delete publicPost.filed;
  return publicPost;
}

const BODY_PREVIEW_LENGTH = 2048;

function bodyPreviewSql(): SQL<string | null> {
  return sql<string | null>`nullif(left(${posts.body}, ${BODY_PREVIEW_LENGTH}), '')`;
}

// The fallback only runs for rows without a stored count (see the
// migrate-backfill-word-count script). It is bounded to the first 256KB so a
// giant unmigrated body can never cost a regex over megabytes per list load;
// a count from the prefix is an estimate for such rows until the backfill.
function wordCountSql(): SQL<number | null> {
  return sql<number | null>`coalesce(
    ${posts.wordCount},
    case
      when btrim(${posts.body}) = '' then 0
      else cardinality(regexp_split_to_array(btrim(left(${posts.body}, 262144)), '[[:space:]]+'))
    end
  )`;
}

function filedPostSql() {
  return sql<boolean>`exists (select 1 from ${retentionHolds}
    where ${retentionHolds.postId} = ${posts.id}
      and ${retentionHolds.reason} = 'manual_save'
      and ${retentionHolds.releasedAt} is null)`;
}

function postListSelection() {
  return {
    id: posts.id,
    blogId: posts.blogId,
    folderId: posts.folderId,
    representation: posts.representation,
    visibility: posts.visibility,
    templateId: posts.templateId,
    templateVersion: posts.templateVersion,
    type: posts.type,
    slug: posts.slug,
    title: posts.title,
    excerpt: posts.excerpt,
    accent: posts.accent,
    cover: posts.cover,
    coverCaption: posts.coverCaption,
    coverHeight: posts.coverHeight,
    tags: posts.tags,
    videoUrl: posts.videoUrl,
    venue: posts.venue,
    duration: posts.duration,
    captureStatus: posts.captureStatus,
    status: posts.status,
    pinned: posts.pinned,
    starred: posts.starred,
    origin: posts.origin,
    filed: filedPostSql(),
    publishedAt: posts.publishedAt,
    createdAt: posts.createdAt,
    updatedAt: posts.updatedAt,
    wordCount: wordCountSql(),
    bodyPreview: bodyPreviewSql(),
    collectionFields: sql<NonNullable<Post["collectionFields"]>>`${posts.document}->'content'->'fields'`,
    // The full asset list stays on the item; folder cards take at most 12.
    collectionAssets: sql<NonNullable<Post["collectionAssets"]>>`jsonb_path_query_array(${posts.document}, '$.content.assets[0 to 11]')`,
    capture: posts.capture,
    captureUrl: sql<string | null>`${posts.capture}->>'url'`,
    captureTitle: sql<string | null>`${posts.capture}->>'title'`,
    captureDescription: sql<string | null>`${posts.capture}->>'description'`,
    captureScreenshotUrl: sql<
      string | null
    >`${posts.capture}->>'screenshotUrl'`,
    linkLabel: sql<string | null>`${posts.links}->0->>'label'`,
    linkHref: sql<string | null>`${posts.links}->0->>'href'`,
  };
}

function cleanCaptureStatus(value: string | null): CaptureStatus | undefined {
  if (value === "pending" || value === "captured" || value === "failed") {
    return value;
  }
  return undefined;
}

function mapBlog(row: BlogRow): Blog {
  return {
    handle: row.handle,
    username: row.username ?? undefined,
    name: row.name,
    author: row.author?.trim() || row.name.trim() || "Anonymous",
    tagline: row.tagline ?? undefined,
    accent: row.accent ?? undefined,
    bioLine: row.bioLine ?? undefined,
    homeLayout: cleanStoredHomeLayout(row.homeLayout),
    readingRetentionDays: row.readingRetentionDays ?? undefined,
  };
}

async function getBlogUncached(handle: string): Promise<Blog | null> {
  if (!db) throw new Error(NO_DATABASE);
  const row = await getBlogCore(handle);
  if (!row) return null;
  return mapBlog(row);
}

const getBlogCached = cache(getBlogUncached);

export async function getBlog(handle: string): Promise<Blog | null> {
  return getBlogCached(handle);
}

async function getBlogByUsernameNormalized(
  username: string,
): Promise<Blog | null> {
  if (!db) throw new Error(NO_DATABASE);
  const row = await getBlogCoreByUsername(username);
  if (!row) return null;
  return mapBlog(row);
}

const getBlogByUsernameCached = cache(getBlogByUsernameNormalized);

export async function getBlogByUsername(
  usernameInput: string,
): Promise<Blog | null> {
  // Lookups normalize but never validate: reserved-ness only matters when a
  // username is SET, and the seeded demo username is reserved yet resolvable.
  const username = usernameInput.trim().toLowerCase();
  if (!username || !/^[a-z0-9-]{1,30}$/.test(username)) return null;
  return getBlogByUsernameCached(username);
}

async function selectPosts(
  handle: string,
  publishedOnly: boolean,
  options: { manualOnly?: boolean; includeIds?: string[] } = {},
): Promise<Post[]> {
  const rows = await db!
    .select(postListSelection())
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      publishedOnly
        ? and(
            eq(blogs.handle, handle),
            eq(posts.visibility, "public"),
            eq(posts.status, "published"),
            ne(posts.type, "note"),
            ne(posts.type, "bookmark"),
            isNull(blogs.deletedAt),
            isNull(posts.deletedAt),
          )
        : and(
            eq(blogs.handle, handle),
            isNull(blogs.deletedAt),
            isNull(posts.deletedAt),
            options.manualOnly ? or(eq(posts.origin, "manual"), filedPostSql(), options.includeIds?.length ? inArray(posts.id, options.includeIds) : undefined) : undefined,
          ),
    )
    .orderBy(
      desc(posts.pinned),
      publishedOnly ? desc(posts.publishedAt) : desc(posts.updatedAt),
      desc(posts.createdAt),
    );
  const mapped = rows.map(mapPostList);
  return publishedOnly ? mapped.map(withoutPersonalWorkspaceMetadata) : mapped;
}

async function getPostsUncached(handle: string): Promise<Post[]> {
  if (!db) throw new Error(NO_DATABASE);
  return selectPosts(handle, true);
}

const getPostsCached = cache(getPostsUncached);

export async function getPosts(handle: string): Promise<Post[]> {
  return getPostsCached(handle);
}

export type PublicPostLocation = {
  publicPath?: string;
  folderPath: string;
  post: Post;
};

/** Audit records identify publication candidates. Only the current public file
 * projection may supply feed content, even after a restore or an unpublish. */
export async function getFeedPostLocations(handle: string): Promise<PublicPostLocation[]> {
  if (!process.env.TEXTTEXT_VAULT_ROOT) return getPublicPostLocations(handle);
  if (!db) throw new Error(NO_DATABASE);
  const workspace = await getBlogEditRecord(handle);
  if (!workspace) return [];
  const prefix = workspace.id + ":";
  const candidates = await db.selectDistinct({ target: actionAudit.targetId }).from(actionAudit).where(and(
    eq(actionAudit.actionName, "vault.publish"), eq(actionAudit.targetType, "item"), like(actionAudit.targetId, prefix + "%"),
  ));
  const entries: PublicPostLocation[] = [];
  for (const { target } of candidates) {
    if (!target) continue;
    const itemId = target.slice(prefix.length);
    const page = await readPublicVaultItem({ workspaceId: workspace.id, itemId });
    if (!page) continue;
    const publicPath = `/v/${encodeURIComponent(workspace.id)}/${encodeURIComponent(itemId)}`;
    entries.push({ folderPath: "", publicPath, post: { id: itemId, slug: itemId, type: "article", status: "published",
      visibility: "public", title: page.preview.title, excerpt: page.preview.subtitle, body: "",
      date: page.publication.publishedAt, cover: page.preview.imageUrl } });
  }
  return entries;
}

async function getPublicPostLocationsUncached(
  handle: string,
): Promise<PublicPostLocation[]> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select({ folderPath: folders.path, post: posts })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .innerJoin(folders, eq(posts.folderId, folders.id))
    .where(
      and(
        eq(blogs.handle, handle),
        eq(posts.visibility, "public"),
        eq(posts.status, "published"),
        ne(posts.type, "note"),
        ne(posts.type, "bookmark"),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        isNull(folders.deletedAt),
      ),
    )
    .orderBy(
      desc(posts.pinned),
      desc(posts.publishedAt),
      desc(posts.createdAt),
    );
  return rows.map((row) => ({
    folderPath: row.folderPath,
    post: withoutPersonalWorkspaceMetadata(mapPost(row.post)),
  }));
}

const getPublicPostLocationsCached = cache(getPublicPostLocationsUncached);

/** The one leak-safe source for public pages and every public side channel. */
export async function getPublicPostLocations(
  handle: string,
): Promise<PublicPostLocation[]> {
  return getPublicPostLocationsCached(handle);
}

async function getPostsForTagUncached(
  handle: string,
  tagInput: string,
  publishedOnly: boolean,
): Promise<Post[]> {
  const tag = normalizeTag(tagInput);
  if (!tag) return [];
  if (!db) throw new Error(NO_DATABASE);

  const rows = await db
    .select(postListSelection())
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        ne(posts.type, "note"),
        ne(posts.type, "bookmark"),
        publishedOnly ? eq(posts.visibility, "public") : undefined,
        publishedOnly ? eq(posts.status, "published") : undefined,
        sql`${posts.tags} @> ARRAY[${tag}]::text[]`,
      ),
    )
    .orderBy(
      desc(posts.pinned),
      publishedOnly ? desc(posts.publishedAt) : desc(posts.updatedAt),
      desc(posts.createdAt),
    );
  return rows.map(mapPostList).map(withoutPersonalWorkspaceMetadata);
}

const getPostsForTagCached = cache(getPostsForTagUncached);

/** Public-kind posts carrying one canonical tag. Private item types never pass. */
export async function getPostsForTag(
  handle: string,
  tag: string,
  options: { publishedOnly?: boolean } = {},
): Promise<Post[]> {
  return getPostsForTagCached(handle, tag, options.publishedOnly ?? true);
}

async function getAllPostsUncached(handle: string): Promise<Post[]> {
  if (!db) throw new Error(NO_DATABASE);
  return selectPosts(handle, false);
}

const getAllPostsCached = cache(getAllPostsUncached);

export async function getAllPosts(handle: string): Promise<Post[]> {
  return getAllPostsCached(handle);
}

async function getWorkspacePoolPostsUncached(handle: string): Promise<Post[]> {
  if (!db) throw new Error(NO_DATABASE);
  return selectPosts(handle, false, { manualOnly: true });
}

const getWorkspacePoolPostsCached = cache(getWorkspacePoolPostsUncached);

/**
 * Every live item a person authored or saved: what the client pool hydrates
 * on a workspace load. Deliberately filed imports are included; other feed
 * articles stay paginated. They
 * are ordinary items reachable by id, by search, by folder page and in
 * Finder, but a workspace that follows two hundred feeds cannot ship fifty
 * thousand rows in every load; reading views page them from the server. Use
 * getAllPosts when the question is about everything, such as what deleting a
 * folder would remove.
 */
export async function getWorkspacePoolPosts(handle: string, includeIds: string[] = []): Promise<Post[]> {
  const ids = [...new Set(includeIds)].filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)).slice(0, 50);
  if (ids.length) return selectPosts(handle, false, { manualOnly: true, includeIds: ids });
  return getWorkspacePoolPostsCached(handle);
}

/**
 * Every authored item WITH its canonical document, for the GitHub backup.
 * List reads leave the document out on purpose; a backup is the one reader
 * that needs all of them at once, bounded so a runaway workspace cannot
 * turn one request into a full table scan of bodies.
 */
export async function getWorkspacePostsWithDocuments(handle: string, limit = 5000): Promise<Post[]> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select({ post: posts })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(and(eq(blogs.handle, handle), isNull(blogs.deletedAt), isNull(posts.deletedAt), or(eq(posts.origin, "manual"), filedPostSql())))
    .orderBy(posts.createdAt)
    .limit(limit);
  return rows.map((row) => mapPost(row.post));
}

export type WorkspaceWikiLinkSource = {
  id: string;
  body: string;
};

/**
 * The smallest source projection needed to build the workspace backlink
 * index. Most documents contain no wiki links, so filter them in Postgres and
 * avoid loading every canonical JSON document merely to inspect markdown.
 */
export async function getWorkspaceWikiLinkSources(
  handle: string,
): Promise<WorkspaceWikiLinkSource[]> {
  if (!db) throw new Error(NO_DATABASE);
  return db
    .select({ id: posts.id, body: posts.body })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        like(posts.body, "%[[%"),
      ),
    );
}

export async function getPublicWorkspaceWikiLinkSources(
  handle: string,
): Promise<WorkspaceWikiLinkSource[]> {
  if (!db) throw new Error(NO_DATABASE);
  return db
    .select({ id: posts.id, body: posts.body })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        eq(posts.visibility, "public"),
        eq(posts.status, "published"),
        ne(posts.type, "note"),
        ne(posts.type, "bookmark"),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        like(posts.body, "%[[%"),
      ),
    );
}

export async function getAccessibleWorkspaceWikiLinkSources(
  handle: string,
  user: AccessUser | null,
): Promise<WorkspaceWikiLinkSource[]> {
  if (!db || !user) return [];
  const visiblePostIds = await accessiblePostIdsForUser(handle, user);
  if (visiblePostIds === "all") return getWorkspaceWikiLinkSources(handle);
  if (visiblePostIds.size === 0) return [];
  return db
    .select({ id: posts.id, body: posts.body })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        inArray(posts.id, [...visiblePostIds]),
        like(posts.body, "%[[%"),
      ),
    );
}

/**
 * Fetch only the bounded full documents that can match a workspace search.
 * Access and token filtering happen in Postgres; callers perform their exact
 * rank over this small candidate set instead of materializing the workspace.
 */
export async function searchAccessibleWorkspacePostFiles(
  handle: string,
  user: AccessUser | null,
  tokens: readonly string[],
  limit = 72,
): Promise<Post[]> {
  if (!db || !user) return [];
  const cleanTokens = [...new Set(tokens)]
    .map((token) => token.trim().toLocaleLowerCase())
    .filter((token) => /^[\p{L}\p{N}]+$/u.test(token))
    .slice(0, 8);
  if (cleanTokens.length === 0) return [];

  const visiblePostIds = await accessiblePostIdsForUser(handle, user);
  if (visiblePostIds !== "all" && visiblePostIds.size === 0) return [];
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit) || 72));
  const rows = await db
    .select({ post: posts })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        visiblePostIds === "all"
          ? undefined
          : inArray(posts.id, [...visiblePostIds]),
        ...cleanTokens.map((token) =>
          or(
            ilike(posts.title, `%${token}%`),
            ilike(posts.excerpt, `%${token}%`),
            ilike(posts.body, `%${token}%`),
          ),
        ),
      ),
    )
    .orderBy(desc(posts.updatedAt), desc(posts.createdAt), desc(posts.id))
    .limit(boundedLimit);
  return rows.map((row) => mapPost(row.post));
}

/** Personal item quota excludes transient RSS imports, which have a separate feed cap. */
export async function countPersonalPosts(handle: string): Promise<number> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db.select({ count: sql<number>`count(*)::int` })
    .from(posts).innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(and(eq(blogs.handle, handle), isNull(blogs.deletedAt), isNull(posts.deletedAt),
      or(eq(posts.origin, "manual"), sql`exists (select 1 from ${retentionHolds}
        where ${retentionHolds.postId} = ${posts.id}
          and ${retentionHolds.reason} in ('keep', 'manual_save')
          and ${retentionHolds.releasedAt} is null)`)));
  return Number(rows[0]?.count ?? 0);
}

export async function countAllPosts(handle: string): Promise<number> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
      ),
    );
  return Number(rows[0]?.count ?? 0);
}

/** Imported feed articles only: the reader's cache, bounded apart from authored work. */
export async function countFeedPosts(handle: string): Promise<number> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        eq(posts.origin, "feed"),
      ),
    );
  return Number(rows[0]?.count ?? 0);
}

export async function getAdjacentPublishedPosts(
  handle: string,
  postKey: string,
): Promise<AdjacentPublishedPosts> {
  const published = await getPosts(handle);
  const index = published.findIndex(
    (post) => post.id === postKey || post.slug === postKey,
  );
  if (index < 0) return { previous: null, next: null };

  const previous = published[index - 1];
  const next = published[index + 1];
  return {
    previous: previous
      ? {
          id: previous.id,
          folderId: previous.folderId,
          slug: previous.slug,
          title: previous.title,
        }
      : null,
    next: next
      ? {
          id: next.id,
          folderId: next.folderId,
          slug: next.slug,
          title: next.title,
        }
      : null,
  };
}

async function getPostUncached(
  handle: string,
  slug: string,
): Promise<Post | null> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select()
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        eq(posts.slug, slug),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ? mapPost(rows[0].posts) : null;
}

const getPostCached = cache(getPostUncached);

export async function getPost(
  handle: string,
  slug: string,
): Promise<Post | null> {
  if (!isSafePostSlug(slug)) return null;
  return getPostCached(handle, slug);
}

/** One live item at its folder-qualified workspace location, regardless of visibility. */
export async function getPostByFolderPath(
  handle: string,
  folderPath: string,
  slug: string,
): Promise<Post | null> {
  if (!isSafePostSlug(slug)) return null;
  if (!db) throw new Error(NO_DATABASE);
  const [row] = await db
    .select({ post: posts })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .innerJoin(folders, eq(posts.folderId, folders.id))
    .where(
      and(
        eq(blogs.handle, handle),
        eq(folders.path, folderPath),
        eq(posts.slug, slug),
        isNull(blogs.deletedAt),
        isNull(folders.deletedAt),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  return row ? mapPost(row.post) : null;
}

export type PostSlugResolution =
  | { kind: "exact"; post: Post }
  | { kind: "history"; post: Post }
  | { kind: "tombstone" | "ambiguous" | "missing" };

type PublicPostPathResolution =
  | { kind: "exact"; folderPath: string; post: Post }
  | { kind: "redirect"; folderPath: string; post: Post }
  | { kind: "missing" };

function publicPathFor(folderPath: string, slug: string): string {
  return `${folderPath}/${slug}`;
}

async function publicPostLocationById(
  blogId: string,
  postId: string,
): Promise<{ folderPath: string; post: Post } | null> {
  const [row] = await db!
    .select({ folderPath: folders.path, post: posts })
    .from(posts)
    .innerJoin(folders, eq(posts.folderId, folders.id))
    .where(
      and(
        eq(posts.blogId, blogId),
        eq(posts.id, postId),
        isNull(posts.deletedAt),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  if (!row || !isPublishedPublicPost(mapPost(row.post))) return null;
  return {
    folderPath: row.folderPath,
    post: withoutPersonalWorkspaceMetadata(mapPost(row.post)),
  };
}

/**
 * Resolve one folder-qualified public path. Private, draft, deleted, unknown,
 * and dead-tombstone paths deliberately collapse to the same `missing` result.
 */
export async function resolvePublicPostPath(
  handle: string,
  folderPath: string,
  slug: string,
): Promise<PublicPostPathResolution> {
  if (!isSafePostSlug(slug)) return { kind: "missing" };
  if (!db) throw new Error(NO_DATABASE);

  const blog = await getBlogCore(handle);
  if (!blog) return { kind: "missing" };
  const path = publicPathFor(folderPath, slug);
  const [exact, tombstone] = await Promise.all([
    db
      .select({ folderPath: folders.path, post: posts })
      .from(posts)
      .innerJoin(folders, eq(posts.folderId, folders.id))
      .where(
        and(
          eq(posts.blogId, blog.id),
          eq(folders.path, folderPath),
          eq(posts.slug, slug),
          isNull(posts.deletedAt),
          isNull(folders.deletedAt),
        ),
      )
      .limit(1),
    db
      .select({ postId: publicUrlTombstones.postId })
      .from(publicUrlTombstones)
      .where(
        and(
          eq(publicUrlTombstones.blogId, blog.id),
          eq(publicUrlTombstones.path, path),
        ),
      )
      .limit(1),
  ]);

  const exactRow = exact[0];
  const reservedFor = tombstone[0]?.postId;
  if (exactRow) {
    const post = mapPost(exactRow.post);
    if (
      !isPublishedPublicPost(post) ||
      (tombstone.length > 0 && reservedFor !== post.id)
    ) {
      return { kind: "missing" };
    }
    return {
      kind: "exact",
      folderPath: exactRow.folderPath,
      post: withoutPersonalWorkspaceMetadata(post),
    };
  }

  if (!reservedFor) return { kind: "missing" };
  const target = await publicPostLocationById(blog.id, reservedFor);
  return target ? { kind: "redirect", ...target } : { kind: "missing" };
}

/** A pre-migration flat URL resolves only through its frozen original owner. */
export async function resolveLegacyPublicSlug(
  handle: string,
  slug: string,
): Promise<PublicPostPathResolution> {
  if (!isSafePostSlug(slug)) return { kind: "missing" };
  if (!db) throw new Error(NO_DATABASE);
  const blog = await getBlogCore(handle);
  if (!blog) return { kind: "missing" };
  const [legacy] = await db
    .select({ postId: publicUrlTombstones.postId })
    .from(publicUrlTombstones)
    .where(
      and(
        eq(publicUrlTombstones.blogId, blog.id),
        eq(publicUrlTombstones.path, `@legacy/${slug}`),
      ),
    )
    .limit(1);
  if (!legacy?.postId) return { kind: "missing" };
  const target = await publicPostLocationById(blog.id, legacy.postId);
  return target ? { kind: "redirect", ...target } : { kind: "missing" };
}

/**
 * Resolve a current slug or historical alias from one tenant-scoped database
 * snapshot. Exact current rows win; deleted exact rows reserve the URL; an
 * ambiguous historical alias fails closed.
 */
export async function resolvePostSlug(
  handle: string,
  slug: string,
): Promise<PostSlugResolution> {
  if (!isSafePostSlug(slug)) return { kind: "missing" };
  if (!db) throw new Error(NO_DATABASE);

  const rows = await db
    .select({ post: posts })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        or(
          eq(posts.slug, slug),
          sql`${posts.slugHistory} @> ARRAY[${slug}]::text[]`,
        ),
      ),
    );
  const resolution = classifySlugCandidates(
    slug,
    rows.map(({ post }) => post),
  );
  if (resolution.kind === "exact" || resolution.kind === "history") {
    return { kind: resolution.kind, post: mapPost(resolution.row) };
  }
  return { kind: resolution.kind };
}

/** Current slugs plus only those historical aliases that resolve uniquely. */
export async function getPostSlugAliases(
  handle: string,
): Promise<Record<string, string>> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select({
      slug: posts.slug,
      slugHistory: posts.slugHistory,
      deletedAt: posts.deletedAt,
    })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
      ),
    );
  return resolvableSlugAliases(rows);
}

/** The workspace row id for a handle. For server-side reading work that runs
 * without a signed-in user, such as a feed poll; every other caller resolves
 * access first and gets the id from that. */
export async function workspaceIdForHandle(handle: string): Promise<string> {
  return blogIdFor(handle);
}

async function blogIdFor(handle: string): Promise<string> {
  const id = (await getBlogCore(handle))?.id;
  if (!id) throw new Error(`unknown blog "${handle}"`);
  return id;
}

// Every workspace has these system folders. Provisioning creates them,
// and the migration backfills older workspaces so reads never write.
const WORKSPACE_FOLDERS: ReadonlyArray<Omit<Folder, "id">> = [
  {
    name: "Blog",
    path: "blog",
    mode: "blog",
    defaultTemplate: { id: "texttext.article", version: 1 },
    position: 0,
  },
  {
    name: "Notes",
    path: "notes",
    mode: "notes",
    defaultTemplate: { id: "texttext.note", version: 1 },
    position: 1,
  },
  {
    name: "Bookmarks",
    path: "bookmarks",
    mode: "bookmarks",
    defaultTemplate: { id: "texttext.bookmark", version: 1 },
    position: 2,
  },
  {
    name: "Documentation",
    path: "documentation",
    // Documentation is a notes-mode folder so its pages stay private and
    // editable, while the distinct path keeps product guidance out of the
    // user's working Notes folder.
    mode: "notes",
    defaultTemplate: { id: "texttext.note", version: 1 },
    position: 3,
  },
];

const DEFAULT_FOLDER_PATH = BLOG_FOLDER_PATH;

const STARTER_AGENT_GUIDES = [
  {
    slug: "welcome-to-texttext",
    title: "Welcome to TextText",
    // Release migrations refresh only exact, previously shipped starter text.
    // Add the outgoing body hash here before changing this guide again.
    knownBodyHashes: [
      "6d55b7f0e1a7f32728133ccee167180c9e446adaa5cd48421f8d301e76488c1f",
      "2aa7c7ad7d26b45023a75089694378d27cee7046701775c180d601c758a54dd1",
      "0287e6e47f8d07bc307d4a3c9f6b080aa27bb1c22999ac7603e353aa736a9e6c",
      "c55d3c7e650b2941fe3c96477524e38e807f22c22af75a2c833a60e14eb9941e",
    ],
    body: `TextText is a notes app you and your AI tools can work in together.

Capture a thought, paste a link, or start writing. Your work stays in real documents that you can read, edit, share, and keep.

A connected AI can find those documents, improve them, organize them, or keep one current while you work together. Its changes appear in TextText. Risky actions wait for your approval, and ordinary deletes go to Trash.

## Make the kind of item you need

Start with a note, bookmark, article, gallery, or talk. Or describe your own reusable item type:

> Make a recipe type with ingredients, steps, prep time, and a photo. Show the folder as a card collection.

> Make a project tracker with status, owner, priority, and due date. Group the folder by status.

The AI creates the fields, writing page, and folder view together. You can keep refining the same type by asking for changes.

## Ask the AI to do the work

- Capture a thought, link, conversation, or source as a document.
- Find and read related items, then summarize or compare them.
- Write, rewrite, append, retitle, tag, highlight, or move content.
- Apply the same organization change to several named items.
- Build or revise an item type and its look.
- Publish, share, restore, or empty Trash after you approve the preview.

Try asking:

> Save this conversation as a note and tell me where you put it.

> Find my notes about the launch and summarize the decisions.

> Use this document as our live canvas and keep it current as we work.

Open **Notes** to begin. Read **Connect an AI** when you want another AI tool to work with your documents.`,
  },
  {
    slug: "connect-your-ai-tools",
    title: "Connect an AI",
    knownBodyHashes: [
      "a076b94e514f48d3268d51864397e9bdaff05ae3e3fd7bbd9ce79bc58dd08267",
      "30954a3d74f05fa117116066a21f79b00c3e3ec673da60e4814ab22de753f6a5",
      "a6339d329d5137a0b83c7ebed3e130051bf3fbf8d10fb966a83ee5baa6870543",
    ],
    body: `Open **Settings → Connections**. TextText shows the connection methods available in your version of the app.

- **TextText AI** adds an assistant beside your documents.
- **Claude or Codex** can use the TextText connection offered in Settings.
- **MCP** connects another compatible AI client with a revocable workspace token.

Choose a connection and follow its setup steps. Secrets stay hidden after they are saved, and you can disconnect or revoke access from the same screen.

## Check it worked

Paste this into the AI you connected:

> ${AGENT_CONNECTION_CHECK_PROMPT}

The connection works when **Agent connection check** appears in Notes and the AI can read the saved line back. Keep the private note or move it to Trash.

Connected AIs can search, read, create, edit, and organize documents. Changes to visibility, sharing, restored content, or emptying Trash show you a preview and wait for approval.`,
  },
] as const;

// Workspaces provisioned before 2026-08-08 were handed a set of explanatory
// documents. They still exist, and they still must not count against the
// try-before-signup item cap. New workspaces receive only these private
// product-documentation starters; the user's working folders remain empty.
function starterAgentGuideValues(blogId: string, folderId: string) {
  return STARTER_AGENT_GUIDES.map((guide) => {
    const document = validateDocumentSnapshot({
      ...emptyDocumentSnapshot({ id: "texttext.note", version: 1 }),
      content: {
        ...emptyDocumentSnapshot({ id: "texttext.note", version: 1 }).content,
        title: guide.title,
        body: guide.body,
      },
    });
    return {
      blogId,
      folderId,
      representation: DEFAULT_FILE_REPRESENTATION,
      document,
      visibility: "private" as const,
      templateId: "texttext.note",
      templateVersion: 1,
      type: "note" as const,
      slug: guide.slug,
      title: guide.title,
      body: guide.body,
      wordCount: wordCountForMarkdown(guide.body),
      status: "draft" as const,
    };
  });
}

/** The system folder path a post of this type lives in. */
/**
 * The system root a kind of item lives under.
 *
 * The three roots are named for their modes, so this is the same mapping as
 * folderModeForPostType and used to be written out twice. Both names are kept
 * because the intents differ, a path to look up against versus a mode to
 * branch on, but the mapping now exists once.
 */
export function folderPathForPostType(type: ItemKind): string {
  return folderModeForPostType(type);
}

function mapFolder(
  row: Pick<
    typeof folders.$inferSelect,
    | "id"
    | "name"
    | "path"
    | "mode"
    | "position"
    | "parentId"
    | "defaultTemplateId"
    | "defaultTemplateVersion"
  >,
): Folder {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    mode: cleanFolderMode(row.mode),
    defaultTemplate: {
      id: row.defaultTemplateId,
      version: row.defaultTemplateVersion,
    },
    position: row.position,
    parentId: row.parentId ?? null,
  };
}

/** Subfolder nesting cap, counted in path segments ("blog/a/b" = 3). */
const MAX_FOLDER_DEPTH = 4;

function folderPathSegment(name: string): string {
  const segment = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return segment || "folder";
}

/**
 * Create a subfolder under an existing folder (system root or another
 * subfolder). The default presentation is inherited from the parent. Folder
 * mode remains a compatibility projection for older clients.
 */
export async function createSubfolder(
  handle: string,
  parentPath: string,
  name: string,
  options: { audit?: AuditEntry } = {},
): Promise<Folder> {
  if (!db) throw new Error("Subfolders need a database.");
  const blogId = await blogIdFor(handle);
  const parentRows = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        eq(folders.path, parentPath),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  const parent = parentRows[0];
  if (!parent) throw new Error(`unknown folder "${parentPath}"`);
  if (parent.path.split("/").length >= MAX_FOLDER_DEPTH) {
    throw new Error("Folders can only nest four levels deep.");
  }
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) throw new Error("A folder needs a name.");
  const base = folderPathSegment(cleanName);
  // Try base, then -2 .. -9: insert with onConflictDoNothing settles races
  // on the (blog, path) partial unique index without a transaction.
  for (let attempt = 0; attempt < 9; attempt++) {
    const segment = attempt === 0 ? base : `${base}-${attempt + 1}`;
    const path = `${parent.path}/${segment}`;
    const insertQuery = db
      .insert(folders)
      .values({
        blogId,
        name: cleanName,
        path,
        mode: parent.mode,
        parentId: parent.id,
        position: parent.position,
        defaultTemplateId: parent.defaultTemplateId,
        defaultTemplateVersion: parent.defaultTemplateVersion,
      })
      .onConflictDoNothing()
      .returning({ id: folders.id });
    let insertedId: string | undefined;
    if (options.audit) {
      const auditCte = auditCteFrom(
        options.audit,
        "changed",
        sql`changed.id::text`,
      );
      const result = await db.execute(sql`
        WITH changed AS ${insertQuery}, audit AS (${auditCte})
        SELECT id FROM changed
      `);
      insertedId = (result.rows[0] as { id?: string } | undefined)?.id;
    } else {
      insertedId = (await insertQuery)[0]?.id;
    }
    if (insertedId) {
      const [fresh] = await db
        .select()
        .from(folders)
        .where(and(eq(folders.id, insertedId), eq(folders.blogId, blogId)))
        .limit(1);
      if (!fresh) throw new Error("The created folder is unavailable.");
      return mapFolder(fresh);
    }
  }
  throw new Error("A folder with that name already exists here.");
}

/**
 * A new top-level folder. Root folders were only ever provisioned; the bar's
 * New folder control at the workspace root needs a real operation. It takes
 * the notes mode, the most general kind, and sits after the existing roots;
 * the studio can give it a look later.
 */
export async function createRootFolder(
  handle: string,
  name: string,
  options: { audit?: AuditEntry } = {},
): Promise<Folder> {
  if (!db) throw new Error("Folders need a database.");
  const blogId = await blogIdFor(handle);
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) throw new Error("A folder needs a name.");
  const base = folderPathSegment(cleanName);
  const [last] = await db
    .select({ position: sql<number>`coalesce(max(${folders.position}), 0)` })
    .from(folders)
    .where(and(eq(folders.blogId, blogId), isNull(folders.parentId)));
  const position = Number(last?.position ?? 0) + 1;
  for (let attempt = 0; attempt < 9; attempt++) {
    const path = attempt === 0 ? base : `${base}-${attempt + 1}`;
    const insertQuery = db
      .insert(folders)
      .values({ blogId, name: cleanName, path, mode: "notes", parentId: null, position })
      .onConflictDoNothing()
      .returning({ id: folders.id });
    let insertedId: string | undefined;
    if (options.audit) {
      const auditCte = auditCteFrom(options.audit, "changed", sql`changed.id::text`);
      const result = await db.execute(sql`
        WITH changed AS ${insertQuery}, audit AS (${auditCte})
        SELECT id FROM changed
      `);
      insertedId = (result.rows[0] as { id?: string } | undefined)?.id;
    } else {
      insertedId = (await insertQuery)[0]?.id;
    }
    if (insertedId) {
      const [fresh] = await db
        .select()
        .from(folders)
        .where(and(eq(folders.id, insertedId), eq(folders.blogId, blogId)))
        .limit(1);
      if (!fresh) throw new Error("The created folder is unavailable.");
      return mapFolder(fresh);
    }
  }
  throw new Error("A folder with that name already exists.");
}

/** Move a subtree without changing folder IDs, item ownership or feed connections. */
export async function moveFolder(
  handle: string,
  folderId: string,
  parentId: string | null,
  options: { audit: AuditEntry },
): Promise<Folder> {
  if (!db) throw new Error("Moving folders needs a database.");
  const blogId = await blogIdFor(handle);
  const audit = auditCteFrom(options.audit, "changed", sql`changed.id::text`);
  const result = await db.execute(sql`
    WITH locked AS MATERIALIZED (
      SELECT id, path, parent_id, deleted_at FROM folders
      WHERE blog_id = ${blogId} ORDER BY id FOR UPDATE
    ), source AS (
      SELECT * FROM locked WHERE id = ${folderId} AND deleted_at IS NULL
        AND path NOT IN ('blog', 'notes', 'bookmarks')
    ), destination AS (
      SELECT id, path FROM locked WHERE id = ${parentId} AND deleted_at IS NULL
      UNION ALL SELECT NULL::uuid, ''::text WHERE ${parentId}::uuid IS NULL
    ), move AS (
      SELECT source.id, source.path AS old_path, destination.id AS parent_id,
        CASE WHEN destination.path = '' THEN '' ELSE destination.path || '/' END
          || regexp_replace(source.path, '^.*/', '') AS new_path
      FROM source CROSS JOIN destination
      WHERE destination.id IS DISTINCT FROM source.id
        AND NOT starts_with(destination.path, source.path || '/')
        AND destination.id IS DISTINCT FROM source.parent_id
    ), eligible AS (
      SELECT move.* FROM move WHERE NOT EXISTS (
        SELECT 1 FROM locked existing WHERE existing.path = move.new_path
          AND existing.id <> move.id
      )
    ), changed AS (
      UPDATE folders SET
        path = eligible.new_path || substring(folders.path FROM length(eligible.old_path) + 1),
        parent_id = CASE WHEN folders.id = eligible.id THEN eligible.parent_id ELSE folders.parent_id END,
        updated_at = now()
      FROM eligible WHERE folders.blog_id = ${blogId}
        AND (folders.id = eligible.id OR starts_with(folders.path, eligible.old_path || '/'))
      RETURNING folders.id
    ), audit AS (${audit})
    SELECT id FROM changed WHERE id = ${folderId}
  `);
  if (result.rows.length === 0) {
    throw new Error("Cannot move this folder: choose an available parent outside its subtree without a matching folder name.");
  }
  const [fresh] = await db.select().from(folders)
    .where(and(eq(folders.id, folderId), eq(folders.blogId, blogId))).limit(1);
  if (!fresh) throw new Error("The moved folder is unavailable.");
  return mapFolder(fresh);
}

export async function renameFolder(
  handle: string,
  folderId: string,
  name: string,
  options: { audit?: AuditEntry } = {},
): Promise<Folder> {
  if (!db) throw new Error("Renaming folders needs a database.");
  const blogId = await blogIdFor(handle);
  const cleanName = name.trim().replace(/\s+/g, " ").slice(0, 80);
  if (!cleanName) throw new Error("A folder needs a name.");
  const updateQuery = db
    .update(folders)
    .set({ name: cleanName, updatedAt: new Date() })
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.blogId, blogId),
        isNull(folders.deletedAt),
      ),
    )
    .returning({ id: folders.id });
  let updatedId: string | undefined;
  if (options.audit) {
    const auditCte = auditCteFrom(
      options.audit,
      "changed",
      sql`changed.id::text`,
    );
    const result = await db.execute(sql`
      WITH changed AS ${updateQuery}, audit AS (${auditCte})
      SELECT id FROM changed
    `);
    updatedId = (result.rows[0] as { id?: string } | undefined)?.id;
  } else {
    updatedId = (await updateQuery)[0]?.id;
  }
  if (!updatedId) throw new Error("Folder not found");
  const [fresh] = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, updatedId), eq(folders.blogId, blogId)))
    .limit(1);
  if (!fresh) throw new Error("The renamed folder is unavailable.");
  return mapFolder(fresh);
}

/**
 * Give a folder a look. The reference is what new items in the folder are
 * created with, and what the folder page renders its index from, so this one
 * write is what turns "make me a Medium blog" into a working folder.
 *
 * The template must already exist and resolve for this workspace, built-in or
 * workspace-authored. Pointing a folder at a template that cannot resolve
 * would leave every new item in it unrenderable, so it is refused here rather
 * than discovered later.
 */
export async function setFolderTemplate(
  handle: string,
  folderId: string,
  reference: TemplateReference,
  options: {
    audit?: AuditEntry;
    /** Apply only if the folder is still pinned to this reference. */
    expectedReference?: TemplateReference;
  } = {},
): Promise<Folder> {
  if (!db) throw new Error("Setting a folder's look needs a database.");
  const blogId = await blogIdFor(handle);
  const template = await getDocumentTemplate(blogId, reference);
  if (!template) {
    throw new Error(`Unknown template ${reference.id}@${reference.version}`);
  }
  const updateQuery = db
    .update(folders)
    .set({
      defaultTemplateId: reference.id,
      defaultTemplateVersion: reference.version,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.blogId, blogId),
        isNull(folders.deletedAt),
        ...(options.expectedReference
          ? [
              eq(folders.defaultTemplateId, options.expectedReference.id),
              eq(
                folders.defaultTemplateVersion,
                options.expectedReference.version,
              ),
            ]
          : []),
      ),
    )
    .returning({ id: folders.id });
  let updatedId: string | undefined;
  if (options.audit) {
    const auditCte = auditCteFrom(
      options.audit,
      "changed",
      sql`changed.id::text`,
    );
    const result = await db.execute(sql`
      WITH changed AS ${updateQuery}, audit AS (${auditCte})
      SELECT id FROM changed
    `);
    updatedId = (result.rows[0] as { id?: string } | undefined)?.id;
  } else {
    updatedId = (await updateQuery)[0]?.id;
  }
  if (!updatedId) {
    throw new Error(
      options.expectedReference
        ? "The folder's look changed while this item type was being applied. It was left as it is."
        : "Folder not found",
    );
  }
  const [fresh] = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, updatedId), eq(folders.blogId, blogId)))
    .limit(1);
  if (!fresh) throw new Error("The updated folder is unavailable.");
  return mapFolder(fresh);
}

/**
 * Give every item already in a folder the folder's look.
 *
 * "Make my blog look like Medium" means the blog, not the posts written after
 * today. Setting only the folder's default left every existing post rendering
 * exactly as before, which reads as the request having done nothing: the index
 * changed and not one article did.
 *
 * Content is untouched. Only `presentation.template` moves.
 *
 * Every write is guarded by the revision the item was read at. Without that
 * guard this read every row up front and then wrote each one back from that
 * snapshot, so anything a person or an agent typed between the scan and the
 * save was silently replaced by the stale copy. Restyling a folder of hundreds
 * takes long enough, and collaboration is live enough, that the window was
 * real. An item that moved on is left where it is and counted, because
 * changing how something looks is never worth losing what it says.
 */
export async function retemplateFolderItems(
  handle: string,
  folderId: string,
  reference: TemplateReference,
  options: {
    limit?: number;
    /** Type successors only move documents pinned to the version reviewed. */
    fromReference?: TemplateReference;
    audit?: (post: Post) => AuditEntry;
  } = {},
): Promise<{ changed: number; contested: number; remaining: number }> {
  if (!db) throw new Error("Retemplating needs a database.");
  const blogId = await blogIdFor(handle);
  const limit = Math.max(0, Math.min(500, Math.floor(options.limit ?? 500)));
  if (!Number.isFinite(limit)) throw new Error("Invalid migration batch size.");
  // Filter canonical references in SQL before loading any document bodies.
  // Count separately so a bounded page still reports the full remaining work.
  const currentId = sql<string>`${posts.document} #>> '{presentation,template,id}'`;
  const currentVersion = sql<string>`${posts.document} #>> '{presentation,template,version}'`;
  const pendingCondition = and(
    eq(posts.blogId, blogId),
    eq(posts.folderId, folderId),
    isNull(posts.deletedAt),
    sql`${currentId} is not null`,
    sql`${currentVersion} is not null`,
    sql`(${currentId} <> ${reference.id} or ${currentVersion} <> ${String(reference.version)})`,
    ...(options.fromReference ? [
      eq(currentId, options.fromReference.id),
      eq(currentVersion, String(options.fromReference.version)),
    ] : []),
  );
  const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(posts).where(pendingCondition);
  const pendingCount = countRow?.count ?? 0;
  const pending = limit && pendingCount ? await db.select().from(posts)
    .where(pendingCondition).orderBy(asc(posts.createdAt), asc(posts.id)).limit(limit) : [];

  let changed = 0;
  /** Items someone else was editing at the same moment, left as they are. */
  let contested = 0;
  for (const row of pending) {
    const post = mapPost(row);
    const current = post.document;
    if (!current) continue;
    if (post.revision === undefined) {
      // Fail closed. `expectedRevision: undefined` means NO guard, so a row
      // without one would quietly get the unguarded write this exists to
      // prevent. The column is not null with a default, so this should not
      // happen; if it ever does, leaving the item alone is the safe answer.
      contested += 1;
      continue;
    }
    try {
      await savePost(
        handle,
        {
          ...post,
          document: {
            ...current,
            presentation: { ...current.presentation, template: reference },
          },
          template: reference,
        },
        { audit: options.audit?.(post), expectedRevision: post.revision },
      );
      changed += 1;
    } catch (error) {
      // Someone wrote to this item between the scan and now. Their words win.
      if (error instanceof PostConflictError) {
        contested += 1;
        continue;
      }
      throw error;
    }
  }
  return {
    changed,
    contested,
    // What is still waiting after this pass, not "everything past the first
    // page". A contested item is still pending: its turn comes when whoever
    // was typing into it stops.
    remaining: Math.max(0, pendingCount - changed),
  };
}

/**
 * Bookmarks waiting for a capture agent (normally the Mac app). Each entry
 * carries the URL to capture: the first link's href, set at creation.
 */
export async function listPendingCaptures(handle: string): Promise<
  Array<{
    id: string;
    slug: string;
    title: string;
    url: string;
    generation?: string;
  }>
> {
  if (!db) return [];
  const blogId = await blogIdFor(handle);
  const rows = await db
    .select({
      id: posts.id,
      slug: posts.slug,
      title: posts.title,
      linkHref: sql<string | null>`${posts.links}->0->>'href'`,
      captureUrl: sql<string | null>`${posts.capture}->>'url'`,
      capture: posts.capture,
    })
    .from(posts)
    .where(
      and(
        eq(posts.blogId, blogId),
        eq(posts.captureStatus, "pending"),
        isNull(posts.deletedAt),
      ),
    )
    .orderBy(asc(posts.createdAt))
    .limit(20);
  return rows
    .map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      url: row.linkHref ?? row.captureUrl ?? "",
      generation: captureGeneration(row.capture)?.id,
    }))
    .filter((entry) => entry.url);
}

/**
 * Record a capture result. Owned by the capture pipeline, NEVER by the
 * markdown round-trip: a synced file can not wipe or forge capture state.
 * The readable extraction lands in an empty body or replaces the exact prior
 * capture body. A manual edit breaks that hash match, including when a later
 * extraction has more images. Replaced captures retain document history.
 */
export async function saveBookmarkCapture(
  handle: string,
  postId: string,
  capture: BookmarkCapture,
  opts: {
    readableMarkdown?: string;
    failed?: boolean;
    /**
     * The server's cheap title/description fetch sets this: it fills capture
     * metadata but leaves the status pending so the full capture agent (the
     * Mac app, with screenshots and readable assets) still claims the bookmark.
     */
    keepPending?: boolean;
    /** A finalized capture generation replaces, rather than merges, artifacts. */
    replaceCapture?: boolean;
    /** Compare-and-swap guard used when finalizing a staged generation. */
    expectedRevision?: number;
    /** Hidden tombstone that rejects late uploads from a completed generation. */
    completedGeneration?: string;
  } = {},
): Promise<Post | null> {
  if (!db) return null;
  const blogId = await blogIdFor(handle);
  const existing = await db
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.id, postId),
        eq(posts.blogId, blogId),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  const row = existing[0];
  if (!row || row.type !== "bookmark") return null;
  const generationId = opts.completedGeneration ?? captureGeneration(row.capture)?.id;
  const [origin] = generationId ? await db.select().from(agentChanges).where(and(
    eq(agentChanges.postId, postId), eq(agentChanges.captureGeneration, generationId),
  )).orderBy(desc(agentChanges.createdAt)).limit(1) : [];
  const agent = agentChangeContext.getStore() ?? (origin &&
    (origin.actorType === "ai" || origin.actorType === "external_agent") ? {
      userId: origin.actorUserId, connectionId: origin.connectionId,
      runId: origin.runId, actorType: origin.actorType,
    } as const : undefined);
  const previousCapture = publicBookmarkCapture(row.capture);
  const merged: BookmarkCapture = opts.replaceCapture
    ? stripLegacyBookmarkHtmlUrl(capture)
    : mergeBookmarkCapture(previousCapture, capture);
  const readable = opts.readableMarkdown
    ? bookmarkReadableMarkdown(opts.readableMarkdown, merged.assets)
    : "";
  const replaceReadable = shouldReplaceBookmarkReadableAfterRecapture(
    row.body,
    readable,
    previousCapture,
  );
  const body = replaceReadable
    ? readable
    : row.body;
  if (replaceReadable) {
    merged.readableBodyHash = createHash("sha256").update(readable).digest("hex");
  } else {
    merged.readableBodyHash = previousCapture?.readableBodyHash;
  }
  const clean = (value: string | undefined) =>
    (value ?? "").replace(/\s+/g, " ").trim();
  // The bookmark's host derived from its URL: both the placeholder title and the
  // auto-excerpt fall back to it.
  let urlHost = "";
  const sourceUrl = clean(merged.url) || clean(row.links?.[0]?.href);
  if (sourceUrl) {
    try {
      const url = new URL(sourceUrl);
      if (url.protocol === "http:" || url.protocol === "https:") {
        urlHost = url.hostname.replace(/^www\./, "");
      }
    } catch {
      urlHost = "";
    }
  }

  let excerpt = row.excerpt;
  if (!row.excerpt?.trim()) {
    const truncate = (value: string) => {
      if (value.length <= 200) return value;
      const sliced = value.slice(0, 197).trimEnd();
      const wordBreak = sliced.lastIndexOf(" ");
      return `${wordBreak > 120 ? sliced.slice(0, wordBreak) : sliced}...`;
    };
    const autoExcerpt = truncate(
      clean(merged.description) || clean(merged.siteName) || urlHost,
    );
    if (autoExcerpt) excerpt = autoExcerpt;
  }

  // Promote the fetched article title once, so the bookmark reads by its real
  // title (and its file is named for it) instead of the bare host. Only while
  // the title is still the auto-generated host placeholder: never overwrite a
  // title the owner set (e.g. by renaming the file).
  let title = row.title;
  const capturedTitle = clean(merged.title);
  const isHostPlaceholder =
    !clean(row.title) ||
    clean(row.title) === urlHost ||
    clean(row.title) === `www.${urlHost}`;
  if (capturedTitle && isHostPlaceholder) title = capturedTitle;

  // The snapshot is the content model and title/body are projections of it, so
  // the two have to move together. This path used to write the columns alone,
  // which left a captured bookmark claiming a title of "gamedeveloper.com" in
  // its document while the column held the real headline. Nothing reads the
  // drift day to day, which is exactly why it survived: the canonical audit in
  // the release gate is what finds it.
  const canonical = requireDocumentSnapshot(
    row.document,
    `Persisted item ${row.id}`,
  );
  const document =
    canonical.content.title === title && canonical.content.body === body &&
    canonical.content.subtitle === (excerpt || undefined)
      ? canonical
      : {
          ...canonical,
          content: { ...canonical.content, title, body, subtitle: excerpt || undefined },
        };

  const updateQuery = db
    .update(posts)
    .set({
      capture: opts.completedGeneration
        ? completeCaptureGeneration(merged, opts.completedGeneration)
        : opts.replaceCapture
          ? merged
          : retainCaptureGeneration(merged, row.capture),
      document,
      title,
      captureStatus: opts.keepPending
        ? "pending"
        : opts.failed
          ? "failed"
          : "captured",
      excerpt,
      body,
      wordCount: wordCountForMarkdown(body),
      updatedAt: new Date(),
    })
    .where(
      // Always a compare, never an optional one. The body, title, excerpt and
      // whole document below are derived from the row read at the top of this
      // function, so a write that lands in between must be refused. Callers
      // that pass a revision get theirs; the rest get the one this function
      // read, which is the row it actually built its values from. The server's
      // own light capture passes none, and used to overwrite whatever the
      // person had typed into a new bookmark while it was fetching.
      and(eq(posts.id, row.id), isNull(posts.deletedAt),
        eq(posts.revision, opts.expectedRevision ?? row.revision)),
    )
    ;
  // Replacing an unedited capture is a content write, so the prior version is
  // recorded by the same statement that writes the new body.
  const capturePrevious = supersededVersion(blogId, row);
  const captureWriter: RevisionWriter = {
    action: "capture_replaced_body",
    actorType: agent?.actorType ?? "external_agent",
    actorUserId: agent?.userId ?? null,
  };
  const captureForced = (row.body ?? "").trim().length > 0 && body !== row.body;
  const captureHistory = capturePrevious
    ? revisionCteFrom({ previous: capturePrevious, nextBody: body, writer: captureWriter,
        fromCte: "changed", force: captureForced })
    : sql`SELECT 1 WHERE false`;
  if (agent) {
    const changed = updateQuery.returning({ id: posts.id, revision: posts.revision });
    const audit = auditCteFrom({ actorUserId: agent.userId, actorType: agent.actorType,
      actionName: "agent.capture_completed", targetType: "item", targetId: postId,
    }, "changed", sql`changed.id::text`);
    const result = await db.execute(sql`WITH changed AS ${changed}, audit AS (${audit}),
      history AS (${captureHistory}), pruned AS (${revisionPruneCteFrom("changed")}),
      agent_change AS (${agentChangeCte({ source: "changed", postId: sql`changed.id`,
        revision: sql`changed.revision`, changes: agentTextChanges(canonical, document), actor: agent,
      })}) SELECT id FROM changed`);
    if (!result.rows.length) return null;
    const [fresh] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
    return fresh ? mapPost(fresh) : null;
  }
  const changed = updateQuery.returning({ id: posts.id, revision: posts.revision });
  const result = await db.execute(sql`WITH changed AS ${changed},
    history AS (${captureHistory}), pruned AS (${revisionPruneCteFrom("changed")})
    SELECT id FROM changed`);
  if (!result.rows.length) return null;
  const [fresh] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  return fresh ? mapPost(fresh) : null;
}

type BookmarkCaptureGenerationPreparation =
  | { ok: true; generation: BookmarkCaptureGeneration }
  | { ok: false; reason: "missing" | "stale" | "conflict"; message: string };

type BookmarkCaptureGenerationSaveResult =
  | { ok: true; post: Post; finalized: boolean }
  | {
      ok: false;
      reason: "missing" | "stale" | "invalid" | "incomplete" | "conflict";
      message: string;
    };

const CAPTURE_GENERATION_CAS_ATTEMPTS = 5;

export async function prepareBookmarkCaptureGeneration(
  handle: string,
  postId: string,
  params: { requestedGeneration?: string; url: string },
): Promise<BookmarkCaptureGenerationPreparation> {
  if (!db) {
    return { ok: false, reason: "missing", message: "Bookmark not found" };
  }
  const blogId = await blogIdFor(handle);
  for (
    let attempt = 0;
    attempt < CAPTURE_GENERATION_CAS_ATTEMPTS;
    attempt += 1
  ) {
    const rows = await db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.id, postId),
          eq(posts.blogId, blogId),
          eq(posts.type, "bookmark"),
          isNull(posts.deletedAt),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) {
      return { ok: false, reason: "missing", message: "Bookmark not found" };
    }
    const current = captureGeneration(row.capture);
    if (
      params.requestedGeneration &&
      params.requestedGeneration === completedCaptureGeneration(row.capture)
    ) {
      return {
        ok: false,
        reason: "stale",
        message: `Capture generation ${params.requestedGeneration} has already completed`,
      };
    }
    if (current) {
      if (
        params.requestedGeneration &&
        params.requestedGeneration !== current.id
      ) {
        return {
          ok: false,
          reason: "stale",
          message: `Capture generation ${params.requestedGeneration} is no longer current`,
        };
      }
      return { ok: true, generation: current };
    }

    const generationId = params.requestedGeneration || randomUUID();
    const storage = startCaptureGeneration(row.capture, {
      id: generationId,
      url: params.url,
      startedAt: new Date().toISOString(),
    });
    const updated = await db
      .update(posts)
      .set({
        capture: storage,
        captureStatus: "pending",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(posts.id, row.id),
          eq(posts.blogId, blogId),
          eq(posts.revision, row.revision),
          isNull(posts.deletedAt),
        ),
      )
      .returning({ capture: posts.capture });
    const generation = captureGeneration(updated[0]?.capture);
    if (generation) return { ok: true, generation };
  }
  return {
    ok: false,
    reason: "conflict",
    message: "Capture changed while preparing its generation",
  };
}

export async function saveBookmarkCaptureGeneration(
  handle: string,
  postId: string,
  generationId: string,
  incoming: BookmarkCapture,
  opts: {
    readableMarkdown?: string;
    screenshotCount?: number;
    isFinal?: boolean;
    failed?: boolean;
  } = {},
): Promise<BookmarkCaptureGenerationSaveResult> {
  if (!db) {
    return { ok: false, reason: "missing", message: "Bookmark not found" };
  }
  const blogId = await blogIdFor(handle);
  for (
    let attempt = 0;
    attempt < CAPTURE_GENERATION_CAS_ATTEMPTS;
    attempt += 1
  ) {
    const rows = await db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.id, postId),
          eq(posts.blogId, blogId),
          eq(posts.type, "bookmark"),
          isNull(posts.deletedAt),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) {
      return { ok: false, reason: "missing", message: "Bookmark not found" };
    }

    if (opts.failed) {
      const failed = failCaptureGeneration(row.capture, generationId, incoming);
      if (!failed.ok) return failed;
      const saved = await saveBookmarkCapture(handle, postId, failed.capture, {
        failed: true,
        replaceCapture: true,
        expectedRevision: row.revision,
        completedGeneration: generationId,
      });
      if (saved) return { ok: true, post: saved, finalized: true };
      continue;
    }

    const staged = stageCaptureGeneration(row.capture, generationId, incoming, {
      startedAt: new Date().toISOString(),
      readableMarkdown: opts.readableMarkdown,
      screenshotCount: opts.screenshotCount,
    });
    if (!staged.ok) return staged;

    if (opts.isFinal) {
      const finalized = finalizeCaptureGeneration(staged.storage, generationId);
      if (!finalized.ok) return finalized;
      const saved = await saveBookmarkCapture(
        handle,
        postId,
        finalized.capture,
        {
          readableMarkdown: finalized.readableMarkdown,
          replaceCapture: true,
          expectedRevision: row.revision,
          completedGeneration: generationId,
        },
      );
      if (saved) return { ok: true, post: saved, finalized: true };
      continue;
    }

    const updated = await db
      .update(posts)
      .set({
        capture: staged.storage,
        captureStatus: "pending",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(posts.id, row.id),
          eq(posts.blogId, blogId),
          eq(posts.revision, row.revision),
          isNull(posts.deletedAt),
        ),
      )
      .returning();
    if (updated[0]) {
      return { ok: true, post: mapPost(updated[0]), finalized: false };
    }
  }
  return {
    ok: false,
    reason: "conflict",
    message: "Capture changed while saving its generation",
  };
}

type LegacyBookmarkCapture = BookmarkCapture & { htmlUrl?: unknown };

export function legacyBookmarkHtmlUrl(
  capture: BookmarkCapture | null | undefined,
): string | undefined {
  const value = (capture as LegacyBookmarkCapture | null | undefined)?.htmlUrl;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function stripLegacyBookmarkHtmlUrl(
  capture: BookmarkCapture,
): BookmarkCapture {
  const sanitized: LegacyBookmarkCapture = { ...capture };
  delete sanitized.htmlUrl;
  return sanitized;
}

export function mergeBookmarkCapture(
  existing: BookmarkCapture | null | undefined,
  incoming: BookmarkCapture,
): BookmarkCapture {
  const merged = stripLegacyBookmarkHtmlUrl({
    ...(existing ?? {}),
    ...incoming,
  });
  const assets = mergeBookmarkCaptureAssets(existing?.assets, incoming.assets);
  if (assets.length > 0) merged.assets = assets;
  const screenshotTiles = mergeBookmarkCaptureScreenshotTiles(
    existing?.screenshotTiles,
    incoming.screenshotTiles,
  );
  if (screenshotTiles.length > 0) {
    merged.screenshotTiles = screenshotTiles;
    merged.screenshotUrl = screenshotTiles[0]?.url ?? merged.screenshotUrl;
  }
  return merged;
}

function mergeBookmarkCaptureScreenshotTiles(
  existing: BookmarkCapture["screenshotTiles"],
  incoming: BookmarkCapture["screenshotTiles"],
): NonNullable<BookmarkCapture["screenshotTiles"]> {
  const byIndex = new Map<
    number,
    NonNullable<BookmarkCapture["screenshotTiles"]>[number]
  >();
  for (const tile of existing ?? []) {
    if (Number.isInteger(tile.index) && tile.index >= 0 && tile.url) {
      byIndex.set(tile.index, tile);
    }
  }
  for (const tile of incoming ?? []) {
    if (Number.isInteger(tile.index) && tile.index >= 0 && tile.url) {
      byIndex.set(tile.index, tile);
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

function mergeBookmarkCaptureAssets(
  existing: BookmarkCaptureAsset[] | undefined,
  incoming: BookmarkCaptureAsset[] | undefined,
): BookmarkCaptureAsset[] {
  const byOriginalUrl = new Map<string, BookmarkCaptureAsset>();
  for (const asset of existing ?? []) {
    if (asset.originalUrl && asset.url)
      byOriginalUrl.set(asset.originalUrl, asset);
  }
  for (const asset of incoming ?? []) {
    if (asset.originalUrl && asset.url)
      byOriginalUrl.set(asset.originalUrl, asset);
  }
  return [...byOriginalUrl.values()];
}

function bookmarkReadableMarkdown(
  readableMarkdown: string,
  assets: BookmarkCaptureAsset[] | undefined,
): string {
  const replacements = new Map<string, string>();
  for (const asset of assets ?? []) {
    if (asset.originalUrl && asset.url)
      replacements.set(asset.originalUrl, asset.url);
  }
  return localizeRemoteMarkdownImages(readableMarkdown, replacements).trim();
}

export function shouldReplaceBookmarkReadableAfterRecapture(
  currentBody: string,
  nextBody: string,
  previousCapture: BookmarkCapture | null | undefined,
): boolean {
  if (!nextBody) return false;
  if (!currentBody.trim()) return true;
  const expected = previousCapture?.readableBodyHash;
  return Boolean(expected && createHash("sha256").update(currentBody).digest("hex") === expected);
}

/** Enter a fresh bookmark into the capture pipeline. */
export async function markCapturePending(
  handle: string,
  postId: string,
  url: string,
  options: { audit?: AuditEntry } = {},
): Promise<Post | null> {
  if (!db) return null;
  const blogId = await blogIdFor(handle);
  // Read, derive, write: the capture column is rebuilt from the row that was
  // read, so the write has to refuse a row that moved in between. Without the
  // compare, a recapture request that read a moment before the capture
  // agent's final upload landed would erase that generation's assets and
  // screenshot from the row while the body still pointed at them. Its sibling
  // prepareBookmarkCaptureGeneration has done exactly this for the same
  // column all along.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.id, postId),
          eq(posts.blogId, blogId),
          eq(posts.type, "bookmark"),
          isNull(posts.deletedAt),
        ),
      )
      .limit(1);
    const row = existing[0];
    if (!row) return null;

    const capture = startCaptureGeneration(row.capture, {
      id: randomUUID(),
      url,
      startedAt: new Date().toISOString(),
    });
    delete capture.error;

    const updateQuery = db
      .update(posts)
      .set({ captureStatus: "pending", capture, updatedAt: new Date() })
      .where(
        and(
          eq(posts.id, postId),
          eq(posts.blogId, blogId),
          eq(posts.type, "bookmark"),
          isNull(posts.deletedAt),
          eq(posts.revision, row.revision),
        ),
      )
      .returning({ id: posts.id, revision: posts.revision });
    let updatedId: string | undefined;
    if (options.audit) {
      const auditCte = auditCteFrom(
        options.audit,
        "changed",
        sql`changed.id::text`,
      );
      const result = await db.execute(sql`
        WITH changed AS ${updateQuery}, audit AS (${auditCte}), agent_change AS (${agentChangeCte({
          source: "changed", postId: sql`changed.id`, revision: sql`changed.revision`, changes: [],
          captureGeneration: captureGeneration(capture)?.id,
        })})
        SELECT id FROM changed
      `);
      updatedId = (result.rows[0] as { id?: string } | undefined)?.id;
    } else {
      updatedId = (await updateQuery)[0]?.id;
    }
    // No row matched: somebody wrote between the read and the write. Read
    // again and rebuild the capture on what is there now.
    if (!updatedId) continue;
    const [fresh] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, updatedId), eq(posts.blogId, blogId)))
      .limit(1);
    return fresh ? mapPost(fresh) : null;
  }
  // Every caller reads null as "there is nothing to capture here".
  return null;
}

/**
 * Move a document into a folder by path. Presentation and visibility belong to
 * the document, so moving never changes either one.
 */
export async function setPostFolder(
  handle: string,
  postId: string,
  folderPath: string,
): Promise<Post | null> {
  if (!db) return null;
  const blogId = await blogIdFor(handle);
  const target = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        eq(folders.path, folderPath),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  const folder = target[0];
  if (!folder) throw new Error(`unknown folder "${folderPath}"`);
  const existing = await db
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.id, postId),
        eq(posts.blogId, blogId),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  const row = existing[0];
  if (!row) throw new Error("Post not found");
  // A slug is only unique WITHIN a folder, so a move can collide with an
  // item already sitting in the destination. Re-slug rather than refuse: the
  // person asked for the item to be moved, not for a lecture about URLs, and
  // the old slug is kept in slug_history so existing links still resolve.
  const slug =
    row.folderId === folder.id
      ? row.slug
      : await freeSlugInFolder(folder.id, row.slug);
  const reslugged = slug !== row.slug;
  if (row.visibility === "public" && row.folderId !== folder.id) {
    await assertPublicPathAvailable(blogId, folder.path, slug, row.id);
  }
  const changed = db.update(posts).set({
    folderId: folder.id,
    updatedAt: new Date(),
    ...(reslugged ? {
      slug,
      slugHistory: Array.from(new Set([...(row.slugHistory ?? []), row.slug])),
    } : {}),
  }).where(and(eq(posts.id, row.id), eq(posts.blogId, blogId), isNull(posts.deletedAt)))
    .returning({ id: posts.id });
  const audit = auditCteFrom({
    actorType: "human", actionName: "move_document", targetType: "item",
    inputSummary: row.folderId ?? "root", outputSummary: folder.id,
  }, "changed", sql`changed.id::text`);
  const hold = row.origin === "feed" && row.folderId !== folder.id
    ? holdInsertCte({ postId: row.id, blogId: sql`${blogId}::uuid`, reason: "manual_save",
        sourceId: sql`${row.id}::text`, createdById: null, fromCte: "changed" })
    : sql`SELECT 1 WHERE false`;
  try {
    const result = await db.execute(sql`WITH changed AS ${changed},
      audit AS (${audit}), hold AS (${hold}) SELECT id FROM changed`);
    if (!result.rows.length) return null;
    const post = await getPostByIdUncached(handle, row.id);
    return post && row.origin === "feed" && row.folderId !== folder.id
      ? { ...post, filed: true } : post;
  } catch (error) {
    if (isPostsSlugConflict(error)) throw new Error("That URL is already used");
    throw error;
  }
}

/**
 * Move (change folder) and/or rename (change slug) a post in ONE update that
 * touches only folder_id and slug, never the body. The sync PATCH route maps a
 * File Provider reparent/rename here; keeping the update to those two columns
 * means a content PUT that lands concurrently can never be clobbered by a stale
 * full-row save (which re-sending the whole `post` would do). Returns the post,
 * whether a write occurred, and the prior slug; null means the post no longer
 * exists. Throws on an unknown target folder, a stale base, or a slug collision.
 */
export async function movePostFile(
  handle: string,
  postId: string,
  changes: {
    folderId?: string;
    slug?: string;
    title?: string;
    expectedRevision?: number;
  },
  audit?: AuditEntry,
): Promise<{ post: Post; changed: boolean; previousSlug: string } | null> {
  if (!db) return null;
  const blogId = await blogIdFor(handle);
  const existing = await db
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.id, postId),
        eq(posts.blogId, blogId),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  const row = existing[0];
  if (!row) return null;
  if (
    changes.expectedRevision !== undefined &&
    row.revision !== changes.expectedRevision
  ) {
    throw new PostConflictError();
  }

  const set: {
    updatedAt: Date;
    folderId?: string;
    slug?: string;
    title?: string;
    document?: DocumentSnapshot;
  } = {
    updatedAt: new Date(),
  };
  let destinationFolderPath: string | undefined;

  if (changes.folderId !== undefined) {
    const target = await db
      .select()
      .from(folders)
      .where(
        and(
          eq(folders.blogId, blogId),
          eq(folders.id, changes.folderId),
          isNull(folders.deletedAt),
        ),
      )
      .limit(1);
    const folder = target[0];
    if (!folder) throw new Error(`unknown folder "${changes.folderId}"`);
    // Only a real move counts: setting folder_id to the folder it is already in
    // would still run the update and bump the revision, making a same-folder
    // PATCH look like a change to every client.
    if (folder.id !== row.folderId) set.folderId = folder.id;
    destinationFolderPath = folder.path;
  }

  if (changes.slug !== undefined) {
    const slug = sanitizePostSlug(changes.slug, row.slug);
    if (slug !== row.slug) set.slug = slug;
  }

  // A Finder rename retitles the post (the filename is the title). Only a real
  // change counts, so a rename to the same title is a no-op like a same-folder
  // move. The slug/URL is deliberately left alone (rename != reslug).
  if (changes.title !== undefined && changes.title !== row.title) {
    set.title = changes.title;
    const document = requireDocumentSnapshot(
      row.document,
      `Persisted item ${row.id}`,
    );
    set.document = validateDocumentSnapshot({
      ...document,
      content: { ...document.content, title: changes.title },
    });
  }

  // Nothing actually changes (same folder, same slug, same title): return the
  // current row untouched rather than bump the revision and spuriously advance
  // the change cursor, which would make a no-op PATCH look like a real edit.
  if (
    set.folderId === undefined &&
    set.slug === undefined &&
    set.title === undefined
  ) {
    return { post: mapPost(row), changed: false, previousSlug: row.slug };
  }

  if (row.visibility === "public" && (set.folderId || set.slug)) {
    if (!destinationFolderPath) {
      const currentFolder = row.folderId
        ? await getFolderById(handle, row.folderId)
        : await getFolderByPath(handle, BLOG_FOLDER_PATH);
      destinationFolderPath = currentFolder?.path;
    }
    if (!destinationFolderPath) throw new Error("Folder not found");
    await assertPublicPathAvailable(
      blogId,
      destinationFolderPath,
      set.slug ?? row.slug,
      row.id,
    );
  }

  // The revision guard makes the move atomic: if a concurrent writer committed
  // between the select above and this update, the revision no longer matches and
  // we conflict instead of overwriting their metadata change.
  const guard =
    changes.expectedRevision !== undefined
      ? [eq(posts.revision, changes.expectedRevision)]
      : [];
  const where = and(
    eq(posts.id, row.id),
    eq(posts.blogId, blogId),
    isNull(posts.deletedAt),
    ...guard,
    ...(agentChangeContext.getStore() ? [eq(posts.revision, row.revision)] : []),
  );
  try {
    let movedId: string | undefined;
    // A Finder rename rewrites the document's title. The shrink measure is
    // body-only and would never fire for it, so force the version: without it
    // no restore can return the old title without also reverting the body.
    const movePrevious = supersededVersion(blogId, row);
    const moveWriter: RevisionWriter = audit
      ? { action: audit.actionName, actorType: audit.actorType, actorUserId: audit.actorUserId ?? null }
      : { action: "move_item_file", actorType: "human", actorUserId: null };
    const moveHistory = movePrevious
      ? revisionCteFrom({
          previous: movePrevious,
          nextBody: movePrevious.body,
          writer: moveWriter,
          fromCte: "changed",
          force: set.title !== undefined,
        })
      : sql`SELECT 1 WHERE false`;
    const filedHold = row.origin === "feed" && set.folderId !== undefined
      ? holdInsertCte({ postId: row.id, blogId: sql`${blogId}::uuid`, reason: "manual_save",
          sourceId: sql`${row.id}::text`, createdById: audit?.actorUserId ?? null, fromCte: "changed" })
      : sql`SELECT 1 WHERE false`;
    if (audit) {
      // Atomic: the metadata move and its audit row commit in ONE neon-http
      // transaction. The drizzle UPDATE is embedded as the CTE body so its
      // columns/params are built by the query builder (no hand-written SQL),
      // and the audit lands iff the guard matched a row.
      // No parens around ${updateQuery}: drizzle renders an embedded statement
      // already wrapped in parens, so `AS ${q}` yields the single-paren CTE body
      // `AS (update ...)`. Wrapping it again would produce `AS ((update ...))`,
      // which Postgres rejects as a syntax error.
      const updateQuery = db
        .update(posts)
        .set(set)
        .where(where)
        .returning({ id: posts.id, revision: posts.revision });
      const auditCte = auditCteFrom(audit, "changed", sql`changed.id::text`);
      const result = await db.execute(sql`
        WITH changed AS ${updateQuery}, audit AS (${auditCte}), filed_hold AS (${filedHold}),
        history AS (${moveHistory}), pruned AS (${revisionPruneCteFrom("changed")}),
        agent_change AS (${agentChangeCte({
          source: "changed", postId: sql`changed.id`, revision: sql`changed.revision`,
          changes: agentTextChanges(requireDocumentSnapshot(row.document, "Rename baseline"), set.document ?? requireDocumentSnapshot(row.document, "Rename result")),
        })})
        SELECT id FROM changed
      `);
      movedId = (result.rows[0] as { id?: string } | undefined)?.id;
    } else {
      const changed = db
        .update(posts)
        .set(set)
        .where(where)
        .returning({ id: posts.id, revision: posts.revision });
      const result = await db.execute(sql`
        WITH changed AS ${changed}, filed_hold AS (${filedHold}), history AS (${moveHistory}),
        pruned AS (${revisionPruneCteFrom("changed")})
        SELECT id FROM changed
      `);
      movedId = (result.rows[0] as { id?: string } | undefined)?.id;
    }
    if (movedId) {
      // Re-read the mapped row (the CTE returns raw columns; a fresh select
      // keeps the drizzle mapping and reflects the trigger-assigned revision).
      const [fresh] = await db
        .select()
        .from(posts)
        .where(and(eq(posts.id, row.id), eq(posts.blogId, blogId)))
        .limit(1);
      return {
        post: { ...mapPost(fresh ?? row), ...(row.origin === "feed" && set.folderId ? { filed: true } : {}) },
        changed: true,
        previousSlug: row.slug,
      };
    }
    // Guarded and matched nothing: the row moved under us (the select saw it,
    // the guarded update did not). A conflict, not a silent no-op.
    if (changes.expectedRevision !== undefined) throw new PostConflictError();
    return null;
  } catch (error) {
    if (isPostsSlugConflict(error)) throw new Error("That URL is already used");
    throw error;
  }
}

/** One folder by its full path, or null. */
export async function getFolderByPath(
  handle: string,
  path: string,
): Promise<Folder | null> {
  if (!db) throw new Error(NO_DATABASE);
  const blogId = await blogIdFor(handle);
  const rows = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        eq(folders.path, path),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ? mapFolder(rows[0]) : null;
}

/** One folder by its id within the blog, or null. */
export async function getFolderById(
  handle: string,
  folderId: string,
): Promise<Folder | null> {
  if (!db) throw new Error(NO_DATABASE);
  const blogId = await blogIdFor(handle);
  const rows = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.blogId, blogId),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ? mapFolder(rows[0]) : null;
}

/** The public post kind a folder mode files new items as. */
export function defaultPostTypeForFolderMode(mode: FolderMode): ItemKind {
  switch (mode) {
    case "notes":
      return "note";
    case "bookmarks":
      return "bookmark";
    default:
      return "article";
  }
}

type CreateDraftOptions = {
  representation?: FileRepresentation;
  template?: { id: string; version: number };
  /** A complete canonical document for structured creation. The store still
   * owns validation, projection, audit, and the atomic insert. */
  document?: DocumentSnapshot;
  audit?: AuditEntry;
  /**
   * A claim already created by claimIdempotencyKey. When supplied, resolving
   * that claim, inserting the final document, and writing its audit row happen
   * in one SQL statement. An ambiguous response can therefore never leave a
   * committed item behind an unresolved key that a later retry may reclaim.
   */
  idempotencyKey?: string;
  /**
   * Initial draft content for callers that already know the complete item.
   * The store persists this content and its audit in one statement, avoiding
   * a visible placeholder followed by a second, separately audited save.
   */
  initial?: Partial<
    Pick<
      Post,
      | "type"
      | "slug"
      | "title"
      | "excerpt"
      | "accent"
      | "cover"
      | "coverCaption"
      | "coverHeight"
      | "body"
      | "starred"
      | "gallery"
      | "links"
      | "tags"
      | "videoUrl"
      | "venue"
      | "duration"
    >
  >;
  /**
   * "feed" for an article a feed connection imported; "manual" otherwise.
   * See posts.origin. Only the reading importer sets this.
   */
  origin?: "manual" | "feed";
};

/**
 * Create an empty draft directly inside a specific folder (a File Provider
 * create knows the target folder, unlike the compatibility createDraft). New
 * documents inherit the folder's template and are private until explicitly
 * shared or published.
 */
/**
 * A slug nothing live in this folder is already using.
 *
 * The slug comes from the title, and `(folder_id, slug)` is unique among live
 * rows, so asking for a second note called the same thing as the first threw
 * a constraint violation that reached the person as "The item could not be
 * saved. Try again." Trying again produced the same collision forever. Two
 * notes may share a title; only their URLs have to differ.
 *
 * Every create goes through this function, so the rule lives here rather than
 * in each caller that happens to derive a slug.
 */
async function freeSlugInFolder(
  folderId: string,
  desired: string,
): Promise<string> {
  if (!db) return desired;
  const taken = await db
    .select({ slug: posts.slug })
    .from(posts)
    .where(and(eq(posts.folderId, folderId), isNull(posts.deletedAt)));
  const used = new Set(taken.map((row) => row.slug));
  if (!used.has(desired)) return desired;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = sanitizePostSlug(`${desired}-${suffix}`, "post");
    if (!used.has(candidate)) return candidate;
  }
  return sanitizePostSlug(`${desired}-${Date.now().toString(36)}`, "post");
}

export async function createDraftInFolder(
  handle: string,
  folderId: string,
  options: CreateDraftOptions = {},
): Promise<Post> {
  if (!db) throw new Error("createDraftInFolder requires DATABASE_URL");
  const folder = await getFolderById(handle, folderId);
  if (!folder) throw new Error("Folder not found");
  const type =
    options.initial?.type ?? defaultPostTypeForFolderMode(folder.mode);
  const template = options.template ??
    (options.initial?.type && type !== defaultPostTypeForFolderMode(folder.mode)
      ? { id: legacyTemplateId(type), version: 1 }
      : folder.defaultTemplate ?? { id: legacyTemplateId(type), version: 1 });
  const blogId = await blogIdFor(handle);
  const id = crypto.randomUUID();
  const slug = await freeSlugInFolder(
    folder.id,
    sanitizePostSlug(
      options.initial?.slug ?? `untitled-${Date.now().toString(36)}`,
      "post",
    ),
  );
  const starter = options.document ? undefined : await getDocumentTemplate(blogId, template);
  const initialDocument = documentFromStarter(template, starter);
  const seed: Post = {
    type,
    slug,
    title: options.initial?.title ?? initialDocument.content.title,
    excerpt: options.initial?.excerpt,
    accent: options.initial?.accent,
    cover: options.initial?.cover,
    coverCaption: options.initial?.coverCaption,
    coverHeight: options.initial?.coverHeight,
    body: options.initial?.body ?? initialDocument.content.body,
    starred: options.initial?.starred ?? false,
    gallery: options.initial?.gallery,
    links: options.initial?.links,
    tags: normalizeTags(options.initial?.tags),
    videoUrl: options.initial?.videoUrl,
    venue: options.initial?.venue,
    duration: options.initial?.duration,
    status: "draft",
    pinned: false,
    folderId: folder.id,
    template,
    visibility: "private",
  };
  const legacy = documentFromLegacyPost(seed);
  const sourceDocument = options.document ?? { ...legacy, content: { ...legacy.content,
    fields: { ...initialDocument.content.fields, ...legacy.content.fields },
  } };
  const document = validateDocumentSnapshot({
    ...sourceDocument,
    presentation: {
      ...sourceDocument.presentation,
      template,
    },
  });
  const projection = legacyProjectionFromDocument(document);
  const audit = options.audit
    ? { ...options.audit, targetId: id }
    : {
        actorType: "human" as const,
        actionName: "create_document",
        targetType: "item" as const,
        targetId: id,
        outputSummary: `${template.id}@${template.version}`,
      };
  // Make a keyed insert depend on successfully resolving the exact unresolved
  // claim. If the claim vanished or was resolved concurrently, `claimed` is
  // empty and the scalar blog id below becomes null, so the NOT NULL constraint
  // aborts the whole statement (including the claim update and audit).
  const insertBlogId = options.idempotencyKey
    ? sql<string>`(SELECT blog_id FROM claimed LIMIT 1)`
    : blogId;
  const insertQuery = db
    .insert(posts)
    .values({
      id,
      blogId: insertBlogId,
      folderId: folder.id,
      representation: options.representation ?? DEFAULT_FILE_REPRESENTATION,
      document,
      visibility: "private",
      templateId: template.id,
      templateVersion: template.version,
      type,
      slug,
      title: projection.title,
      excerpt: projection.excerpt || null,
      accent: projection.accent,
      cover: projection.cover,
      coverCaption: projection.coverCaption,
      coverHeight: projection.coverHeight,
      gallery: projection.gallery,
      links: projection.links,
      tags: projection.tags,
      videoUrl: projection.videoUrl,
      venue: projection.venue,
      duration: projection.duration,
      body: projection.body,
      wordCount: wordCountForMarkdown(projection.body),
      status: "draft",
      pinned: false,
      starred: seed.starred,
      origin: options.origin ?? "manual",
      publishedAt: null,
    })
    .returning({ id: posts.id, revision: posts.revision });
  const auditCte = auditCteFrom(audit, "changed", sql`changed.id::text`);
  try {
    const result = options.idempotencyKey
      ? await db.execute(sql`
          WITH claimed AS (
            UPDATE ${idempotencyKeys}
            SET result_kind = 'post', result_id = ${id}
            WHERE blog_id = ${blogId}
              AND key = ${options.idempotencyKey}
              AND result_id IS NULL
            RETURNING blog_id
          ), changed AS ${insertQuery}, audit AS (${auditCte}), agent_change AS (${agentChangeCte({
            source: "changed", postId: sql`changed.id`, revision: sql`changed.revision`,
            changes: agentTextChanges(null, document),
          })})
          SELECT id FROM changed
        `)
      : await db.execute(sql`
          WITH changed AS ${insertQuery}, audit AS (${auditCte}), agent_change AS (${agentChangeCte({
            source: "changed", postId: sql`changed.id`, revision: sql`changed.revision`,
            changes: agentTextChanges(null, document),
          })})
          SELECT id FROM changed
        `);
    const createdId = (result.rows[0] as { id?: string } | undefined)?.id;
    if (!createdId) throw new Error("The draft could not be created");
    const [fresh] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, createdId), eq(posts.blogId, blogId)))
      .limit(1);
    if (!fresh) throw new Error("The created draft is unavailable");
    return mapPost(fresh);
  } catch (error) {
    if (isPostsSlugConflict(error)) throw new Error("That URL is already used");
    throw error;
  }
}

function cleanFolderMode(value: string | null): FolderMode {
  if (value === "notes" || value === "bookmarks") return value;
  return "blog";
}

async function workspaceFoldersByBlogId(blogId: string): Promise<Folder[]> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        inArray(
          folders.path,
          WORKSPACE_FOLDERS.map((folder) => folder.path),
        ),
        isNull(folders.deletedAt),
      ),
    )
    .orderBy(asc(folders.position), asc(folders.createdAt));
  return rows.map(mapFolder);
}

// Provision ALL system folders: one multi-row INSERT with ON CONFLICT DO
// NOTHING settles races on the (blog, path) partial unique index, same pattern
// as blogs, then one SELECT reads the settled rows back in order.
export async function ensureWorkspaceFolders(
  blogId: string,
): Promise<Folder[]> {
  if (!db) throw new Error(NO_DATABASE);
  await db
    .insert(folders)
    .values(
      WORKSPACE_FOLDERS.map((folder) => ({
        blogId,
        name: folder.name,
        path: folder.path,
        mode: folder.mode,
        position: folder.position,
        parentId: folder.parentId,
        defaultTemplateId: folder.defaultTemplate?.id ?? "texttext.article",
        defaultTemplateVersion: folder.defaultTemplate?.version ?? 1,
      })),
    )
    .onConflictDoNothing();
  const rows = await workspaceFoldersByBlogId(blogId);
  if (rows.length < WORKSPACE_FOLDERS.length) {
    throw new Error("failed to ensure the workspace folders");
  }
  return rows;
}

async function provisionNewWorkspaceDefaults(blogId: string, actorUserId: string): Promise<void> {
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root) throw new Error("TextText file storage is not configured");
  await provisionFileWorkspace({ root, workspaceId: blogId, ...folderMoveCoordinator(root) });
  const digest = createHash("sha256").update(`provision-complete-v1:${blogId}`).digest("hex");
  const id = `${digest.slice(0,8)}-${digest.slice(8,12)}-${digest.slice(12,16)}-${digest.slice(16,20)}-${digest.slice(20,32)}`;
  await db!.insert(actionAudit).values({ id, actorUserId, actorType: "human",
    actionName: "provision_file_workspace_v1_complete", targetType: "workspace", targetId: blogId,
  }).onConflictDoNothing({ target: actionAudit.id });
}

async function resumeWorkspaceProvisioning(actorUserId: string): Promise<void> {
  const pending = await db!.select({ workspaceId: actionAudit.targetId }).from(actionAudit).where(and(
    eq(actionAudit.actorUserId, actorUserId), eq(actionAudit.actionName, "provision_file_workspace_v1"),
  ));
  const completed = await db!.select({ workspaceId: actionAudit.targetId }).from(actionAudit).where(and(
    eq(actionAudit.actorUserId, actorUserId), eq(actionAudit.actionName, "provision_file_workspace_v1_complete"),
  ));
  const done = new Set(completed.map(row => row.workspaceId));
  for (const row of pending) if (row.workspaceId && !done.has(row.workspaceId)) await provisionNewWorkspaceDefaults(row.workspaceId, actorUserId);
}

/**
 * Add the durable AI connection and live-canvas guides to workspaces created
 * before they became provisioning defaults. Safe to run on every release.
 */
export async function backfillWorkspaceAgentGuides(): Promise<{
  workspaces: number;
  inserted: number;
  updated: number;
}> {
  if (!db) return { workspaces: 0, inserted: 0, updated: 0 };

  const workspaceRows = await db.select({ id: blogs.id }).from(blogs);
  let inserted = 0;
  let updated = 0;

  for (const workspace of workspaceRows) {
    const workspaceFolders = await ensureWorkspaceFolders(workspace.id);
    const documentationFolder = workspaceFolders.find(
      (folder) => folder.path === "documentation",
    );
    if (!documentationFolder) {
      throw new Error(`documentation folder missing for workspace ${workspace.id}`);
    }

    const added = await db
      .insert(posts)
      .values(starterAgentGuideValues(workspace.id, documentationFolder.id))
      .onConflictDoNothing({
        target: [posts.folderId, posts.slug],
        where: sql`${posts.deletedAt} is null`,
      })
      .returning({ id: posts.id });

    inserted += added.length;

    const guideValues = starterAgentGuideValues(workspace.id, documentationFolder.id);
    const guideBySlug = new Map<string, (typeof guideValues)[number]>(
      guideValues.map((guide) => [guide.slug, guide]),
    );
    const starterBySlug = new Map<
      string,
      (typeof STARTER_AGENT_GUIDES)[number]
    >(STARTER_AGENT_GUIDES.map((guide) => [guide.slug, guide]));
    const existingGuides = await db
      .select({
        id: posts.id,
        slug: posts.slug,
        title: posts.title,
        body: posts.body,
        document: posts.document,
        revision: posts.revision,
      })
      .from(posts)
      .where(
        and(
          eq(posts.folderId, documentationFolder.id),
          inArray(posts.slug, STARTER_AGENT_GUIDES.map((guide) => guide.slug)),
          isNull(posts.deletedAt),
        ),
      );

    let workspaceUpdated = 0;
    for (const existing of existingGuides) {
      const starter = starterBySlug.get(existing.slug);
      const current = guideBySlug.get(existing.slug);
      if (!starter || !current || existing.body === current.body) continue;

      const content = existing.document.content;
      const untouchedSnapshot =
        existing.title === starter.title &&
        content.title === existing.title &&
        content.body === existing.body &&
        content.subtitle === undefined &&
        Object.keys(content.fields).length === 0 &&
        content.tags.length === 0 &&
        content.assets.length === 0 &&
        existing.document.presentation.template.id === "texttext.note" &&
        existing.document.presentation.template.version === 1 &&
        Object.keys(existing.document.presentation.theme).length === 0;
      const existingBodyHash = createHash("sha256")
        .update(existing.body)
        .digest("hex");
      const knownBody = starter.knownBodyHashes.some(
        (hash) => hash === existingBodyHash,
      );
      if (!untouchedSnapshot || !knownBody) continue;

      const refreshed = await db
        .update(posts)
        .set({
          document: current.document,
          title: current.title,
          body: current.body,
          wordCount: current.wordCount,
          revision: sql`nextval('texttext_change_seq')`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(posts.id, existing.id),
            eq(posts.revision, existing.revision),
          ),
        )
        .returning({ id: posts.id });
      workspaceUpdated += refreshed.length;
    }
    updated += workspaceUpdated;

    if (added.length > 0 || workspaceUpdated > 0) {
      await recordAction({
        actorType: "external_agent",
        actionName: "backfill_workspace_agent_guides",
        targetType: "workspace",
        targetId: workspace.id,
        inputSummary: `${added.length} inserted, ${workspaceUpdated} refreshed private AI guide notes`,
      });
    }
  }

  return { workspaces: workspaceRows.length, inserted, updated };
}

// The system folder a post of this type belongs in. New blogs are provisioned
// at creation, and older blogs are covered by the backfill migration.
async function folderForPostType(
  blogId: string,
  type: ItemKind,
): Promise<Folder> {
  const path = folderPathForPostType(type);
  const rows = await db!
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        eq(folders.path, path),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  if (!rows[0]) throw new Error(`missing the "${path}" workspace folder`);
  return mapFolder(rows[0]);
}

async function getFoldersUncached(handle: string): Promise<Folder[]> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select({
      id: folders.id,
      blogId: folders.blogId,
      name: folders.name,
      path: folders.path,
      parentId: folders.parentId,
      mode: folders.mode,
      defaultTemplateId: folders.defaultTemplateId,
      defaultTemplateVersion: folders.defaultTemplateVersion,
      position: folders.position,
      createdAt: folders.createdAt,
      updatedAt: folders.updatedAt,
      deletedAt: folders.deletedAt,
    })
    .from(folders)
    .innerJoin(blogs, eq(folders.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(folders.deletedAt),
      ),
    )
    .orderBy(asc(folders.position), asc(folders.createdAt));
  return rows.map(mapFolder);
}

const getFoldersCached = cache(getFoldersUncached);

export async function getFolders(handle: string): Promise<Folder[]> {
  // React's cache() covers a rendering tree; the read scope covers a route
  // handler, which is where the reading surfaces live and where this was
  // being asked four to eight times for one answer.
  return onceInRead(`folders:${handle}`, () => getFoldersCached(handle));
}

// Posts scoped to one folder of the workspace, identified by its path. Posts
// with a NULL folder_id (created before the folders backfill) count as living
// in the default "blog" folder.
async function getFolderPostsUncached(
  handle: string,
  folderPath: string,
  publishedOnly: boolean,
): Promise<Post[]> {
  if (!db) throw new Error(NO_DATABASE);

  // The blog home ("blog") is the additive view of everything blog-mode: the
  // root plus every subfolder, so filing a post into a category keeps it on
  // the home (with a chip) rather than hiding it. A category page asks for an
  // exact subfolder path instead. Notes and bookmarks stay path-exact.
  const inFolder =
    folderPath === DEFAULT_FOLDER_PATH
      ? or(
          isNull(posts.folderId),
          eq(folders.path, folderPath),
          like(folders.path, `${folderPath}/%`),
        )
      : eq(folders.path, folderPath);
  const rows = await db
    .select(postListSelection())
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .leftJoin(
      folders,
      and(eq(posts.folderId, folders.id), isNull(folders.deletedAt)),
    )
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        publishedOnly ? ne(posts.type, "note") : undefined,
        publishedOnly ? ne(posts.type, "bookmark") : undefined,
        publishedOnly ? eq(posts.visibility, "public") : undefined,
        publishedOnly ? eq(posts.status, "published") : undefined,
        inFolder,
      ),
    )
    .orderBy(
      desc(posts.pinned),
      publishedOnly ? desc(posts.publishedAt) : desc(posts.updatedAt),
      desc(posts.createdAt),
    );
  const selected = rows.map(mapPostList);
  return publishedOnly
    ? selected.map(withoutPersonalWorkspaceMetadata)
    : selected;
}

const getFolderPostsCached = cache(getFolderPostsUncached);

export async function getFolderPosts(
  handle: string,
  folderPath: string,
  opts: { publishedOnly?: boolean } = {},
): Promise<Post[]> {
  return getFolderPostsCached(handle, folderPath, opts.publishedOnly ?? false);
}

async function getFolderPostFilesUncached(
  handle: string,
  folderPath: string,
  publishedOnly: boolean,
  exact: boolean,
): Promise<Post[]> {
  if (!db) throw new Error(NO_DATABASE);

  // The blog root normally absorbs its descendants (the public blog view lists
  // every article, wherever it is filed). The sync manifest asks for `exact`:
  // a File Provider tree must place each post in exactly one container, so the
  // root returns only its direct children and each subfolder lists its own.
  const inFolder =
    folderPath === DEFAULT_FOLDER_PATH
      ? exact
        ? or(isNull(posts.folderId), eq(folders.path, folderPath))
        : or(
            isNull(posts.folderId),
            eq(folders.path, folderPath),
            like(folders.path, `${folderPath}/%`),
          )
      : eq(folders.path, folderPath);
  const rows = await db
    .select()
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .leftJoin(
      folders,
      and(eq(posts.folderId, folders.id), isNull(folders.deletedAt)),
    )
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        publishedOnly ? ne(posts.type, "note") : undefined,
        publishedOnly ? ne(posts.type, "bookmark") : undefined,
        publishedOnly ? eq(posts.visibility, "public") : undefined,
        publishedOnly ? eq(posts.status, "published") : undefined,
        inFolder,
      ),
    )
    .orderBy(
      desc(posts.pinned),
      publishedOnly ? desc(posts.publishedAt) : desc(posts.updatedAt),
      desc(posts.createdAt),
    );
  const selected = rows.map((r) => mapPost(r.posts));
  return publishedOnly
    ? selected.map(withoutPersonalWorkspaceMetadata)
    : selected;
}

const getFolderPostFilesCached = cache(getFolderPostFilesUncached);

async function getFolderPostFiles(
  handle: string,
  folderPath: string,
  opts: { publishedOnly?: boolean; exact?: boolean } = {},
): Promise<Post[]> {
  return getFolderPostFilesCached(
    handle,
    folderPath,
    opts.publishedOnly ?? false,
    opts.exact ?? false,
  );
}

// Live (not trashed) item counts per folder path, drafts included, in one
// grouped query. A NULL folder_id counts toward the default "blog" folder.
async function getFolderCountsUncached(
  handle: string,
): Promise<Record<string, number>> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db
    .select({ path: folders.path, count: sql<number>`count(*)::int` })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .leftJoin(
      folders,
      and(eq(posts.folderId, folders.id), isNull(folders.deletedAt)),
    )
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
      ),
    )
    .groupBy(folders.path);
  const counts: Record<string, number> = {};
  for (const row of rows) {
    // The left join leaves path NULL for unbackfilled posts; those are blog's.
    const path = row.path ?? DEFAULT_FOLDER_PATH;
    counts[path] = (counts[path] ?? 0) + Number(row.count);
  }
  return counts;
}

const getFolderCountsCached = cache(getFolderCountsUncached);

export async function getFolderCounts(
  handle: string,
): Promise<Record<string, number>> {
  return getFolderCountsCached(handle);
}

async function getPostFolderRowsUncached(
  handle: string,
): Promise<PostFolderRow[]> {
  if (!db) return [];
  const rows = await db
    .select({ id: posts.id, folderId: posts.folderId, type: posts.type })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
      ),
    );
  return rows;
}

const getPostFolderRows = cache(getPostFolderRowsUncached);

export async function getAccessibleFolders(
  handle: string,
  user: AccessUser | null,
): Promise<Folder[]> {
  if (!db || !user) return [];
  const allFolders = await getFolders(handle);
  const ids = await accessibleFolderIdsForUser(handle, user);
  if (ids === "all") return allFolders;
  return allFolders.filter((folder) => ids.has(folder.id));
}

type AccessibleRecentPost = {
  post: Post;
  folderPath: string;
};

/**
 * A small, ordered workspace index for catch-up and summary surfaces.
 *
 * Tenant, access, optional folder scope, ordering, and the hard row limit all
 * live in this query. Callers never need to materialize the workspace just to
 * find its newest items.
 */
export async function getAccessibleRecentPosts(
  handle: string,
  user: AccessUser | null,
  options: { folderPath?: string; limit?: number } = {},
): Promise<AccessibleRecentPost[]> {
  if (!db || !user) return [];
  const visiblePostIds = await accessiblePostIdsForUser(handle, user);
  if (visiblePostIds !== "all" && visiblePostIds.size === 0) return [];

  const limit = Math.max(
    1,
    Math.min(12, Math.trunc(options.limit ?? 12) || 12),
  );
  const folderPath = options.folderPath?.trim() || null;
  const inFolder =
    folderPath === DEFAULT_FOLDER_PATH
      ? or(
          isNull(posts.folderId),
          eq(folders.path, folderPath),
          like(folders.path, `${folderPath}/%`),
        )
      : folderPath
        ? eq(folders.path, folderPath)
        : undefined;
  const rows = await db
    .select({ ...postListSelection(), folderPath: folders.path })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .leftJoin(
      folders,
      and(eq(posts.folderId, folders.id), isNull(folders.deletedAt)),
    )
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
        visiblePostIds === "all"
          ? undefined
          : inArray(posts.id, [...visiblePostIds]),
        inFolder,
      ),
    )
    .orderBy(
      desc(posts.updatedAt),
      desc(posts.createdAt),
      desc(posts.id),
    )
    .limit(limit);

  return rows.map((row) => ({
    post: mapPostList(row),
    folderPath: row.folderPath ?? DEFAULT_FOLDER_PATH,
  }));
}

export async function getAccessibleFolderPosts(
  handle: string,
  folderPath: string,
  user: AccessUser | null,
  opts: { publishedOnly?: boolean } = {},
): Promise<Post[]> {
  if (!db || !user) return [];
  const folderPosts = await getFolderPosts(handle, folderPath, opts);
  const ids = await accessiblePostIdsForUser(handle, user);
  if (ids === "all") return folderPosts;
  return folderPosts.filter((post) => Boolean(post.id && ids.has(post.id)));
}

export async function getAccessibleFolderPostFiles(
  handle: string,
  folderPath: string,
  user: AccessUser | null,
  opts: { publishedOnly?: boolean; exact?: boolean } = {},
): Promise<Post[]> {
  if (!db || !user) return [];
  const folderPosts = await getFolderPostFiles(handle, folderPath, opts);
  const ids = await accessiblePostIdsForUser(handle, user);
  if (ids === "all") return folderPosts;
  return folderPosts.filter((post) => Boolean(post.id && ids.has(post.id)));
}

export async function getAccessibleAllPosts(
  handle: string,
  user: AccessUser | null,
): Promise<Post[]> {
  if (!db || !user) return [];
  const allPosts = await getWorkspacePoolPosts(handle);
  const ids = await accessiblePostIdsForUser(handle, user);
  if (ids === "all") return allPosts;
  return allPosts.filter((post) => Boolean(post.id && ids.has(post.id)));
}

export async function getAccessibleFolderCounts(
  handle: string,
  user: AccessUser | null,
): Promise<Record<string, number>> {
  if (!db || !user) return {};
  const [allFolders, postRows, visiblePostIds, visibleFolderIds] =
    await Promise.all([
      getFolders(handle),
      getPostFolderRows(handle),
      accessiblePostIdsForUser(handle, user),
      accessibleFolderIdsForUser(handle, user),
    ]);
  const pathById = new Map(
    allFolders.map((folder) => [folder.id, folder.path]),
  );
  const visiblePaths =
    visibleFolderIds === "all"
      ? new Set(allFolders.map((folder) => folder.path))
      : new Set(
          allFolders
            .filter((folder) => visibleFolderIds.has(folder.id))
            .map((folder) => folder.path),
        );
  const counts: Record<string, number> = {};
  for (const post of postRows) {
    if (visiblePostIds !== "all" && !visiblePostIds.has(post.id)) continue;
    const path = post.folderId
      ? pathById.get(post.folderId)
      : DEFAULT_FOLDER_PATH;
    if (!path || !visiblePaths.has(path)) continue;
    counts[path] = (counts[path] ?? 0) + 1;
  }
  return counts;
}

/** The owner's pricing plan for a blog, or null when it has no owner. */
export async function getOwnerPlan(handle: string): Promise<string | null> {
  if (!db) return null;
  return (await getBlogCore(handle))?.ownerPlan ?? null;
}

async function getBlogEditRecordUncached(
  handle: string,
): Promise<BlogEditRecord | null> {
  if (!db) return null;
  const row = await getBlogCore(handle);
  if (!row) return null;
  return {
    id: row.id,
    handle: row.handle,
    name: row.name,
    ownerId: row.ownerId,
  };
}

const getBlogEditRecordCached = cache(getBlogEditRecordUncached);

export async function getBlogEditRecord(
  handle: string,
): Promise<BlogEditRecord | null> {
  return getBlogEditRecordCached(handle);
}

async function getPostByIdUncached(
  handle: string,
  id: string,
): Promise<Post | null> {
  if (!db) return null;
  const rows = await db
    .select()
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        eq(posts.id, id),
        isNull(blogs.deletedAt),
        isNull(posts.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ? mapPost(rows[0].posts) : null;
}

const getPostByIdCached = cache(getPostByIdUncached);

export async function getPostById(
  handle: string,
  id: string,
): Promise<Post | null> {
  return getPostByIdCached(handle, id);
}

type PostStoreContext = {
  blogId: string;
  handle: string;
  post: Post;
};

/** Resolve an item and its tenant for authenticated routes that start with an
 * opaque item id. Content routes use this instead of querying posts directly,
 * keeping deletion filtering and stored-content mapping inside the store. */
export async function getPostStoreContext(
  id: string,
): Promise<PostStoreContext | null> {
  if (!db) return null;
  const rows = await db
    .select({ blogId: blogs.id, handle: blogs.handle, post: posts })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(eq(posts.id, id), isNull(blogs.deletedAt), isNull(posts.deletedAt)),
    )
    .limit(1);
  const row = rows[0];
  return row
    ? { blogId: row.blogId, handle: row.handle, post: mapPost(row.post) }
    : null;
}

function cleanCapabilityRole(value: string): DocumentCapabilityRole {
  if (value === "editor" || value === "commenter") return value;
  return "viewer";
}

function mapDocumentCapability(
  row: typeof documentCapabilityLinks.$inferSelect,
): DocumentCapability {
  return {
    id: row.id,
    itemId: row.postId,
    role: cleanCapabilityRole(row.role),
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

function capabilityTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * A look, for a workspace addressed the way the sync routes address one.
 *
 * Sync resolves a workspace by handle and never carries its row id, so
 * inlining a look into a synced document needed this door rather than a second
 * lookup at every call site.
 */
export async function getDocumentTemplateForHandle(
  handle: string,
  reference: TemplateReference,
): Promise<TemplateDefinition | null> {
  const builtin = getBuiltinTemplate(reference.id, reference.version);
  if (builtin) return builtin;
  if (!db) return null;
  return getDocumentTemplate(await blogIdFor(handle), reference);
}

/** Editable source for a synced look, only when it rebuilds that exact look. */
export async function getDocumentTemplateAuthoringSourceForHandle(
  handle: string,
  definition: TemplateDefinition,
): Promise<AuthoringSource | null> {
  const key = `${definition.id}@${definition.version}`;
  return (await getDocumentTemplateAuthoringSourcesForHandle(handle, new Map([[key, definition]]))).get(key) ?? null;
}

/** One workspace lookup for a folder's distinct editable looks. */
export async function getDocumentTemplateAuthoringSourcesForHandle(
  handle: string,
  definitions: ReadonlyMap<string, TemplateDefinition>,
): Promise<Map<string, AuthoringSource>> {
  const sources = new Map<string, AuthoringSource>();
  const custom = [...definitions].filter(([, definition]) => !definition.id.startsWith("texttext."));
  if (!db || custom.length === 0) return sources;
  const blogId = await blogIdFor(handle);
  await Promise.all(custom.map(async ([key, definition]) => {
    const authored = await getDocumentTemplateAuthoringSource(blogId, definition.id, definition.version);
    if (!authored?.source) return;
    try {
      const source = validatedLookSource(definition, authored.source);
      if (source) sources.set(key, source);
    } catch {
      // A stale or mismatched source cannot describe the served definition.
    }
  }));
  return sources;
}

export async function getDocumentTemplate(
  blogId: string,
  reference: TemplateReference,
): Promise<TemplateDefinition | null> {
  const builtin = getBuiltinTemplate(reference.id, reference.version);
  if (builtin) return builtin;
  if (!db) return null;
  const rows = await db
    .select({ definition: documentTemplates.definition })
    .from(documentTemplates)
    .where(
      and(
        eq(documentTemplates.blogId, blogId),
        eq(documentTemplates.templateId, reference.id),
        eq(documentTemplates.version, reference.version),
      ),
    )
    .limit(1);
  return rows[0]
    ? validStoredTemplate(rows[0].definition, blogId, reference.id, reference.version)
    : null;
}

// A saved look is presentation data. An unreadable version must not prevent the
// workspace or the underlying document from opening. Report its identity once
// per process without logging the definition or any document content.
const unreadableTemplateWarnings = new Set<string>();
function validStoredTemplate(
  definition: unknown,
  blogId: string,
  templateId: string,
  version: number,
): TemplateDefinition | null {
  try {
    const template = validateTemplateDefinition(definition);
    if (template.id !== templateId || template.version !== version) {
      throw new Error("Saved look identity differs from its row");
    }
    return template;
  } catch {
    const key = `${blogId}/${templateId}@${version}`;
    if (!unreadableTemplateWarnings.has(key) && unreadableTemplateWarnings.size < 100) {
      unreadableTemplateWarnings.add(key);
      console.warn(`Saved look ${key} is unreadable; using a valid version or basic view.`);
    }
    return null;
  }
}

/** Resolve exact custom versions for existing content, including retired types. */
export async function getPinnedDocumentTemplates(
  blogId: string,
  references: TemplateReference[],
): Promise<TemplateDefinition[]> {
  if (!db || references.length === 0) return [];
  const unique = [...new Map(references.map((ref) => [`${ref.id}@${ref.version}`, ref])).values()];
  const rows = await db.select({
    templateId: documentTemplates.templateId,
    version: documentTemplates.version,
    definition: documentTemplates.definition,
  })
    .from(documentTemplates)
    .where(and(eq(documentTemplates.blogId, blogId), or(...unique.map((ref) =>
      and(eq(documentTemplates.templateId, ref.id), eq(documentTemplates.version, ref.version)),
    ))));
  return rows.flatMap((row) => {
    const definition = validStoredTemplate(row.definition, blogId, row.templateId, row.version);
    return definition ? [definition] : [];
  });
}

/**
 * The collection layout of the look governing a folder's index page.
 *
 * Null when the folder has no look of its own, which is the caller's signal to
 * fall back. A folder's look is the single answer to "how does this folder's
 * index render"; the workspace used to have a second answer for the Blog page
 * in particular, stored on the blog row, and two answers to one question is
 * how that surface became confusing.
 */
export async function getFolderCollectionLayout(
  handle: string,
  folderPath: string,
): Promise<TemplateDefinition["collection"]["layout"] | null> {
  const folders = await getFolders(handle);
  const reference = folders.find(
    (folder) => folder.path === folderPath,
  )?.defaultTemplate;
  if (!reference) return null;
  const blogId = await blogIdFor(handle);
  const template = await getDocumentTemplate(blogId, reference);
  return template?.collection.layout ?? null;
}

/**
 * The looks available to CHOOSE from: one entry per template, at its current
 * version.
 *
 * Template versions are immutable and every document pins an exact one, which
 * is what keeps a newer version from restyling documents behind their authors.
 * But that made this return every version ever written, so customizing a look
 * twice put two identically named cards in the picker and a third put three.
 * Picking a look means picking its current version; older versions stay
 * resolvable through getDocumentTemplate for the documents already on them.
 */
export async function listDocumentTemplates(
  blogId: string,
): Promise<TemplateDefinition[]> {
  if (!db) return [...BUILTIN_TEMPLATES];
  // Every row of the look, retired or not. Retirement is a property of the
  // LOOK, which the schema says plainly - it is written onto every version of
  // an id - so a look is offered only when NONE of its versions is retired.
  //
  // Filtering row by row was subtly different and the difference was a hole: a
  // version that arrived after the retirement, from a .textpack or from a
  // concurrent update, had no retiredAt of its own and put the whole look back
  // in the picker. Asking about the look instead of the row closes that
  // without needing the two writes to serialise.
  const rows = await db
    .select({
      templateId: documentTemplates.templateId,
      version: documentTemplates.version,
      definition: documentTemplates.definition,
      retiredAt: documentTemplates.retiredAt,
    })
    .from(documentTemplates)
    .where(eq(documentTemplates.blogId, blogId))
    .orderBy(
      asc(documentTemplates.templateId),
      desc(documentTemplates.version),
    );
  const retired = new Set(
    rows.filter((row) => row.retiredAt !== null).map((row) => row.templateId),
  );
  const latest: TemplateDefinition[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.templateId) || retired.has(row.templateId)) continue;
    const definition = validStoredTemplate(row.definition, blogId, row.templateId, row.version);
    if (!definition) continue;
    seen.add(row.templateId);
    latest.push(definition);
  }
  return [...BUILTIN_TEMPLATES, ...latest];
}

/**
 * The template library adds lifecycle context to the definitions rendered by
 * the ordinary picker. Definitions stay immutable. Usage and ownership are
 * computed from the rows that already exist, so this does not introduce a
 * second template model.
 */
export async function listDocumentTemplateLibrary(
  blogId: string,
  viewerUserId: string,
): Promise<TemplateLibraryEntry[]> {
  if (!db) {
    return BUILTIN_TEMPLATES.map((definition) => ({
      definition,
      scope: "texttext" as const,
      createdAt: null,
      versions: [{ definition, createdAt: null }],
      impact: { itemCount: 0, folderCount: 0, folderNames: [] },
    }));
  }

  const [definitions, versionRows, itemRows, folderRows] = await Promise.all([
    listDocumentTemplates(blogId),
    db
      .select({
        templateId: documentTemplates.templateId,
        version: documentTemplates.version,
        definition: documentTemplates.definition,
        createdById: documentTemplates.createdById,
        createdAt: documentTemplates.createdAt,
      })
      .from(documentTemplates)
      .where(
        and(
          eq(documentTemplates.blogId, blogId),
          isNull(documentTemplates.retiredAt),
        ),
      )
      .orderBy(desc(documentTemplates.version)),
    db
      .select({ templateId: posts.templateId, folderId: posts.folderId })
      .from(posts)
      .where(and(eq(posts.blogId, blogId), isNull(posts.deletedAt))),
    db
      .select({
        id: folders.id,
        name: folders.name,
        templateId: folders.defaultTemplateId,
      })
      .from(folders)
      .where(and(eq(folders.blogId, blogId), isNull(folders.deletedAt))),
  ]);

  const folderNames = new Map(folderRows.map((row) => [row.id, row.name]));
  const versionsById = new Map<string, TemplateLibraryVersion[]>();
  const creatorById = new Map<string, string | null>();
  const createdAtById = new Map<string, string | null>();
  for (const row of versionRows) {
    const definition = validStoredTemplate(row.definition, blogId, row.templateId, row.version);
    if (!definition) continue;
    const history = versionsById.get(row.templateId) ?? [];
    history.push({
      definition,
      createdAt: row.createdAt?.toISOString() ?? null,
    });
    versionsById.set(row.templateId, history);
    if (!creatorById.has(row.templateId)) {
      creatorById.set(row.templateId, row.createdById);
      createdAtById.set(row.templateId, row.createdAt?.toISOString() ?? null);
    }
  }

  const impactById = new Map<string, TemplateLibraryImpact>();
  for (const definition of definitions) {
    const usedFolderIds = new Set<string>();
    let itemCount = 0;
    for (const row of itemRows) {
      if (row.templateId !== definition.id) continue;
      itemCount += 1;
      if (row.folderId) usedFolderIds.add(row.folderId);
    }
    for (const row of folderRows) {
      if (row.templateId === definition.id) usedFolderIds.add(row.id);
    }
    impactById.set(definition.id, {
      itemCount,
      folderCount: usedFolderIds.size,
      folderNames: [...usedFolderIds]
        .map((id) => folderNames.get(id))
        .filter((name): name is string => Boolean(name))
        .sort((a, b) => a.localeCompare(b)),
    });
  }

  return definitions.map((definition) => {
    const builtin = definition.id.startsWith("texttext.");
    return {
      definition,
      scope: builtin
        ? "texttext"
        : creatorById.get(definition.id) === viewerUserId
          ? "personal"
          : "workspace",
      createdAt: builtin ? null : (createdAtById.get(definition.id) ?? null),
      versions: builtin
        ? [{ definition, createdAt: null }]
        : (versionsById.get(definition.id) ?? []),
      impact: impactById.get(definition.id) ?? {
        itemCount: 0,
        folderCount: 0,
        folderNames: [],
      },
    } satisfies TemplateLibraryEntry;
  });
}

function workspaceTemplateId(name: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "look";
  return `${slug}-${randomUUID().slice(0, 6)}`;
}

/** Save an existing version as a new personal look. */
export async function duplicateDocumentTemplate(input: {
  blogId: string;
  reference: TemplateReference;
  name: string;
  actor: AuditEntry;
  createdById: string;
}): Promise<TemplateDefinition> {
  const source = await getDocumentTemplate(input.blogId, input.reference);
  if (!source) throw new Error("That look could not be found.");
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Give the new look a name.");
  if (name.length > 160) throw new Error("That name is too long.");
  const authored = await getDocumentTemplateAuthoringSource(input.blogId, source.id, source.version);
  const authoringSource = authored?.source ? {
    ...authored.source,
    blueprint: { ...authored.source.blueprint, name },
  } : undefined;
  const id = workspaceTemplateId(name);
  return createDocumentTemplateVersion({
    blogId: input.blogId,
    definition: authoringSource ? compileItemTypeBlueprint(authoringSource.blueprint, { id, version: 1 }) : validateTemplateDefinition({
      ...source,
      id,
      version: 1,
      name,
    }),
    authoringSource,
    actor: input.actor,
    createdById: input.createdById,
  });
}

/**
 * Import a validated definition either as an independent look or as the next
 * immutable version of an existing workspace look.
 */
export async function importDocumentTemplate(input: {
  blogId: string;
  definition: TemplateDefinition;
  authoringSource?: AuthoringSource;
  mode: "new" | "update";
  actor: AuditEntry;
  createdById: string;
}): Promise<TemplateDefinition> {
  const source = validateTemplateDefinition(input.definition);
  const authoringSource = validatedLookSource(source, input.authoringSource);
  let id = source.id;
  if (input.mode === "new") {
    id = workspaceTemplateId(source.name);
  } else {
    if (id.startsWith("texttext.")) {
      throw new Error("Built-in looks cannot be updated.");
    }
    const existing = await db
      ?.select({ templateId: documentTemplates.templateId })
      .from(documentTemplates)
      .where(
        and(
          eq(documentTemplates.blogId, input.blogId),
          eq(documentTemplates.templateId, id),
          isNull(documentTemplates.retiredAt),
        ),
      )
      .limit(1);
    if (!existing?.[0]) {
      throw new Error("Update needs a matching workspace look.");
    }
  }
  return createDocumentTemplateVersion({
    blogId: input.blogId,
    definition: validateTemplateDefinition({ ...source, id, version: 1 }),
    authoringSource,
    actor: input.actor,
    createdById: input.createdById,
  });
}

/** Copy an older immutable version forward, preserving the full history. */
export async function restoreDocumentTemplateVersion(input: {
  blogId: string;
  reference: TemplateReference;
  actor: AuditEntry;
  createdById: string;
}): Promise<TemplateDefinition> {
  if (input.reference.id.startsWith("texttext.")) {
    throw new Error("Built-in looks do not have workspace history.");
  }
  const source = await getDocumentTemplate(input.blogId, input.reference);
  if (!source) throw new Error("That version could not be found.");
  const authored = await getDocumentTemplateAuthoringSource(input.blogId, source.id, source.version);
  return createDocumentTemplateVersion({
    blogId: input.blogId,
    definition: source,
    authoringSource: authored?.source,
    actor: input.actor,
    createdById: input.createdById,
  });
}

/**
 * Install a look that arrived with an imported document, at the exact id and
 * version the document is pinned to.
 *
 * Not createDocumentTemplateVersion, which bumps to the next free version:
 * the snapshot's presentation.template names an id AND a version, so landing
 * the definition anywhere else would leave the document pointing at a look
 * this workspace does not have, which is the failure the whole exercise is
 * meant to remove.
 *
 * Idempotent, and never touches a look already here. A workspace that has its
 * own version of that id keeps it: the file yields to the workspace, because
 * the person who edited the look here meant it.
 */
export async function installDocumentTemplate(input: {
  blogId: string;
  definition: TemplateDefinition;
  authoringSource?: unknown;
  createdById?: string | null;
}): Promise<"builtin" | "present" | "installed"> {
  const definition = validateTemplateDefinition(input.definition);
  // Built-ins resolve everywhere and are never stored per workspace.
  if (definition.id.startsWith("texttext.")) return "builtin";
  if (!db) return "present";
  const existing = await db
    .select({ version: documentTemplates.version })
    .from(documentTemplates)
    .where(
      and(
        eq(documentTemplates.blogId, input.blogId),
        eq(documentTemplates.templateId, definition.id),
        eq(documentTemplates.version, definition.version),
      ),
    )
    .limit(1);
  if (existing.length) return "present";
  let authoringSource: AuthoringSource | undefined;
  try {
    authoringSource = validatedLookSource(definition, input.authoringSource);
  } catch {
    // A stale or tampered blueprint cannot be allowed to reopen this look as
    // something else. The valid compiled look and document still import.
  }
  await db.insert(documentTemplates).values({
    blogId: input.blogId,
    templateId: definition.id,
    version: definition.version,
    name: definition.name,
    definition,
    authoringSource: authoringSource ?? null,
    createdById: input.createdById ?? null,
    // Inherit the look's retirement, exactly as createDocumentTemplateVersion
    // does. This path inserts directly, so it did not, and a .textpack
    // carrying a version a retired look never had put the whole look back in
    // the pickers: the picker offers any row whose retiredAt is null.
    retiredAt: sql`(
      select max(retired_at) from document_templates
       where blog_id = ${input.blogId} and template_id = ${definition.id}
    )`,
  });
  return "installed";
}

/**
 * The latest version of a workspace look, and how it was authored.
 *
 * Two things together because an update needs both: the blueprint to reopen,
 * and the version to check against so two people editing the same base cannot
 * silently create competing successors.
 *
 * `source` is null when no compatible blueprint travelled with the look, as
 * with built-ins, document-derived looks, and older imports. A TextPack import
 * or restore can now keep a matching source so the look remains editable.
 */
export async function getDocumentTemplateAuthoringSource(
  blogId: string,
  templateId: string,
  version?: number,
): Promise<{
  version: number;
  retired: boolean;
  source: AuthoringSource | null;
  /** WHY there is no source, when there is none. */
  state: AuthoringSourceState["state"];
} | null> {
  if (!db) return null;
  const rows = await db
    .select({
      version: documentTemplates.version,
      retiredAt: documentTemplates.retiredAt,
      authoringSource: documentTemplates.authoringSource,
    })
    .from(documentTemplates)
    .where(
      and(
        eq(documentTemplates.blogId, blogId),
        eq(documentTemplates.templateId, templateId),
        ...(version === undefined ? [] : [eq(documentTemplates.version, version)]),
      ),
    )
    .orderBy(desc(documentTemplates.version))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  // inspect, not read: the four reasons a look cannot be reopened are
  // different things to say, and collapsing them to null told a person their
  // designed look "was assembled rather than designed" whenever the compiler
  // had moved on.
  const inspected = inspectAuthoringSource(row.authoringSource);
  return {
    version: row.version,
    retired: row.retiredAt !== null,
    source: inspected.state === "authored" ? inspected.source : null,
    state: inspected.state,
  };
}

/**
 * Every folder currently rendering from a look, whatever version it pinned.
 *
 * A new immutable version changes nothing on its own: folders and documents
 * pin exact versions by design. So an update has to be told where to land, and
 * this is how it finds the places already wearing the look being changed.
 */
export async function listFoldersUsingTemplate(
  blogId: string,
  templateId: string,
): Promise<Array<{ id: string; path: string; version: number }>> {
  if (!db) return [];
  const rows = await db
    .select({
      id: folders.id,
      path: folders.path,
      version: folders.defaultTemplateVersion,
    })
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        eq(folders.defaultTemplateId, templateId),
        // Trashed folders are not places to land a new version. Including one
        // made an update create its successor and THEN fail, because
        // setFolderTemplate refuses a deleted folder: the version existed, no
        // folder wore it, and retrying from the old base was refused as stale.
        isNull(folders.deletedAt),
      ),
    )
    .orderBy(asc(folders.path));
  return rows.map((row) => ({
    id: row.id,
    path: row.path,
    version: row.version ?? 1,
  }));
}

/**
 * The looks in this workspace that can be reopened and changed, with the
 * blueprint to change and the version to change it from.
 *
 * Returned beside the definitions rather than inside them: a
 * `TemplateDefinition` is strict, rejects unknown keys, and travels inside sync
 * envelopes and exported bundles that older builds still read. Authoring
 * provenance has no business in a format that has already left this machine.
 *
 * Only the latest version of each look, and only where a blueprint was stored.
 * A look absent from this list is not broken, it was assembled rather than
 * authored, and the honest thing to tell someone is that it is edited by hand.
 */
export async function listEditableItemTypes(blogId: string): Promise<{
  editable: Array<{ id: string; version: number; blueprint: ItemTypeBlueprint }>;
  needsMigration: Array<{ id: string; version: number }>;
  unreadable: Array<{ id: string; version: number }>;
}> {
  if (!db) return { editable: [], needsMigration: [], unreadable: [] };
  const rows = await db
    .select({
      templateId: documentTemplates.templateId,
      version: documentTemplates.version,
      authoringSource: documentTemplates.authoringSource,
      retiredAt: documentTemplates.retiredAt,
    })
    .from(documentTemplates)
    .where(eq(documentTemplates.blogId, blogId))
    .orderBy(asc(documentTemplates.templateId), desc(documentTemplates.version));
  // Same rule as the picker: a look with any retired version is retired, so it
  // is not offered as changeable either.
  const retiredIds = new Set(
    rows.filter((row) => row.retiredAt !== null).map((row) => row.templateId),
  );
  const editable: Array<{
    id: string;
    version: number;
    blueprint: ItemTypeBlueprint;
  }> = [];
  /**
   * Designed here, but by a version of the designer this build would not
   * reproduce. Reported separately because the alternative is silence, and
   * silence here reads as "this was never designed", which is a false thing to
   * say about someone's own work.
   */
  const needsMigration: Array<{ id: string; version: number }> = [];
  /** Designed here, and the saved design will not parse. Rare and worth saying. */
  const unreadable: Array<{ id: string; version: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.templateId) || retiredIds.has(row.templateId)) continue;
    seen.add(row.templateId);
    const inspected = inspectAuthoringSource(row.authoringSource);
    if (inspected.state === "authored") {
      editable.push({
        id: row.templateId,
        version: row.version,
        blueprint: inspected.source.blueprint,
      });
      continue;
    }
    if (inspected.state === "needs-migration") {
      needsMigration.push({ id: row.templateId, version: row.version });
      continue;
    }
    if (inspected.state === "unreadable") {
      unreadable.push({ id: row.templateId, version: row.version });
    }
  }
  return { editable, needsMigration, unreadable };
}

export async function createDocumentTemplateVersion(input: {
  blogId: string;
  definition: TemplateDefinition;
  actor: AuditEntry;
  createdById?: string | null;
  /**
   * How the definition was authored, when it was authored rather than
   * assembled. Absent for a duplicate, an import, a restore, or a look saved
   * from a document: those carry a definition and never had a blueprint.
   */
  authoringSource?: AuthoringSource | null;
  /**
   * The exact version to insert, when the caller is editing a known one.
   * A duplicate is a lost race, not a retryable error, and is reported as one.
   */
  expectedNextVersion?: number;
}): Promise<TemplateDefinition> {
  if (!db)
    throw new Error("createDocumentTemplateVersion requires DATABASE_URL");
  const candidate = validateTemplateDefinition(input.definition);
  if (candidate.id.startsWith("texttext.")) {
    throw new Error("Built-in template identifiers cannot be replaced");
  }
  const latest = await db
    .select({ version: documentTemplates.version })
    .from(documentTemplates)
    .where(
      and(
        eq(documentTemplates.blogId, input.blogId),
        eq(documentTemplates.templateId, candidate.id),
      ),
    )
    .orderBy(desc(documentTemplates.version))
    .limit(1);
  const nextVersion = (latest[0]?.version ?? 0) + 1;
  // When the caller knows which version it edited, insert exactly the
  // successor to THAT one and let the primary key decide. Reading the latest
  // version and then inserting latest+1 is not compare-and-swap: two editors
  // who both read version 3 can both pass a pre-check, and the second one to
  // arrive lands version 5 on top of a version 4 it never saw. Inserting a
  // fixed number makes the database the arbiter, because
  // (blog, template, version) is the primary key.
  const version = input.expectedNextVersion ?? nextVersion;
  const definition = validateTemplateDefinition({ ...candidate, version });
  try {
    await db.insert(documentTemplates).values({
      blogId: input.blogId,
      templateId: definition.id,
      version: definition.version,
      name: definition.name,
      definition,
      authoringSource: input.authoringSource ?? null,
      createdById: input.createdById ?? null,
      /**
       * Retirement marks every version of a template id, so a new version has
       * to inherit it. Without this, adding one to a retired look silently
       * returned the whole look to the pickers: restoring an old version did
       * it, and so did the sync installer filling in a missing version from a
       * .textpack. Neither is what someone meant when they retired it.
       *
       * Read inside the INSERT rather than before it. Reading first and
       * inserting second left a window: retirement marks the versions that
       * exist, so a version created after that read escapes it entirely and
       * un-retires the look. As a subquery the read happens at the same
       * statement, against the same snapshot.
       */
      retiredAt: sql`(
        select max(retired_at) from document_templates
         where blog_id = ${input.blogId} and template_id = ${definition.id}
      )`,
    });
  } catch (error) {
    // The primary key rejected it, so someone else created this version while
    // this edit was being made. Say that, rather than surfacing a constraint
    // name to a person who was changing how their recipes look.
    const message = error instanceof Error ? error.message : "";
    if (input.expectedNextVersion && /duplicate key|unique/i.test(message)) {
      throw new Error(
        `Someone else changed this item type while you were editing it, and version ${definition.version} already exists. Read it again and reapply your change.`,
      );
    }
    throw error;
  }
  await recordAction({
    ...input.actor,
    actionName: "create_document_template_version",
    targetType: "mode",
    targetId: `${definition.id}@${definition.version}`,
    outputSummary: definition.name,
  });
  return definition;
}

/**
 * Save the look of one document as a reusable look.
 *
 * This replaced an authoring API. A person used to be unable to make a look at
 * all, and an agent could only do it by sending up to 32 operations from a
 * closed vocabulary, declaring fields, and rebinding both the item and the
 * collection composition in one call or having the whole thing rejected. The
 * tool's own description needed an eight-line procedure and a list of the rules
 * that caused most rejections, which is a fair sign no person was ever going to
 * use it.
 *
 * A look is a template plus the theme the document carries, so saving one is
 * just: resolve what this document is already rendering with, fold in its
 * theme, give it a name. You design by editing a document normally, which is
 * how Notion has always done it.
 */
export async function saveDocumentAsLook(input: {
  blogId: string;
  handle: string;
  postId: string;
  name: string;
  actor: AuditEntry;
  createdById?: string | null;
}): Promise<TemplateDefinition> {
  if (!db) throw new Error(NO_DATABASE);
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Give the look a name.");
  if (name.length > 160) throw new Error("That name is too long.");

  const post = await getPostById(input.handle, input.postId);
  if (!post) throw new Error("That item could not be found.");
  const document = post.document;
  if (!document)
    throw new Error("That item has no document to take a look from.");

  const reference = document.presentation.template;
  const base = await getDocumentTemplate(input.blogId, reference);
  if (!base) throw new Error("That item's current look could not be read.");

  // A workspace look never uses the reserved prefix, and two looks saved from
  // the same name must not collide, so the id carries a short suffix.
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "look";
  const templateId = `${slug}-${randomUUID().slice(0, 6)}`;

  const definition = validateTemplateDefinition({
    ...base,
    id: templateId,
    version: 1,
    name,
    experience: templateExperience(base) ?? undefined,
    // The document's own theme is what makes it look the way it does; without
    // this the saved look would be the base template again under a new name.
    theme: { ...base.theme, ...document.presentation.theme },
  });

  return createDocumentTemplateVersion({
    blogId: input.blogId,
    definition,
    actor: input.actor,
    createdById: input.createdById ?? null,
  });
}

/**
 * Retire a workspace look: stop offering it, keep every document that wears it
 * rendering exactly as it does.
 *
 * Every version of the template id is marked, because a look is the thing a
 * person retires, not one of its versions. Nothing is deleted: versions are
 * immutable and documents pin exact ones, so a delete would leave those
 * documents pointing at a row that is gone. Built-ins cannot be retired.
 */
export async function retireDocumentTemplate(
  blogId: string,
  templateId: string,
  options: { audit?: AuditEntry } = {},
): Promise<boolean> {
  if (!db) throw new Error(NO_DATABASE);
  if (templateId.startsWith("texttext.")) {
    throw new Error("Built-in looks cannot be retired.");
  }
  const updateQuery = db
    .update(documentTemplates)
    .set({ retiredAt: new Date() })
    .where(
      and(
        eq(documentTemplates.blogId, blogId),
        eq(documentTemplates.templateId, templateId),
        isNull(documentTemplates.retiredAt),
      ),
    )
    .returning({ templateId: documentTemplates.templateId });
  if (!options.audit) return (await updateQuery).length > 0;
  const auditCte = auditCteFrom(
    options.audit,
    "audited_target",
    sql`${blogId}::text`,
  );
  const result = await db.execute(sql`
    WITH changed AS ${updateQuery},
         audited_target AS (SELECT template_id FROM changed LIMIT 1),
         audit AS (${auditCte})
    SELECT template_id FROM audited_target
  `);
  return Boolean(
    (result.rows[0] as { template_id?: string } | undefined)?.template_id,
  );
}

export type ItemAccessSummary = {
  itemId: string;
  visibility: "public" | "link" | "private";
  /** Whether the ordinary page URL works without a named grant. */
  pageVisibility: "public" | "link" | "private";
  pagePath: string;
  owner: { id: string; name: string; email: string | null; role: "owner" } | null;
  direct: import("./shares").ScopeShare[];
  inherited: Array<{
    id: string;
    email: string;
    role: "editor" | "commenter" | "viewer";
    scopeType: "workspace" | "folder";
    scopeId: string;
    scopeName: string;
  }>;
  links: Array<{
    id: string;
    role: DocumentCapabilityRole;
    label: string | null;
    expiresAt: string | null;
  }>;
};

/** Management-only read, called after manageableScopeForSharing authorizes it.
 * One statement gives visibility, ancestry, people and links the same snapshot.
 * Explicit JSON projections never select bearer tokens or their hashes.
 */
export async function getItemAccessSummary(
  handle: string,
  itemId: string,
): Promise<ItemAccessSummary> {
  if (!db) throw new Error(NO_DATABASE);
  const result = await db.execute(sql`
    WITH RECURSIVE item AS (
      SELECT p.id, p.slug, p.blog_id, p.folder_id, p.visibility,
             b.name AS workspace_name, b.owner_id
      FROM posts p JOIN blogs b ON b.id = p.blog_id
      WHERE p.id = ${itemId}::uuid AND b.handle = ${handle}
        AND p.deleted_at IS NULL AND b.deleted_at IS NULL
    ), ancestors AS (
      SELECT f.id, f.parent_id, f.name, ARRAY[f.id] AS visited
      FROM folders f JOIN item i ON f.blog_id = i.blog_id
      WHERE f.deleted_at IS NULL AND
        (f.id = i.folder_id OR (i.folder_id IS NULL AND f.path = 'blog'))
      UNION ALL
      SELECT f.id, f.parent_id, f.name, a.visited || f.id
      FROM folders f JOIN ancestors a ON f.id = a.parent_id
      JOIN item i ON f.blog_id = i.blog_id
      WHERE f.deleted_at IS NULL AND NOT f.id = ANY(a.visited)
    )
    SELECT i.id, i.slug, i.visibility, u.username,
      (SELECT f.path FROM folders f WHERE f.blog_id = i.blog_id AND f.deleted_at IS NULL
        AND (f.id = i.folder_id OR (i.folder_id IS NULL AND f.path = 'blog')) LIMIT 1) AS folder_path,
      CASE WHEN u.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id', u.id, 'name', COALESCE(u.name, u.email, 'Workspace owner'),
        'email', u.email, 'role', 'owner') END AS owner,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'email', COALESCE(person.email, c.invited_email, person.name, 'Workspace participant'),
        'role', c.role, 'accepted', c.user_id IS NOT NULL,
        'createdAt', c.created_at, 'scopeType', c.scope_type,
        'scopeId', c.scope_id,
        'scopeName', CASE WHEN c.scope_type = 'workspace' THEN i.workspace_name ELSE a.name END
      ) ORDER BY c.created_at, c.id)
      FROM collaborators c
      LEFT JOIN users person ON person.id = c.user_id
      LEFT JOIN ancestors a ON c.scope_type = 'folder' AND a.id = c.scope_id
      WHERE c.revoked_at IS NULL AND (
        (c.scope_type = 'item' AND c.scope_id = i.id) OR
        (c.scope_type = 'workspace' AND c.scope_id = i.blog_id) OR
        (c.scope_type = 'folder' AND a.id IS NOT NULL)
      )), '[]'::jsonb) AS grants,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', l.id, 'role', l.role, 'label', l.label, 'expiresAt', l.expires_at
      ) ORDER BY l.created_at, l.id)
      FROM document_capability_links l WHERE l.post_id = i.id
        AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now())
      ), '[]'::jsonb) AS links
    FROM item i LEFT JOIN users u ON u.id = i.owner_id
  `);
  type Grant = import("./shares").ScopeShare & {
    scopeType: "item" | "folder" | "workspace";
    scopeId: string;
    scopeName: string;
  };
  const row = result.rows[0] as unknown as {
    id: string;
    visibility: string;
    slug: string;
    username: string | null;
    folder_path: string | null;
    owner: ItemAccessSummary["owner"];
    grants: Grant[];
    links: ItemAccessSummary["links"];
  } | undefined;
  if (!row) throw new Error("Item not found");
  // Corrupt visibility must never turn an incomplete summary into a privacy promise.
  if (!["public", "link", "private"].includes(row.visibility)) {
    throw new Error("Item access is unavailable");
  }
  const direct: ItemAccessSummary["direct"] = [];
  const inherited: ItemAccessSummary["inherited"] = [];
  for (const grant of row.grants) {
    const role = roleForTarget(grant.role, grant.scopeType, "item");
    if (!role || role === "owner") continue;
    if (grant.scopeType === "item") {
      direct.push({ id: grant.id, email: grant.email, role,
        accepted: grant.accepted, createdAt: grant.createdAt });
    } else {
      inherited.push({ id: grant.id, email: grant.email, role,
        scopeType: grant.scopeType, scopeId: grant.scopeId, scopeName: grant.scopeName });
    }
  }
  return {
    itemId: row.id,
    visibility: row.visibility === "public" ? "public"
      : row.visibility === "link" || row.links.length > 0 ? "link" : "private",
    pageVisibility: row.visibility as ItemAccessSummary["pageVisibility"],
    pagePath: blogWorkspacePostPath({ handle, username: row.username ?? undefined }, row.folder_path ?? "blog", { slug: row.slug }),
    owner: row.owner, direct, inherited, links: row.links,
  };
}

/** A link revocation and its audit are one statement, scoped to the live item. */
export async function revokeItemAccessLink(
  handle: string,
  itemId: string,
  linkId: string,
  actor: Pick<AuditEntry, "actorType" | "actorUserId">,
): Promise<void> {
  if (!db) throw new Error(NO_DATABASE);
  const audit = auditCteFrom({ ...actor, actionName: "share.link.revoke",
    targetType: "item", targetId: itemId, inputSummary: linkId }, "changed", sql`${itemId}::text`);
  await db.execute(sql`
    WITH changed AS (
      UPDATE document_capability_links l SET revoked_at = now()
      FROM posts p JOIN blogs b ON p.blog_id = b.id
      WHERE l.id = ${linkId}::uuid AND l.post_id = ${itemId}::uuid
        AND p.id = l.post_id AND b.handle = ${handle}
        AND p.deleted_at IS NULL AND b.deleted_at IS NULL AND l.revoked_at IS NULL
      RETURNING l.id
    ), audit AS (${audit}) SELECT id FROM changed
  `);
}

export async function resolveDocumentCapability(
  token: string,
): Promise<ResolvedDocumentCapability | null> {
  if (!db || token.length < 32 || token.length > 256) return null;
  const rows = await db
    .select({ capability: documentCapabilityLinks, handle: blogs.handle })
    .from(documentCapabilityLinks)
    .innerJoin(posts, eq(documentCapabilityLinks.postId, posts.id))
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(documentCapabilityLinks.tokenHash, capabilityTokenHash(token)),
        isNull(documentCapabilityLinks.revokedAt),
        or(
          isNull(documentCapabilityLinks.expiresAt),
          sql`${documentCapabilityLinks.expiresAt} > now()`,
        ),
        isNull(posts.deletedAt),
        isNull(blogs.deletedAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return { ...mapDocumentCapability(row.capability), handle: row.handle };
}

function cleanItemCommentActorType(value: string): AuditActorType {
  if (value === "human" || value === "ai" || value === "external_agent") {
    return value;
  }
  throw new Error("Stored item comment has an invalid actor type");
}

function cleanItemCommentActor(
  actor: ItemCommentActorContext,
): ItemCommentActor & { actorName: string | null } {
  const actorType = cleanItemCommentActorType(actor.actorType);
  const actorUserId = actor.actorUserId ?? null;
  if (
    actorUserId !== null &&
    (typeof actorUserId !== "string" || actorUserId.trim() === "")
  ) {
    throw new Error("Comment actor user ID must be a non-empty string");
  }
  const actorName = actor.actorName?.replace(/\u0000/g, "").trim() || null;
  return { actorUserId, actorType, actorName };
}

function storedItemCommentActor(
  actorUserId: string | null,
  actorType: string | null,
): ItemCommentActor | null {
  if (!actorType) return null;
  return {
    actorUserId,
    actorType: cleanItemCommentActorType(actorType),
  };
}

function cleanItemCommentBody(value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("Comment body cannot be empty");
  }
  return value;
}

function cleanItemCommentAnchor(
  anchor:
    | ItemCommentAnchor
    | {
        field: ItemCommentAnchorField;
        exact?: string;
        start?: number;
        end?: number;
        startRelative?: string;
        endRelative?: string;
      }
    | null
    | undefined,
): {
  anchorField: ItemCommentAnchorField | null;
  anchorQuote: string | null;
  anchorStart: number | null;
  anchorEnd: number | null;
  anchorStartRelative: string | null;
  anchorEndRelative: string | null;
} {
  if (!anchor) {
    return {
      anchorField: null,
      anchorQuote: null,
      anchorStart: null,
      anchorEnd: null,
      anchorStartRelative: null,
      anchorEndRelative: null,
    };
  }
  if (
    anchor.field !== "title" &&
    anchor.field !== "excerpt" &&
    anchor.field !== "body"
  ) {
    throw new Error("Comment anchor field must be title, excerpt, or body");
  }
  const exactQuote =
    "exactQuote" in anchor && typeof anchor.exactQuote === "string"
      ? anchor.exactQuote
      : "exact" in anchor && typeof anchor.exact === "string"
        ? anchor.exact
        : "";
  if (exactQuote.trim() === "") {
    throw new Error("Comment anchor quote cannot be empty");
  }
  for (const [name, value] of [
    ["start", anchor.start],
    ["end", anchor.end],
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new Error(`Comment anchor ${name} must be a non-negative integer`);
    }
  }
  if (
    anchor.start !== undefined &&
    anchor.end !== undefined &&
    anchor.end < anchor.start
  ) {
    throw new Error("Comment anchor end cannot be before its start");
  }
  const cleanRelative = (value: string | undefined, name: string) => {
    if (value === undefined) return null;
    if (
      value.length < 4 ||
      value.length > 2048 ||
      !/^[A-Za-z0-9+/_=-]+$/.test(value)
    ) {
      throw new Error(`Comment anchor ${name} is not valid encoded data`);
    }
    return value;
  };
  return {
    anchorField: anchor.field,
    anchorQuote: exactQuote,
    anchorStart: anchor.start ?? null,
    anchorEnd: anchor.end ?? null,
    anchorStartRelative: cleanRelative(anchor.startRelative, "start position"),
    anchorEndRelative: cleanRelative(anchor.endRelative, "end position"),
  };
}

function mapItemComment(row: ItemCommentRow): ItemComment {
  const author = storedItemCommentActor(row.authorUserId, row.authorActorType);
  if (!author) throw new Error("Stored item comment is missing its author");
  const anchor =
    row.anchorField && row.anchorQuote !== null
      ? {
          field: row.anchorField,
          exactQuote: row.anchorQuote,
          ...(row.anchorStart === null ? {} : { start: row.anchorStart }),
          ...(row.anchorEnd === null ? {} : { end: row.anchorEnd }),
          ...(row.anchorStartRelative === null
            ? {}
            : { startRelative: row.anchorStartRelative }),
          ...(row.anchorEndRelative === null
            ? {}
            : { endRelative: row.anchorEndRelative }),
        }
      : null;
  return {
    id: row.id,
    itemId: row.postId,
    parentId: row.parentId,
    body: row.body,
    anchor,
    author,
    authorName: row.authorName,
    editedBy: storedItemCommentActor(row.editedByUserId, row.editedByActorType),
    resolved: row.resolvedAt !== null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: storedItemCommentActor(
      row.resolvedByUserId,
      row.resolvedByActorType,
    ),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * List every comment for an item by default, including replies and resolved
 * threads. Authorization belongs to the caller; this function only scopes and
 * filters persistence rows.
 */
export async function listItemComments(
  itemId: string,
  options: ItemCommentListOptions = {},
): Promise<ItemComment[]> {
  if (!db) return [];
  const filters: SQL[] = [eq(itemComments.postId, itemId)];
  if (options.resolved === true)
    filters.push(isNotNull(itemComments.resolvedAt));
  if (options.resolved === false) filters.push(isNull(itemComments.resolvedAt));
  if (options.parentId === null) filters.push(isNull(itemComments.parentId));
  if (typeof options.parentId === "string") {
    filters.push(eq(itemComments.parentId, options.parentId));
  }
  const rows = await db
    .select()
    .from(itemComments)
    .where(and(...filters))
    .orderBy(asc(itemComments.createdAt), asc(itemComments.id));
  return rows.map(mapItemComment);
}

export function createItemComment(
  input: CreateItemCommentRequest,
): Promise<ItemComment>;
export function createItemComment(
  input: CreateItemCommentInput,
  actorContext: ItemCommentActorContext,
  options?: ItemCommentMutationOptions,
): Promise<ItemComment>;
export async function createItemComment(
  input: CreateItemCommentInput | CreateItemCommentRequest,
  ...args: [ItemCommentActorContext?, ItemCommentMutationOptions?]
): Promise<ItemComment> {
  if (!db) throw new Error("createItemComment requires DATABASE_URL");
  const record = input as unknown as Record<string, unknown>;
  const itemId =
    typeof input.itemId === "string" && input.itemId.trim()
      ? input.itemId
      : typeof record.postId === "string" && record.postId.trim()
        ? record.postId
        : null;
  if (!itemId) throw new Error("Comment item ID is required");
  const bodyValue =
    typeof input.body === "string" ? input.body : record.content;
  const body = cleanItemCommentBody(bodyValue as string);
  const embeddedActor =
    "actor" in input && input.actor && typeof input.actor === "object"
      ? input.actor
      : null;
  const actorUserId =
    typeof record.actorUserId === "string"
      ? record.actorUserId
      : typeof record.authorUserId === "string"
        ? record.authorUserId
        : typeof record.userId === "string"
          ? record.userId
          : null;
  const actorType =
    record.actorType === "ai" || record.actorType === "external_agent"
      ? record.actorType
      : "human";
  const actorName =
    typeof record.authorName === "string"
      ? record.authorName
      : typeof record.actorName === "string"
        ? record.actorName
        : null;
  const actor = cleanItemCommentActor(
    args[0] ??
      embeddedActor ?? {
        actorUserId,
        actorType,
        actorName,
      },
  );
  const anchor = cleanItemCommentAnchor(input.anchor);
  const parentIdValue = input.parentId ?? record.parentCommentId ?? null;
  if (
    parentIdValue !== null &&
    (typeof parentIdValue !== "string" || parentIdValue.trim() === "")
  ) {
    throw new Error("Parent comment ID must be a string");
  }
  const parentId = parentIdValue;

  // Replies are one level deep and cannot cross item boundaries. The parent
  // FK protects deletion races after this check.
  if (parentId) {
    const parents = await db
      .select({ id: itemComments.id })
      .from(itemComments)
      .where(
        and(
          eq(itemComments.id, parentId),
          eq(itemComments.postId, itemId),
          isNull(itemComments.parentId),
        ),
      )
      .limit(1);
    if (!parents[0]) throw new Error("Parent comment not found");
  }

  const changed = db
    .insert(itemComments)
    .values({
      postId: itemId,
      parentId,
      body,
      ...anchor,
      authorUserId: actor.actorUserId,
      authorName: actor.actorName,
      authorActorType: actor.actorType,
    })
    .returning({ id: itemComments.id });
  const auditCte = auditCteFrom(
    args[1]?.audit ?? {
      actorUserId: actor.actorUserId,
      actorType: actor.actorType,
      actionName: "create_item_comment",
      targetType: "item",
      targetId: itemId,
      inputSummary: body,
    },
    "changed",
    sql`${itemId}::text`,
  );
  // A comment is a person's work on the item, so its retention hold lands in
  // the same statement as the comment row.
  const holdCte = holdInsertCte({
    postId: itemId,
    blogId: sql`(select blog_id from ${posts} where id = ${itemId}::uuid)`,
    reason: "comment",
    sourceId: sql`changed.id::text`,
    createdById: actor.actorUserId ?? null,
    fromCte: "changed",
  });
  const result = await db.execute(sql`
    WITH changed AS ${changed}, audit AS (${auditCte}), hold AS (${holdCte})
    SELECT id FROM changed
  `);
  const insertedId = (result.rows[0] as { id?: string } | undefined)?.id;
  if (!insertedId) throw new Error("Failed to create comment");
  const [inserted] = await db
    .select()
    .from(itemComments)
    .where(
      and(eq(itemComments.id, insertedId), eq(itemComments.postId, itemId)),
    )
    .limit(1);
  if (!inserted) throw new Error("The created comment is unavailable");
  return mapItemComment(inserted);
}

function hasOwnItemCommentKey<K extends keyof UpdateItemCommentInput>(
  patch: UpdateItemCommentInput,
  key: K,
): boolean {
  return Object.prototype.hasOwnProperty.call(patch, key);
}

export async function updateItemComment(
  itemId: string,
  commentId: string,
  patch: UpdateItemCommentInput,
  actorContext: ItemCommentActorContext,
): Promise<ItemComment> {
  if (!db) throw new Error("updateItemComment requires DATABASE_URL");
  const changes: {
    body?: string;
    anchorField?: ItemCommentAnchorField | null;
    anchorQuote?: string | null;
    anchorStart?: number | null;
    anchorEnd?: number | null;
    anchorStartRelative?: string | null;
    anchorEndRelative?: string | null;
  } = {};
  if (hasOwnItemCommentKey(patch, "body")) {
    changes.body = cleanItemCommentBody(patch.body as string);
  }
  if (hasOwnItemCommentKey(patch, "anchor")) {
    Object.assign(changes, cleanItemCommentAnchor(patch.anchor));
  }
  if (Object.keys(changes).length === 0) {
    throw new Error("No comment changes provided");
  }
  const actor = cleanItemCommentActor(actorContext);
  const updated = await db
    .update(itemComments)
    .set({
      ...changes,
      editedByUserId: actor.actorUserId,
      editedByActorType: actor.actorType,
      updatedAt: new Date(),
    })
    .where(and(eq(itemComments.id, commentId), eq(itemComments.postId, itemId)))
    .returning();
  if (!updated[0]) throw new Error("Comment not found");
  await recordAction({
    actorUserId: actor.actorUserId,
    actorType: actor.actorType,
    actionName: "update_item_comment",
    targetType: "item",
    targetId: itemId,
    inputSummary: commentId,
  });
  return mapItemComment(updated[0]);
}

export function setItemCommentResolved(
  input: SetItemCommentResolvedRequest,
): Promise<ItemComment>;
export function setItemCommentResolved(
  itemId: string,
  commentId: string,
  resolved: boolean,
  actorContext: ItemCommentActorContext,
  options?: ItemCommentMutationOptions,
): Promise<ItemComment>;
export async function setItemCommentResolved(
  inputOrItemId: string | SetItemCommentResolvedRequest,
  ...args: [
    string?,
    boolean?,
    ItemCommentActorContext?,
    ItemCommentMutationOptions?,
  ]
): Promise<ItemComment> {
  if (!db) throw new Error("setItemCommentResolved requires DATABASE_URL");
  const record =
    typeof inputOrItemId === "string"
      ? null
      : (inputOrItemId as unknown as Record<string, unknown>);
  const itemId =
    typeof inputOrItemId === "string"
      ? inputOrItemId
      : typeof inputOrItemId.itemId === "string" && inputOrItemId.itemId.trim()
        ? inputOrItemId.itemId
        : typeof record?.postId === "string"
          ? record.postId
          : "";
  const commentId =
    typeof inputOrItemId === "string"
      ? args[0]
      : typeof inputOrItemId.commentId === "string"
        ? inputOrItemId.commentId
        : typeof record?.id === "string"
          ? record.id
          : undefined;
  const resolved =
    typeof inputOrItemId === "string" ? args[1] : inputOrItemId.resolved;
  if (!itemId || !commentId || typeof resolved !== "boolean") {
    throw new Error(
      "Comment item ID, comment ID, and resolved state are required",
    );
  }
  const embeddedActor =
    typeof inputOrItemId === "object" &&
    "actor" in inputOrItemId &&
    inputOrItemId.actor &&
    typeof inputOrItemId.actor === "object"
      ? inputOrItemId.actor
      : null;
  const actorUserId =
    typeof record?.actorUserId === "string"
      ? record.actorUserId
      : typeof record?.resolvedByUserId === "string"
        ? record.resolvedByUserId
        : null;
  const actorType =
    record?.actorType === "ai" || record?.actorType === "external_agent"
      ? record.actorType
      : "human";
  const actor = cleanItemCommentActor(
    args[2] ?? embeddedActor ?? { actorUserId, actorType },
  );
  const now = new Date();
  const changed = db
    .update(itemComments)
    .set({
      resolvedAt: resolved ? now : null,
      resolvedByUserId: resolved ? actor.actorUserId : null,
      resolvedByActorType: resolved ? actor.actorType : null,
      updatedAt: now,
    })
    .where(and(eq(itemComments.id, commentId), eq(itemComments.postId, itemId)))
    .returning({ id: itemComments.id });
  const auditCte = auditCteFrom(
    args[3]?.audit ?? {
      actorUserId: actor.actorUserId,
      actorType: actor.actorType,
      actionName: resolved ? "resolve_item_comment" : "reopen_item_comment",
      targetType: "item",
      targetId: itemId,
      inputSummary: commentId,
    },
    "changed",
    sql`${itemId}::text`,
  );
  const result = await db.execute(sql`
    WITH changed AS ${changed}, audit AS (${auditCte})
    SELECT id FROM changed
  `);
  const updatedId = (result.rows[0] as { id?: string } | undefined)?.id;
  if (!updatedId) throw new Error("Comment not found");
  const [updated] = await db
    .select()
    .from(itemComments)
    .where(and(eq(itemComments.id, updatedId), eq(itemComments.postId, itemId)))
    .limit(1);
  if (!updated) throw new Error("The updated comment is unavailable");
  return mapItemComment(updated);
}

export async function resolveItemComment(
  itemId: string,
  commentId: string,
  actorContext: ItemCommentActorContext,
): Promise<ItemComment> {
  return setItemCommentResolved(itemId, commentId, true, actorContext);
}

export async function reopenItemComment(
  itemId: string,
  commentId: string,
  actorContext: ItemCommentActorContext,
): Promise<ItemComment> {
  return setItemCommentResolved(itemId, commentId, false, actorContext);
}

/** Return the deleted row so the caller can audit its comment and item IDs. */
export async function deleteItemComment(
  itemId: string,
  commentId: string,
  actorContext: ItemCommentActorContext,
): Promise<ItemComment> {
  if (!db) throw new Error("deleteItemComment requires DATABASE_URL");
  const actor = cleanItemCommentActor(actorContext);
  // Replies go with their parent (FK cascade), so their holds go too. Only
  // these comments' holds; any other reason to keep the item stands.
  const replies = await db
    .select({ id: itemComments.id })
    .from(itemComments)
    .where(and(eq(itemComments.parentId, commentId), eq(itemComments.postId, itemId)));
  const [deleted] = await executeAtomicBatch((executor) => [
    executor
      .delete(itemComments)
      .where(and(eq(itemComments.id, commentId), eq(itemComments.postId, itemId)))
      .returning(),
    ...[commentId, ...replies.map((reply) => reply.id)].map((id) =>
      holdReleaseQuery(executor, { postId: itemId, reason: "comment", sourceId: id }),
    ),
    auditInsertQuery(
      {
        actorUserId: actor.actorUserId,
        actorType: actor.actorType,
        actionName: "delete_item_comment",
        targetType: "item",
        targetId: itemId,
        inputSummary: commentId,
      },
      executor,
    ),
  ]);
  if (!deleted[0]) throw new Error("Comment not found");
  return mapItemComment(deleted[0]);
}

export async function deletePost(handle: string, id: string): Promise<void> {
  if (!db) throw new Error("deletePost requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  await db
    .update(posts)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(
      and(eq(posts.id, id), eq(posts.blogId, blogId), isNull(posts.deletedAt)),
    );
}

/**
 * Delete a post for a sync client, guarding on the revision the client last saw.
 * The delete only lands if the row still carries `expectedRevision`, so an edit
 * that arrived after the client last read the file is never silently discarded
 * by a stale delete: the guarded UPDATE matches nothing and we raise a conflict.
 * A row that is already gone is treated as done (delete is idempotent). Done as
 * one guarded statement so the check and the delete cannot race.
 */
export async function deletePostAtomic(
  handle: string,
  id: string,
  expectedRevision: number,
  audit?: AuditEntry,
): Promise<void> {
  if (!db) throw new Error("deletePostAtomic requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  let deletedId: string | undefined;
  if (audit) {
    // Atomic: the soft-delete and its audit row commit in ONE neon-http
    // transaction, so a mutated post can never be left without provenance.
    const auditCte = auditCteFrom(audit, "changed", sql`changed.id::text`);
    const result = await db.execute(sql`
      WITH changed AS (
        UPDATE ${posts} SET deleted_at = now(), updated_at = now()
        WHERE id = ${id} AND blog_id = ${blogId}
          AND deleted_at IS NULL AND revision = ${expectedRevision}
        RETURNING id
      ), audit AS (${auditCte})
      SELECT id FROM changed
    `);
    deletedId = (result.rows[0] as { id?: string } | undefined)?.id;
  } else {
    const deleted = await db
      .update(posts)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(posts.id, id),
          eq(posts.blogId, blogId),
          isNull(posts.deletedAt),
          eq(posts.revision, expectedRevision),
        ),
      )
      .returning({ id: posts.id });
    deletedId = deleted[0]?.id;
  }
  if (deletedId) return;
  // Nothing matched: either the post is already gone (idempotent success) or it
  // is still live at a newer revision (a concurrent edit) which must not be
  // silently deleted.
  const live = await db
    .select({ revision: posts.revision })
    .from(posts)
    .where(
      and(eq(posts.id, id), eq(posts.blogId, blogId), isNull(posts.deletedAt)),
    )
    .limit(1);
  if (live[0]) throw new PostConflictError();
}

// MARK: idempotent creates
//
// A sync create carries a client-generated Idempotency-Key so an ambiguous
// response (the create committed but the reply was lost) can be retried without
// duplicating the item. The caller claims the key first, does the create, then
// resolves the key with the created id; a retry sees the resolved key and
// returns the same item. Claiming is a single INSERT ... ON CONFLICT DO NOTHING,
// so even two concurrent retries with one key produce exactly one item.

type IdempotencyClaim =
  | { status: "claimed" }
  | { status: "done"; kind: "post" | "folder"; id: string }
  | { status: "inflight" };

/** An unresolved claim older than this is treated as abandoned (its request
 * died before recording a result), so a retry can re-claim instead of being
 * locked out forever. Comfortably longer than any real create round-trip. */
const IDEMPOTENCY_CLAIM_STALE_MS = 30_000;

export async function claimIdempotencyKey(
  handle: string,
  key: string,
  options: { staleAfterMs?: number } = {},
): Promise<IdempotencyClaim> {
  if (!db) return { status: "claimed" };
  const blogId = await blogIdFor(handle);
  const claimed = await db
    .insert(idempotencyKeys)
    .values({ blogId, key })
    .onConflictDoNothing({
      target: [idempotencyKeys.blogId, idempotencyKeys.key],
    })
    .returning({ key: idempotencyKeys.key });
  if (claimed[0]) return { status: "claimed" };
  // Already claimed by an earlier attempt: report its result, or that the first
  // attempt is still running (result not recorded yet).
  const existing = await db
    .select({
      resultKind: idempotencyKeys.resultKind,
      resultId: idempotencyKeys.resultId,
    })
    .from(idempotencyKeys)
    .where(
      and(eq(idempotencyKeys.blogId, blogId), eq(idempotencyKeys.key, key)),
    )
    .limit(1);
  const row = existing[0];
  if (
    row?.resultId &&
    (row.resultKind === "post" || row.resultKind === "folder")
  ) {
    return { status: "done", kind: row.resultKind, id: row.resultId };
  }
  // Unresolved. If the claiming request died (stale), reclaim it so a retry is
  // not locked out forever; the guarded delete + re-insert lets exactly one
  // racer win. Otherwise the first attempt is genuinely still in flight.
  const staleCutoff = new Date(Date.now() - (options.staleAfterMs ?? IDEMPOTENCY_CLAIM_STALE_MS));
  const reclaimed = await db
    .delete(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.blogId, blogId),
        eq(idempotencyKeys.key, key),
        isNull(idempotencyKeys.resultId),
        lt(idempotencyKeys.createdAt, staleCutoff),
      ),
    )
    .returning({ key: idempotencyKeys.key });
  if (reclaimed[0]) {
    const retry = await db
      .insert(idempotencyKeys)
      .values({ blogId, key })
      .onConflictDoNothing({
        target: [idempotencyKeys.blogId, idempotencyKeys.key],
      })
      .returning({ key: idempotencyKeys.key });
    if (retry[0]) return { status: "claimed" };
  }
  return { status: "inflight" };
}

export async function resolveIdempotencyKey(
  handle: string,
  key: string,
  kind: "post" | "folder",
  id: string,
): Promise<void> {
  if (!db) return;
  const blogId = await blogIdFor(handle);
  await db
    .update(idempotencyKeys)
    .set({ resultKind: kind, resultId: id })
    .where(
      and(eq(idempotencyKeys.blogId, blogId), eq(idempotencyKeys.key, key)),
    );
}

/** Release a claim whose create ultimately failed, so a retry can start fresh
 * rather than be told a nonexistent item was created. Only unresolved claims
 * are released; a resolved key is permanent. */
export async function releaseIdempotencyKey(
  handle: string,
  key: string,
): Promise<void> {
  if (!db) return;
  const blogId = await blogIdFor(handle);
  await db
    .delete(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.blogId, blogId),
        eq(idempotencyKeys.key, key),
        isNull(idempotencyKeys.resultId),
      ),
    );
}

export async function getTrashedPosts(handle: string): Promise<Post[]> {
  if (!db) return [];
  const rows = await db
    .select({ post: posts })
    .from(posts)
    .innerJoin(blogs, eq(posts.blogId, blogs.id))
    .where(
      and(
        eq(blogs.handle, handle),
        isNull(blogs.deletedAt),
        isNotNull(posts.deletedAt),
      ),
    )
    .orderBy(desc(posts.deletedAt), desc(posts.updatedAt));
  return rows.map((row) => mapPost(row.post));
}

export async function getTrashedFolders(handle: string): Promise<Folder[]> {
  if (!db) return [];
  const blogId = await blogIdFor(handle);
  const rows = await db
    .select()
    .from(folders)
    .where(and(eq(folders.blogId, blogId), isNotNull(folders.deletedAt)))
    .orderBy(desc(folders.deletedAt), asc(folders.position));
  return rows.map(mapFolder);
}

export async function restorePost(
  handle: string,
  id: string,
  audit?: AuditEntry,
): Promise<Post> {
  if (!db) throw new Error("restorePost requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const updateQuery = db
    .update(posts)
    .set({ deletedAt: null, updatedAt: new Date() })
    .where(
      and(
        eq(posts.id, id),
        eq(posts.blogId, blogId),
        isNotNull(posts.deletedAt),
      ),
    );
  if (!audit) {
    const updated = await updateQuery.returning();
    if (!updated[0]) throw new Error("Item not found in Trash");
    return mapPost(updated[0]);
  }
  const changed = updateQuery.returning({ id: posts.id });
  const auditCte = auditCteFrom(audit, "changed", sql`changed.id::text`);
  const result = await db.execute(sql`
    WITH changed AS ${changed}, audit AS (${auditCte})
    SELECT id FROM changed
  `);
  const restoredId = (result.rows[0] as { id?: string } | undefined)?.id;
  if (!restoredId) throw new Error("Item not found in Trash");
  const [updated] = await db
    .select()
    .from(posts)
    .where(and(eq(posts.id, restoredId), eq(posts.blogId, blogId)))
    .limit(1);
  if (!updated) throw new Error("The restored item is unavailable");
  return mapPost(updated);
}

async function deleteCollabDataForPostIds(ids: string[]): Promise<void> {
  if (!db) return;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    await db
      .delete(collabPresence)
      .where(inArray(collabPresence.postId, chunk));
    await db.delete(collabUpdates).where(inArray(collabUpdates.postId, chunk));
    // collab_state has its own post foreign key. It must be removed too, or a
    // post that has ever joined a collab epoch cannot be permanently deleted.
    await db.delete(collabState).where(inArray(collabState.postId, chunk));
  }
}

/**
 * Mark the feed receipts of items about to be destroyed.
 *
 * feed_receipts.post_id is ON DELETE SET NULL, so a hard delete leaves a
 * receipt that looks exactly like one claimed but never materialized, and the
 * next poll of that feed imports the entry again: the person deletes an
 * article for good and it comes back. The receipt already has a tombstone,
 * used by the retention sweep; deleting by hand simply never wrote one.
 *
 * Called before the delete, because afterwards there is nothing left to
 * match on.
 */
async function tombstoneFeedReceipts(postIds: string[]): Promise<void> {
  if (!db || postIds.length === 0) return;
  for (let index = 0; index < postIds.length; index += 500) {
    const chunk = postIds.slice(index, index + 500);
    await db
      .update(feedReceipts)
      .set({ status: "expired", expiredAt: new Date() })
      .where(and(inArray(feedReceipts.postId, chunk), eq(feedReceipts.status, "active")));
  }
}

export async function permanentlyDeletePost(
  handle: string,
  id: string,
): Promise<void> {
  if (!db) throw new Error("permanentlyDeletePost requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const target = await db
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        eq(posts.id, id),
        eq(posts.blogId, blogId),
        isNotNull(posts.deletedAt),
      ),
    )
    .limit(1);
  if (!target[0]) return;
  // Scope the post before touching its dependent rows. Deleting collab rows by
  // the caller-provided id first would let a valid owner disrupt another
  // tenant's active document by submitting its opaque id.
  await tombstoneFeedReceipts([id]);
  await deleteCollabDataForPostIds([id]);
  await db
    .delete(posts)
    .where(
      and(
        eq(posts.id, id),
        eq(posts.blogId, blogId),
        isNotNull(posts.deletedAt),
      ),
    );
}

/**
 * Destroy everything in the Trash, permanently.
 *
 * Two things this has to get right. It deletes the rows it enumerated rather
 * than re-scanning, because another client can trash something in between and
 * that item was never part of what the person confirmed. And it leaves alone
 * a trashed folder that still holds a live item: restoring one item without
 * its parent is reachable from the Trash and from MCP, and deleting the
 * folder under it used to raise a foreign key error half way through, after
 * the items were already gone and before anything was written down.
 */
export async function emptyTrash(handle: string, options: { audit?: AuditEntry } = {}): Promise<number> {
  if (!db) throw new Error("emptyTrash requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const trashed = await db
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.blogId, blogId), isNotNull(posts.deletedAt)));
  const ids = trashed.map((row) => row.id);
  await tombstoneFeedReceipts(ids);
  await deleteCollabDataForPostIds(ids);
  if (ids.length > 0) {
    await db.delete(posts).where(and(eq(posts.blogId, blogId), inArray(posts.id, ids)));
  }
  // Folders whose subtree still holds something live stay, with their item.
  const live = await db
    .select({ folderId: posts.folderId })
    .from(posts)
    .where(and(eq(posts.blogId, blogId), isNull(posts.deletedAt)));
  const occupied = new Set(live.map((row) => row.folderId).filter((id): id is string => Boolean(id)));
  const trashedFolders = await db
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.blogId, blogId), isNotNull(folders.deletedAt)));
  const removable = trashedFolders.map((row) => row.id).filter((id) => !occupied.has(id));
  if (removable.length > 0) {
    await db.delete(folders).where(and(eq(folders.blogId, blogId), inArray(folders.id, removable)));
  }
  // Permanent destruction leaves a trace wherever it is triggered from. The
  // MCP lane wrote none at all, so emptying a workspace's Trash through an
  // approved proposal left nothing in the ledger.
  if (options.audit) {
    await recordAction({
      ...options.audit,
      targetType: options.audit.targetType ?? "workspace",
      targetId: options.audit.targetId ?? blogId,
      outputSummary: options.audit.outputSummary ?? `${ids.length} items, ${removable.length} folders`,
    });
  }
  return ids.length;
}

export async function trashFolder(
  handle: string,
  folderId: string,
  options: { audit?: AuditEntry } = {},
): Promise<void> {
  if (!db) throw new Error("trashFolder requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const target = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.blogId, blogId),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  const folder = target[0];
  if (!folder) throw new Error("Folder not found");
  const descendants = await db
    .select({ id: folders.id })
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        isNull(folders.deletedAt),
        or(
          eq(folders.path, folder.path),
          like(folders.path, `${folder.path}/%`),
        ),
      ),
    );
  const ids = descendants.map((entry) => entry.id);
  const now = new Date();
  if (ids.length > 0) {
    if (options.audit) {
      const changedPosts = db
        .update(posts)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(posts.blogId, blogId),
            inArray(posts.folderId, ids),
            isNull(posts.deletedAt),
          ),
        )
        .returning({ id: posts.id });
      const changedFolders = db
        .update(folders)
        .set({ deletedAt: now, updatedAt: now })
        .where(and(eq(folders.blogId, blogId), inArray(folders.id, ids)))
        .returning({ id: folders.id });
      const auditCte = auditCteFrom(
        options.audit,
        "audited_target",
        sql`audited_target.id::text`,
      );
      const result = await db.execute(sql`
        WITH changed_posts AS ${changedPosts},
             changed_folders AS ${changedFolders},
             audited_target AS (
               SELECT id FROM changed_folders WHERE id = ${folder.id} LIMIT 1
             ),
             audit AS (${auditCte})
        SELECT id FROM audited_target
      `);
      if (!(result.rows[0] as { id?: string } | undefined)?.id) {
        throw new Error("Folder not found");
      }
      return;
    }
    await db
      .update(posts)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(posts.blogId, blogId),
          inArray(posts.folderId, ids),
          isNull(posts.deletedAt),
        ),
      );
    await db
      .update(folders)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(folders.blogId, blogId), inArray(folders.id, ids)));
  }
}

export async function restoreFolder(
  handle: string,
  folderId: string,
  options: { audit?: AuditEntry } = {},
): Promise<void> {
  if (!db) throw new Error("restoreFolder requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const target = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.blogId, blogId),
        isNotNull(folders.deletedAt),
      ),
    )
    .limit(1);
  const folder = target[0];
  if (!folder) throw new Error("Folder not found in Trash");
  const deletionTime = folder.deletedAt;
  if (!deletionTime) throw new Error("Folder not found in Trash");
  const descendants = await db
    .select({ id: folders.id })
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        eq(folders.deletedAt, deletionTime),
        or(
          eq(folders.path, folder.path),
          like(folders.path, `${folder.path}/%`),
        ),
      ),
    );
  const ids = descendants.map((entry) => entry.id);
  if (ids.length > 0) {
    const now = new Date();
    if (options.audit) {
      const changedFolders = db
        .update(folders)
        .set({ deletedAt: null, updatedAt: now })
        .where(and(eq(folders.blogId, blogId), inArray(folders.id, ids)))
        .returning({ id: folders.id });
      const changedPosts = db
        .update(posts)
        .set({ deletedAt: null, updatedAt: now })
        .where(
          and(
            eq(posts.blogId, blogId),
            inArray(posts.folderId, ids),
            eq(posts.deletedAt, deletionTime),
          ),
        )
        .returning({ id: posts.id });
      const auditCte = auditCteFrom(
        options.audit,
        "audited_target",
        sql`audited_target.id::text`,
      );
      const result = await db.execute(sql`
        WITH changed_folders AS ${changedFolders},
             changed_posts AS ${changedPosts},
             audited_target AS (
               SELECT id FROM changed_folders WHERE id = ${folder.id} LIMIT 1
             ),
             audit AS (${auditCte})
        SELECT id FROM audited_target
      `);
      if (!(result.rows[0] as { id?: string } | undefined)?.id) {
        throw new Error("Folder not found in Trash");
      }
      return;
    }
    await db
      .update(folders)
      .set({ deletedAt: null, updatedAt: now })
      .where(and(eq(folders.blogId, blogId), inArray(folders.id, ids)));
    await db
      .update(posts)
      .set({ deletedAt: null, updatedAt: now })
      .where(
        and(
          eq(posts.blogId, blogId),
          inArray(posts.folderId, ids),
          eq(posts.deletedAt, deletionTime),
        ),
      );
  }
}

export async function permanentlyDeleteFolder(
  handle: string,
  folderId: string,
): Promise<void> {
  if (!db) throw new Error("permanentlyDeleteFolder requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const target = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.blogId, blogId),
        isNotNull(folders.deletedAt),
      ),
    )
    .limit(1);
  const folder = target[0];
  if (!folder) return;
  const descendants = await db
    .select({ id: folders.id })
    .from(folders)
    .where(
      and(
        eq(folders.blogId, blogId),
        isNotNull(folders.deletedAt),
        or(
          eq(folders.path, folder.path),
          like(folders.path, `${folder.path}/%`),
        ),
      ),
    );
  const ids = descendants.map((entry) => entry.id);
  if (ids.length === 0) return;
  const folderPosts = await db
    .select({ id: posts.id, deletedAt: posts.deletedAt })
    .from(posts)
    .where(and(eq(posts.blogId, blogId), inArray(posts.folderId, ids)));
  // A live item must never be collateral damage of purging a trashed folder.
  // This is normally prevented by the Trash UI, but the store still fails safe
  // against a restore race or a direct caller that revived a child first.
  if (folderPosts.some((post) => post.deletedAt === null)) {
    throw new Error(
      "The folder contains a restored item and cannot be deleted",
    );
  }
  const purge = folderPosts.map((post) => post.id);
  await tombstoneFeedReceipts(purge);
  await deleteCollabDataForPostIds(purge);
  // The ids just enumerated and checked for live items, not whatever is in
  // these folders by the time the delete runs: an item trashed in between
  // was never checked and was never part of what the caller asked to purge.
  if (purge.length > 0) {
    await db
      .delete(posts)
      .where(and(eq(posts.blogId, blogId), inArray(posts.id, purge), isNotNull(posts.deletedAt)));
  }
  await db
    .delete(folders)
    .where(and(eq(folders.blogId, blogId), inArray(folders.id, ids)));
}

export async function setPostPinned(
  handle: string,
  id: string,
  pinned: boolean,
): Promise<Post> {
  if (!db) throw new Error("setPostPinned requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const updated = await db
    .update(posts)
    // Bump updatedAt so a pin/unpin advances the workspace change cursor and
    // reaches sync clients instantly, not only on the 60s fallback pass.
    .set({ pinned, updatedAt: new Date() })
    .where(
      and(eq(posts.id, id), eq(posts.blogId, blogId), isNull(posts.deletedAt)),
    )
    .returning();
  if (!updated[0]) throw new Error("Post not found");
  return mapPost(updated[0]);
}

export async function setPostStarred(
  handle: string,
  id: string,
  starred: boolean,
): Promise<Post> {
  if (!db) throw new Error("setPostStarred requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  // The star and its retention hold commit together: a starred import is
  // protected from cleanup by the same write that starred it, and unstarring
  // releases only the star's own hold, never a comment's or a Keep's.
  const [updated] = await executeAtomicBatch((executor) => [
    executor
      .update(posts)
      // Personal stars participate in sync and the local-first pool, so they
      // advance the same mutation cursor as every other post change.
      .set({ starred, updatedAt: new Date() })
      .where(
        and(eq(posts.id, id), eq(posts.blogId, blogId), isNull(posts.deletedAt)),
      )
      .returning(),
    starred
      ? holdInsertQuery(executor, { postId: id, blogId, reason: "starred" })
      : holdReleaseQuery(executor, { postId: id, reason: "starred" }),
  ]);
  if (!updated[0]) throw new Error("Post not found");
  return mapPost(updated[0]);
}

export async function setPostCreatedAt(
  handle: string,
  id: string,
  createdAt: Date,
): Promise<Post> {
  if (!db) throw new Error("setPostCreatedAt requires DATABASE_URL");
  if (!Number.isFinite(createdAt.getTime()))
    throw new Error("Choose a valid date");
  const blogId = await blogIdFor(handle);
  const updated = await db
    .update(posts)
    .set({ createdAt, updatedAt: new Date() })
    .where(
      and(eq(posts.id, id), eq(posts.blogId, blogId), isNull(posts.deletedAt)),
    )
    .returning();
  if (!updated[0]) throw new Error("Post not found");
  return mapPost(updated[0]);
}

function isPostsSlugConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    constraint?: unknown;
    message?: unknown;
    detail?: unknown;
  };
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const constraint =
    typeof candidate.constraint === "string" ? candidate.constraint : "";
  const message =
    typeof candidate.message === "string" ? candidate.message : "";
  const detail = typeof candidate.detail === "string" ? candidate.detail : "";
  if (
    constraint === "posts_folder_slug_idx" ||
    constraint === "posts_blog_slug_idx" ||
    constraint === "public_url_tombstones_blog_path_idx"
  ) {
    return true;
  }
  return (
    code === "23505" &&
    /(?:posts_(?:folder|blog)_slug_idx|public_url_tombstones_blog_path_idx)/.test(
      message + detail,
    )
  );
}

async function assertPublicPathAvailable(
  blogId: string,
  folderPath: string,
  slug: string,
  postId?: string,
): Promise<void> {
  const [reserved] = await db!
    .select({ postId: publicUrlTombstones.postId })
    .from(publicUrlTombstones)
    .where(
      and(
        eq(publicUrlTombstones.blogId, blogId),
        eq(publicUrlTombstones.path, publicPathFor(folderPath, slug)),
      ),
    )
    .limit(1);
  if (reserved && reserved.postId !== postId) {
    throw new Error("That URL is already used");
  }
}

export type PostContentPatch = Partial<
  Pick<
    Post,
    "title" | "body" | "cover" | "coverCaption" | "coverHeight" | "tags"
  >
> & {
  /**
   * Collaborators may replace structured content, never presentation. The
   * helper below enforces that boundary even when a package carries both.
   */
  document?: DocumentSnapshot;
};

function hasOwnContentKey<K extends keyof PostContentPatch>(
  patch: PostContentPatch,
  key: K,
): boolean {
  return Object.prototype.hasOwnProperty.call(patch, key);
}

// Persist the editor's draft.
// Updates the row by id, scoped to this blog so a stale or foreign id can never
// touch another tenant, so a slug edit renames in place; otherwise inserts,
// upserting on the (blog, slug) unique index. For a published post, published_at
// follows the editor's Date field (or is stamped now on first publish); a draft
// leaves any existing published_at untouched, so unpublish then republish keeps
// the original date.
/**
 * Thrown by a guarded save (`expectedUpdatedAt`) when the row moved out from
 * under the caller: the base version no longer matches, or the row was deleted.
 * The sync PUT route maps this to 412, so the client refetches and merges rather
 * than silently losing the concurrent write.
 */
export class PostConflictError extends Error {
  constructor() {
    super("The post changed since it was fetched");
    this.name = "PostConflictError";
  }
}

type SavePostOptions = {
  preservePublishedAt?: boolean;
  /**
   * Optimistic-lock token: the `revision` the caller's edit is based on. When
   * set, the UPDATE only lands if the row still carries that exact revision, and
   * a zero-row result throws `PostConflictError` instead of falling through to
   * an insert. This makes a check-then-write a true compare-and-swap: every
   * mutation assigns a fresh `nextval('texttext_change_seq')`, so a concurrent
   * writer that commits first changes the revision (even within the same
   * millisecond) and the second save conflicts instead of clobbering it. A
   * stale save can likewise never resurrect a deleted post.
   */
  expectedRevision?: number;
  /** Materialization locks this generation through the audited canonical save. */
  expectedCollabEpoch?: number;
  audit?: AuditEntry;
  /**
   * The caller already wrote the command audit atomically with a live Yjs
   * delta. Canonical materialization is the second half of that same command,
   * not another user-visible mutation, so it must not create a duplicate row.
   */
  auditAlreadyRecorded?: boolean;
  /**
   * Custom field values to merge into the canonical document's content.fields,
   * applied on top of whatever base canonicalDocumentForSave derives (the
   * supplied document, the existing row, or the legacy projection). A null
   * clears a key. This is how an agent's update_item writes field values
   * without needing the full document loaded client-side.
   */
  fieldsPatch?: Record<string, DocumentFieldValue | null>;
};

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

function canonicalDocumentForSave(
  post: Post,
  existingRow?: PostRow,
  fieldsPatch?: Record<string, DocumentFieldValue | null>,
): DocumentSnapshot {
  const current = existingRow ? mapPost(existingRow) : null;
  const suppliedDocument = post.document
    ? validateDocumentSnapshot(post.document)
    : null;
  const base =
    suppliedDocument ?? current?.document ?? documentFromLegacyPost(post);
  const fields = { ...base.content.fields };
  if (fieldsPatch) {
    for (const [key, value] of Object.entries(fieldsPatch)) {
      if (value === null) delete fields[key];
      else fields[key] = documentFieldValueSchema.parse(value);
    }
  }

  const legacyChanged = <K extends keyof Post>(key: K): boolean => {
    if (!current) return !suppliedDocument;
    return !valuesEqual(post[key], current[key]);
  };
  const setField = (key: string, value: unknown): void => {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null ||
      (Array.isArray(value) &&
        value.every((entry) => typeof entry === "string"))
    ) {
      fields[key] = value;
    } else {
      delete fields[key];
    }
  };

  if (legacyChanged("cover")) setField("cover", post.cover);
  if (legacyChanged("coverCaption")) {
    setField("coverCaption", post.coverCaption);
  }
  if (legacyChanged("coverHeight")) {
    setField("coverHeight", post.coverHeight);
  }
  if (legacyChanged("videoUrl")) setField("videoUrl", post.videoUrl);
  if (legacyChanged("venue")) setField("venue", post.venue);
  if (legacyChanged("duration")) setField("duration", post.duration);
  if (legacyChanged("links")) {
    // The first link stays where everything that reads a source expects it,
    // and the whole list goes in beside it so a save through the document
    // does not drop every link after the first.
    setField("sourceUrl", post.links?.[0]?.href);
    setField("sourceLabel", post.links?.[0]?.label);
    const rows = (post.links ?? [])
      .filter((link) => typeof link?.href === "string" && link.href.trim().length > 0)
      .map((link) => ({ href: link.href, label: link.label || link.href }));
    setField("links", rows.length > 0 ? rows : undefined);
  }

  let template = base.presentation.template;
  if (
    post.template &&
    (!current || !valuesEqual(post.template, current.template))
  ) {
    template = post.template;
  }

  const theme = { ...base.presentation.theme };
  if (legacyChanged("accent")) {
    if (post.accent && /^#[0-9a-fA-F]{6}$/.test(post.accent)) {
      theme.accent = post.accent;
    } else {
      delete theme.accent;
    }
  }

  return validateDocumentSnapshot({
    ...base,
    content: {
      ...base.content,
      title: legacyChanged("title") ? post.title : base.content.title,
      subtitle: legacyChanged("excerpt")
        ? post.excerpt || undefined
        : base.content.subtitle,
      body: legacyChanged("body") ? post.body : base.content.body,
      fields,
      tags: legacyChanged("tags")
        ? normalizeTags(post.tags)
        : base.content.tags,
      assets: legacyChanged("gallery")
        ? (post.gallery ?? []).map((asset, index) => ({
            id: `gallery-${index + 1}`,
            kind: /\.(?:mp4|webm|mov|m4v|ogv|ogg)(?:[?#].*)?$/i.test(asset.src)
              ? ("video" as const)
              : ("image" as const),
            src: asset.src,
            caption: asset.caption,
            poster: asset.poster,
          }))
        : base.content.assets,
    },
    presentation: {
      ...base.presentation,
      template,
      theme,
    },
  });
}

function visibilityForSave(
  post: Post,
  existingRow: PostRow | undefined,
  folderMode: FolderMode | undefined,
): DocumentVisibility {
  return resolveDocumentVisibility({
    requested: post.visibility,
    existing: existingRow?.visibility,
    folderMode,
  });
}

function postSaveAudit(post: Post, audit: AuditEntry | undefined): AuditEntry {
  const agent = agentChangeContext.getStore();
  return (
    audit ?? {
      actorUserId: agent?.userId,
      actorType: agent?.actorType ?? "human",
      actionName: "save_document",
      targetType: "item",
      targetId: post.id,
      inputSummary: post.slug,
    }
  );
}

/**
 * What this write is about to supersede, and who is superseding it.
 *
 * Every content write folds these into its own statement (see
 * src/lib/revisions.ts), so the version being replaced is written down by the
 * same statement that replaces it. A write that matches no row records
 * nothing, because the CTE selects from the write's own result.
 */
function supersededBy(audit: AuditEntry): RevisionWriter {
  return { action: audit.actionName, actorType: audit.actorType, actorUserId: audit.actorUserId ?? null };
}

function supersededVersion(blogId: string, existingRow: PostRow | undefined): SupersededVersion | null {
  if (!existingRow) return null;
  let document: DocumentSnapshot;
  try {
    document = requireDocumentSnapshot(existingRow.document, "Superseded version");
  } catch {
    return null;
  }
  return {
    blogId,
    revision: existingRow.revision ?? null,
    document,
    title: existingRow.title ?? null,
    body: existingRow.body ?? bodyOf(document),
  };
}

export async function savePost(
  handle: string,
  post: Post,
  options: SavePostOptions = {},
): Promise<Post> {
  if (!db) throw new Error("savePost requires DATABASE_URL");
  if (options.expectedCollabEpoch !== undefined &&
      (!post.id || !options.preservePublishedAt || !Number.isSafeInteger(options.expectedCollabEpoch) ||
       options.expectedCollabEpoch < 0 || !Number.isSafeInteger(options.expectedRevision) ||
       options.auditAlreadyRecorded)) {
    throw new PostConflictError();
  }
  if (options.preservePublishedAt && !post.id) {
    throw new Error("Cannot preserve published_at without an existing post");
  }
  const blogId = await blogIdFor(handle);
  const slug = sanitizePostSlug(post.slug, "post");
  const existingRow = post.id
    ? (
        await db
          .select()
          .from(posts)
          .where(
            and(
              eq(posts.id, post.id),
              eq(posts.blogId, blogId),
              isNull(posts.deletedAt),
            ),
          )
          .limit(1)
      )[0]
    : undefined;
  if (agentChangeContext.getStore() && post.id && !existingRow) throw new PostConflictError();
  const document = canonicalDocumentForSave(
    post,
    existingRow,
    options.fieldsPatch,
  );
  const projection = legacyProjectionFromDocument(document);
  const compatibilityType = existingRow?.type ?? post.type;
  // Existing rows keep their folder. New documents use the folder selected by
  // the caller when available, then the template's legacy compatibility root.
  const insertFolder = post.folderId
    ? await getFolderById(handle, post.folderId)
    : await folderForPostType(blogId, compatibilityType);
  if (!insertFolder) throw new Error("Folder not found");
  const saveFolder = existingRow?.folderId
    ? await getFolderById(handle, existingRow.folderId)
    : insertFolder;
  if (!saveFolder) throw new Error("Folder not found");
  // Resolved AFTER the folder, because the folder is what decides it. An item
  // kind cannot answer "is this private?" once kinds are open-ended, and the
  // folder is also where the person actually filed the thing.
  const visibility = visibilityForSave(post, existingRow, saveFolder.mode);
  const status: Post["status"] =
    visibility === "public" ? "published" : "draft";
  const wordCount = wordCountForMarkdown(document.content.body);
  if (status === "published") {
    await assertPublicPathAvailable(blogId, saveFolder.path, slug, post.id);
  }
  const base = {
    document,
    visibility,
    templateId: document.presentation.template.id,
    templateVersion: document.presentation.template.version,
    type: compatibilityType,
    title: projection.title,
    excerpt: projection.excerpt || null,
    accent: projection.accent,
    cover: projection.cover,
    coverCaption: projection.coverCaption,
    coverHeight: projection.coverHeight,
    gallery: projection.gallery,
    links: projection.links,
    tags: projection.tags,
    videoUrl: projection.videoUrl,
    venue: projection.venue,
    duration: projection.duration,
    body: projection.body,
    wordCount,
    status,
    pinned: post.pinned ?? false,
    starred: post.starred ?? false,
    updatedAt: new Date(),
    // revision is assigned by the posts_bump_revision trigger (updates) and the
    // column default (inserts); no mutation path has to remember to bump it.
  };
  const publishedAt =
    options.preservePublishedAt || status !== "published"
      ? undefined
      : post.date
        ? new Date(post.date)
        : sql`COALESCE(${posts.publishedAt}, now())`;
  // Draft and preserve-mode saves omit published_at from the update.
  const set = publishedAt === undefined ? base : { ...base, publishedAt };

  try {
    if (post.id) {
      // Optional compare-and-swap: the guard only lets the UPDATE land if the
      // row still carries the exact revision the caller fetched. Every mutation
      // assigns a fresh nextval, so a concurrent writer that committed first
      // changed the revision and this save then matches zero rows.
      const guard =
        options.expectedRevision !== undefined
          ? [eq(posts.revision, options.expectedRevision)]
          : [];
      if (options.expectedCollabEpoch !== undefined) {
        guard.push(sql`EXISTS (
          SELECT 1 FROM locked_epoch WHERE epoch = ${options.expectedCollabEpoch}
        )`);
      }
      const updateQuery = db
        .update(posts)
        .set({ ...set, slug })
        .where(
          and(
            eq(posts.id, post.id),
            eq(posts.blogId, blogId),
            isNull(posts.deletedAt),
            ...guard,
            ...(agentChangeContext.getStore() && existingRow ? [eq(posts.revision, existingRow.revision)] : []),
          ),
        );
      if (options.expectedCollabEpoch !== undefined) {
        // The dependency on locked_epoch serializes rotation with this save.
        // A plain EXISTS against collab_state would only check the MVCC snapshot.
        const changed = updateQuery.returning({ id: posts.id, revision: posts.revision });
        const epochAudit = postSaveAudit({ ...post, slug }, options.audit);
        const auditCte = auditCteFrom(epochAudit, "changed", sql`changed.id::text`);
        const epochPrevious = supersededVersion(blogId, existingRow);
        const historyCte = epochPrevious
          ? revisionCteFrom({ previous: epochPrevious, nextBody: document.content.body, nextDocument: document, writer: supersededBy(epochAudit), fromCte: "changed" })
          : sql`SELECT 1 WHERE false`;
        const result = await db.execute(sql`
          WITH locked_epoch AS MATERIALIZED (
            SELECT epoch FROM ${collabState}
            WHERE post_id = ${post.id}::uuid FOR UPDATE
          ), changed AS ${changed}, audit AS (${auditCte}), history AS (${historyCte}),
          pruned AS (${revisionPruneCteFrom("changed")}), provenance AS (
            UPDATE ${collabState}
            SET materialized_revision = changed.revision, updated_at = now()
            FROM changed
            WHERE post_id = changed.id AND epoch = ${options.expectedCollabEpoch}
          )
          SELECT id, revision FROM changed
        `);
        const changedRow = result.rows[0] as { id: string; revision: number | string } | undefined;
        if (!changedRow) throw new PostConflictError();
        // Return exactly what this statement saved, never a later writer's row.
        return mapPost({ ...existingRow!, ...base, slug, revision: Number(changedRow.revision) });
      }
      if (options.auditAlreadyRecorded) {
        // The caller writes its own audit row, but history is not optional:
        // fold it into this statement so the superseded version is recorded by
        // the same write that replaces it.
        const previous = supersededVersion(blogId, existingRow);
        if (previous) {
          const changed = updateQuery.returning({ id: posts.id, revision: posts.revision });
          const writer = supersededBy(postSaveAudit({ ...post, slug }, options.audit));
          const result = await db.execute(sql`
            WITH changed AS ${changed},
            history AS (${revisionCteFrom({ previous, nextBody: document.content.body, nextDocument: document, writer, fromCte: "changed" })}),
            pruned AS (${revisionPruneCteFrom("changed")})
            SELECT id, revision FROM changed
          `);
          const savedRow = result.rows[0] as { id?: string; revision?: number | string } | undefined;
          if (savedRow?.id) {
            const [fresh] = await db.select().from(posts).where(and(eq(posts.id, savedRow.id), eq(posts.blogId, blogId))).limit(1);
            if (!fresh) throw new Error("The saved item is unavailable");
            // Never report a row this statement did not write. The caller uses
            // the returned revision to mark the collaborative state as
            // materialized, and marking another writer's revision would tell
            // the next reader that a body nothing materialized is current.
            if (Number(fresh.revision) !== Number(savedRow.revision)) throw new PostConflictError();
            return mapPost(fresh);
          }
        } else {
          const updated = await updateQuery.returning();
          if (updated[0]) return mapPost(updated[0]);
        }
      } else {
        const changed = updateQuery.returning({ id: posts.id, revision: posts.revision });
        const updateAudit = postSaveAudit({ ...post, slug }, options.audit);
        const auditCte = auditCteFrom(updateAudit, "changed", sql`changed.id::text`);
        const updatePrevious = supersededVersion(blogId, existingRow);
        const historyCte = updatePrevious
          ? revisionCteFrom({ previous: updatePrevious, nextBody: document.content.body, nextDocument: document, writer: supersededBy(updateAudit), fromCte: "changed" })
          : sql`SELECT 1 WHERE false`;
        const result = await db.execute(sql`
          WITH changed AS ${changed}, audit AS (${auditCte}), history AS (${historyCte}),
          pruned AS (${revisionPruneCteFrom("changed")}), agent_change AS (${agentChangeCte({
            source: "changed", postId: sql`changed.id`, revision: sql`changed.revision`,
            changes: agentTextChanges(existingRow ? requireDocumentSnapshot(existingRow.document, "Agent change baseline") : null, document),
          })})
          SELECT id, revision FROM changed
        `);
        const written = result.rows[0] as { id?: string; revision?: number | string } | undefined;
        if (written?.id) {
          const [fresh] = await db
            .select()
            .from(posts)
            .where(and(eq(posts.id, written.id), eq(posts.blogId, blogId)))
            .limit(1);
          if (!fresh) throw new Error("The saved item is unavailable");
          // The same rule the branch above states: never report a row this
          // statement did not write. The re-read is a second snapshot, so
          // another writer can land between the two, and returning their row
          // hands the caller a revision to build its next compare-and-set on
          // and a body nothing here saved.
          if (Number(fresh.revision) !== Number(written.revision)) throw new PostConflictError();
          return mapPost(fresh);
        }
      }
      // A guarded save that matched nothing is a conflict, never an insert:
      // the base moved (someone else wrote) or the row is gone (deleted). Both
      // must surface as 412, not silently resurrect the post or upsert onto
      // whatever row happens to share this slug.
      if (options.expectedRevision !== undefined || agentChangeContext.getStore()) throw new PostConflictError();
      if (options.preservePublishedAt) throw new Error("Post not found");
    }

    const insertBuilder = db
      .insert(posts)
      .values({
        blogId,
        folderId: insertFolder.id,
        representation: post.representation ?? DEFAULT_FILE_REPRESENTATION,
        slug,
        ...base,
        publishedAt:
          status === "published"
            ? post.date
              ? new Date(post.date)
              : new Date()
            : null,
      });
    // Agent creates never upsert over content whose before state was not read.
    // Human upserts retain the existing partial-index conflict target.
    const insertQuery = agentChangeContext.getStore()
      ? insertBuilder.onConflictDoNothing()
      : insertBuilder.onConflictDoUpdate({
        target: [posts.folderId, posts.slug],
        targetWhere: sql`${posts.deletedAt} is null`,
        set,
      });
    if (options.auditAlreadyRecorded) {
      const inserted = await insertQuery.returning();
      return mapPost(inserted[0]);
    }
    const changed = insertQuery.returning({ id: posts.id, revision: posts.revision });
    const auditCte = auditCteFrom(
      postSaveAudit({ ...post, slug }, options.audit),
      "changed",
      sql`changed.id::text`,
    );
    const result = await db.execute(sql`
      WITH changed AS ${changed}, audit AS (${auditCte}), agent_change AS (${agentChangeCte({
            source: "changed", postId: sql`changed.id`, revision: sql`changed.revision`,
            changes: agentTextChanges(existingRow ? requireDocumentSnapshot(existingRow.document, "Agent change baseline") : null, document),
          })})
      SELECT id FROM changed
    `);
    const insertedId = (result.rows[0] as { id?: string } | undefined)?.id;
    if (!insertedId) throw new Error("The item could not be saved");
    const [fresh] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, insertedId), eq(posts.blogId, blogId)))
      .limit(1);
    if (!fresh) throw new Error("The saved item is unavailable");
    return mapPost(fresh);
  } catch (error) {
    if (isPostsSlugConflict(error)) throw new Error("That URL is already used");
    throw error;
  }
}

export async function savePostContentPatch(
  handle: string,
  existing: Post,
  patch: PostContentPatch,
  options: {
    expectedRevision?: number;
    audit?: AuditEntry;
    auditAlreadyRecorded?: boolean;
  } = {},
): Promise<Post> {
  const next: Post = {
    ...existing,
    type: existing.type,
    slug: existing.slug,
    status: existing.status,
    pinned: existing.pinned,
    starred: existing.starred,
    folderId: existing.folderId,
    date: existing.date,
  };

  if (patch.document) {
    const currentDocument = requireDocumentSnapshot(
      existing.document,
      `Persisted item ${existing.id ?? existing.slug}`,
    );
    const suppliedDocument = validateDocumentSnapshot(patch.document);
    next.document = validateDocumentSnapshot({
      ...currentDocument,
      content: suppliedDocument.content,
    });
    Object.assign(next, legacyProjectionFromDocument(next.document));
  }

  if (hasOwnContentKey(patch, "title") && patch.title !== undefined) {
    next.title = patch.title;
  }
  if (hasOwnContentKey(patch, "body") && patch.body !== undefined) {
    next.body = patch.body;
  }
  if (hasOwnContentKey(patch, "cover")) {
    next.cover = patch.cover;
  }
  if (hasOwnContentKey(patch, "coverCaption")) {
    next.coverCaption = patch.coverCaption;
  }
  if (hasOwnContentKey(patch, "coverHeight")) {
    next.coverHeight = patch.coverHeight;
  }
  if (hasOwnContentKey(patch, "tags")) {
    next.tags = normalizeTags(patch.tags);
  }

  return savePost(handle, next, {
    preservePublishedAt: true,
    expectedRevision: options.expectedRevision,
    audit: options.audit,
    auditAlreadyRecorded: options.auditAlreadyRecorded,
  });
}

// Create an empty draft and return it (with its new id), for the editor's
// "New draft" action. Requires a database. The draft lands in the system
// folder matching its type: note -> notes, bookmark -> bookmarks, else blog.
export async function createDraft(
  handle: string,
  type: ItemKind = "article",
  options: CreateDraftOptions = {},
): Promise<Post> {
  if (!db) throw new Error("createDraft requires DATABASE_URL");
  const blogId = await blogIdFor(handle);
  const folder = await folderForPostType(blogId, type);
  const template = options.template ??
    folder.defaultTemplate ?? { id: legacyTemplateId(type), version: 1 };
  const document = documentFromStarter(template, await getDocumentTemplate(blogId, template));
  const projection = legacyProjectionFromDocument(document);
  const slug = `untitled-${Date.now().toString(36)}`;
  const inserted = await db
    .insert(posts)
    .values({
      blogId,
      folderId: folder.id,
      representation: options.representation ?? DEFAULT_FILE_REPRESENTATION,
      document,
      visibility: "private",
      templateId: template.id,
      templateVersion: template.version,
      type,
      slug,
      title: projection.title,
      excerpt: projection.excerpt,
      body: projection.body,
      wordCount: document.content.body.trim().split(/\s+/).filter(Boolean).length,
      status: "draft",
    })
    .returning();
  const created = mapPost(inserted[0]);
  await recordAction(
    options.audit ?? {
      actorType: "human",
      actionName: "create_document",
      targetType: "item",
      targetId: created.id,
      outputSummary: `${template.id}@${template.version}`,
    },
  );
  return created;
}

function slugifyHandle(
  value: string,
  maxLength = 24,
  fallback = "blog",
): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || fallback;
}

// A blog handle not already taken and not reserved, derived from a seed.
async function uniqueHandle(seed: string): Promise<string> {
  const base = slugifyHandle(seed);
  for (let i = 0; i < 50; i += 1) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    if (RESERVED_HANDLES.has(candidate)) continue;
    const taken = await db!
      .select({ id: blogs.id })
      .from(blogs)
      .where(eq(blogs.handle, candidate))
      .limit(1);
    // A deleted account's handle stays held. Other people linked to
    // /t/<handle>, and handing it to the next signup would quietly point their
    // readers at a stranger.
    const held = await db!
      .select({ id: deletedAccounts.id })
      .from(deletedAccounts)
      .where(eq(deletedAccounts.handle, candidate))
      .limit(1);
    if (!taken[0] && !held[0]) return candidate;
  }
  // Fallback: keep it inside the 32-char tenant-handle limit (tenants.ts regex).
  const suffix = Date.now().toString(36);
  const short = base.slice(0, 30 - suffix.length).replace(/-+$/, "") || "blog";
  return `${short}-${suffix}`;
}

/** Workspace identity only. Callers must resolve access before returning any
 * metadata or touching files; this does not grant access to the workspace. */
export async function getVaultWorkspaceIdentity(workspaceId: string): Promise<{ id: string; handle: string; name: string; ownerId: string | null } | null> {
  if (!db) throw new Error(NO_DATABASE);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)) return null;
  const rows = await db.select({ id: blogs.id, handle: blogs.handle, name: blogs.name, ownerId: blogs.ownerId })
    .from(blogs).where(and(eq(blogs.id, workspaceId), isNull(blogs.deletedAt))).limit(1);
  return rows[0] ?? null;
}

// The blog owned by the user with this Apple sub, or null.
export async function getOwnedBlog(sub: string): Promise<Blog | null> {
  if (!db) return null;
  const rows = await db
    .select({
      handle: blogs.handle,
      username: users.username,
      name: blogs.name,
      tagline: blogs.tagline,
      accent: blogs.accent,
      bioLine: blogs.bioLine,
      homeLayout: blogs.homeLayout,
      readingRetentionDays: blogs.readingRetentionDays,
      author: users.name,
    })
    .from(blogs)
    .leftJoin(users, eq(blogs.ownerId, users.id))
    .where(and(eq(users.appleSub, sub), isNull(blogs.deletedAt)))
    .orderBy(asc(blogs.createdAt))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return mapBlog(row);
}

// The users row id for an Apple sub (api_tokens hangs off users.id), or null.
/**
 * The person a session's subject belongs to.
 *
 * Identities first, because that table is the one that can hold more than one
 * way in. users.appleSub is still consulted as a fallback so a session minted
 * before the identities backfill keeps working; every row is backfilled, so in
 * practice this second query only runs for a subject that belongs to nobody.
 */
export async function getUserIdBySub(sub: string): Promise<string | null> {
  return getUserIdBySubCached(sub);
}

const getUserIdBySubCached = cache(getUserIdBySubUncached);

async function getUserIdBySubUncached(sub: string): Promise<string | null> {
  if (!db) return null;
  const linked = await db
    .select({ id: userIdentities.userId })
    .from(userIdentities)
    .where(eq(userIdentities.subject, sub))
    .limit(1);
  if (linked[0]) return linked[0].id;
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.appleSub, sub))
    .limit(1);
  return rows[0]?.id ?? null;
}

export async function getAccountProjectMemory(userId: string): Promise<boolean> {
  if (!db) return false;
  const [row] = await db.select({ enabled: users.projectMemoryEnabled }).from(users)
    .where(eq(users.id, userId)).limit(1);
  return row?.enabled === true;
}

export async function setAccountProjectMemory(userId: string, enabled: boolean): Promise<void> {
  if (!db) throw new Error("Account settings are unavailable.");
  await db.transaction(tx => setAccountProjectMemoryInTransaction(tx, userId, enabled));
}

/** Minimal private profile for an already authorized account. */
export async function getVaultAccountProfile(userId: string): Promise<{ email: string | null; name: string | null; identities: string[] } | null> {
  if (!db) return null;
  const [user] = await db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return null;
  const identities = await listUserIdentities(userId);
  return { ...user, identities: [...new Set(identities.map((identity) => identity.provider))].sort() };
}

/** Which providers this person can sign in with, for the settings UI. */
export async function listUserIdentities(
  userId: string,
): Promise<{ provider: string; createdAt: Date }[]> {
  if (!db) return [];
  return db
    .select({
      provider: userIdentities.provider,
      createdAt: userIdentities.createdAt,
    })
    .from(userIdentities)
    .where(eq(userIdentities.userId, userId));
}

function providerForSubject(sub: string, userId: string): string {
  if (sub.startsWith("google:")) return "google";
  if (sub.startsWith("github:")) return "github";
  if (sub === userId) return "email";
  return "apple";
}

/**
 * Attaches a way of signing in to an existing person.
 *
 * Returns "linked" when it is now theirs, "already-yours" when it already was,
 * and "taken" when the subject or this account's provider slot is unavailable. Taken must never
 * become a silent move: a subject reaching two accounts is the bug this table
 * exists to make impossible.
 */
export async function linkIdentityToUser(
  userId: string,
  sub: string,
): Promise<"linked" | "already-yours" | "taken"> {
  if (!db) throw new Error("linkIdentityToUser requires DATABASE_URL");
  return db.transaction(async (tx) => {
    const provider = providerForSubject(sub, userId);
    const inserted = await tx.insert(userIdentities).values({ userId, provider, subject: sub })
      .onConflictDoNothing().returning({ userId: userIdentities.userId });
    if (!inserted.length) {
      const [existing] = await tx.select({ userId: userIdentities.userId }).from(userIdentities)
        .where(eq(userIdentities.subject, sub)).limit(1);
      return existing?.userId === userId ? "already-yours" : "taken";
    }
    await tx.insert(actionAudit).values({ actorUserId: userId, actorType: "human",
      actionName: "account.link_identity", targetType: "account", targetId: userId,
      inputSummary: provider, outputSummary: "Sign-in method connected" });
    return "linked";
  });
}

async function upsertUser(
  user: StoreUser,
): Promise<{ id: string; name: string | null; username: string | null }> {
  // The resurrection fence. Sessions are JWTs with no server-side session
  // table, so a cookie minted before a deletion still verifies afterwards, and
  // this onConflictDoUpdate would insert the users row straight back on the
  // next authenticated request. Signing in again on purpose clears the
  // tombstone first (src/auth.ts); anything else stops here.
  if (await findAccountTombstone(user.sub)) {
    throw new AccountDeletedError();
  }

  // An identity already pointing at somebody means this subject is theirs, and
  // the users row below must not be touched: the insert would be a no-op but
  // the onConflictDoUpdate would rewrite another person's name and email from
  // whatever profile just signed in.
  const linked = await db!
    .select({ id: userIdentities.userId })
    .from(userIdentities)
    .where(eq(userIdentities.subject, user.sub))
    .limit(1);
  if (linked[0]) {
    const owner = (
      await db!
        .select({ id: users.id, name: users.name, username: users.username })
        .from(users)
        .where(eq(users.id, linked[0].id))
        .limit(1)
    )[0];
    if (owner) return owner;
  }

  // A second provider with the same address is not automatically the same
  // person. Require the existing account to sign in and connect this provider
  // in Settings before it can reach that workspace. Never silently create a
  // second workspace that looks like the first person's files disappeared.
  const normalizedEmail = user.email?.trim().toLowerCase();
  if (normalizedEmail) {
    return db!.transaction(async (tx) => {
      // Serialize first sign-ins for this address, including the insert. A
      // separate read followed by an insert would let concurrent providers
      // each create a workspace before either observed the other's address.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${normalizedEmail}))`);
      const originalSubject = (
        await tx.select({ id: users.id }).from(users)
          .where(eq(users.appleSub, user.sub)).limit(1)
      )[0];
      if (!originalSubject) {
        const existingEmail = (
          await tx.select({ id: users.id }).from(users)
            .where(sql`lower(${users.email}) = ${normalizedEmail}`).limit(1)
        )[0];
        if (existingEmail) throw new AccountLinkRequiredError();
      }
      await tx.insert(users).values({
        appleSub: user.sub,
        name: user.name ?? null,
        email: user.email ?? null,
      }).onConflictDoUpdate({
        target: users.appleSub,
        set: {
          name: user.name ?? sql`${users.name}`,
          email: user.email ?? sql`${users.email}`,
        },
      });
      const row = (
        await tx.select({ id: users.id, name: users.name, username: users.username })
          .from(users).where(eq(users.appleSub, user.sub)).limit(1)
      )[0];
      if (!row) throw new Error("failed to resolve user");
      await tx.insert(userIdentities).values({
        userId: row.id,
        provider: providerForSubject(user.sub, row.id),
        subject: user.sub,
      }).onConflictDoNothing();
      return row;
    });
  }

  await db!
    .insert(users)
    .values({
      appleSub: user.sub,
      name: user.name ?? null,
      email: user.email ?? null,
    })
    .onConflictDoUpdate({
      target: users.appleSub,
      set: {
        name: user.name ?? sql`${users.name}`,
        email: user.email ?? sql`${users.email}`,
      },
    });

  const row = (
    await db!
      .select({ id: users.id, name: users.name, username: users.username })
      .from(users)
      .where(eq(users.appleSub, user.sub))
      .limit(1)
  )[0];
  if (!row) throw new Error("failed to resolve user");

  // Record how they got in. Without this a brand new account would have no
  // identity row and would depend on the appleSub fallback forever, which is
  // the thing this table exists to retire.
  await db!
    .insert(userIdentities)
    .values({
      userId: row.id,
      provider: providerForSubject(user.sub, row.id),
      subject: user.sub,
    })
    .onConflictDoNothing();

  return row;
}

function usernameSeedForUser(user: StoreUser, fallback: string): string {
  return user.email?.split("@")[0] || user.name || fallback;
}

function usernameBase(seed: string): string {
  let base = slugifyUsername(seed, "writer");
  if (base.length < 3) base = `${base}-writer`;
  if (RESERVED_USERNAMES.has(base)) base = `${base}-writer`;
  return cleanUsername(base);
}

async function uniqueUsername(seed: string, ownerId: string): Promise<string> {
  const base = usernameBase(seed);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
    if (!USERNAME_RE.test(candidate) || RESERVED_USERNAMES.has(candidate)) {
      continue;
    }
    const taken = await db!
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.username, candidate), ne(users.id, ownerId)))
      .limit(1);
    // Held for the same reason as a handle: /@username is an address other
    // people have linked to.
    const held = await db!
      .select({ id: deletedAccounts.id })
      .from(deletedAccounts)
      .where(eq(deletedAccounts.username, candidate))
      .limit(1);
    if (!taken[0] && !held[0]) return candidate;
  }

  const suffix = Date.now().toString(36);
  return cleanUsername(`writer-${suffix}`);
}

async function ensureUserUsername(
  owner: { id: string; username: string | null },
  seed: string,
): Promise<string> {
  if (owner.username) return owner.username;
  const username = await uniqueUsername(seed, owner.id);
  await db!.update(users).set({ username }).where(eq(users.id, owner.id));
  owner.username = username;
  return username;
}

function hasPatchKey(
  patch: Record<string, unknown>,
  key: keyof BlogPatch,
): boolean {
  return Object.prototype.hasOwnProperty.call(patch, key);
}

function cleanRequiredLine(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} is required`);
  const cleaned = value.trim().replace(/\s+/g, " ");
  if (!cleaned) throw new Error(`${label} is required`);
  return cleaned;
}

function cleanOptionalLine(value: unknown, label: string): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new Error(`${label} must be text`);
  return value.trim().replace(/\s+/g, " ") || null;
}

function cleanBlogHandle(value: unknown): string {
  const raw = cleanRequiredLine(value, "Handle");
  const handle = slugifyHandle(raw, 32, "");
  if (!handle) throw new Error("Enter a handle");
  if (!TENANT_HANDLE_RE.test(handle)) {
    throw new Error("Use 1 to 32 letters, numbers, or hyphens");
  }
  if (RESERVED_HANDLES.has(handle)) throw new Error("That handle is reserved");
  return handle;
}

function cleanBlogAccent(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") {
    throw new Error("Accent must be a hex color");
  }
  const accent = value.trim();
  if (!accent) return null;
  if (!/^#[0-9a-fA-F]{6}$/.test(accent)) {
    throw new Error("Accent must be a hex color like #065ec6");
  }
  return accent;
}

function cleanStoredHomeLayout(value: unknown): BlogHomeView {
  if (value === "list" || value === "column" || value === "grid") return value;
  // Rows written before Home owned this field held a page layout. The
  // migration converts them; this keeps a straggler readable.
  if (value === "single") return "column";
  return DEFAULT_HOME_LAYOUT;
}

function cleanBlogHomeLayout(value: unknown): BlogHomeView {
  if (value === "list" || value === "column" || value === "grid") return value;
  throw new Error("Home layout must be List, One column, or Cards");
}

function isBlogsHandleConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    constraint?: unknown;
    message?: unknown;
    detail?: unknown;
  };
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const constraint =
    typeof candidate.constraint === "string" ? candidate.constraint : "";
  const message =
    typeof candidate.message === "string" ? candidate.message : "";
  const detail = typeof candidate.detail === "string" ? candidate.detail : "";
  if (constraint === "blogs_handle_idx") return true;
  return code === "23505" && (message + detail).includes("blogs_handle_idx");
}

export async function signalWorkspaceChange(handle: string): Promise<void> {
  if (!db) throw new Error("signalWorkspaceChange requires DATABASE_URL");
  const [updated] = await db
    .update(blogs)
    .set({ changeSeq: sql`nextval('texttext_change_seq')` })
    .where(and(eq(blogs.handle, handle), isNull(blogs.deletedAt)))
    .returning({ id: blogs.id });
  if (!updated) throw new Error("Workspace not found");
}

export async function updateBlogByHandle(
  handle: string,
  patch: BlogPatch,
  options: { allowHandleChange?: boolean } = {},
): Promise<Blog> {
  if (!db) throw new Error("updateBlog requires DATABASE_URL");
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("Invalid blog settings");
  }

  const input = patch as Record<string, unknown>;
  const existing = (
    await db
      .select({
        id: blogs.id,
        handle: blogs.handle,
        ownerId: blogs.ownerId,
        username: users.username,
        name: blogs.name,
        tagline: blogs.tagline,
        accent: blogs.accent,
        bioLine: blogs.bioLine,
        homeLayout: blogs.homeLayout,
        readingRetentionDays: blogs.readingRetentionDays,
        author: users.name,
      })
      .from(blogs)
      .leftJoin(users, eq(blogs.ownerId, users.id))
      .where(and(eq(blogs.handle, handle), isNull(blogs.deletedAt)))
      .orderBy(asc(blogs.createdAt))
      .limit(1)
  )[0];
  if (!existing) throw new Error("Blog not found");

  const set: Partial<typeof blogs.$inferInsert> = {};
  let nextUsername: string | undefined;

  if (hasPatchKey(input, "name")) {
    set.name = cleanRequiredLine(input.name, "Blog name");
  }
  if (hasPatchKey(input, "tagline")) {
    set.tagline = cleanOptionalLine(input.tagline, "Tagline");
  }
  if (hasPatchKey(input, "bioLine")) {
    set.bioLine = cleanOptionalLine(input.bioLine, "Bio line");
  }
  if (hasPatchKey(input, "accent")) {
    set.accent = cleanBlogAccent(input.accent);
  }
  if (hasPatchKey(input, "homeLayout")) {
    set.homeLayout = cleanBlogHomeLayout(input.homeLayout);
  }
  if (hasPatchKey(input, "username")) {
    if (!existing.ownerId) {
      throw new Error("Claim the blog before changing its username");
    }
    const username = cleanUsername(input.username);
    if (username !== existing.username) {
      const taken = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(eq(users.username, username), ne(users.id, existing.ownerId)),
        )
        .limit(1);
      if (taken[0]) throw new Error("That username is taken");
      // Validated here, written only after the blogs update succeeds, so a
      // failed blog patch never leaves a half-applied rename (no transactions
      // on the Neon HTTP driver).
      nextUsername = username;
    }
  }
  if (hasPatchKey(input, "handle")) {
    if (!options.allowHandleChange) {
      throw new Error("Claim the blog before changing its URL");
    }
    const handle = cleanBlogHandle(input.handle);
    if (handle !== existing.handle) {
      const taken = await db
        .select({ id: blogs.id })
        .from(blogs)
        .where(and(eq(blogs.handle, handle), ne(blogs.id, existing.id)))
        .limit(1);
      if (taken[0]) throw new Error("That handle is taken");
      set.handle = handle;
    }
  }

  const applyUsername = async (): Promise<void> => {
    if (nextUsername === undefined || !existing.ownerId) return;
    await db!
      .update(users)
      .set({ username: nextUsername })
      .where(eq(users.id, existing.ownerId));
  };

  if (Object.keys(set).length === 0) {
    await applyUsername();
    return mapBlog({
      ...existing,
      username: nextUsername ?? existing.username,
    });
  }

  try {
    const updated = await db
      .update(blogs)
      .set(set)
      .where(eq(blogs.id, existing.id))
      .returning();
    const row = updated[0];
    if (!row) throw new Error("Blog not found");
    await applyUsername();
    return mapBlog({
      ...row,
      author: existing.author,
      username: nextUsername ?? existing.username,
    });
  } catch (error) {
    if (isBlogsHandleConflict(error)) throw new Error("That handle is taken");
    throw error;
  }
}

// Get-or-create the signed-in user's blog. Upserts the user (keyed by Apple sub;
// Apple only sends name/email on first authorization, so existing values are
// preserved on later sign-ins) and provisions file-backed starters on first sign-in.
export async function ensureOwnerBlog(user: StoreUser): Promise<Blog> {
  if (!db) throw new Error("ensureOwnerBlog requires DATABASE_URL");
  const owner = await upsertUser(user);

  const existing = await getOwnedBlog(user.sub);
  if (existing) {
    await resumeWorkspaceProvisioning(owner.id);
    if (existing.username) return existing;
    const username = await ensureUserUsername(
      owner,
      usernameSeedForUser(user, existing.handle),
    );
    return { ...existing, username };
  }
  const name = "My workspace";
  const seed = user.email?.split("@")[0] || user.name || "blog";
  const username = await ensureUserUsername(
    owner,
    usernameSeedForUser(user, seed),
  );

  // Provision the blog. ON CONFLICT DO NOTHING lets the DB settle the races: a
  // concurrent first sign-in that already made this owner's blog (owner unique
  // index) is a no-op, and a handle taken by a different owner (handle unique
  // index) just retries with a fresh handle. Either way we end with exactly one.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const handle = await uniqueHandle(seed);
    const inserted = await db.transaction(async tx => {
      const rows = await tx.insert(blogs).values({ handle, name, ownerId: owner.id }).onConflictDoNothing().returning();
      if (rows[0]) await tx.insert(actionAudit).values({ actorUserId: owner.id, actorType: "human",
        actionName: "provision_file_workspace_v1", targetType: "workspace", targetId: rows[0].id });
      return rows;
    });
    if (inserted[0]) {
      await provisionNewWorkspaceDefaults(inserted[0].id, owner.id);
      break;
    }
    const settled = await getOwnedBlog(user.sub);
    if (settled) { await resumeWorkspaceProvisioning(owner.id); return settled; } // concurrent sign-in
    // otherwise the handle collided with a different owner; try another handle
  }

  const created = await getOwnedBlog(user.sub);
  if (!created) throw new Error("failed to provision a blog");
  return { ...created, username: created.username ?? username };
}

// ---------------------------------------------------------------------------
// Account deletion
//
// The primitives only. src/lib/account-deletion.ts owns the order they run in
// and is the only place that knows the whole sequence. Everything here takes a
// blogId rather than a handle on purpose: CLOSE stamps blogs.deleted_at first,
// and every handle-based read in this file resolves through getBlogCore, which
// filters deleted workspaces out and is React-cache()d. After CLOSE the handle
// no longer resolves, so a handle-taking purge helper would throw.
// ---------------------------------------------------------------------------

export { AccountLinkRequiredError } from "./account-link-required";

/** Thrown when a session belongs to an account that was deleted. */
export class AccountDeletedError extends Error {
  constructor() {
    super("This account was deleted");
    this.name = "AccountDeletedError";
  }
}

/** One-way. The tombstone recognises a returning identity without recording it. */
export function hashAccountSub(sub: string): string {
  return createHash("sha256").update(sub).digest("hex");
}

export type AccountTombstone = {
  subHash: string;
  userId: string | null;
  blogId: string | null;
  username: string | null;
  handle: string | null;
  completedAt: Date | null;
};

export async function findAccountTombstone(
  sub: string,
): Promise<AccountTombstone | null> {
  if (!db) return null;
  const rows = await db
    .select({
      subHash: deletedAccounts.subHash,
      userId: deletedAccounts.userId,
      blogId: deletedAccounts.blogId,
      username: deletedAccounts.username,
      handle: deletedAccounts.handle,
      completedAt: deletedAccounts.completedAt,
    })
    .from(deletedAccounts)
    .where(eq(deletedAccounts.subHash, hashAccountSub(sub)))
    .limit(1);
  return rows[0] ?? null;
}

/** Every tombstone whose purge never finished, for the operator recovery command. */
export async function listPendingAccountTombstones(): Promise<
  AccountTombstone[]
> {
  if (!db) return [];
  return db
    .select({
      subHash: deletedAccounts.subHash,
      userId: deletedAccounts.userId,
      blogId: deletedAccounts.blogId,
      username: deletedAccounts.username,
      handle: deletedAccounts.handle,
      completedAt: deletedAccounts.completedAt,
    })
    .from(deletedAccounts)
    .where(isNull(deletedAccounts.completedAt));
}

export async function completeAccountTombstone(subHash: string): Promise<void> {
  if (!db) return;
  await db
    .update(deletedAccounts)
    .set({ completedAt: new Date() })
    .where(eq(deletedAccounts.subHash, subHash));
}

/**
 * Lets an identity be used again. Only ever called when someone signs in
 * deliberately after deleting, and only once any owed purge has finished.
 */
export async function clearAccountTombstone(sub: string): Promise<void> {
  if (!db) return;
  await db
    .delete(deletedAccounts)
    .where(eq(deletedAccounts.subHash, hashAccountSub(sub)));
}

export type AccountDeletionSummary = {
  userId: string;
  sub: string;
  email: string | null;
  username: string | null;
  blogId: string;
  handle: string;
  workspaceName: string;
  documents: number;
  publishedDocuments: number;
  collaborators: number;
  apiTokens: number;
  hasCloudAiKey: boolean;
};

/**
 * What the person is about to lose, for the confirmation copy. Counts every
 * document including trashed ones, because Trash goes too.
 */
export async function getAccountDeletionSummary(
  sub: string,
): Promise<AccountDeletionSummary | null> {
  if (!db) return null;
  const owner = (
    await db
      .select({ id: users.id, email: users.email, username: users.username })
      .from(users)
      .where(eq(users.appleSub, sub))
      .limit(1)
  )[0];
  if (!owner) return null;
  const blog = (
    await db
      .select({ id: blogs.id, handle: blogs.handle, name: blogs.name })
      .from(blogs)
      .where(and(eq(blogs.ownerId, owner.id), isNull(blogs.deletedAt)))
      .limit(1)
  )[0];
  if (!blog) return null;

  const counted = await db
    .select({
      documents: sql<number>`count(*)::int`,
      published: sql<number>`count(*) filter (where ${posts.publishedAt} is not null)::int`,
    })
    .from(posts)
    .where(eq(posts.blogId, blog.id));
  // Collaborators are scoped, not owned: a workspace grant is scopeType
  // "workspace" with the blog id as scopeId. Revoked grants do not count.
  const shared = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(collaborators)
    .where(
      and(
        eq(collaborators.scopeType, "workspace"),
        eq(collaborators.scopeId, blog.id),
        isNull(collaborators.revokedAt),
      ),
    );
  const tokens = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, owner.id), isNull(apiTokens.revokedAt)));
  const aiKey = await db
    .select({ id: workspaceAiConfigs.blogId })
    .from(workspaceAiConfigs)
    .where(eq(workspaceAiConfigs.blogId, blog.id))
    .limit(1);

  return {
    userId: owner.id,
    sub,
    email: owner.email,
    username: owner.username,
    blogId: blog.id,
    handle: blog.handle,
    workspaceName: blog.name,
    documents: counted[0]?.documents ?? 0,
    publishedDocuments: counted[0]?.published ?? 0,
    collaborators: shared[0]?.n ?? 0,
    apiTokens: tokens[0]?.n ?? 0,
    hasCloudAiKey: Boolean(aiKey[0]),
  };
}

/**
 * Every blob URL reachable from a row in this workspace. Collected BEFORE any
 * row is deleted, because the rows carry the only addresses these files have.
 */
export async function listWorkspaceAssetUrls(
  blogId: string,
): Promise<string[]> {
  if (!db) return [];
  const rows = await db.select().from(posts).where(eq(posts.blogId, blogId));
  const urls = new Set<string>();
  for (const row of rows) {
    for (const ref of listItemAssetReferences(row as never)) {
      if (ref.url) urls.add(ref.url);
      // The pre-capture original, when a bookmark rehosted what it grabbed.
      if (ref.originalUrl) urls.add(ref.originalUrl);
    }
  }
  return [...urls];
}

/**
 * Documents and their dependents. emptyTrash widened from the trashed rows to
 * all of them. item_comments, document_capability_links and document_responses
 * cascade off posts and need no statement here.
 */
export async function purgeWorkspaceContent(blogId: string): Promise<number> {
  if (!db) throw new Error("purgeWorkspaceContent requires DATABASE_URL");
  const ids = (
    await db
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.blogId, blogId))
  ).map((row) => row.id);
  // Collab rows first: collab_state holds a post foreign key, so a document
  // that ever joined an epoch cannot be deleted while its state row lives.
  await deleteCollabDataForPostIds(ids);
  await db.delete(posts).where(eq(posts.blogId, blogId));
  await db.delete(folders).where(eq(folders.blogId, blogId));
  await db.delete(idempotencyKeys).where(eq(idempotencyKeys.blogId, blogId));
  return ids.length;
}

/** The workspace row. Cascades workspace_ai_config and document_templates. */
export async function deleteWorkspaceRow(blogId: string): Promise<void> {
  if (!db) throw new Error("deleteWorkspaceRow requires DATABASE_URL");
  await db.delete(blogs).where(eq(blogs.id, blogId));
}

/**
 * The user-level rows that block DELETE FROM users, in the order each unblocks
 * the next, followed by the identity residue that has no foreign key at all and
 * so would otherwise be left behind by any cascade-shaped design.
 */
export async function purgeUserIdentityRows(
  userId: string,
  sub: string,
  email: string | null,
): Promise<void> {
  if (!db) throw new Error("purgeUserIdentityRows requires DATABASE_URL");
  await db.delete(apiTokens).where(eq(apiTokens.userId, userId));
  await db.delete(appHealthReports).where(eq(appHealthReports.userId, userId));
  await db.delete(deviceLinks).where(eq(deviceLinks.approvedByUserId, userId));
  await db
    .delete(collaborators)
    .where(
      or(
        eq(collaborators.userId, userId),
        eq(collaborators.invitedById, userId),
      ),
    );
  // No foreign key reaches these, so nothing above removed them.
  if (email) {
    await db
      .delete(verificationTokens)
      .where(eq(verificationTokens.identifier, email));
    // Invitations addressed TO this person by other people, in their workspaces.
    await db
      .delete(collaborators)
      .where(sql`lower(${collaborators.invitedEmail}) = lower(${email})`);
  }
  // Poll votes cast on OTHER people's documents. Both key shapes exist in the
  // wild: the responder key is written as `user:${userId ?? sub}`.
  await db
    .delete(documentResponses)
    .where(
      inArray(documentResponses.responderKey, [
        `user:${userId}`,
        `user:${sub}`,
      ]),
    );
}

/**
 * Severs the identity on the audit history without destroying it. Chunked
 * because every save writes an audit row, so an active account can hold six
 * figures of them and one statement would risk the function budget.
 *
 * Never a DELETE. These rows are the accountability record for every mutation,
 * including ones made by AI and by external agents.
 */
export async function anonymizeAuditActor(
  userId: string,
  batchSize = 5000,
): Promise<number> {
  if (!db) throw new Error("anonymizeAuditActor requires DATABASE_URL");
  let total = 0;
  for (let pass = 0; pass < 1000; pass += 1) {
    const batch = await db
      .select({ id: actionAudit.id })
      .from(actionAudit)
      .where(eq(actionAudit.actorUserId, userId))
      .limit(batchSize);
    if (batch.length === 0) break;
    await db
      .update(actionAudit)
      .set({ actorUserId: null })
      .where(
        inArray(
          actionAudit.id,
          batch.map((row) => row.id),
        ),
      );
    total += batch.length;
  }
  return total;
}

/** The users row. Last, once every reference above is gone. */
export async function deleteUserRow(userId: string): Promise<void> {
  if (!db) throw new Error("deleteUserRow requires DATABASE_URL");
  await db.delete(users).where(eq(users.id, userId));
}

// ---------------------------------------------------------------------------
// Content reports
// ---------------------------------------------------------------------------

const REPORT_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A reader reporting a published page. Filed without an account, which is the
 * point: public pages are readable by anyone, so anyone must be able to say
 * something should not be there. Review is a human reading the open rows.
 */
export async function fileContentReport(input: {
  path: string;
  postId?: string;
  reason: string;
  reporterEmail?: string;
}): Promise<{ id: string } | null> {
  if (!db) return null;
  // The post reference is best effort: a wrong or stale id must not turn a
  // report into an error, so it is only kept when it names a real post.
  let postId: string | null = null;
  if (input.postId && REPORT_UUID_RE.test(input.postId)) {
    const exists = await db
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.id, input.postId))
      .limit(1);
    if (exists[0]) postId = exists[0].id;
  }
  const inserted = await db
    .insert(contentReports)
    .values({
      path: input.path.slice(0, 512),
      postId,
      reason: input.reason.slice(0, 2000),
      reporterEmail: input.reporterEmail?.slice(0, 320) ?? null,
    })
    .returning({ id: contentReports.id });
  const row = inserted[0];
  if (!row) return null;
  await recordAction({
    actorUserId: null,
    actorType: "human",
    actionName: "report_content",
    targetType: "item",
    targetId: postId,
    inputSummary: input.path,
  });
  return { id: row.id };
}

/** Private history: only call after resolving current item edit access. */
export async function listAgentChanges(postId: string, before?: { createdAt: Date; id: string }) {
  if (!db) throw new Error("Agent history requires a database");
  return db.select({ ...getTableColumns(agentChanges),
    reverted: sql<boolean>`EXISTS (SELECT 1 FROM agent_changes reverted WHERE reverted.reverts_id = ${agentChanges.id})`,
  }).from(agentChanges).where(and(eq(agentChanges.postId, postId),
    before ? sql`(${agentChanges.createdAt}, ${agentChanges.id}) < (${before.createdAt}, ${before.id}::uuid)` : undefined))
    .orderBy(desc(agentChanges.createdAt), desc(agentChanges.id)).limit(50);
}

export async function getAgentChange(postId: string, changeId: string) {
  if (!db) throw new Error("Agent history requires a database");
  const [change] = await db.select().from(agentChanges).where(and(
    eq(agentChanges.postId, postId), eq(agentChanges.id, changeId))).limit(1);
  const [revert] = await db.select({ id: agentChanges.id }).from(agentChanges)
    .where(and(eq(agentChanges.postId, postId), eq(agentChanges.revertsId, changeId))).limit(1);
  return change ? { ...change, reverted: Boolean(revert) } : null;
}

// ---------------------------------------------------------------------------
// GitHub: one installation per workspace

export type GithubInstallationRecord = {
  id: string;
  blogId: string;
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
  connectedByLogin: string | null;
  backupRepository: string | null;
  backupBranch: string | null;
  backupSchedule: "off" | "hourly" | "daily" | "weekly";
  backupLastRunAt: Date | null;
  backupLastStatus: string | null;
  backupLastDetail: string | null;
  backupLastCommit: string | null;
  updatedAt: Date;
};

function githubInstallationRecord(row: typeof githubInstallations.$inferSelect): GithubInstallationRecord {
  return {
    id: row.id,
    blogId: row.blogId,
    installationId: row.installationId,
    accountLogin: row.accountLogin,
    accountType: row.accountType === "Organization" ? "Organization" : "User",
    repositorySelection: row.repositorySelection === "all" ? "all" : "selected",
    connectedByLogin: row.connectedByLogin,
    backupRepository: row.backupRepository,
    backupBranch: row.backupBranch,
    backupSchedule: (["hourly", "daily", "weekly"] as const).find((value) => value === row.backupSchedule) ?? "off",
    backupLastRunAt: row.backupLastRunAt,
    backupLastStatus: row.backupLastStatus,
    backupLastDetail: row.backupLastDetail,
    backupLastCommit: row.backupLastCommit,
    updatedAt: row.updatedAt,
  };
}

export async function getGithubInstallation(blogId: string): Promise<GithubInstallationRecord | null> {
  if (!db) return null;
  const rows = await db.select().from(githubInstallations).where(eq(githubInstallations.blogId, blogId)).limit(1);
  return rows[0] ? githubInstallationRecord(rows[0]) : null;
}

/**
 * Remembers the installation the owner just completed. A workspace has one;
 * connecting again replaces it, and a replaced installation drops its backup
 * target because the repository may no longer be reachable.
 */
export async function saveGithubInstallation(input: {
  blogId: string;
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
  connectedByLogin: string | null;
  actor: { userId: string | null; actorType: AuditActorType };
}): Promise<GithubInstallationRecord> {
  if (!db) throw new Error("saveGithubInstallation requires DATABASE_URL");
  const existing = await getGithubInstallation(input.blogId);
  const sameInstallation = existing?.installationId === input.installationId;
  const values = {
    installationId: input.installationId,
    accountLogin: input.accountLogin,
    accountType: input.accountType,
    repositorySelection: input.repositorySelection,
    connectedByLogin: input.connectedByLogin,
    connectedByUserId: input.actor.userId,
    updatedAt: new Date(),
    ...(sameInstallation ? {} : { backupRepository: null, backupBranch: null, backupSchedule: "off", backupLastStatus: null, backupLastDetail: null, backupLastCommit: null }),
  };
  const [row] = await db
    .insert(githubInstallations)
    .values({ blogId: input.blogId, ...values })
    .onConflictDoUpdate({ target: githubInstallations.blogId, set: values })
    .returning();
  await recordAction({
    actorUserId: input.actor.userId,
    actorType: input.actor.actorType,
    actionName: "github.connect_installation",
    targetType: "workspace",
    targetId: input.blogId,
    inputSummary: `${input.accountLogin} (${input.repositorySelection} repositories)`,
    outputSummary: sameInstallation ? "refreshed" : existing ? "replaced" : "connected",
  });
  return githubInstallationRecord(row);
}

/** Where and how often the backup runs. Off when no repository is chosen. */
export async function setGithubBackupSettings(input: {
  blogId: string;
  repository: string | null;
  branch: string | null;
  schedule: GithubInstallationRecord["backupSchedule"];
  actor: { userId: string | null; actorType: AuditActorType };
}): Promise<GithubInstallationRecord | null> {
  if (!db) throw new Error("setGithubBackupSettings requires DATABASE_URL");
  const [row] = await db
    .update(githubInstallations)
    .set({ backupRepository: input.repository, backupBranch: input.branch, backupSchedule: input.repository ? input.schedule : "off", updatedAt: new Date() })
    .where(eq(githubInstallations.blogId, input.blogId))
    .returning();
  if (!row) return null;
  await recordAction({ actorUserId: input.actor.userId, actorType: input.actor.actorType, actionName: "github.set_backup", targetType: "workspace", targetId: input.blogId, inputSummary: input.repository ? `${input.repository}@${input.branch ?? "default"} ${input.schedule}` : "off" });
  return githubInstallationRecord(row);
}

/**
 * Claims a scheduled run atomically: the stamp moves only if the row is
 * still due, so two heartbeats in the same moment yield one run.
 */
export async function claimGithubBackupRun(blogId: string, now: Date, intervalMs: number): Promise<boolean> {
  if (!db) throw new Error("claimGithubBackupRun requires DATABASE_URL");
  const rows = await db
    .update(githubInstallations)
    .set({ backupLastRunAt: now })
    .where(
      and(
        eq(githubInstallations.blogId, blogId),
        sql`${githubInstallations.backupRepository} is not null`,
        sql`${githubInstallations.backupSchedule} <> 'off'`,
        sql`(${githubInstallations.backupLastRunAt} is null or ${githubInstallations.backupLastRunAt} <= ${new Date(now.getTime() - intervalMs)})`,
      ),
    )
    .returning({ id: githubInstallations.id });
  return rows.length > 0;
}

/** How a run went, on the row and in the audit log. */
export async function recordGithubBackupRun(input: {
  blogId: string;
  status: "ok" | "unchanged" | "failed";
  detail: string | null;
  commit: string | null;
  at: Date;
  actor: { userId: string | null; actorType: AuditActorType };
  repository: string | null;
}): Promise<void> {
  if (!db) throw new Error("recordGithubBackupRun requires DATABASE_URL");
  await db
    .update(githubInstallations)
    .set({ backupLastRunAt: input.at, backupLastStatus: input.status, backupLastDetail: input.detail?.slice(0, 500) ?? null, ...(input.commit ? { backupLastCommit: input.commit } : {}), updatedAt: input.at })
    .where(eq(githubInstallations.blogId, input.blogId));
  await recordAction({ actorUserId: input.actor.userId, actorType: input.actor.actorType, actionName: "github.run_backup", targetType: "workspace", targetId: input.blogId, inputSummary: input.repository ?? undefined, outputSummary: `${input.status}${input.detail ? `: ${input.detail}` : ""}` });
}

/** Forgets the connection. The installation stays on GitHub until removed there. */
export async function forgetGithubInstallation(blogId: string, actor: { userId: string | null; actorType: AuditActorType }): Promise<boolean> {
  if (!db) throw new Error("forgetGithubInstallation requires DATABASE_URL");
  const deleted = await db.delete(githubInstallations).where(eq(githubInstallations.blogId, blogId)).returning({ accountLogin: githubInstallations.accountLogin });
  if (deleted.length === 0) return false;
  await recordAction({ actorUserId: actor.userId, actorType: actor.actorType, actionName: "github.disconnect_installation", targetType: "workspace", targetId: blogId, inputSummary: deleted[0].accountLogin });
  return true;
}

// ---------------------------------------------------------------------------
// Notification channels: where a workspace speaks

export type NotificationChannelRecord = {
  id: string;
  blogId: string;
  kind: "apprise" | "webhook";
  url: string;
  label: string;
  enabled: boolean;
  events: string[];
  lastUsedAt: Date | null;
  lastStatus: string | null;
  lastDetail: string | null;
  createdAt: Date;
};

function notificationChannelRecord(row: typeof notificationChannels.$inferSelect): NotificationChannelRecord {
  return {
    id: row.id,
    blogId: row.blogId,
    kind: row.kind === "webhook" ? "webhook" : "apprise",
    url: row.url,
    label: row.label,
    enabled: row.enabled,
    events: Array.isArray(row.events) ? row.events.filter((value): value is string => typeof value === "string") : [],
    lastUsedAt: row.lastUsedAt,
    lastStatus: row.lastStatus,
    lastDetail: row.lastDetail,
    createdAt: row.createdAt,
  };
}

export async function listNotificationChannels(blogId: string): Promise<NotificationChannelRecord[]> {
  if (!db) return [];
  const rows = await db.select().from(notificationChannels).where(eq(notificationChannels.blogId, blogId)).orderBy(notificationChannels.createdAt);
  return rows.map(notificationChannelRecord);
}

const MAX_NOTIFICATION_CHANNELS = 20;

export async function addNotificationChannel(input: {
  blogId: string;
  kind: "apprise" | "webhook";
  url: string;
  label: string;
  events?: string[];
  actor: { userId: string | null; actorType: AuditActorType };
}): Promise<NotificationChannelRecord> {
  if (!db) throw new Error("addNotificationChannel requires DATABASE_URL");
  const existing = await listNotificationChannels(input.blogId);
  if (existing.length >= MAX_NOTIFICATION_CHANNELS) throw new Error(`A workspace can have ${MAX_NOTIFICATION_CHANNELS} notification channels`);
  if (existing.some((channel) => channel.url === input.url)) throw new Error("That channel is already here");
  const [row] = await db
    .insert(notificationChannels)
    .values({ blogId: input.blogId, kind: input.kind, url: input.url, label: input.label.slice(0, 120), events: input.events ?? [] })
    .returning();
  await recordAction({ actorUserId: input.actor.userId, actorType: input.actor.actorType, actionName: "notifications.add_channel", targetType: "workspace", targetId: input.blogId, inputSummary: input.label.slice(0, 120) });
  return notificationChannelRecord(row);
}

export async function updateNotificationChannel(input: {
  blogId: string;
  channelId: string;
  enabled?: boolean;
  events?: string[];
  actor: { userId: string | null; actorType: AuditActorType };
}): Promise<NotificationChannelRecord | null> {
  if (!db) throw new Error("updateNotificationChannel requires DATABASE_URL");
  const [row] = await db
    .update(notificationChannels)
    .set({ ...(input.enabled === undefined ? {} : { enabled: input.enabled }), ...(input.events === undefined ? {} : { events: input.events }) })
    .where(and(eq(notificationChannels.blogId, input.blogId), eq(notificationChannels.id, input.channelId)))
    .returning();
  if (!row) return null;
  await recordAction({ actorUserId: input.actor.userId, actorType: input.actor.actorType, actionName: "notifications.update_channel", targetType: "workspace", targetId: input.blogId, inputSummary: `${row.label}: ${input.enabled === undefined ? "" : input.enabled ? "on" : "off"} ${input.events ? input.events.join(",") || "all" : ""}`.trim() });
  return notificationChannelRecord(row);
}

export async function removeNotificationChannel(input: { blogId: string; channelId: string; actor: { userId: string | null; actorType: AuditActorType } }): Promise<boolean> {
  if (!db) throw new Error("removeNotificationChannel requires DATABASE_URL");
  const deleted = await db
    .delete(notificationChannels)
    .where(and(eq(notificationChannels.blogId, input.blogId), eq(notificationChannels.id, input.channelId)))
    .returning({ label: notificationChannels.label });
  if (deleted.length === 0) return false;
  await recordAction({ actorUserId: input.actor.userId, actorType: input.actor.actorType, actionName: "notifications.remove_channel", targetType: "workspace", targetId: input.blogId, inputSummary: deleted[0].label });
  return true;
}

/** How the last delivery went; the row's own note, not an audit event. */
export async function recordNotificationDelivery(channelId: string, status: "ok" | "failed", detail: string | null, at = new Date()): Promise<void> {
  if (!db) return;
  await db.update(notificationChannels).set({ lastUsedAt: at, lastStatus: status, lastDetail: detail?.slice(0, 300) ?? null }).where(eq(notificationChannels.id, channelId));
}

/** The session subject of a workspace's owner, for surfaces that act on the owner's behalf. */
export async function getBlogOwnerSub(handle: string): Promise<string | null> {
  if (!db) return null;
  const rows = await db
    .select({ sub: users.appleSub })
    .from(blogs)
    .innerJoin(users, eq(users.id, blogs.ownerId))
    .where(and(eq(blogs.handle, handle), isNull(blogs.deletedAt)))
    .limit(1);
  return rows[0]?.sub ?? null;
}

// ---------------------------------------------------------------------------
// Reading: what one person has seen, hidden, and asked for more or less of

export type ReadingPreferenceKind = "topic_more" | "topic_less" | "source_less" | "source_hidden" | "article_hidden";
export type ReadingPreferenceRecord = { id: string; kind: ReadingPreferenceKind; target: string; label: string; createdAt: Date };

const PREFERENCE_KINDS: ReadingPreferenceKind[] = ["topic_more", "topic_less", "source_less", "source_hidden", "article_hidden"];
const MAX_PREFERENCES = 60;

export async function listReadingPreferences(userId: string, blogId: string): Promise<ReadingPreferenceRecord[]> {
  if (!db) return [];
  const rows = await db.select().from(readingPreferences).where(and(eq(readingPreferences.userId, userId), eq(readingPreferences.blogId, blogId))).orderBy(readingPreferences.createdAt);
  return rows.map((row) => ({ id: row.id, kind: (PREFERENCE_KINDS.find((kind) => kind === row.kind) ?? "topic_less") as ReadingPreferenceKind, target: row.target, label: row.label, createdAt: row.createdAt }));
}

/** One explicit rule. Adding the same rule twice is one rule; a "more" and a "less" on the same topic replace each other. */
export async function setReadingPreference(input: { userId: string; blogId: string; kind: ReadingPreferenceKind; target: string; label: string; actor: { actorType: AuditActorType } }): Promise<ReadingPreferenceRecord> {
  if (!db) throw new Error("setReadingPreference requires DATABASE_URL");
  const existing = await listReadingPreferences(input.userId, input.blogId);
  if (existing.length >= MAX_PREFERENCES && !existing.some((rule) => rule.kind === input.kind && rule.target === input.target)) throw new Error(`Reading preferences are capped at ${MAX_PREFERENCES}`);
  if (input.target.length > 300) throw new Error("That target is too long");
  const opposite = input.kind === "topic_more" ? "topic_less" : input.kind === "topic_less" ? "topic_more" : null;
  if (opposite) await db.delete(readingPreferences).where(and(eq(readingPreferences.userId, input.userId), eq(readingPreferences.blogId, input.blogId), eq(readingPreferences.kind, opposite), eq(readingPreferences.target, input.target)));
  const [row] = await db
    .insert(readingPreferences)
    .values({ userId: input.userId, blogId: input.blogId, kind: input.kind, target: input.target, label: input.label.slice(0, 120) })
    .onConflictDoUpdate({ target: [readingPreferences.userId, readingPreferences.blogId, readingPreferences.kind, readingPreferences.target], set: { label: input.label.slice(0, 120) } })
    .returning();
  await recordAction({ actorUserId: input.userId, actorType: input.actor.actorType, actionName: "reading.set_preference", targetType: "workspace", targetId: input.blogId, inputSummary: `${input.kind} ${input.label}`.slice(0, 200) });
  return { id: row.id, kind: input.kind, target: row.target, label: row.label, createdAt: row.createdAt };
}

export async function removeReadingPreference(input: { userId: string; blogId: string; id: string; actor: { actorType: AuditActorType } }): Promise<boolean> {
  if (!db) throw new Error("removeReadingPreference requires DATABASE_URL");
  const deleted = await db.delete(readingPreferences).where(and(eq(readingPreferences.userId, input.userId), eq(readingPreferences.blogId, input.blogId), eq(readingPreferences.id, input.id))).returning({ label: readingPreferences.label, kind: readingPreferences.kind });
  if (deleted.length === 0) return false;
  await recordAction({ actorUserId: input.userId, actorType: input.actor.actorType, actionName: "reading.remove_preference", targetType: "workspace", targetId: input.blogId, inputSummary: `${deleted[0].kind} ${deleted[0].label}`.slice(0, 200) });
  return true;
}

/** Every rule and every hidden Summary, gone. The ranking falls back to freshness and grouping. */
export async function clearReadingPreferences(input: { userId: string; blogId: string; actor: { actorType: AuditActorType } }): Promise<{ rules: number; hidden: number }> {
  if (!db) throw new Error("clearReadingPreferences requires DATABASE_URL");
  const rules = await db.delete(readingPreferences).where(and(eq(readingPreferences.userId, input.userId), eq(readingPreferences.blogId, input.blogId))).returning({ id: readingPreferences.id });
  const hidden = await db
    .update(readingSummaryState)
    .set({ hiddenAt: null, updatedAt: new Date() })
    .where(and(eq(readingSummaryState.userId, input.userId), sql`${readingSummaryState.hiddenAt} is not null`, sql`${readingSummaryState.summaryId} in (select id from reading_summaries where blog_id = ${input.blogId})`))
    .returning({ id: readingSummaryState.summaryId });
  await recordAction({ actorUserId: input.userId, actorType: input.actor.actorType, actionName: "reading.clear_preferences", targetType: "workspace", targetId: input.blogId, outputSummary: `${rules.length} rules, ${hidden.length} hidden` });
  return { rules: rules.length, hidden: hidden.length };
}

/** Hide or unhide one Summary for this person. Articles are untouched. */
/** Only a Summary of this workspace can carry this person's state. */
async function summaryBelongs(blogId: string, summaryId: string): Promise<boolean> {
  if (!db || !/^[0-9a-f-]{36}$/i.test(summaryId)) return false;
  const rows = await db.select({ id: readingSummaries.id }).from(readingSummaries).where(and(eq(readingSummaries.id, summaryId), eq(readingSummaries.blogId, blogId))).limit(1);
  return rows.length > 0;
}

export async function setSummaryHidden(input: { userId: string; blogId: string; summaryId: string; hidden: boolean; actor: { actorType: AuditActorType } }): Promise<void> {
  if (!db) throw new Error("setSummaryHidden requires DATABASE_URL");
  if (!(await summaryBelongs(input.blogId, input.summaryId))) throw new Error("No such Summary in this workspace");
  const now = new Date();
  await db
    .insert(readingSummaryState)
    .values({ userId: input.userId, summaryId: input.summaryId, hiddenAt: input.hidden ? now : null, updatedAt: now })
    .onConflictDoUpdate({ target: [readingSummaryState.userId, readingSummaryState.summaryId], set: { hiddenAt: input.hidden ? now : null, updatedAt: now } });
  await recordAction({ actorUserId: input.userId, actorType: input.actor.actorType, actionName: input.hidden ? "reading.hide_summary" : "reading.unhide_summary", targetType: "workspace", targetId: input.blogId, inputSummary: input.summaryId });
}

/**
 * The person saw these Summaries at these coverage revisions. Monotonic: a
 * late acknowledgment never lowers a watermark, and nothing here is an
 * audit event; it is the same kind of row as read state.
 */
export async function markSummariesSeen(input: { userId: string; blogId: string; seen: Array<{ summaryId: string; revision: number }> }): Promise<number> {
  if (!db) throw new Error("markSummariesSeen requires DATABASE_URL");
  const now = new Date();
  const wanted = input.seen.slice(0, 100).filter((entry) => /^[0-9a-f-]{36}$/i.test(entry.summaryId));
  if (wanted.length === 0) return 0;
  const owned = new Set(
    (await db.select({ id: readingSummaries.id }).from(readingSummaries).where(and(eq(readingSummaries.blogId, input.blogId), inArray(readingSummaries.id, wanted.map((entry) => entry.summaryId))))).map((row) => row.id),
  );
  let count = 0;
  for (const entry of wanted) {
    if (!owned.has(entry.summaryId) || !Number.isInteger(entry.revision) || entry.revision <= 0) continue;
    await db
      .insert(readingSummaryState)
      .values({ userId: input.userId, summaryId: entry.summaryId, seenRevision: entry.revision, updatedAt: now })
      .onConflictDoUpdate({ target: [readingSummaryState.userId, readingSummaryState.summaryId], set: { seenRevision: sql`greatest(${readingSummaryState.seenRevision}, ${entry.revision})`, updatedAt: now } });
    count += 1;
  }
  return count;
}

export async function listSummaryState(userId: string, summaryIds: string[]): Promise<Map<string, { seenRevision: number; hidden: boolean }>> {
  if (!db || summaryIds.length === 0) return new Map();
  const rows = await db.select().from(readingSummaryState).where(and(eq(readingSummaryState.userId, userId), inArray(readingSummaryState.summaryId, summaryIds)));
  return new Map(rows.map((row) => [row.summaryId, { seenRevision: row.seenRevision, hidden: row.hiddenAt !== null }]));
}

export async function countHiddenSummaries(userId: string, blogId: string): Promise<number> {
  if (!db) return 0;
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(readingSummaryState)
    .where(and(eq(readingSummaryState.userId, userId), sql`${readingSummaryState.hiddenAt} is not null`, sql`${readingSummaryState.summaryId} in (select id from reading_summaries where blog_id = ${blogId} and retired_into is null)`));
  return rows[0]?.count ?? 0;
}

/** Bounded personal activity projection. Reading opens and autosaves never
 * change its order. Access is resolved again for every page, including cursors. */
export async function listWorkspaceTimeline(input: {
  handle: string;
  user: AccessUser | null;
  filter?: TimelineFilter;
  cursor?: string | null;
  limit?: number;
}): Promise<TimelinePage> {
  if (!db) throw new Error(NO_DATABASE);
  const filter = input.filter ?? "all";
  let snapshot = new Date().toISOString();
  let before: { at: string; id: string } | null = null;
  if (input.cursor) {
    try {
      if (input.cursor.length > 2048) throw new Error();
      const value = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"));
      if (value.handle !== input.handle || value.filter !== filter ||
          typeof value.snapshot !== "string" || !Number.isFinite(Date.parse(value.snapshot)) ||
          typeof value.at !== "string" || !Number.isFinite(Date.parse(value.at)) ||
          typeof value.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)) throw new Error();
      snapshot = new Date(value.snapshot).toISOString();
      before = { at: new Date(value.at).toISOString(), id: value.id };
    } catch { throw new Error("Invalid timeline cursor"); }
  }
  const [blogId, accessible] = await Promise.all([
    blogIdFor(input.handle), accessibleFolderIdsForUser(input.handle, input.user),
  ]);
  if (accessible !== "all" && accessible.size === 0) return { entries: [], nextCursor: null, snapshot };
  const limit = Number.isFinite(input.limit) ? Math.max(1, Math.min(100, Math.trunc(input.limit!))) : 40;
  const savedAt = sql<Date | null>`(select max(${retentionHolds.createdAt}) from ${retentionHolds}
    where ${retentionHolds.postId} = ${posts.id} and ${retentionHolds.reason} in ('keep', 'manual_save')
    and ${retentionHolds.releasedAt} is null)`;
  const eventAt = sql<Date>`date_trunc('milliseconds', case when ${posts.origin} = 'feed' then ${savedAt}
    when ${posts.type} <> 'bookmark' and ${posts.status} = 'published' then coalesce(${posts.publishedAt}, ${posts.createdAt})
    else ${posts.createdAt} end)`;
  const rows = await db.select({
    id: posts.id, folderId: posts.folderId, title: posts.title, slug: posts.slug,
    type: posts.type, status: posts.status, visibility: posts.visibility,
    templateId: posts.templateId, templateVersion: posts.templateVersion,
    excerpt: sql<string>`left(coalesce(nullif(${posts.excerpt}, ''), ${posts.body}), 500)`,
    cover: posts.cover, origin: posts.origin, createdAt: posts.createdAt,
    updatedAt: posts.updatedAt, at: eventAt.mapWith(posts.createdAt),
  }).from(posts).innerJoin(folders, eq(folders.id, posts.folderId)).where(and(
    eq(posts.blogId, blogId), isNull(posts.deletedAt), isNull(folders.deletedAt),
    accessible === "all" ? undefined : inArray(posts.folderId, [...accessible]),
    or(eq(posts.origin, "manual"), and(eq(posts.type, "bookmark"), sql`${savedAt} is not null`)),
    filter === "saved" ? eq(posts.type, "bookmark") : filter === "writing" ? ne(posts.type, "bookmark") : undefined,
    sql`${eventAt} <= ${snapshot}::timestamp`,
    before ? sql`(${eventAt}, ${posts.id}) < (${before.at}::timestamp, ${before.id}::uuid)` : undefined,
  )).orderBy(desc(eventAt), desc(posts.id)).limit(limit + 1);
  const visible = rows.slice(0, limit);
  const entries: TimelinePage["entries"] = visible.map((row) => ({
    id: row.id,
    at: new Date(row.at).toISOString(),
    kind: row.type === "bookmark" ? "saved" : row.status === "published" ? "published" : "created",
    post: {
      id: row.id, blogId, folderId: row.folderId ?? undefined, title: row.title,
      slug: row.slug, type: row.type, status: row.status, visibility: row.visibility,
      template: { id: row.templateId, version: row.templateVersion },
      excerpt: row.excerpt, cover: row.cover ?? undefined,
      origin: row.origin === "feed" ? "feed" : "manual",
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    },
  }));
  const last = entries.at(-1);
  return { entries, snapshot, nextCursor: rows.length > limit && last
    ? Buffer.from(JSON.stringify({ handle: input.handle, filter, snapshot, at: last.at, id: last.id })).toString("base64url") : null };
}

/** Indexed lookup of an image upload's atomically committed item, never a body scan. */
export async function getVisualUploadItemId(handle: string, uploadKey: string): Promise<string | null> {
  if (!db) throw new Error(NO_DATABASE);
  const rows = await db.select({ id: idempotencyKeys.resultId, kind: idempotencyKeys.resultKind })
    .from(idempotencyKeys).innerJoin(blogs, eq(idempotencyKeys.blogId, blogs.id))
    .where(and(eq(blogs.handle, handle), isNull(blogs.deletedAt), eq(idempotencyKeys.key, `visual:${uploadKey}`))).limit(1);
  return rows[0]?.kind === "post" ? rows[0].id : null;
}


/** Caller must authorize workspace administration before reading this inventory.
 * Manifest is supplied deliberately: vault discovery can repair files and is not read-only.
 * One SQL statement captures source revisions, comments and grants together.
 * Any active folder grant in the workspace blocks every item conservatively,
 * including pending email invitations and grants inherited through ancestors.
 */
export async function readLegacyWorkspaceInventory(input: {
  workspaceId: string;
  vault: readonly import("./vault/legacy-inventory").VaultInventoryRow[];
  manifestProblems?: readonly { relativePath: string; reason: string }[];
}) {
  if (!db) throw new Error(NO_DATABASE);
  const { inventoryLegacyWorkspace, legacyInventoryDigest } = await import("./vault/legacy-inventory");
  const rows = await db.select({
    id: posts.id, revision: posts.revision, document: posts.document,
    folderId: posts.folderId, slug: posts.slug, slugHistory: posts.slugHistory,
    visibility: posts.visibility, deletedAt: posts.deletedAt,
    // Explicit outer qualification is required: Drizzle strips selected-column
    // qualifiers, which would otherwise bind id to the inner comment/grant row.
    comments: sql<number>`(select count(*)::int from item_comments c where c.post_id = "posts"."id")`,
    grants: sql<number>`(select count(*)::int from collaborators c where c.revoked_at is null and
      ((c.scope_type = 'workspace' and c.scope_id = "posts"."blog_id") or
       (c.scope_type = 'folder' and c.scope_id in (select f.id from folders f where f.blog_id = "posts"."blog_id")) or
       (c.scope_type = 'item' and c.scope_id = "posts"."id")))`,
  }).from(posts).where(eq(posts.blogId, input.workspaceId)).limit(5001);
  if (rows.length > 5000) throw new Error("Reconciliation inventory exceeds 5000 items; use a bounded workspace export");
  return inventoryLegacyWorkspace({ ...input, legacy: rows.map((row) => ({
    id: row.id, revision: row.revision, contentDigest: legacyInventoryDigest(row.document),
    folderId: row.folderId, slug: row.slug, slugHistory: row.slugHistory ?? [],
    visibility: row.visibility, deleted: row.deletedAt !== null,
    comments: Number(row.comments), grants: Number(row.grants),
    // Referenced assets are not fetched by a read-only database inventory.
    assets: (row.document.content.assets ?? []).map((asset) => ({ id: asset.id, available: null })),
  })) });
}
export { inventoryLegacyWorkspace, legacyInventoryDigest } from "./vault/legacy-inventory";

export { DecisionSupersessionError, readVaultDecisionHistory } from "./vault/server-store";

export function supersedeVaultDecision(input: Omit<Parameters<typeof mutateDirectoryDocument>[0], "audit" | "mutation" | "onReceipt"> & {
  decisionReplacement: NonNullable<Parameters<typeof mutateDirectoryDocument>[0]["decisionReplacement"]>;
  actorUserId: string; actorType: "human" | "external_agent" | "ai";
}) {
  if (!db) throw new Error(NO_DATABASE);
  return mutateDirectoryDocument({ ...input, mutation: {}, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

export function keepVaultFeedTextpack(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; operationId: string; expectedRevision: string;
  feedKeep: NonNullable<Parameters<typeof mutateDirectoryDocument>[0]["feedKeep"]>;
  actorUserId: string; actorType: "human" | "external_agent";
  beforeCommit: () => Promise<void>; signal?: AbortSignal;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return mutateDirectoryDocument({ ...input, mutation: {}, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

export function adoptVaultBoardStatus(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; operationId: string; expectedRevision: string;
  boardAdoption: NonNullable<Parameters<typeof mutateDirectoryDocument>[0]["boardAdoption"]>;
  actorUserId: string; actorType: "human" | "external_agent";
  beforeCommit: (relativePath: string) => Promise<void>; signal?: AbortSignal;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return mutateDirectoryDocument({ ...input, mutation: {}, audit: { actorUserId: input.actorUserId, actorType: input.actorType },
    ...folderMoveCoordinator(input.root) });
}

export function mutateVaultDocument(input: Omit<VaultLocation, "onReceipt"> & {
  itemId: string; operationId: string; expectedRevision: string;
  mutation: import("./collab/document").DocumentMutation;
  markdown?: string;
  undoActivityId?: string;
  sharedMemoryProjectId?: string;
  decisionCorrection?: true;
  attachment?: import("./vault/asset-command").VaultAssetAttachment;
  detachAssetId?: string;
  presentation?: { definition?: unknown; authoringSource?: unknown; source?: { itemId: string; revision: string; templateId: string; templateVersion?: number } };
  beforeTemplateRead?: (itemId: string, relativePath: string) => Promise<void>;
  actorUserId: string; actorType: "human" | "external_agent" | "ai";
  beforeCommit?: (relativePath: string) => Promise<void>;
  signal?: AbortSignal;
}) {
  if (!db) throw new Error(NO_DATABASE);
  return mutateDirectoryDocument({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root), activityActor: vaultActivityActor(input.actorUserId, input.actorType) });
}

export function advanceVaultPassage(input: Omit<Parameters<typeof advanceDirectoryPassage>[0], "onReceipt">) {
  if (!db) throw new Error(NO_DATABASE);
  return advanceDirectoryPassage({ ...input, ...folderMoveCoordinator(input.root),
    activityActor: vaultActivityActor(input.actorUserId, "external_agent") });
}

export function stopVaultPassage(input: Omit<Parameters<typeof stopDirectoryPassage>[0], "onReceipt">) {
  if (!db) throw new Error(NO_DATABASE);
  return stopDirectoryPassage({ ...input, ...folderMoveCoordinator(input.root) });
}

export function createVaultFolder(input: Omit<Parameters<typeof createDirectoryFolder>[0], "audit" | "onReceipt"> & { actorUserId: string; actorType: "human" | "external_agent" }) {
  if (!db) throw new Error(NO_DATABASE);
  return createDirectoryFolder({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

export function readVaultProjectFolder(input: Parameters<typeof readDirectoryProjectFolder>[0]) {
  if (!db) throw new Error(NO_DATABASE);
  return readDirectoryProjectFolder({ ...input, ...folderMoveCoordinator(input.root) });
}

export function resolveVaultProjectBinding(input: Parameters<typeof resolveDirectoryProjectBinding>[0]) {
  if (!db) throw new Error(NO_DATABASE);
  return resolveDirectoryProjectBinding({ ...input, ...folderMoveCoordinator(input.root) });
}

export function bindVaultProject(input: Omit<Parameters<typeof bindDirectoryProject>[0], "audit"> & { actorType: "human" | "external_agent" }) {
  if (!db) throw new Error(NO_DATABASE);
  return bindDirectoryProject({ ...input, ...folderMoveCoordinator(input.root),
    audit: { actorUserId: input.ownerId, actorType: input.actorType } });
}

export function listVaultProjectBindings(input: Parameters<typeof listDirectoryProjectBindings>[0]) {
  if (!db) throw new Error(NO_DATABASE);
  return listDirectoryProjectBindings({ ...input, ...folderMoveCoordinator(input.root) });
}

export function resolveVaultProjectBindingId(input: Parameters<typeof resolveDirectoryProjectBindingId>[0]) {
  return resolveDirectoryProjectBindingId(input);
}

export function vaultProjectFolderUnpublished(input: Parameters<typeof directoryProjectFolderUnpublished>[0]) {
  return directoryProjectFolderUnpublished(input);
}

export function vaultProjectNotebookFolder(input: Parameters<typeof directoryProjectNotebookFolder>[0]) {
  return directoryProjectNotebookFolder(input);
}

export function vaultProjectFolderMatches(input: Parameters<typeof directoryProjectFolderMatches>[0]) {
  return directoryProjectFolderMatches(input);
}

type FolderMoveActor = {
  root: string; workspaceId: string; actorUserId: string;
  authorize?: () => Promise<void>;
};
async function authorizeFolderMoveOwner(input: FolderMoveActor) {
  await input.authorize?.();
  const workspace = await getVaultWorkspaceIdentity(input.workspaceId);
  if (!workspace || workspace.ownerId !== input.actorUserId) throw new Error("Only the workspace owner can move folders");
}

/** File paths and access come from the current canonical workspace, not caller
 * supplied manifests. Approval must retain this complete immutable plan. */
export async function previewVaultFolderMove(input: FolderMoveActor & { source: string; destination: string }) {
  if (!db) throw new Error(NO_DATABASE);
  await authorizeFolderMoveOwner(input);
  const manifest = await listDirectoryTextpacks({root:input.root,workspaceId:input.workspaceId,...folderMoveCoordinator(input.root)});
  if (manifest.problems.some(problem => problem.relativePath === input.source || problem.relativePath.startsWith(`${input.source}/`))) {
    throw new Error("The source folder contains files that cannot be safely moved yet.");
  }
  await authorizeFolderMoveOwner(input);
  const plan = await previewFolderMoveMetadata({...input,folders:manifest.folders,items:manifest.items,manifestRevision:manifest.revision});
  return freezeFolderMoveReview(plan);
}

/** Used only after the approval adapter has presented and retained the preview.
 * Access expansion requires a separate explicit acknowledgement. */
export async function moveVaultFolder(input: FolderMoveActor & {
  operationId: string; plan: ReturnType<typeof planFolderMove>; reviewedPlanHash: string;
  actorType: "human" | "external_agent"; reviewedAccessExpansion?: boolean;
  receiptOnly?: boolean;
}) {
  if (!db) throw new Error(NO_DATABASE);
  if (folderMovePlanHash(input.plan) !== input.reviewedPlanHash) throw new Error("Reviewed folder move changed");
  if (input.plan.addedAccess.length && input.reviewedAccessExpansion !== true) throw new Error("Review the additional folder access before moving.");
  return moveDirectoryFolder({root:input.root,workspaceId:input.workspaceId,operationId:input.operationId,receiptOnly:input.receiptOnly,
    plan:input.plan,actorUserId:input.actorUserId,actorType:input.actorType,
    authorize:()=>authorizeFolderMoveOwner(input),...folderMoveCoordinator(input.root)});
}

export function createVaultTemplate(input: Omit<Parameters<typeof createDirectoryTemplate>[0], "audit" | "onReceipt"> & { actorUserId: string; actorType: "human" | "external_agent" }) {
  if (!db) throw new Error(NO_DATABASE);
  return createDirectoryTemplate({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

type AuthorizedFolderTemplate<T> = T extends unknown
  ? Omit<T, "audit" | "onReceipt"> & { actorUserId: string; actorType: "human" | "external_agent" } : never;
export function setVaultFolderTemplate(input: AuthorizedFolderTemplate<Parameters<typeof setDirectoryFolderTemplate>[0]>) {
  if (!db) throw new Error(NO_DATABASE);
  return setDirectoryFolderTemplate({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

export function retireVaultTemplate(input: Omit<Parameters<typeof retireDirectoryTemplate>[0], "audit" | "onReceipt"> & { actorUserId: string; actorType: "human" | "external_agent" }) {
  if (!db) throw new Error(NO_DATABASE);
  return retireDirectoryTemplate({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, ...folderMoveCoordinator(input.root) });
}

/** Only owner-authenticated native same-parent case propagation bypasses review.
 * Filesystem CAS and SQL owner/grant reservation still execute under the normal
 * durable folder-move protocol. General moves retain explicit owner review. */
export async function moveVaultFolderCase(input: FolderMoveActor & import("@/sync/engine/store").VaultFolderCaseRequest) {
 if(!db)throw new Error(NO_DATABASE);
 return moveDirectoryFolderCase({...input,...folderMoveCoordinator(input.root),authorize:()=>authorizeFolderMoveOwner(input),
  preparePlan: current=>previewFolderMoveMetadata({...input,folders:current.folders,items:current.items,manifestRevision:current.revision,caseOnly:true})});
}

export async function moveVaultFinderFolder(input: FolderMoveActor & import("@/sync/engine/store").VaultFinderFolderMove) {
  if (!db) throw new Error(NO_DATABASE);
  return moveDirectoryFinderFolder({
    ...input, ...folderMoveCoordinator(input.root), authorize: () => authorizeFolderMoveOwner(input),
    preparePlan: (current, caseOnly) => previewFolderMoveMetadata({
      ...input, source: input.relativePath, folders: current.folders, items: current.items,
      manifestRevision: current.revision, caseOnly,
    }),
  });
}

export async function recoverVaultFolderCase(input:FolderMoveActor & import("@/sync/engine/store").VaultFolderCaseRequest & {action:"inspect"|"cancel";inspection?:string}) {
 if(!db)throw new Error(NO_DATABASE);
 return recoverDirectoryFolderCase({...input,...folderMoveCoordinator(input.root),authorize:()=>authorizeFolderMoveOwner(input),
  verifyUncommitted:()=>verifyFolderCaseUncommitted({...input,requestHash:folderCaseRequestHash(input)}),
  auditCancellation:async result=>{
   if(!db)throw new Error(NO_DATABASE);
   const digest=createHash("sha256").update(`vault:folder-case-cancel:${input.workspaceId}:${input.operationId}`).digest("hex");
   const id=`${digest.slice(0,8)}-${digest.slice(8,12)}-${digest.slice(12,16)}-${digest.slice(16,20)}-${digest.slice(20,32)}`;
   await db.insert(actionAudit).values({id,actorUserId:input.actorUserId,actorType:"human",actionName:"vault.folder.case.cancel",targetType:"folder",targetId:`${input.workspaceId}:${result.source}`,inputSummary:`operation ${input.operationId}`,outputSummary:`cancelled ${result.requestHash}`}).onConflictDoNothing({target:actionAudit.id});
  }});
}

export { listVaultTemplateSources } from "@/sync/engine/store";
