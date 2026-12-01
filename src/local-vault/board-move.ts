import { documentFields, documentSnapshotFromYDoc } from "@/lib/collab/document";
import { recordBoardIntent } from "@/lib/collab/board-intent";
import { captureVaultRequest, vaultRequest, type VaultFile } from "./bridge";
import { acquireVaultDocument, type VaultSessionIdentity } from "./document-session";
import { packIdentity } from "./pack";
import type { Doc } from "yjs";
import { isLocalHandoffCapability } from "./local-handoff-capability";

export type QueryBoard = { folderPath: string; folderId: string | null };
export type BoardMove = {
  path: string;
  itemId: string;
  template: { id: string; version: number };
  field: string;
  from: string | null;
  to: string;
  adoptViewHash?: string;
  queryBoard?: QueryBoard;
};
export type BoardMoveOutcome = "server" | "local";
type NativeBoardScope = { accountId: string; assertCurrent: () => void };

export function applyBoardFieldMove(doc: Doc, move: BoardMove) {
  const current = documentSnapshotFromYDoc(doc);
  const reference = current.presentation.template;
  const value = current.content.fields[move.field] ?? null;
  if (reference.id !== move.template.id || reference.version !== move.template.version || value !== move.from) {
    throw new Error("This task changed. Reload the board before moving it.");
  }
  doc.transact(() => {
    recordBoardIntent(doc, move);
    documentFields(doc).set(move.field, move.to);
  }, "task-board-move");
}

/** Use the same live owner as the editor and write only the board field. */
export async function moveBoardCard(workspaceId: string, root: string, move: BoardMove, nativeScope?: NativeBoardScope): Promise<BoardMoveOutcome> {
  const request = nativeScope ? vaultRequest : captureVaultRequest();
  nativeScope?.assertCurrent();
  const config = await request<(VaultSessionIdentity & { localHandoff?: unknown }) | null>("collaborationConfig", {
    path: move.path, ...(nativeScope ? { readyOnly: true } : {}),
  });
  nativeScope?.assertCurrent();
  if (!config || Boolean(config.localFiles) !== Boolean(nativeScope) || config.workspaceId !== workspaceId || config.itemId !== move.itemId) {
    throw new Error("This task no longer belongs to the current board.");
  }
  if (nativeScope && (config.accountId !== nativeScope.accountId || !isLocalHandoffCapability(config.localHandoff))) {
    throw new Error("Connect this task to the current account before changing its status.");
  }
  const file = await request<VaultFile>("read", { path: move.path });
  nativeScope?.assertCurrent();
  if (file.path !== move.path || packIdentity(file.markdown) !== move.itemId) {
    throw new Error("This task moved. Reload the board and try again.");
  }
  if (move.adoptViewHash) {
    // Native TextPacks can be repacked projections of the acknowledged hosted revision.
    const itemHash = nativeScope
      ? (await request<{ baseRevision: string }>("cleanHostedRevision", { itemId: move.itemId, path: file.path, localHash: file.hash })).baseRevision
      : file.hash;
    nativeScope?.assertCurrent();
    const operationId = crypto.randomUUID();
    const saved = await request<{ status: string; itemId: string; relativePath: string }>("adoptBoardStatus", {
      itemId: move.itemId, itemHash, viewHash: move.adoptViewHash, status: move.to, operationId,
      ...(move.queryBoard && { queryBoard: move.queryBoard }),
    });
    nativeScope?.assertCurrent();
    if (saved.status !== "written" || saved.itemId !== move.itemId || saved.relativePath !== move.path) {
      throw new Error("The board move has not been confirmed. Reopen the board to check this note.");
    }
    return "server";
  }
  const handle = acquireVaultDocument({ ...config, ...(nativeScope ? { requireLocalHandoff: true } : {}) }, file, root, request);
  try {
    await handle.ready;
    nativeScope?.assertCurrent();
    const client = handle.session.client;
    if (client.hasPendingChanges) throw new Error("This item has a previous edit waiting to sync. Wait for it to finish before moving the card again.");
    if (!client.hasBaseline || !client.canEdit || client.status !== "ready") throw new Error("This task is not ready for editing.");
    if (client.relativePath && client.relativePath !== move.path) throw new Error("This task moved. Reload the board and try again.");
    if (nativeScope && (!isLocalHandoffCapability(handle.session.native?.localHandoff) || handle.session.native?.path !== move.path)) {
      throw new Error("This task does not have a verified local editing session.");
    }
    client.mutate(doc => applyBoardFieldMove(doc, move));
    if (nativeScope) {
      const target = client.localDurabilityTarget;
      const receipt = await client.flushLocalResult();
      nativeScope.assertCurrent();
      if (receipt.outcome !== "durable" || receipt.workspaceId !== workspaceId || receipt.itemId !== move.itemId ||
          receipt.lifecycle !== target.lifecycle || receipt.generation < target.generation || client.epoch !== target.epoch) {
        throw new Error("The local move has not been confirmed. Reopen the task to check its status.");
      }
    }
    const acknowledged = await client.flush() && !client.hasPendingChanges;
    nativeScope?.assertCurrent();
    if (!acknowledged && handle.session.status === "recovery") {
      throw new Error("This task changed before its status was confirmed. Open it to check the latest status and any saved edits.");
    }
    if (!acknowledged && !nativeScope) {
      throw new Error("The move has not been confirmed. Reopen the task to check its status.");
    }
    if (documentSnapshotFromYDoc(client.doc).content.fields[move.field] !== move.to) {
      throw new Error("The task status changed during the move. Check the latest status.");
    }
    return acknowledged ? "server" : "local";
  } finally { await handle.release(); }
}
