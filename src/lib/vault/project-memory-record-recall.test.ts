import { expect, it, vi } from "vitest";
import type { VaultIndexedItem } from "./item-index.server";

const { identity, boardMoves } = vi.hoisted(() => ({ identity: vi.fn(), boardMoves: vi.fn() }));
vi.mock("@/lib/store", () => ({ readVaultTextpackIdentity: identity, readVaultHumanBoardMoveTimes: boardMoves }));
const { recallProjectRecords } = await import("./project-memory-record-recall");

const project = "github.com/id/17";
const row = (id: string, fields: VaultIndexedItem["fields"], extra: Partial<VaultIndexedItem> = {}): VaultIndexedItem => ({
  itemId: id, relativePath: `Notebook/${id}.textpack`, revision: "a".repeat(64), title: id,
  body: "", markdown: "", fields, templateId: "texttext.note", templateVersion: 1, published: false, decisionTemplate: false, truncated: false,
  ...extra,
});
const decision = (id: string, fields: VaultIndexedItem["fields"] = {}) => row(id, {
  texttextRecordType: "decision", status: "adopted", projectId: project, topicKey: id, statement: id, ...fields,
});
const task = (id: string, status: string) => row(id, {
  texttextRecordType: "task", status, projectId: project, statement: id,
}, { workflowStatusField: "status" });

it("filters superseded and inactive records before caps and orders current tasks by a matching human move", async () => {
  const rows = [
    ...Array.from({ length: 10 }, (_, i) => decision(`superseded-${i}`, { supersededBy: "decision-new" })),
    decision("decision-new"), decision("decision-old"),
    decision("wrong-project", { projectId: "github.com/id/18" }),
    decision("tentative", { status: "open" }),
    task("task-moved", "in-progress"), task("task-new", "todo"), task("task-done", "done"), task("task-archived", "archived"),
    row("session-note", { texttextRecordType: "session_note", projectId: project, status: "active", statement: "Compare the hashes." }),
    ...Array.from({ length: 41 }, (_, i) => row(`ordinary-${i}`, {}, { body: "Ordinary reference content" })),
  ];
  expect(rows).toHaveLength(60);
  identity.mockImplementation(({ itemId }) => Promise.resolve(rows.find(item => item.itemId === itemId)));
  boardMoves.mockResolvedValue(new Map([["task-moved", "2026-12-01T00:00:00.000Z"]]));
  const result = await recallProjectRecords({ root: "/fixture", workspaceId: "workspace" }, {
    rows, projectId: project,
    modifiedDates: { "decision-new": 11, "decision-old": 10, "task-new": 11, "task-moved": 10 },
    incomplete: false, authorize: async () => true, link: id => `https://example.test/${id}`,
  });
  expect(result.decisions.map(item => item.id)).toEqual(["decision-new", "decision-old"]);
  expect(result.tasks.map(item => item.id)).toEqual(["task-moved", "task-new"]);
  expect(result.last_session_note).toMatchObject({ statement: "Compare the hashes." });
  expect(result.incomplete).toBe(false);
});

it("bounds output and omits stale projections, published records and newly denied records", async () => {
  const rows = [
    decision("stale"), decision("denied"), { ...decision("published"), published: true },
    ...Array.from({ length: 12 }, (_, i) => decision(`large-${i}`, {
      statement: "Large decision ".repeat(200), reason: "Rationale ".repeat(100),
    })),
    row("legacy", {}, { title: "Example project memory: retention",
      body: `Project: ${project}\nDecision topic: archive\n\n## Current state\n\nKeep the archive.\n\n## History\n\nOld decision.` }),
  ];
  identity.mockImplementation(({ itemId }) => Promise.resolve(itemId === "stale" ? null : rows.find(item => item.itemId === itemId)));
  boardMoves.mockResolvedValue(new Map());
  const result = await recallProjectRecords({ root: "/fixture", workspaceId: "workspace" }, {
    rows, projectId: project, modifiedDates: { legacy: 10 }, incomplete: false,
    authorize: async id => id !== "denied", link: () => undefined,
  });
  expect(result.decisions[0]).toMatchObject({ id: "legacy", topic_key: "archive", statement: "Keep the archive." });
  expect(result.decisions.filter(item => ["stale", "denied", "published"].includes(item.id))).toEqual([]);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(4500);
  expect(result.incomplete).toBe(true);
});
