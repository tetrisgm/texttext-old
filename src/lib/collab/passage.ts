import * as Y from "yjs";
import { documentText } from "./document";

export type PassageRange = { start: number; end: number };
export type PassageAnchors = { start: string; end: string };

export function anchorPassage(doc: Y.Doc, range: PassageRange, expected: string): PassageAnchors | null {
  const body = documentText(doc, "body");
  const { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start ||
      end > body.length || body.toString().slice(start, end) !== expected) return null;
  return {
    start: Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(body, start, -1))).toString("base64"),
    end: Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(body, end))).toString("base64"),
  };
}

function position(doc: Y.Doc, value: string) {
  return Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Buffer.from(value, "base64")), doc);
}

export function currentPassage(doc: Y.Doc, anchors: PassageAnchors, expected: string): PassageRange | null {
  const body = documentText(doc, "body");
  const start = position(doc, anchors.start);
  const end = position(doc, anchors.end);
  if (start?.type !== body || end?.type !== body || start.index > end.index ||
      body.toString().slice(start.index, end.index) !== expected) return null;
  return { start: start.index, end: end.index };
}

export function passageCaret(doc: Y.Doc, anchors: PassageAnchors, accepted: string) {
  const body = documentText(doc, "body");
  const start = position(doc, anchors.start);
  if (start?.type !== body || body.toString().slice(start.index, start.index + accepted.length) !== accepted) return null;
  const head = Y.createRelativePositionFromTypeIndex(body, start.index + accepted.length, -1);
  const encoded = Buffer.from(Y.encodeRelativePosition(head)).toString("base64");
  return { field: "body" as const, anchor: encoded, head: encoded };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The persisted UTF-16 offset always ends at a grapheme boundary. */
export function passageChunkEnd(replacement: string, offset: number) {
  const remaining = replacement.slice(offset);
  let end = offset;
  for (const { segment } of graphemes.segment(remaining)) {
    if (end !== offset && end + segment.length > offset + 80) break;
    end += segment.length;
  }
  return end;
}
