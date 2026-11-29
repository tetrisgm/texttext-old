import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import * as Y from "yjs";

export const REPLAY_RANGE_LIMIT = 512;
export const REPLAY_FIELD_LIMIT = 12_000;
export const REPLAY_SELECTION_MS = 640;
export const REPLAY_TYPING_MS = 1_520;

export type ReplayField = "title" | "subtitle" | "body";
export type AgentEditReplayReceipt = {
  id: string;
  baseline: string;
  field: ReplayField;
  start: string;
  end: string;
  removed: number;
  inserted: number;
};

// A Yjs snapshot encodes structure IDs and delete ranges, with no document text.
export const replayBaseline = (doc: Y.Doc) => bytesToHex(sha256(Y.encodeSnapshot(Y.snapshot(doc))));

export function isAgentEditReplayReceipt(value: unknown): value is AgentEditReplayReceipt {
  if (!value || typeof value !== "object") return false;
  const { id, baseline, field, start, end, removed, inserted } = value as AgentEditReplayReceipt;
  const hash = (text: unknown) => typeof text === "string" && /^[a-f0-9]{64}$/.test(text);
  const anchor = (text: unknown) => typeof text === "string" && text.length > 0 && text.length <= 256;
  const count = (length: number) => Number.isSafeInteger(length) && length >= 0 && length <= REPLAY_RANGE_LIMIT;
  return hash(id) && hash(baseline) && (field === "title" || field === "subtitle" || field === "body") &&
    anchor(start) && anchor(end) && count(removed) && count(inserted) && removed + inserted > 0;
}

export function replayPassage(before: string, after: string, start: number, end: number, receipt: AgentEditReplayReceipt) {
  if (start < 0 || end > after.length || end - start !== receipt.inserted || start + receipt.removed > before.length ||
    before.slice(0, start) !== after.slice(0, start) || before.slice(start + receipt.removed) !== after.slice(end)) return null;
  return {
    prefix: after.slice(0, start),
    selected: before.slice(start, start + receipt.removed),
    replacement: after.slice(start, end),
    suffix: after.slice(end),
  };
}

export function replayFrames(text: string) {
  const graphemes = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), item => item.segment);
  const step = Math.max(1, Math.ceil(graphemes.length / 48));
  const frames = [];
  for (let start = 0; start < graphemes.length; start += step) {
    frames.push(graphemes.slice(start, start + step).join(""));
  }
  return frames;
}
