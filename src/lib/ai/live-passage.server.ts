import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import type { AgentSelectionState } from "@/lib/collab";
import { documentText } from "@/lib/collab/document";
import { getBlogEditRecord, mutateVaultDocument, readVaultCollaboration } from "@/lib/store";
import type { SelectionEnvelope } from "./selection-envelope";

/** Each emitted piece has a durable collaborative receipt. The two Yjs
 * positions are attached to the text outside the selected passage. */
export async function openLivePassage(input: {
  handle: string;
  userId: string;
  selection: SelectionEnvelope;
  signal: AbortSignal;
  onCaret?: (selection: AgentSelectionState) => Promise<void>;
}) {
  const { handle, userId, selection, signal } = input;
  const workspace = await getBlogEditRecord(handle);
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root || !workspace || workspace.ownerId !== userId) throw new Error("The selected passage is unavailable.");
  const location = { root, workspaceId: workspace.id, itemId: selection.itemId };
  const initial = await readVaultCollaboration(location);
  if (!initial || initial.revision !== selection.revision) throw new Error("The passage changed. Select it again.");
  const doc = new Y.Doc();
  let anchors: { start: Y.RelativePosition; end: Y.RelativePosition };
  try {
    Y.applyUpdate(doc, Buffer.from(initial.update, "base64"));
    const body = documentText(doc, "body");
    if (body.toString().slice(selection.start, selection.end) !== selection.text) throw new Error("The passage changed. Select it again.");
    anchors = {
      start: Y.createRelativePositionFromTypeIndex(body, selection.start, -1),
      end: Y.createRelativePositionFromTypeIndex(body, selection.end),
    };
  } finally { doc.destroy(); }
  let pending = "";
  let applied = "";
  let expected = selection.text;
  let caretVersion = 0;
  const authorize = async () => {
    signal.throwIfAborted();
    const current = await getBlogEditRecord(handle);
    if (current?.id !== location.workspaceId || current.ownerId !== userId) throw new Error("Editing access changed.");
  };
  const publishCaret = async (accepted: string, version: number) => {
    if (!input.onCaret || signal.aborted) return;
    const state = await readVaultCollaboration(location);
    if (!state || state.epoch !== initial.epoch || signal.aborted || version !== caretVersion) return;
    const saved = new Y.Doc();
    try {
      Y.applyUpdate(saved, Buffer.from(state.update, "base64"));
      const body = documentText(saved, "body");
      const start = Y.createAbsolutePositionFromRelativePosition(anchors.start, saved);
      if (start?.type !== body || body.toString().slice(start.index, start.index + accepted.length) !== accepted) return;
      const end = Y.createRelativePositionFromTypeIndex(body, start.index + accepted.length, -1);
      const position = Buffer.from(Y.encodeRelativePosition(end)).toString("base64");
      await input.onCaret({ field: "body", anchor: position, head: position });
    } finally { saved.destroy(); }
  };
  return async (delta: string, finish = false): Promise<string> => {
    signal.throwIfAborted();
    pending += delta;
    if (applied.length + pending.length > 12_000) throw new Error("The assistant reached the passage length limit.");
    if (!pending || (!applied && !pending.trim()) || (!finish && pending.length < 48)) return "";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const state = await readVaultCollaboration(location);
      if (!state || state.epoch !== initial.epoch) throw new Error("The passage changed. Select it again.");
      const current = new Y.Doc();
      let range: { start: number; end: number };
      try {
        Y.applyUpdate(current, Buffer.from(state.update, "base64"));
        const body = documentText(current, "body");
        const start = Y.createAbsolutePositionFromRelativePosition(anchors.start, current);
        const end = Y.createAbsolutePositionFromRelativePosition(anchors.end, current);
        if (start?.type !== body || end?.type !== body || start.index > end.index ||
            body.toString().slice(start.index, end.index) !== expected) {
          throw new Error("The passage changed. Select it again.");
        }
        range = { start: start.index, end: end.index };
      } finally { current.destroy(); }
      const text = pending;
      try {
        const receipt = await mutateVaultDocument({
          ...location, actorUserId: userId, actorType: "ai", signal, beforeCommit: authorize,
          expectedRevision: state.revision, operationId: randomUUID(),
          mutation: { textRange: applied
            ? { field: "body", start: range.end, end: range.end, expectedText: "", replacementText: text }
            : { field: "body", ...range, expectedText: expected, replacementText: text } },
        });
        if (receipt.status === "conflict") throw new Error("The passage changed. Select it again.");
        applied += text; expected = applied; pending = "";
        void publishCaret(applied, ++caretVersion).catch(() => {}); // Caret delivery does not hold the saved text stream.
        return text;
      } catch (error) {
        if (attempt === 2 || !(error instanceof Error) || error.message !== "The item changed. Read it again before editing.") throw error;
      }
    }
    return "";
  };
}
