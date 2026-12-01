import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { applyDocumentSnapshot, documentSnapshotFromYDoc } from "@/lib/collab/document";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { moveBoardCard, type BoardMove } from "./board-move";

const mocks = vi.hoisted(() => ({ request: vi.fn(), acquire: vi.fn() }));
vi.mock("./bridge", () => ({ captureVaultRequest: () => mocks.request, vaultRequest: mocks.request }));
vi.mock("./document-session", () => ({ acquireVaultDocument: mocks.acquire }));

const move: BoardMove = {
  path: "Project/Task.textpack", itemId: "stable-task",
  template: { id: "tasks", version: 1 }, field: "status", from: "todo", to: "done",
};
const config = { namespace: "https://texttext.test", workspaceId: "workspace", itemId: move.itemId };
const file = { path: move.path, hash: "hash", markdown: "---\ntextTextId: stable-task\n---\n" };
const localHandoff = { version: 1, profileVersion: 4 };
const nativeScope = { accountId: "fixture-account", assertCurrent: vi.fn() };

function currentTask(status = "todo", canEdit = true) {
  const doc = new Y.Doc();
  const original = emptyDocumentSnapshot(move.template);
  original.content = { ...original.content, title: "Task", body: "## Details\n\nA collaborator's latest text.", tags: ["project"], fields: { status, priority: "high" } };
  applyDocumentSnapshot(doc, original, "fixture");
  const target = { workspaceId: config.workspaceId, itemId: move.itemId, lifecycle: "fixture", generation: 3, epoch: 1 };
  const client = { doc, status: "ready", canEdit, hasBaseline: true, hasPendingChanges: false, epoch: 1, localDurabilityTarget: target,
    flush: vi.fn().mockResolvedValue(true), flushLocalResult: vi.fn().mockResolvedValue({ outcome: "durable", ...target }),
    mutate: (change: (value: Y.Doc) => void) => change(doc) };
  const release = vi.fn().mockResolvedValue(true);
  mocks.acquire.mockReturnValue({ ready: Promise.resolve(), session: { client, native: { localHandoff, path: move.path } }, release });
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
      expect(await moveBoardCard("workspace", "root", move)).toBe("server");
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
        await expect(moveBoardCard("workspace", "root", move)).rejects.toThrow(error);
        expect(documentSnapshotFromYDoc(doc)).toEqual(original);
        expect(client.flush).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledOnce();
      } finally { doc.destroy(); }
    },
  );

  it("rejects a replacement workspace before opening the note", async () => {
    await expect(moveBoardCard("another-workspace", "root", move)).rejects.toThrow(/current board/);
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.acquire).not.toHaveBeenCalled();
  });

  it("uses the hosted revision of the exact native note when adopting a board status", async () => {
    const queryBoard = { folderPath: "Project", folderId: "project-folder" };
    mocks.request.mockReset()
      .mockResolvedValueOnce({ ...config, localFiles: true, localHandoff, accountId: nativeScope.accountId })
      .mockResolvedValueOnce(file)
      .mockImplementationOnce(async method => {
        expect(method).toBe("cleanHostedRevision");
        return { baseRevision: "hosted-revision" };
      })
      .mockResolvedValueOnce({ status: "written", itemId: move.itemId, relativePath: move.path });

    expect(await moveBoardCard("workspace", "root", { ...move, from: null, adoptViewHash: "board-revision", queryBoard }, nativeScope)).toBe("server");
    expect(mocks.request).toHaveBeenNthCalledWith(3, "cleanHostedRevision", { itemId: move.itemId, path: file.path, localHash: file.hash });
    expect(mocks.request).toHaveBeenNthCalledWith(4, "adoptBoardStatus", {
      itemId: move.itemId, itemHash: "hosted-revision", viewHash: "board-revision", status: "done", operationId: expect.any(String), queryBoard,
    });
  });

  it("does not request adoption when the native note lacks a clean hosted revision", async () => {
    mocks.request.mockReset()
      .mockResolvedValueOnce({ ...config, localFiles: true, localHandoff, accountId: nativeScope.accountId })
      .mockResolvedValueOnce(file)
      .mockRejectedValueOnce(new Error("Wait for this file to finish syncing, then try again."));

    await expect(moveBoardCard("workspace", "root", { ...move, from: null, adoptViewHash: "board-revision" }, nativeScope)).rejects.toThrow(/finish syncing/);
    expect(mocks.request.mock.calls.map(([method]) => method)).toEqual(["collaborationConfig", "read", "cleanHostedRevision"]);
  });

  it("leaves a pending move intact and refuses to start a second one", async () => {
    const { doc, client, release } = currentTask("done");
    try {
      client.hasPendingChanges = true;
      await expect(moveBoardCard("workspace", "root", { ...move, from: "done", to: "todo" }))
        .rejects.toThrow(/previous edit waiting to sync/);
      expect(documentSnapshotFromYDoc(doc).content.fields.status).toBe("done");
      expect(client.flush).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    } finally { doc.destroy(); }
  });

  it.each([[true, "server"], [false, "local"]] as const)(
    "distinguishes the native checkpoint from a server acknowledgement (%s)",
    async (acknowledged, outcome) => {
      mocks.request.mockReset().mockResolvedValueOnce({ ...config, localFiles: true, localHandoff, accountId: nativeScope.accountId }).mockResolvedValueOnce(file);
      const { doc, client, release } = currentTask();
      try {
        client.flush.mockResolvedValue(acknowledged);
        expect(await moveBoardCard("workspace", "root", move, nativeScope)).toBe(outcome);
        expect(client.flushLocalResult).toHaveBeenCalledBefore(client.flush);
        expect(documentSnapshotFromYDoc(doc).content.fields.status).toBe("done");
        expect(release).toHaveBeenCalledOnce();
      } finally { doc.destroy(); }
    },
  );

  it("refuses the native write if the account or the checkpoint lifecycle differs", async () => {
    mocks.request.mockReset().mockResolvedValueOnce({ ...config, localFiles: true, localHandoff, accountId: "different-account" });
    await expect(moveBoardCard("workspace", "root", move, nativeScope)).rejects.toThrow(/current account/);
    expect(mocks.acquire).not.toHaveBeenCalled();

    mocks.request.mockReset().mockResolvedValueOnce({ ...config, localFiles: true, localHandoff, accountId: nativeScope.accountId }).mockResolvedValueOnce(file);
    const { doc, client, release } = currentTask();
    try {
      client.flushLocalResult.mockResolvedValue({ outcome: "durable", ...client.localDurabilityTarget, lifecycle: "different-session" });
      await expect(moveBoardCard("workspace", "root", move, nativeScope)).rejects.toThrow(/local move has not been confirmed/);
      expect(client.flush).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    } finally { doc.destroy(); }
  });
});
