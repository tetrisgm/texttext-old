"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { fromBase64 } from "lib0/buffer";
import * as Y from "yjs";
import { documentText } from "@/lib/collab/document";
import { decodePresenceAwareness } from "@/lib/collab/presence-awareness";
import { peerLabelInk } from "@/lib/collab/peer-color";
import {
  isAgentEditReplayReceipt, REPLAY_FIELD_LIMIT, REPLAY_SELECTION_MS, REPLAY_TYPING_MS,
  replayBaseline, replayFrames, replayPassage, type ReplayField,
} from "@/lib/collab/agent-edit-replay";
import type { PresencePeer } from "@/lib/collab/provider";
import { segmentsForValue } from "./MarkdownSurface";

export type AgentEditReplaySource = { doc: Y.Doc; peers: readonly PresencePeer[] };
type Passage = NonNullable<ReturnType<typeof replayPassage>>;
type Frame = { passage: Passage; color: string; name: string; phase: "selection" | "typing"; letters: string };
const beforeBaselines = new WeakMap<Y.Transaction, string>();

/** Project an accepted remote edit into a separate, inert layer of this field.
 * The ordinary surface always holds the authoritative Yjs value and selection. */
export function AgentEditReplay({ source, field, value }: {
  source?: AgentEditReplaySource;
  field: ReplayField;
  value: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const history = useRef<{
    change?: { baseline: string; before: string; after: string; observedAt: number };
    seen: Set<string>;
    stop?: () => void;
  }>({ seen: new Set() });
  const composing = useRef(false);
  const lastInput = useRef(-Infinity);
  const doc = source?.doc;
  const peers = source?.peers;

  useLayoutEffect(() => {
    if (!doc) return;
    const current: typeof history.current = { seen: new Set<string>() };
    const container = ref.current?.parentElement;
    const onCompositionStart = () => { composing.current = true; };
    const onCompositionEnd = () => { composing.current = false; };
    const onInput = () => { lastInput.current = performance.now(); };
    composing.current = false;
    container?.addEventListener("compositionstart", onCompositionStart);
    container?.addEventListener("compositionend", onCompositionEnd);
    container?.addEventListener("input", onInput);
    history.current = current;
    const target = documentText(doc, field);
    let previous: { before: string; baseline: string } | undefined;
    const stop = () => current.stop?.();
    const before = (transaction: Y.Transaction) => {
      previous = undefined;
      if (transaction.local || !doc.store.clients.size || target.length > REPLAY_FIELD_LIMIT ||
          composing.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      let baseline = beforeBaselines.get(transaction);
      if (!baseline) {
        let structs = 0;
        for (const client of doc.store.clients.values()) {
          structs += client.length;
          if (structs > 24_000) break;
        }
        baseline = structs <= 24_000 ? replayBaseline(doc) : "";
        beforeBaselines.set(transaction, baseline);
      }
      if (!baseline) return;
      previous = { before: target.toString(), baseline };
    };
    const after = () => {
      stop();
      const beforeChange = previous;
      previous = undefined;
      current.change = undefined;
      if (beforeChange && target.length <= REPLAY_FIELD_LIMIT) {
        const after = target.toString();
        if (beforeChange.before !== after) current.change = { ...beforeChange, after, observedAt: performance.now() };
      }
    };
    doc.on("beforeTransaction", before);
    target.observe(after);
    return () => {
      stop();
      doc.off("beforeTransaction", before);
      target.unobserve(after);
      container?.removeEventListener("compositionstart", onCompositionStart);
      container?.removeEventListener("compositionend", onCompositionEnd);
      container?.removeEventListener("input", onInput);
    };
  }, [doc, field]);

  useLayoutEffect(() => {
    const current = history.current;
    const change = current.change;
    const container = ref.current?.parentElement;
    if (!doc || !peers || !change || !container || change.after !== value || current.stop) return;
    const owner = container.ownerDocument;
    const hasLocalSelection = () => {
      const focused = owner.activeElement;
      if (focused instanceof HTMLTextAreaElement && container.contains(focused)) return focused.selectionStart !== focused.selectionEnd;
      const selection = owner.getSelection();
      return Boolean(selection?.anchorNode && container.contains(selection.anchorNode) && !selection.isCollapsed);
    };
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (motion.matches || owner.hidden || composing.current || hasLocalSelection() ||
        performance.now() - lastInput.current < 300 || performance.now() - change.observedAt > 14_000 ||
        // The replay mirror handles prose and inline Markdown. Keep richer
        // body rendering in place whenever the note has inline media.
        (field === "body" && /!\[[^\]]*\]\(/.test(change.before + change.after))) return;
    const target = documentText(doc, field);
    for (const peer of peers) {
      if (!peer.recentEdit || peer.recentRead || !peer.awareness) continue;
      let passage: Passage | null;
      let id: string;
      try {
        const receipt = decodePresenceAwareness(peer.awareness).state?.agentEditReplay;
        if (!isAgentEditReplayReceipt(receipt) || receipt.field !== field || receipt.baseline !== change.baseline || current.seen.has(receipt.id)) continue;
        id = receipt.id;
        const resolve = (encoded: string) => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromBase64(encoded)), doc);
        const start = resolve(receipt.start), end = resolve(receipt.end);
        if (!start || !end || start.type !== target || end.type !== target) continue;
        passage = replayPassage(change.before, value, start.index, end.index, receipt);
      } catch { continue; }
      if (!passage) continue;
      const name = peer.userName.replace(/ · recent edit$/, "");
      const base = { passage, name, color: peer.color };
      let timer = 0;
      const selectionChanged = () => { if (hasLocalSelection()) stop(); };
      const stop = () => {
        if (ref.current) ref.current.hidden = true;
        window.clearTimeout(timer);
        owner.removeEventListener("pointerdown", stop, true);
        owner.removeEventListener("keydown", stop, true);
        owner.removeEventListener("focusin", stop, true);
        owner.removeEventListener("compositionstart", stop, true);
        owner.removeEventListener("selectionchange", selectionChanged);
        window.removeEventListener("blur", stop);
        owner.removeEventListener("visibilitychange", stop);
        motion.removeEventListener("change", stop);
        current.stop = undefined;
        setFrame(null);
      };
      current.seen.add(id);
      if (current.seen.size > 64) current.seen.delete(current.seen.values().next().value!);
      current.change = undefined;
      current.stop = stop;
      owner.addEventListener("pointerdown", stop, true);
      owner.addEventListener("keydown", stop, true);
      owner.addEventListener("focusin", stop, true);
      owner.addEventListener("compositionstart", stop, true);
      owner.addEventListener("selectionchange", selectionChanged);
      window.addEventListener("blur", stop);
      owner.addEventListener("visibilitychange", stop);
      motion.addEventListener("change", stop);
      setFrame({ ...base, phase: "selection", letters: "" });
      const letters = replayFrames(passage.replacement);
      const delay = letters.length ? Math.min(65, REPLAY_TYPING_MS / letters.length) : 0;
      let next = 0;
      let visible = "";
      const tick = () => {
        visible += letters[next++] ?? "";
        setFrame({ ...base, phase: "typing", letters: visible });
        timer = window.setTimeout(next < letters.length ? tick : stop, next < letters.length ? delay : 320);
      };
      timer = window.setTimeout(tick, REPLAY_SELECTION_MS);
      break;
    }
  }, [doc, field, peers, value]);

  // Always leave an inert sibling so the effect can find its field before the
  // first receipt. The field's CSS swaps only its visual layer.
  if (!frame) return <div ref={ref} hidden />;
  const { prefix, selected, suffix } = frame.passage;
  const changing = frame.phase === "selection" ? selected : frame.letters;
  const text = prefix + changing + suffix;
  const boundary = prefix.length + changing.length;
  const marker = <span key="caret" className="tt-remote-caret tt-md-remote-caret" data-name={`${frame.name} · edit replay`} />;
  const draw = (segment: { text: string; className?: string }, from: number) => {
    const end = from + segment.text.length;
    const cuts = [from, ...[prefix.length, boundary].filter((point, i, points) => point > from && point < end && points.indexOf(point) === i), end];
    return cuts.slice(0, -1).flatMap((start, part) => {
      const selected = frame.phase === "selection" && start >= prefix.length && start < boundary;
      return [
        ...(start === boundary ? [marker] : []),
        <span key={`${start}-${part}`} className={selected ? `${segment.className ?? ""} tt-md-peer` : segment.className}>
          {text.slice(start, cuts[part + 1])}
        </span>,
      ];
    });
  };
  let pieces: ReactNode = <>{draw({ text }, 0)}{boundary === text.length && marker}</>;
  if (field === "body") {
    const rows = [];
    const lines = text.split("\n");
    let offset = 0;
    for (const [index, line] of lines.entries()) {
      const content = [];
      for (const segment of segmentsForValue(line)) {
        content.push(...draw(segment, offset));
        offset += segment.text.length;
      }
      if (index < lines.length - 1) {
        content.push(...draw({ text: "\n", className: "tt-md-nl" }, offset));
        offset += 1;
      } else if (boundary === text.length) {
        content.push(marker);
      }
      rows.push(<span key={index} data-tt-ln="">{content}{!line && <br />}</span>);
    }
    pieces = rows;
  }
  return <div ref={ref} hidden={false} className={field === "body" ? "tt-md-surface tt-agent-edit-replay" : "tt-agent-edit-replay"}
    aria-hidden="true" data-agent-edit-replay={field} data-phase={frame.phase}
    style={{ "--tt-peer": frame.color, "--tt-peer-ink": peerLabelInk(frame.color) } as CSSProperties}>{pieces}</div>;
}
