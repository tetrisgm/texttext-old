import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { applyDocumentSnapshot, documentSnapshotFromYDoc } from "@/lib/collab/document";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { moveWebBoardCard, type BoardMove } from "./board-move";

const mocks = vi.hoisted(() => ({ request: vi.fn(), acquire: vi.fn() }));
vi.mock("./bridge", () => ({ captureVaultRequest: () => mocks.request }));
vi.mock("./document-session", () => ({ acquireVaultDocument: mocks.acquire }));

const move: BoardMove = {
  path: "Project/Task.textpack", itemId: "stable-task",
  template: { id: "tasks", version: 1 }, field: "status", from: "todo", to: "done",
};
const config = { namespace: "https://texttext.test", workspaceId: "workspace", itemId: move.itemId };
const file = { path: move.path, hash: "hash", markdown: "---\ntextTextId: stable-task\n---\n" };

function currentTask(status = "todo", canEdit = true) {
  const doc = new Y.Doc();
  const original = emptyDocumentSnapshot(move.template);
  original.content = { ...original.content, title: "Task", body: "## Details\n\nA collaborator's latest text.", tags: ["project"], fields: { status, priority: "high" } };
  applyDocumentSnapshot(doc, original, "fixture");
  const client = { doc, status: "ready", canEdit, hasBaseline: true, hasPendingChanges: false,
    flush: vi.fn().mockResolvedValue(true), mutate: (change: (value: Y.Doc) => void) => change(doc) };
  const release = vi.fn().mockResolvedValue(true);
  mocks.acquire.mockReturnValue({ ready: Promise.resolve(), session: { client }, release });
  return { doc, original, client, release };
}

describe("task board updates the underlying collaborative document", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.request.mockResolvedValueOnce(config).mockResolvedValueOnce(file);
  });

  it("updates the declared field and preserves newer notes and other properties", async () => {
    const { doc, original, client, release } = currentTask();
    try {
      await moveWebBoardCard("workspace", "root", move);
      expect(documentSnapshotFromYDoc(doc)).toEqual({
        ...original, content: { ...original.content, fields: { status: "done", priority: "high" } },
      });
      expect(mocks.acquire).toHaveBeenCalledWith(config, file, "root", mocks.request);
      expect(client.flush).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    } finally { doc.destroy(); }
  });

  it.each([["in-progress", true, /changed/], ["todo", false, /not ready/]] as const)(
    "refuses to change %s when the current baseline or access differs",
    async (status, canEdit, error) => {
      const { doc, original, client, release } = currentTask(status, canEdit);
      try {
        await expect(moveWebBoardCard("workspace", "root", move)).rejects.toThrow(error);
        expect(documentSnapshotFromYDoc(doc)).toEqual(original);
        expect(client.flush).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledOnce();
      } finally { doc.destroy(); }
    },
  );

  it("rejects a replacement workspace before opening the note", async () => {
    await expect(moveWebBoardCard("another-workspace", "root", move)).rejects.toThrow(/current board/);
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.acquire).not.toHaveBeenCalled();
  });
});
