# External progressive passage edit: recommended design

**Recommendation:** add one new re-callable MCP/CLI tool, `write_passage`, that takes the complete replacement and commits it as a sequence of durable chunks through a refactored `openLivePassage` core. Do not add a flag to `update_item`; its one-final-edit contract should stay intact. I read the code only; nothing was run.

## What exists and what blocks reuse

- **Writer:** `src/lib/ai/live-passage.server.ts:10` has the right mechanics (Yjs anchors outside the passage, exact-content check per chunk, epoch fence, 3 revision retries, `beforeCommit` authorization, caret after commit).
- **Three blockers in it:**
  - It is owner-only (`workspace.ownerId !== userId`, lines 20 and 42); external agents need the `context.authorize(itemId, path, false)` callback that `vault-mutations.ts:143` uses.
  - Each chunk uses `operationId: randomUUID()` (line 84), so it cannot be resumed or deduplicated across requests.
  - It buffers until 48 characters (line 63), which a paced caller must be able to bypass.
- **Idempotency primitive:** `collab/document.ts:382` skips a mutation whose `operationId` is already in the document's applied-operations map. That is the durable chunk ledger; no new ledger is needed.
- **Presence:** `startVaultAgentPresence` (`mcp/vault-agent-presence.ts:66`) already gives an attributed session, a 10s pulse, `updateCaret`, `onAuthorizationLost` and abort cleanup.
- **Gaps:**
  - `vault-tools.ts` threads no `AbortSignal`.
  - No human Stop exists for external agents; `AddAgentPopover.tsx:165` tells people to stop the agent in its own client.

## Tool contract

`write_passage` (MCP tool and `texttext` CLI command, same workspace command):

```
in:  id, start, end, expected_text, replacement_text (<= 12,000 UTF-16 units),
     if_match_hash, idempotency_key (required), pace?: "typed" | "fast"
out: state: "in_progress" | "completed" | "stopped" | "interrupted",
     applied_chars, total_chars, revision,
     reason?: "stopped_by_person" | "passage_changed" | "document_reset" | "access_changed",
     retry_after_ms?   (only with in_progress)
```

- **Field:** body only, matching the writer. Titles and excerpts stay on `update_item`.
- **Re-call is resume:** the client repeats the identical call until the state is terminal. There is no cursor for the client to hold, so a lost response needs no special handling.
- **Time budget:** each call runs at most 40s (the command route has `maxDuration = 60`), then returns `in_progress`. At about 200 chars/s, edits up to roughly 8,000 characters finish in one call.
- **Provider independence:** any MCP client can use it, since it is a plain tool call with a loop instruction in the description. If the client sends a `progressToken`, emit `notifications/progress` after each commit, counting committed characters only.
- **Scopes:** same gate as `update_item` with `text_edit`. Add it to `agent-command-access.ts` and to the item-agent allowance beside `update_item`.

## Durable state

- **Identifiers:**
  - `streamId = sha256(userId, "write_passage", idempotency_key)`
  - chunk operation = `sha256(streamId, index)`
  - stop marker = `sha256(streamId, "stop")`
- **One new table, `vault_passage_streams`** (modelled on `vaultFolderMoves`, `schema.ts:302`): `workspaceId, streamId` (primary key), `requestHash, itemId, epoch, startAnchor, endAnchor, createdAt`. The row is immutable and written before chunk 0, so it cannot diverge from the document.
- **Progress is derived, never stored:** applied count is the longest run of chunk operation ids present in the document, verified by checking the text at the start anchor equals that prefix of `replacement_text`.
- **Chunking is deterministic** from `replacement_text` (grapheme-safe via `Intl.Segmenter`, word-boundary preferred, 48 to 80 units), so a resumed call produces the same boundaries.
- **Same key, different arguments:** rejected by `requestHash`.
- **Lost ack on a chunk:** the retry hits the applied-operations check and is a no-op, so no text is duplicated.

## Stop, revocation, people, epochs

- **Human Stop:** a new action on the existing vault item route, open to anyone with edit rights on the item. It writes the stop marker as an empty audited mutation. Each chunk mutation carries `refuseIfOperation: stopId`, checked in the same transaction as the insert (about five lines beside `document.ts:382`). An in-process `AbortController` keyed by `streamId` is only the fast path.
- **What Stop means:** it stops TextText writes, not the agent's model.
  - Accepted chunks stay.
  - The state is `stopped` permanently for that key.
  - The result text tells the agent a person stopped it and not to rewrite the passage unless asked.
  - UI copy: "Stopped. Kept N characters."
  - Removing the connection remains the only hard stop.
- **Known consequence of reuse:** chunk 0 replaces the entire original passage (line 87), so Stop mid-stream leaves a truncated replacement and the original is only in history. I would keep this for parity with the in-app path, trim the common prefix and suffix so only the changed middle is typed, and make the stopped state offer history restore.
- **Revocation:** `authorize` runs under the commit lock on every chunk, so the worst case is one more chunk. Presence loss triggers `onAuthorizationLost`, which aborts the loop.
- **Concurrent people:** edits elsewhere merge through the existing three retries. An edit inside the passage fails the exact-content check and ends the stream as `interrupted: passage_changed`. Keep this strict; a person typing in the passage is an implicit Stop.
- **Epoch change:** anchors are invalid, so the stream ends as `interrupted: document_reset` and the agent must `read_item` and issue a new guarded edit.
- **Client disconnect:** thread `request.signal` through `vault-tools.ts`; the stream pauses at a chunk boundary and stays resumable.

## Honest simulation versus real tokens

- **What this is:** the agent already holds the full text; the server chooses the cadence. Every visible character is a real, attributed, durable commit, and the caret is published only after its commit.
- **Honest labels:** "Claude is writing".
- **Dishonest, so excluded:**
  - "generating" or "thinking" labels
  - animating uncommitted text
  - progress that counts anything but commits
  - a Stop that claims to halt the model
- **Client smoothing:** `AgentEditReplay.tsx` may animate graphemes inside an already committed chunk.
- **Real provider deltas:** these stay on the in-app path, which calls the same core. An external true-delta variant (growing `replacement_text` with `final: false`) is possible later but weakens the request hash; leave it out of v1.

## Phases

1. **Core refactor.** Extract `openPassageWriter({location, actorUserId, actorType, authorize, operationIdFor, anchors, refuseIfOperation, flush, signal, onCaret})`; `openLivePassage` becomes a thin owner wrapper. Existing `ai-route` and `ai-selection-live` tests must pass unchanged.
2. **Tool.** Table and migration, `write_passage` in `tools.ts` and `vault-tools.ts`, signal threading, pacing loop, presence with `agentStream: {id, applied, total}` in awareness, CLI loop.
3. **Stop.** Stop action, `refuseIfOperation`, Stop control on the agent's cursor chip (read `DESIGN.md` first), stopped copy.
4. **Docs.** `llms.txt`, `openapi.json`, `agent-connect.ts` instruction, changelog entry.

## Tests and acceptance

| Case | Pass condition |
|---|---|
| Uninterrupted 4,000-char edit | Final body equals a single `update_item` result byte for byte; commits = chunk count + retries, retries ≤ 3 per chunk |
| Kill after any chunk k, re-call | 0 duplicated and 0 missing characters, for every k |
| Replay a committed chunk | Revision unchanged, no new audit row |
| Stop | At most 1 chunk commits after the marker; all later calls return `stopped`; applied text intact |
| Revocation mid-stream | At most 1 chunk after revocation; `access_changed` |
| Human edit inside passage | `interrupted`, 0 agent writes after it; human text intact |
| Human edit elsewhere | Stream completes; both edits present |
| Epoch bump | `interrupted: document_reset`; 0 writes in the new epoch |
| Same key, different text | Rejected; 0 writes |
| Caret | Never ahead of committed text; presence gone within 30s of a terminal state |
| Audit | One `action_audit` row per committed chunk, `actorType: external_agent` |
| Budget | No call exceeds 45s; 12,000 chars completes in at most 2 calls |

## Not verified

- Whether the applied-operations map is ever pruned. If it is, resume and Stop need the table to carry more.
- Whether an empty mutation with only an `operationId` commits and audits.
- How fast browsers receive presence and document updates; that sets how smooth the typing looks.
- Whether about 190 commits and audit rows for a 12,000-char edit is acceptable volume; if not, raise the chunk size.