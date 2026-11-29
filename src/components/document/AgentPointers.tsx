"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { fromBase64 } from "lib0/buffer";
import * as Y from "yjs";
import { documentText } from "@/lib/collab/document";
import { AGENT_POINTER_TRAVEL_MS, readAgentPointer, type AgentPointerEvent } from "@/lib/collab/agent-pointer";
import { peerLabelInk } from "@/lib/collab/peer-color";
import type { PresencePeer } from "@/lib/collab/provider";

export type AgentPointerTarget = AgentPointerEvent & { name: string; color: string; from?: number; to?: number };

export function resolveAgentPointers(doc: Y.Doc, peers: readonly PresencePeer[]) {
  const sessions = new Set<string>();
  const latest = new Map<string, AgentPointerTarget>();
  const precedence = { read: 0, select: 1, edit: 2 };
  for (const peer of peers) {
    const event = readAgentPointer(peer.awareness, peer.clientId);
    if (!event) continue;
    sessions.add(peer.clientId);
    const previous = latest.get(event.actorId);
    if (previous && (
      // A routine readback must not pull an actor away from its confirmed target.
      event.action === "read" ? previous.action !== "read" || previous.issuedAt >= event.issuedAt
        : previous.action !== "read" && (previous.issuedAt > event.issuedAt ||
          previous.issuedAt === event.issuedAt && precedence[previous.action] >= precedence[event.action])
    )) continue;
    const next: AgentPointerTarget = {
      ...event, name: peer.userName.replace(/ · (?:recent edit|read this note|selected a passage)$/, ""), color: peer.color,
    };
    if (event.field && event.anchor && event.head) {
      try {
        const text = documentText(doc, event.field);
        const resolve = (position: string) =>
          Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromBase64(position)), doc);
        const anchor = resolve(event.anchor), head = resolve(event.head);
        if (anchor?.type === text && head?.type === text) {
          next.from = Math.min(anchor.index, head.index);
          next.to = Math.max(anchor.index, head.index);
        }
      } catch { /* The event can precede the document update that anchors it. */ }
    }
    latest.set(event.actorId, next);
  }
  return { targets: [...latest.values()], sessions };
}

type Point = { x: number; y: number };
type PaintedRange = { x: number; y: number; width: number; height: number };
type Placement = { point: Point; range: PaintedRange[]; replaying?: true };

function placement(root: HTMLElement, target: AgentPointerTarget, replayFinished: boolean, readSlot: number): Placement | null {
  const owner = root.ownerDocument;
  const field = root.querySelector<HTMLElement>(`.tt-field-${target.field ?? "body"}`);
  if (!field) return null;
  const bounds = field.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const viewport = owner.documentElement;
  const clip = { left: 0, top: 0, right: viewport.clientWidth, bottom: viewport.clientHeight };
  for (let ancestor = field.parentElement; ancestor && ancestor !== owner.body; ancestor = ancestor.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(ancestor);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const box = ancestor.getBoundingClientRect();
    if (overflowX !== "visible") {
      clip.left = Math.max(clip.left, box.left); clip.right = Math.min(clip.right, box.right);
    }
    if (overflowY !== "visible") {
      clip.top = Math.max(clip.top, box.top); clip.bottom = Math.min(clip.bottom, box.bottom);
    }
  }
  const clipped = (x: number, y: number) => x < clip.left || y < clip.top || x > clip.right || y > clip.bottom;
  if (target.action === "read") {
    const point = { x: bounds.left + 6 + Math.floor(readSlot / 4) * 132, y: bounds.top + 6 + (readSlot % 4) * 22 };
    return clipped(point.x, point.y) ? null : { point, range: [] };
  }
  if (target.from === undefined || target.to === undefined) return null;
  const id = CSS.escape(target.actorId);
  const mirror = field.querySelector<HTMLElement>("[data-agent-edit-replay]:not([hidden])");
  const active = mirror ?? field;
  const anchor = active.querySelector<HTMLElement>(`[data-agent-pointer-anchor="${id}"]`);
  const head = active.querySelector<HTMLElement>(`[data-agent-pointer-head="${id}"]`);
  const playback = target.action === "edit"
    ? field.querySelector<HTMLElement>(`[data-agent-replay-pointer="${id}"][data-event-id="${CSS.escape(target.eventId)}"]`) : null;
  const destination = playback ?? (replayFinished ? head ?? anchor : anchor);
  if (!destination) return null;
  const rect = destination.getBoundingClientRect();
  const point = { x: rect.left, y: rect.top + rect.height / 2 };
  if (!rect.height || clipped(point.x, point.y)) return null;
  if (target.action !== "select" || !anchor || !head) return { point, range: [], ...(playback && { replaying: true as const }) };
  const range = owner.createRange();
  range.setStartAfter(anchor);
  range.setEndBefore(head);
  const painted = Array.from(range.getClientRects()).filter(box => box.width > 0 && box.height > 0)
    .slice(0, 48).map(box => {
      const x = Math.max(clip.left, bounds.left, box.left), y = Math.max(clip.top, bounds.top, box.top);
      return { x, y, width: Math.min(clip.right, bounds.right, box.right) - x, height: Math.min(clip.bottom, bounds.bottom, box.bottom) - y };
    }).filter(box => box.width > 0 && box.height > 0);
  return { point, range: [...new Map(painted.map(box => [JSON.stringify(box), box])).values()] };
}

function transform({ x, y }: Point) { return `translate3d(${x}px,${y}px,0)`; }

function AgentPointer({ root, target, readSlot }: { root: HTMLElement; target: AgentPointerTarget; readSlot: number }) {
  const pointer = useRef<HTMLDivElement>(null);
  const played = useRef("");
  const measurements = useRef<{ id: string; placement: Placement | null } | null>(null);
  const latest = useRef<{ id: string; issuedAt: number; point: Point } | null>(null);
  const [measured, setMeasured] = useState<typeof measurements.current>(null);
  const position = measured?.id === target.eventId ? measured.placement : null;
  const [settled, setSettled] = useState("");
  useLayoutEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const hidden = root.ownerDocument.hidden || (latest.current?.issuedAt ?? -1) > target.issuedAt;
      const current = hidden ? null : placement(root, target, played.current === target.eventId, readSlot);
      if (current?.replaying) played.current = target.eventId;
      const next = { id: target.eventId, placement: current };
      // Geometry callbacks are also triggered by the editor's own caret DOM.
      if (JSON.stringify(measurements.current) === JSON.stringify(next)) return;
      measurements.current = next;
      setMeasured(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = new MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    const layout = new ResizeObserver(schedule);
    layout.observe(root);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    root.ownerDocument.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      layout.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      root.ownerDocument.removeEventListener("visibilitychange", schedule);
    };
  }, [root, target, readSlot]);

  const x = position?.point.x, y = position?.point.y;
  useLayoutEffect(() => {
    if (x === undefined || y === undefined || !pointer.current) return;
    const element = pointer.current;
    const destination = { x, y };
    const previous = latest.current;
    if (previous && previous.issuedAt > target.issuedAt) return;
    if (previous?.id === target.eventId) {
      latest.current = { ...previous, point: destination };
      queueMicrotask(() => setSettled(target.eventId));
      return;
    }
    latest.current = { id: target.eventId, issuedAt: target.issuedAt, point: destination };
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const origin = previous?.point ?? { x: Math.max(0, x - 38), y: Math.max(0, y - 24) };
    let animation: Animation | undefined;
    const settle = () => setSettled(target.eventId);
    const preference = () => { if (motion.matches) { animation?.cancel(); settle(); } };
    motion.addEventListener("change", preference);
    if (motion.matches) queueMicrotask(settle);
    else {
      animation = element.animate([{ transform: transform(origin) }, { transform: transform(destination) }],
        { duration: AGENT_POINTER_TRAVEL_MS, easing: "cubic-bezier(.2,.7,.2,1)" });
      animation.addEventListener("finish", settle, { once: true });
    }
    return () => {
      motion.removeEventListener("change", preference);
      animation?.removeEventListener("finish", settle);
      animation?.cancel();
    };
  }, [target.eventId, target.issuedAt, x, y]);

  if (!position) return null;
  const arrived = settled === target.eventId;
  const style = { "--tt-pointer-color": target.color, "--tt-pointer-ink": peerLabelInk(target.color) } as CSSProperties;
  const width = root.ownerDocument.documentElement.clientWidth;
  const left = position.point.x > (target.workerName ? width / 2 : width - 175);
  return <div className="tt-agent-pointer-layer" style={style}>
    {arrived && position.range.map((box, index) => <div key={index} className="tt-agent-pointer-highlight" aria-hidden="true"
      data-agent-pointer-selection={target.actorId} style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />)}
    <div ref={pointer} className="tt-agent-pointer" role="img" aria-label={`${target.name}${position.replaying ? " · edit replay" : ""}`}
      data-agent-pointer="" data-actor-id={target.actorId} data-worker-label={target.workerName ? "" : undefined}
      data-side={left ? "left" : undefined}
      data-replaying={position.replaying || undefined} data-event-id={target.eventId} data-action={target.action} data-phase={arrived ? "settled" : "travel"}
      style={{ transform: transform(position.point) }}>
      <svg width="17" height="19" viewBox="0 0 17 19" fill="currentColor" aria-hidden="true">
        <path d="M1 1 15 9l-6 1.3L6 17z" stroke="var(--tt-pointer-ink)" strokeWidth="1.15" strokeLinejoin="round" />
      </svg>
      <span title={target.name}>{target.workerName ?? target.name}{position.replaying ? " · edit replay" : ""}</span>
    </div>
  </div>;
}

export function AgentPointers({ root, targets }: { root: HTMLElement | null; targets: readonly AgentPointerTarget[] }) {
  if (!root || !targets.length) return null;
  const reading = targets.filter(target => target.action === "read").map(target => target.actorId).sort();
  return createPortal(targets.map(target => <AgentPointer key={target.actorId} root={root} target={target}
    readSlot={target.action === "read" ? reading.indexOf(target.actorId) : 0} />), root.ownerDocument.body);
}
