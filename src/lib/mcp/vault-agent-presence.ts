import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import { REPLAY_FIELD_LIMIT, REPLAY_RANGE_LIMIT, replayBaseline, type AgentEditReplayReceipt, type ReplayField } from "@/lib/collab/agent-edit-replay";
import { documentText } from "@/lib/collab/document";
import { colorForSub, type AgentSelectionState } from "@/lib/collab";
import { buildAgentPresence } from "@/lib/collab/agent-presence.server";
import { decodePresenceAwareness, encodePresenceAwareness } from "@/lib/collab/presence-awareness";
import { joinVaultPresence, leaveVaultPresence, readVaultCollaboration, updateVaultPresence } from "@/lib/store";
import type { VaultTextEdit } from "./vault-mutations";

export class VaultAgentPresenceAuthorizationError extends Error {}

export type VaultAgentReadTarget = Pick<VaultTextEdit, "field" | "start" | "end" | "expected_text"> & { if_match_hash: string };

export type VaultAgentPresenceContext = {
  root: string; workspaceId: string; itemId: string; actorUserId: string;
  /** Authenticated connection metadata, never tool arguments. */
  connectionName: string; connectionId?: string; ownerDisplayName?: string;
  subagent?: string;
  authorize: (path: string) => Promise<void>;
  role?: "viewer" | "editor";
  signal?: AbortSignal;
  passageStreamId?: string;
  onAuthorizationLost?: () => void;
  target?: { edit: VaultTextEdit; revision: string; onBaseline: (baseline: string) => void };
};

function editSelection(update: string, edit: VaultTextEdit, saved: boolean, onBaseline?: (value: string) => void) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(update, "base64"));
    const field: ReplayField = edit.field === "excerpt" ? "subtitle" : edit.field;
    const target = documentText(doc, field);
    const text = saved ? edit.replacement_text : edit.expected_text;
    const end = edit.start + text.length;
    if ((!saved && end !== edit.end) || edit.start < 0 || end > target.length || target.toString().slice(edit.start, end) !== text) return;
    const position = (index: number, association: number) =>
      Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(target, index, association))).toString("base64");
    if (onBaseline && target.length <= REPLAY_FIELD_LIMIT && edit.expected_text.length <= REPLAY_RANGE_LIMIT &&
        edit.replacement_text.length <= REPLAY_RANGE_LIMIT) onBaseline(replayBaseline(doc));
    return { selection: { field, anchor: position(saved ? end : edit.start, saved ? -1 : 0), head: position(end, -1) },
      start: position(edit.start, 0) };
  } finally { doc.destroy(); }
}

function presenceActor(context: VaultAgentPresenceContext, role: "viewer" | "editor") {
  const subagent = context.connectionId ? context.subagent : undefined;
  const scopedId = subagent ? JSON.stringify([context.connectionId, subagent]) : context.connectionId;
  const actor = buildAgentPresence({ userId: context.actorUserId, connectionName: context.connectionName, connectionId: scopedId }, {
    role, ownerDisplayName: context.ownerDisplayName,
  });
  if (!actor?.awareness) throw new Error("Agent attribution is unavailable.");
  return {
    ...actor,
    workerName: subagent,
    awareness: actor.awareness,
    color: subagent ? colorForSub(actor.clientId) : actor.color,
    userName: subagent ? `${actor.userName.slice(0, 118)} · ${subagent}` : actor.userName,
  };
}

function pointerEvent(actor: { clientId: string; workerName?: string }, action: "read" | "select" | "edit", selection?: AgentSelectionState) {
  return { actorId: actor.clientId, workerName: actor.workerName, eventId: randomUUID(), issuedAt: Date.now(), action, ...selection };
}

/** Presence is transient, mutations remain responsible for commit-time authorization. */
export async function startVaultAgentPresence(context: VaultAgentPresenceContext): Promise<{
  close(): Promise<void>;
  updateCaret(selection: AgentSelectionState): Promise<void>;
}> {
  context.signal?.throwIfAborted();
  await context.authorize("");
  const location = { root: context.root, workspaceId: context.workspaceId, itemId: context.itemId };
  const state = await readVaultCollaboration(location);
  if (!state) throw new Error("Item not found.");
  const actor = presenceActor(context, context.role ?? "editor");
  const decoded = decodePresenceAwareness(actor.awareness);
  // Separate session per operation: an earlier command's cleanup cannot remove a later peer.
  const session = randomUUID();
  const identity = { ...location, clientId: `p-${session}`,
    principal: `native-agent:${JSON.stringify([context.actorUserId, "AI agent", session])}`,
    epoch: state.epoch, awarenessClientId: decoded.clientId, sessionExpiresAt: Date.now() + 5 * 60_000,
    userName: actor.userName, color: actor.color, role: context.role ?? "editor", beforeCommit: context.authorize };
  // The browser only applies awareness whose identity matches its trusted row.
  const awareness = { ...decoded.state, user: { ...decoded.state?.user as Record<string, unknown>, clientId: identity.clientId, name: actor.userName, color: actor.color } };
  let clock = decoded.clock;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  let caret = context.target && state.revision === context.target.revision
    ? editSelection(state.update, context.target.edit, false, context.target.onBaseline)?.selection : undefined;
  const livePointer = context.connectionId && caret ? pointerEvent(actor, "select", caret) : undefined;
  const pulse = async () => {
    await context.authorize(state.relativePath);
    await updateVaultPresence({ ...identity, awareness: encodePresenceAwareness(decoded.clientId, ++clock,
      caret ? { ...awareness, selection: caret, ...(livePointer && { agentPointer: livePointer }) } : awareness) });
  };
  function queuePulse() {
    running = running.then(async () => { if (!stopped) await pulse(); }).catch(error => {
      if (error instanceof VaultAgentPresenceAuthorizationError) { context.onAuthorizationLost?.(); void close(); }
    });
    return running;
  }
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      void queuePulse().then(schedule);
    }, 10_000);
    timer.unref?.();
  };
  let closing: Promise<void> | undefined;
  const aborted = () => { void close(); };
  const close = () => {
    if (closing) return closing;
    stopped = true;
    if (timer) clearTimeout(timer);
    context.signal?.removeEventListener("abort", aborted);
    closing = (async () => {
      await running;
      // Cleanup cannot turn an acknowledged edit into an apparent failure.
      // Server leases expire after 30 seconds without a pulse, including process death.
      await leaveVaultPresence({ ...identity, beforeCommit: undefined }).catch(() => undefined);
    })();
    return closing;
  };
  await joinVaultPresence({ ...identity, ...(context.passageStreamId && { passageStreamId: context.passageStreamId }) });
  try {
    context.signal?.throwIfAborted();
    await pulse();
    context.signal?.throwIfAborted();
    context.signal?.addEventListener("abort", aborted, { once: true });
    schedule();
    return { close, updateCaret: async selection => {
      if (stopped || context.role === "viewer") return;
      caret = selection;
      await queuePulse();
    } };
  } catch (error) { await close(); throw error; }
}

export async function withVaultAgentPresence<T>(context: VaultAgentPresenceContext, action: () => Promise<T>): Promise<T> {
  const lease = await startVaultAgentPresence(context);
  try { return await action(); }
  finally { await lease.close(); }
}

/** A completed read or edit remains observable across the idle browser poll. */
export async function recordRecentVaultAgentActivity(context: VaultAgentPresenceContext & {
  revision: string;
  edit?: VaultTextEdit;
  baseline?: string;
  readTarget?: VaultAgentReadTarget;
}) {
  if (!context.connectionId || context.edit && context.edit.expected_text === context.edit.replacement_text) return;
  const location = { root: context.root, workspaceId: context.workspaceId, itemId: context.itemId };
  const saved = await readVaultCollaboration(location);
  if (!saved || saved.revision !== context.revision) return;
  const range = context.edit ? editSelection(saved.update, context.edit, true) : undefined;
  if (context.edit && !range) return;
  const replay: AgentEditReplayReceipt | undefined = context.edit && context.baseline && range ? {
    id: saved.revision, baseline: context.baseline, field: range.selection.field,
    start: range.start, end: range.selection.head,
    removed: context.edit.expected_text.length, inserted: context.edit.replacement_text.length,
  } : undefined;
  const role = context.edit ? "editor" : "viewer";
  const actor = presenceActor({ ...context, ownerDisplayName: undefined }, role);
  const target = context.readTarget;
  const selected = target && target.if_match_hash === saved.revision
    ? editSelection(saved.update, { ...target, replacement_text: target.expected_text }, false)?.selection
    : undefined;
  const action = context.edit ? "edit" : selected ? "select" : "read";
  const pointer = pointerEvent(actor, action, range ? { ...range.selection, anchor: range.start } : selected);
  const decoded = decodePresenceAwareness(actor.awareness);
  const kind = context.edit ? "edit" : "read";
  const hash = createHash("sha256").update(kind === "edit" ? actor.clientId : `read:${actor.clientId}`).digest("hex");
  const clientId = `p-${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20,32)}`;
  const userName = `${actor.userName} · ${action === "edit" ? "recent edit" : action === "select" ? "selected a passage" : "read this note"}`;
  const awareness = encodePresenceAwareness(decoded.clientId, decoded.clock, { ...decoded.state, agentPointer: pointer,
    ...(range && { selection: range.selection }),
    ...(replay && { agentEditReplay: replay }),
    user: { ...decoded.state?.user as Record<string, unknown>, clientId, name: userName, color: actor.color },
  });
  await joinVaultPresence({ ...location, clientId, epoch: saved.epoch, awarenessClientId: decoded.clientId,
    sessionExpiresAt: Date.now() + 16_000, userName, color: actor.color, role,
    principal: `native-agent:${JSON.stringify([context.actorUserId, kind === "edit" ? "Recent edit" : "Recent read", actor.clientId])}`,
    beforeCommit: context.authorize, recentActivity: { kind, revision: saved.revision, awareness },
  });
}
