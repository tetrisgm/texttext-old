import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { actionAudit } from "@/lib/db/schema";
import { deleteVaultTextpack, readVaultTextpack } from "@/lib/store";
import { readVaultPublicationFromPack } from "./publication";
import { changeVaultActivity } from "./activity.server";
import { ACTIVITY_UNDO, ACTIVITY_WRITE, readActivityRecord, vaultActivityReceiptId } from "./activity-record";
import { authorizeSharedMemoryUndo, SharedMemoryUnavailable, type SharedProject } from "./shared-project-memory.server";
import { validVaultItemId } from "./folder-identity";

export async function ownSharedActivity(project: SharedProject, userId: string, id: string) {
  if (!db) throw new SharedMemoryUnavailable();
  const [row] = await db.select().from(actionAudit).where(and(eq(actionAudit.id, id), eq(actionAudit.actorUserId, userId),
    eq(actionAudit.actionName, ACTIVITY_WRITE))).limit(1);
  const prefix = project.workspaceId + ":";
  const itemId = row?.targetId?.startsWith(prefix) ? row.targetId.slice(prefix.length) : "";
  const metadata = readActivityRecord(row?.inputSummary ?? null);
  if (!validVaultItemId(itemId) || metadata?.sharedProjectId !== project.projectId) return null;
  return { itemId, metadata };
}

export async function undoOwnSharedMemory(project: SharedProject, userId: string, input: { activityId: string; expectedHash: string },
  authorizeSession: () => Promise<boolean>, signal?: AbortSignal) {
  if (!db) throw new SharedMemoryUnavailable();
  const mayUndo = async () => await authorizeSession() && await authorizeSharedMemoryUndo(project, userId);
  if (!await mayUndo()) throw new SharedMemoryUnavailable();
  const change = await ownSharedActivity(project, userId, input.activityId);
  if (!change) throw new SharedMemoryUnavailable();
  const { itemId, metadata } = change;
  const operationId = createHash("sha256").update(JSON.stringify(["undo-shared-create", project.workspaceId, input.activityId])).digest("hex");
  if (metadata.beforeRevision) {
    const [previous] = await db.select({ id: actionAudit.id }).from(actionAudit)
      .where(and(eq(actionAudit.targetId, input.activityId), eq(actionAudit.actionName, ACTIVITY_UNDO))).limit(1);
    if (previous && await mayUndo()) return { status: "already_reverted" as const };
  }
  if (!metadata.beforeRevision) {
    const [previous] = await db.select({ target: actionAudit.targetId }).from(actionAudit)
      .where(and(eq(actionAudit.id, vaultActivityReceiptId(project.workspaceId, operationId)), eq(actionAudit.actionName, "vault.delete"))).limit(1);
    if (previous?.target === itemId && await mayUndo()) return { status: "already_reverted" as const };
  }
  const current = await readVaultTextpack({ ...project, itemId });
  const inProject = (path: string) => path.split("/").slice(0, -1).join("/") === project.relativePath;
  if (!current || !inProject(current.relativePath) || readVaultPublicationFromPack(current.bytes)) throw new SharedMemoryUnavailable();
  if (current.revision !== input.expectedHash) throw new Error("The shared record changed. Review the current version.");
  const beforeCommit = async (path: string) => {
    if (!inProject(path) || !await mayUndo()) throw new SharedMemoryUnavailable();
  };
  if (metadata.beforeRevision) {
    return changeVaultActivity({ ...project, actorUserId: userId, signal, authorize: async (id, path) =>
      id === itemId && inProject(path) && await mayUndo(),
    }, { id: input.activityId, action: "undo", expectedHash: input.expectedHash });
  }
  if (input.expectedHash !== metadata.afterRevision) throw new Error("The shared record has later edits. Review it before moving it to Trash.");
  return deleteVaultTextpack({ ...project, actorUserId: userId, actorType: "human", itemId, operationId, signal,
    basePath: current.relativePath, baseRevision: current.revision, beforeCommit });
}


export async function previewOwnSharedUndo(project: SharedProject, userId: string, activityId: string) {
  if (!await authorizeSharedMemoryUndo(project, userId)) return null;
  const change = await ownSharedActivity(project, userId, activityId);
  if (!change) return null;
  if (change.metadata.beforeRevision && db) {
    const [previous] = await db.select({ id: actionAudit.id }).from(actionAudit)
      .where(and(eq(actionAudit.targetId, activityId), eq(actionAudit.actionName, ACTIVITY_UNDO))).limit(1);
    if (previous) return null;
  }
  const item = await readVaultTextpack({ ...project, itemId: change.itemId });
  if (!item || item.relativePath.split("/").slice(0, -1).join("/") !== project.relativePath ||
    readVaultPublicationFromPack(item.bytes) || !await authorizeSharedMemoryUndo(project, userId)) return null;
  return { activityId, expectedHash: item.revision, path: item.relativePath,
    created: change.metadata.beforeRevision === null,
    blocked: change.metadata.beforeRevision === null && item.revision !== change.metadata.afterRevision };
}
