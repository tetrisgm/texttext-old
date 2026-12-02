# Repeated Mac document failure: adversarial review

Requested by the owner after repeated save/recovery failures on December 1, 2026. Independent read-only review by GPT-6.2 Astra at maximum reasoning effort. The reviewer inspected the source and preserved 1363 fixture evidence; it did not run the installed acceptance sequence. Review was bounded and concluded with the evidence gathered. No product change was authorized by a guessed cause.

**1363 failed move/export acceptance. The initiating error is not proven.** Local and hosted copies retained the expected note body. An ordinary move left the user unable to export or resume editing.

## Findings

1. The second move reached the local file and checkpoint, while the hosted item and baseline retained the previous path. That lag can be normal. A retained `intent.json` alongside the new projection/checkpoint narrows investigation to completion or replay, but cannot establish which call failed or whether a later attempt recreated the intent. `LocalVaultSharedEditing.swift:727` writes the checkpoint, rechecks replacement readability, and removes the intent.
2. The app possessed a more specific diagnostic than either alert displayed. `src/sync/engine/client.ts:667` records checkpoint failure metadata. `CollaborativeVaultEditor.tsx:550` includes it in Download recovery. It was not captured before the blocked app stopped. The export alert establishes only a failed save prerequisite; it does not prove an external edit or revoked access.
3. Both expanded regressions passed the shipped implementation that failed actual acceptance. The browser test simulates the native bridge. `ActiveRenameBridgeTests` disables file observation. Neither composes the real editor, native checkpoint store, file observation and native export. Their green results do not verify a correction.
4. A lagging hosted path does not sufficiently explain the block. Reset after detaching an editor can already fall back to the local path; the shipped editor passed the expanded browser test. The speculative path patch was correctly removed. The unresolved architectural concern is that rename can display the new file before the reopened editor proves it can complete its next checkpoint.
5. Clearing recovery records or weakening access fences is unsupported. All six examined replacement operations had separate operation directories and matching retained hashes. No conflict was recorded for this item. A transient observation race remains possible; registry corruption and the 673 historical conflicts are not established causes.

## Required next work

1. Reproduce the exact sequence on the installed app with file observation enabled and isolated input: rename, Home, reopen, move to parent, immediate native export. At the first failure, capture Download recovery **before** reopening or quitting. Correlate the failing operation, native error code, generation, paths and hashes with the intent. If this omits the native cause, add bounded per-item diagnostic metadata that survives restart and excludes document contents.
2. Make that trace into a regression that fails on `11bf3213`, then fix the first incorrect transition it demonstrates. If an already-applied write is rejected during replay, completion must be idempotent only after matching identity, generation, projection and current access. If the trace identifies an obsolete owner, correct the handoff instead. Preserve recursive folders/items, templates, local-file interoperability and revocation fences.
3. Require the corrected installed app to complete the full sequence, export exact archive bytes, accept another edit after reopening and converge independently on the same hosted ID, final path and body. Verify intent clearance and success alongside an unrelated historical conflict. Separately verify that a real same-item external edit or revoked access still triggers protection.

## Evidence and limits

- Installed failed candidate: 0.211 (1363), source `11bf3213`.
- Preserved fixture: `~/Library/Application Support/TextTextVerification/private-beta/1363/move-export-failure/`, including local archive, hosted readback, native checkpoint/intent, limited test logs and shipped-source calibration.
- The proposed stale-path production patch was discarded. Only expanded test coverage and the honest failed-candidate ledger were committed in `21bf917d`.
- No claim that the initiating defect is fixed, no new candidate, no recovery reset, no feature removal. Public Mac releases, Windows and Claude implementation tests remain paused.
