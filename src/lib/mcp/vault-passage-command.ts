import { setTimeout as delay } from "node:timers/promises";
import type { WorkspaceToolInput } from "@/lib/ai/tools";
import { advanceVaultPassage } from "@/lib/store";
import { startVaultAgentPresence, VaultAgentPresenceAuthorizationError } from "./vault-agent-presence";

export async function executeVaultPassageCommand(args: WorkspaceToolInput<"write_passage">, context: {
  root: string;
  workspaceId: string;
  actorUserId: string;
  connectionId: string;
  connectionName: string;
  subagent?: string;
  authorize: (relativePath: string) => Promise<void>;
  signal?: AbortSignal;
}) {
  const cancellation = new AbortController();
  const signal = context.signal ? AbortSignal.any([context.signal, cancellation.signal]) : cancellation.signal;
  const command = {
    ...context, itemId: args.id, signal,
    start: args.start, end: args.end, expectedText: args.expected_text, replacement: args.replacement_text,
    baseRevision: args.if_match_hash, expectedPath: args.expected_path, idempotencyKey: args.idempotency_key,
  };
  const deadline = Date.now() + 8_000;
  let progress = await advanceVaultPassage(command);
  if (progress.state === "in_progress") {
    const lease = await startVaultAgentPresence({ ...command, passageStreamId: progress.streamId, onAuthorizationLost: () => cancellation.abort() }).catch(error => {
      if (signal.aborted || error instanceof VaultAgentPresenceAuthorizationError) throw error;
      // The text transport can recover from an unavailable presence lease.
      return null;
    });
    try {
      for (let step = 0; step < 63; step++) {
        if (progress.caret) await lease?.updateCaret(progress.caret);
        if (progress.state !== "in_progress" || Date.now() >= deadline) break;
        await delay(50, undefined, { signal });
        progress = await advanceVaultPassage(command);
      }
    } finally { await lease?.close(); }
  }
  const { caret: _caret, ...result } = progress;
  return { ...result, ...(result.state === "in_progress" && { retryAfterMs: 50 }) };
}
