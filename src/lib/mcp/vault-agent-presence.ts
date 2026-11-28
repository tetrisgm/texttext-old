import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import { documentText } from "@/lib/collab/document";
import type { AgentSelectionState } from "@/lib/collab";
import { buildAgentPresence } from "@/lib/collab/agent-presence.server";
import { decodePresenceAwareness, encodePresenceAwareness } from "@/lib/collab/presence-awareness";
import { joinVaultPresence, leaveVaultPresence, readVaultCollaboration, updateVaultPresence } from "@/lib/store";
import type { VaultTextEdit } from "./vault-mutations";

export class VaultAgentPresenceAuthorizationError extends Error {}

export type VaultAgentPresenceContext = {
  root: string; workspaceId: string; itemId: string; actorUserId: string;
  /** Authenticated connection metadata, never tool arguments. */
  connectionName: string; connectionId?: string; ownerDisplayName?: string;
  authorize: (path: string) => Promise<void>;
  role?: "viewer" | "editor";
  signal?: AbortSignal;
  onAuthorizationLost?: () => void;
};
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
  const actor = buildAgentPresence({ userId: context.actorUserId, connectionName: context.connectionName, connectionId: context.connectionId }, { role: context.role ?? "editor", ownerDisplayName: context.ownerDisplayName });
  if (!actor?.awareness) throw new Error("Agent attribution is unavailable.");
  const decoded = decodePresenceAwareness(actor.awareness);
  // Separate session per operation: an earlier command's cleanup cannot remove a later peer.
  const session = randomUUID();
  const identity = { ...location, clientId: `p-${session}`,
    principal: `native-agent:${JSON.stringify([context.actorUserId, "AI agent", session])}`,
    epoch: state.epoch, awarenessClientId: decoded.clientId, sessionExpiresAt: Date.now() + 5 * 60_000,
    userName: actor.userName, color: actor.color, role: context.role ?? "editor", beforeCommit: context.authorize };
  // The browser only applies awareness whose identity matches its trusted row.
  const awareness = { ...decoded.state, user: { ...decoded.state?.user as Record<string, unknown>, clientId: identity.clientId } };
  let clock = decoded.clock;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  let caret: AgentSelectionState | undefined;
  const pulse = async () => {
    await context.authorize(state.relativePath);
    await updateVaultPresence({ ...identity, awareness: encodePresenceAwareness(decoded.clientId, ++clock,
      caret ? { ...awareness, selection: caret } : awareness) });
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
  await joinVaultPresence(identity);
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

/** The saved caret expires on its own, without keeping a live session. */
export async function recordRecentVaultAgentCaret(context: VaultAgentPresenceContext & { edit: VaultTextEdit; revision: string }) {
  if (!context.connectionId || context.edit.expected_text === context.edit.replacement_text) return;
  const location = { root: context.root, workspaceId: context.workspaceId, itemId: context.itemId };
  const saved = await readVaultCollaboration(location);
  if (!saved || saved.revision !== context.revision) return;
  const doc = new Y.Doc();
  let selection: AgentSelectionState;
  try {
    Y.applyUpdate(doc, Buffer.from(saved.update, "base64"));
    const field = context.edit.field === "excerpt" ? "subtitle" : context.edit.field;
    const target = documentText(doc, field);
    const end = context.edit.start + context.edit.replacement_text.length;
    if (end > target.length || target.toString().slice(context.edit.start, end) !== context.edit.replacement_text) return;
    const pos = Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(target, end, -1))).toString("base64");
    selection = { field, anchor: pos, head: pos };
  } finally { doc.destroy(); }
  const actor = buildAgentPresence({ userId: context.actorUserId, connectionName: context.connectionName, connectionId: context.connectionId }, { role: "editor" });
  if (!actor?.awareness) return;
  const decoded = decodePresenceAwareness(actor.awareness);
  const hash = createHash("sha256").update(actor.clientId).digest("hex");
  const clientId = `p-${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20,32)}`;
  const userName = `${actor.userName} · recent edit`;
  const awareness = encodePresenceAwareness(decoded.clientId, decoded.clock, { ...decoded.state, selection,
    user: { ...decoded.state?.user as Record<string, unknown>, clientId, name: userName },
  });
  await joinVaultPresence({ ...location, clientId, epoch: saved.epoch, awarenessClientId: decoded.clientId,
    sessionExpiresAt: Date.now() + 12_000, userName, color: actor.color, role: "editor",
    principal: `native-agent:${JSON.stringify([context.actorUserId, "Recent edit", actor.clientId])}`,
    beforeCommit: context.authorize, recentEdit: { revision: saved.revision, awareness },
  });
}
