import { applyDocumentMutation, documentSnapshotFromYDoc } from "@/lib/collab/document";
import { captureVaultRequest, type VaultFile } from "./bridge";
import { acquireVaultDocument, type VaultSessionIdentity } from "./document-session";
import { packIdentity } from "./pack";

export type BoardMove = {
  path: string;
  itemId: string;
  template: { id: string; version: number };
  field: string;
  from: string | null;
  to: string;
};

/** Use the same live owner as the web editor and write only the board field. */
export async function moveWebBoardCard(workspaceId: string, root: string, move: BoardMove) {
  const request = captureVaultRequest();
  const config = await request<VaultSessionIdentity | null>("collaborationConfig", { path: move.path });
  if (!config || config.localFiles || config.workspaceId !== workspaceId || config.itemId !== move.itemId) {
    throw new Error("This task no longer belongs to the current board.");
  }
  const file = await request<VaultFile>("read", { path: move.path });
  if (file.path !== move.path || packIdentity(file.markdown) !== move.itemId) {
    throw new Error("This task moved. Reload the board and try again.");
  }
  const handle = acquireVaultDocument(config, file, root, request);
  try {
    await handle.ready;
    const client = handle.session.client;
    if (!client.hasBaseline || !client.canEdit || client.status !== "ready") throw new Error("This task is not ready for editing.");
    if (client.relativePath && client.relativePath !== move.path) throw new Error("This task moved. Reload the board and try again.");
    client.mutate(doc => {
      const current = documentSnapshotFromYDoc(doc);
      const reference = current.presentation.template;
      const value = current.content.fields[move.field] ?? null;
      if (reference.id !== move.template.id || reference.version !== move.template.version || value !== move.from) {
        throw new Error("This task changed. Reload the board before moving it.");
      }
      applyDocumentMutation(doc, { fields: { [move.field]: move.to } }, "task-board-move");
    });
    if (!await client.flush() || client.hasPendingChanges) {
      throw new Error("The move has not been confirmed. Reopen the task to check its status.");
    }
    if (documentSnapshotFromYDoc(client.doc).content.fields[move.field] !== move.to) {
      throw new Error("The task status changed during the move. Check the latest status.");
    }
  } finally { await handle.release(); }
}
