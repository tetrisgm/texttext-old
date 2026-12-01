import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as Y from "yjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { documentText } from "@/lib/collab/document";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import {
  advanceVaultPassage, deleteVaultTextpack, moveVaultTextpack, mutateVaultDocument, readVaultCollaboration, readVaultTextpack,
  restoreVaultTextpack, stopVaultPassage, writeVaultTextpack, type VaultMutationReceipt,
} from "./store";

let root: string;
const workspaceId = "workspace";
const itemId = "fixture-passage";
const relativePath = "Passage.textpack";
const original = "Opening. Replace this passage. Closing.";
const expectedText = "Replace this passage.";
const replacement = "👩🏾‍💻 Proposed sentence. ".repeat(9);
const start = "Opening. ".length;
const authorize = async () => {};
const saved = new Map<string, VaultMutationReceipt>();
const onReceipt = vi.fn(async (receipt: VaultMutationReceipt) => { saved.set(receipt.operationId, receipt); });
const location = () => ({ root, workspaceId, itemId, onReceipt });
const agentReceipts = () => [...saved.values()].filter(row => row.actorType === "external_agent");

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "texttext-external-passage-"));
  saved.clear();
  onReceipt.mockClear();
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function seed() {
  const document = emptyDocumentSnapshot();
  document.content.body = original;
  const bytes = buildTextpack("Passage", { document, markdown: `---\ntextTextId: ${itemId}\n---\n\n${original}` });
  const written = await writeVaultTextpack({ ...location(), operationId: "seed", relativePath, baseRevision: null, bytes });
  if (written.status !== "written") throw new Error("Could not seed passage");
  return { ...location(), connectionId: "connection", actorUserId: "agent", authorize,
    start, end: start + expectedText.length, expectedText, replacement, baseRevision: written.revision, idempotencyKey: "turn" };
}

async function current() {
  const state = await readVaultCollaboration(location());
  if (!state) throw new Error("Missing passage");
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(state.update, "base64"));
    return { revision: state.revision, text: documentText(doc, "body").toString(), epoch: state.epoch };
  } finally { doc.destroy(); }
}

async function humanEdit(textRange: { start: number; end: number; expectedText: string; replacementText: string }) {
  const { revision } = await current();
  return mutateVaultDocument({ ...location(), expectedRevision: revision, operationId: randomUUID(),
    mutation: { textRange: { field: "body", ...textRange } }, audit: { actorUserId: "human", actorType: "human" } });
}

it("uses durable receipts for grapheme-safe chunks, caret and exact replay while preserving disjoint human edits", async () => {
  const input = await seed();
  const first = await advanceVaultPassage(input);
  expect(first.state).toBe("in_progress");
  const firstText = replacement.slice(0, first.appliedChars);
  expect((await current()).text).toBe(`Opening. ${firstText} Closing.`);
  expect(first.caret?.head).toBeTruthy();
  await humanEdit({ start: 0, end: 0, expectedText: "", replacementText: "A person wrote. " });
  const beforeAppend = await current();
  await humanEdit({ start: beforeAppend.text.length, end: beforeAppend.text.length, expectedText: "", replacementText: " End note." });
  let progress = first;
  for (let step = 0; step < 6 && progress.state === "in_progress"; step++) progress = await advanceVaultPassage(input);
  expect(progress).toMatchObject({ state: "completed", appliedChars: replacement.length, originalRevision: input.baseRevision });
  expect((await current()).text).toBe(`A person wrote. Opening. ${replacement} Closing. End note.`);
  const beforeReplay = agentReceipts().length;
  expect(beforeReplay).toBeGreaterThan(1);
  expect(await advanceVaultPassage(input)).toMatchObject({ state: "completed", revision: progress.revision });
  expect(agentReceipts()).toHaveLength(beforeReplay);
  await expect(advanceVaultPassage({ ...input, replacement: replacement + "changed" })).rejects.toThrow(/another request/);
  await expect(advanceVaultPassage({ ...input, connectionId: "different" })).rejects.toThrow(/another request/);
  const originalPack = await readFile(path.join(root, workspaceId, ".texttext", "history", itemId, input.baseRevision + ".textpack"));
  expect(createHash("sha256").update(originalPack).digest("hex")).toBe(input.baseRevision);
});

it("resolves a saved chunk after a lost audit acknowledgment, then durably stops without another write", async () => {
  const input = await seed();
  const initial = await advanceVaultPassage(input);
  onReceipt.mockImplementationOnce(async receipt => {
    saved.set(receipt.operationId, receipt);
    throw new Error("Lost audit acknowledgment");
  });
  await expect(advanceVaultPassage(input)).rejects.toThrow("Lost audit acknowledgment");
  const stopRequest = { ...location(), streamId: initial.streamId, authorize };
  const stopped = await stopVaultPassage(stopRequest);
  expect(stopped).toMatchObject({ state: "stopped", reason: "stopped_by_person" });
  expect(stopped.appliedChars).toBeGreaterThan(initial.appliedChars);
  expect((await current()).text).toBe(`Opening. ${replacement.slice(0, stopped.appliedChars)} Closing.`);
  expect(await advanceVaultPassage(input)).toEqual(stopped);
  expect(await stopVaultPassage(stopRequest)).toEqual(stopped);
  expect(agentReceipts()).toHaveLength(2);
});

it("keeps the stream resumable on disconnect and stops at a later human change inside", async () => {
  const input = await seed();
  const first = await advanceVaultPassage(input);
  await expect(advanceVaultPassage({ ...input, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  const next = await advanceVaultPassage(input);
  expect(next.appliedChars).toBeGreaterThan(first.appliedChars);
  await humanEdit({ start: start + 1, end: start + 1, expectedText: "", replacementText: " HUMAN " });
  const edited = await current();
  expect(await advanceVaultPassage(input)).toMatchObject({ state: "interrupted", reason: "passage_changed" });
  expect(await current()).toEqual(edited);
  expect(agentReceipts()).toHaveLength(2);
});

it("fences new content and terminal replay with current permission", async () => {
  const input = await seed();
  let checks = 0;
  await expect(advanceVaultPassage({ ...input, authorize: async () => {
    if (++checks === 3) throw new Error("Access changed");
  } })).rejects.toThrow("Access changed");
  expect((await current()).text).toBe(original);
  expect(agentReceipts()).toHaveLength(0);
  const first = await advanceVaultPassage(input);
  await stopVaultPassage({ ...location(), streamId: first.streamId, authorize });
  await expect(advanceVaultPassage({ ...input, authorize: async () => { throw new Error("Access changed"); } })).rejects.toThrow("Access changed");
  expect(agentReceipts()).toHaveLength(1);
});

it("preserves partial text and refuses any further chunk after an exact-path item moves", async () => {
  const input = { ...(await seed()), expectedPath: relativePath };
  const first = await advanceVaultPassage(input);
  expect(first.state).toBe("in_progress");
  const movedPath = "Renamed.textpack";
  const moved = await moveVaultTextpack({ ...location(), operationId: "move", basePath: relativePath,
    baseRevision: first.revision, relativePath: movedPath });
  expect(moved.status).toBe("moved");
  await expect(advanceVaultPassage(input)).rejects.toThrow("passage file moved");
  await expect(advanceVaultPassage({ ...input, expectedPath: movedPath })).rejects.toThrow("another request");
  const stopped = await stopVaultPassage({ ...location(), streamId: first.streamId, authorize });
  expect(stopped).toMatchObject({ state: "stopped", appliedChars: first.appliedChars });
  expect((await current()).text).toBe(`Opening. ${replacement.slice(0, first.appliedChars)} Closing.`);
  const returned = await moveVaultTextpack({ ...location(), operationId: "move-back", basePath: movedPath,
    baseRevision: first.revision, relativePath });
  expect(returned.status).toBe("moved");
  expect(await advanceVaultPassage(input)).toEqual(stopped);
  expect(agentReceipts()).toHaveLength(1);
});

it("preserves ID-following behavior for callers without a path fence", async () => {
  const input = await seed();
  const first = await advanceVaultPassage(input);
  const moved = await moveVaultTextpack({ ...location(), operationId: "move", basePath: relativePath,
    baseRevision: first.revision, relativePath: "Renamed.textpack" });
  expect(moved.status).toBe("moved");
  expect((await advanceVaultPassage(input)).appliedChars).toBeGreaterThan(first.appliedChars);
});

it("durably stops an exact native request held before first dispatch, with a separate live signal", async () => {
  const seedInput = await seed();
  const key = `native-passage:${itemId}:${"a".repeat(64)}`;
  const streamId = createHash("sha256").update(JSON.stringify(["external-passage", seedInput.actorUserId, key])).digest("hex");
  const native = { actorUserId: seedInput.actorUserId, key };
  const signal = new AbortController().signal;
  let dispatch!: () => void;
  const held = new Promise<void>(resolve => { dispatch = resolve; });
  const writing = held.then(() => advanceVaultPassage({ ...seedInput, signal, idempotencyKey: key }));
  try {
    const stop = { ...location(), streamId, authorize, native };
    await expect(stopVaultPassage({ ...stop, native: { ...native, actorUserId: "wrong-actor" } })).rejects.toThrow("unavailable");
    await expect(stopVaultPassage({ ...stop, native: { ...native, key: key + "b" } })).rejects.toThrow("unavailable");
    await expect(stopVaultPassage({ ...stop, itemId: "wrong-item" })).rejects.toThrow("unavailable");
    await expect(stopVaultPassage({ ...stop, streamId: "f".repeat(64) })).rejects.toThrow("unavailable");
    await expect(stopVaultPassage({ ...stop, native: undefined })).rejects.toThrow("unavailable");
    await expect(stopVaultPassage({ ...stop, authorize: async () => { throw new Error("Editing denied"); } })).rejects.toThrow("Editing denied");
    const acceptedStop = await stopVaultPassage(stop);
    expect(acceptedStop).toMatchObject({ state: "stopped", appliedChars: 0 });
    expect(await stopVaultPassage(stop)).toEqual(acceptedStop);
    dispatch();
    expect(signal.aborted).toBe(false);
    expect(await writing).toMatchObject({ ...acceptedStop, originalRevision: seedInput.baseRevision });
    expect(await advanceVaultPassage({ ...seedInput, signal, idempotencyKey: key })).toMatchObject(acceptedStop);
    expect((await current()).text).toBe(original);
    expect(agentReceipts()).toHaveLength(0);
  } finally { dispatch(); await writing.catch(() => {}); }
});

it("fences deletion and restoration that change the collaboration epoch", async () => {
  const input = await seed();
  const first = await advanceVaultPassage(input);
  await deleteVaultTextpack({ ...location(), basePath: relativePath, baseRevision: first.revision, operationId: "delete" });
  await expect(advanceVaultPassage(input)).rejects.toThrow("unavailable");
  await restoreVaultTextpack({ ...location(), relativePath, basePath: relativePath, baseRevision: first.revision, operationId: "restore" });
  const restored = await current();
  expect(await advanceVaultPassage(input)).toMatchObject({ state: "interrupted", reason: "document_reset" });
  expect(await current()).toEqual(restored);
  expect(agentReceipts()).toHaveLength(1);
});

it("completes a deletion in one receipt and avoids writing an identical replacement", async () => {
  const input = await seed();
  const unchanged = await advanceVaultPassage({ ...input, replacement: expectedText, idempotencyKey: "unchanged" });
  expect(unchanged).toMatchObject({ state: "completed", revision: input.baseRevision });
  expect(agentReceipts()).toHaveLength(0);
  const deleted = await advanceVaultPassage({ ...input, replacement: "" });
  expect(deleted).toMatchObject({ state: "completed", appliedChars: 0, totalChars: 0 });
  expect((await current()).text).toBe("Opening.  Closing.");
  expect((await readVaultTextpack(location()))?.revision).toBe(deleted.revision);
  expect(agentReceipts()).toHaveLength(1);
});
