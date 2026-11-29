import { expect, it } from "vitest";
import * as Y from "yjs";
import { isAgentEditReplayReceipt, replayBaseline, replayFrames, replayPassage, type AgentEditReplayReceipt } from "./agent-edit-replay";

const receipt: AgentEditReplayReceipt = {
  id: "a".repeat(64), baseline: "b".repeat(64), field: "body",
  start: "YQ==", end: "Yg==", removed: 3, inserted: 3,
};

it("requires saved bounds and unchanged context before showing a locally observed passage", () => {
  expect(replayPassage("a old b", "a new b", 2, 5, receipt)).toEqual({
    prefix: "a ", selected: "old", replacement: "new", suffix: " b",
  });
  expect(replayPassage("a old b", "a new c", 2, 5, receipt)).toBeNull();
  expect(replayPassage("a old b", "a new b", 3, 5, receipt)).toBeNull();
  expect(isAgentEditReplayReceipt(receipt)).toBe(true);
  expect(isAgentEditReplayReceipt({ ...receipt, removed: 513 })).toBe(false);
});

it("reveals full graphemes and bounds frames for a paragraph", () => {
  expect(replayFrames("Ae\u0301👩‍💻")).toEqual(["A", "e\u0301", "👩‍💻"]);
  const paragraph = "👩‍💻a".repeat(72);
  const frames = replayFrames(paragraph);
  expect(frames.length).toBeLessThanOrEqual(48);
  expect(frames.every(frame => /^(?:a|👩‍💻)+$/.test(frame))).toBe(true);
  expect(frames.join("")).toBe(paragraph);
});

it("fences deletions even when the Yjs state vector has not changed", () => {
  const server = new Y.Doc(), viewer = new Y.Doc();
  try {
    server.getText("body").insert(0, "Private old text");
    Y.applyUpdate(viewer, Y.encodeStateAsUpdate(server));
    expect(replayBaseline(viewer)).toBe(replayBaseline(server));
    const vector = Y.encodeStateVector(server);
    server.getText("body").delete(0, 7);
    expect(Y.encodeStateVector(server)).toEqual(vector);
    expect(replayBaseline(viewer)).not.toBe(replayBaseline(server));
  } finally { server.destroy(); viewer.destroy(); }
});
