# TextText handoff

## Current work

Build 1377 is installed. A new edit to the recovered December test note survived immediate Cmd-Q and reopening exactly once. The Mac recorded no checkpoint failure or blocking dialog. This replay exercised local durability through Quit and restart.

- `df94e147` fixes the false **Keep editing** prompt while a clean note restores. The packaged renderer replay with a stalled collaboration read fails on 1371 and passes on 1372 without writing a checkpoint. Replay: `/private/tmp/texttext-1372-renderer-replay.cjs`.
- `960fa9bd` lets Quit preserve an acknowledged capture draft. On signed 1375, immediate Quit after entering a disposable Unicode draft produced no refusal. After restart, File → Recover unfinished captures restored the exact draft. An isolated injected recovery-write failure still refused Quit and kept the form intact.
- `c7f82989` pairs blocking sheets with a privacy-safe diagnostic, and `c97587be` verifies overlap and lost acknowledgments in six sync-engine clients. Physical multi-machine convergence remains pending.
- A private signed native stress actor accepted an offline edit on the disposable December fixture, survived a forced restart, reconnected, and read the exact edit once alongside the prior hosted addition. An independent hosted read and normal installed app reopening agreed. Receipt: `~/Downloads/.TextTextStress20261010/mac-app-1375-recovery-1796206991`.
- On 1376, the disposable December fixture moved to Trash and was restored through the native UI. The hosted read matched the original item ID, path, title and full document. The lost-acknowledgment case is covered separately by the engine regression in `63fdd44c`.
- On 1376, the disposable note moved into the nested folder, was reopened after hosted acknowledgment, then moved back and exported through the native save panel. The final hosted path and full exported document matched, with no dialog, export or checkpoint errors. The earlier 1363 failure remains archived in the [prior ledger](plans/private-mac-beta-acceptance.md).
- The [Mac reliability plan](plans/mac-reliability.md) and [prior ledger](plans/private-mac-beta-acceptance.md) retain the earlier workflow context.

- On installed 1377, the authenticated CLI appended to the recovered December note while the native editor was mounted. The editor showed the incoming edit, accepted a new local edit, and quit immediately without a refusal. The new Mac edit was present locally before restart and reached the same hosted item after restart. Full local and hosted Markdown matched, with each new marker exactly once. This was a live two-client handoff.

- On installed 1377, the Mac editor and an independent signed-in Chrome editor both stayed open on the recovered test item while the CLI appended. Mac and web edits then landed on the same item. Both editors showed all three markers. Mac Quit and browser shutdown were clean, and an independent hosted read matched the full local Markdown with each marker exactly once. These staggered edits exercise live multi-client synchronization. A collision where all writers have unacknowledged edits simultaneously remains open.

- On installed 1377, Chrome buffered an offline edit while the Mac edited and quit and the CLI advanced the hosted note. The independent read before reconnect had the CLI marker and neither pending marker. Chrome reconnected without a reload, and the reopened Mac and Chrome editor then showed all three. The full local and hosted Markdown matched with each marker exactly once. This covers delayed concurrent delivery. Same-span replacement during a native checkpoint remains open.

## Blockers and known gaps

- On installed 1377, Chrome and Mac replaced the same selected span while Chrome was offline. Reconnect produced a truncated combination in both editors, and Quit accepted it. The source fix sends the complete selected replacement to the shared document. The two-peer regression retains both exact replacements with either merge order. Signed Mac and deployed web replay pending.

- **Priority: cross-client checkpoint refusal on 1376.** The authenticated MacBook Air CLI and hosted web editor wrote the disposable December fixture, then the installed Mac editor replaced a span. Quit showed **Keep editing**. At 03:10:14 the native checkpoint logged `replacement-review`, epoch 2, sequence 2, generation 28. Quit then logged `selected-note / storage-unavailable`. The dialog was dismissed and the pending edit was left open for recovery. Reproduce in isolation, fix the replacement reconciliation without weakening its checks, then verify exact convergence and clean Quit across all three surfaces.
  - Saving the recovery copy retained the three client markers exactly once. The original pack and earlier hosted read lacked the Mac marker after recovery. The copy remains in the test folder.
  - Signed 1377 includes replacement stage diagnostics (`2c6409b3`) and a bounded retry for workspace contention (`6e3968c3`). Installed health observed the Finder provider. The remaining warnings were missing release attestation and workflow receipts. Multi-client convergence under overlap remains open.
  - An isolated fault-injection prototype confirmed the pre-swap race can return a retryable change while leaving the external file intact. Claude Fable 5.2 Low found gaps in restart recovery and compatibility with older clients. The prototype was withdrawn. A fix must leave the original intent recoverable and distinguish a proven pre-swap refusal from a write that may already have reached disk.

- Current preserved state is **673 conflicts / zero valid archive acknowledgments**, not the older 673-ack checkpoint. No automatic re-ack, deletion or migration. Calibrated conflict manifest: 1,348 files / 4,451,463 bytes, SHA-256 `41535cbd1033bffe975e031bbacd38d974ebe4971f99b56249bd84b626d1a341`; local per-file manifest is linked in the installed receipt. Prove old conflicts do not block normal new work.

## Deferred from this beta phase and operating references

- Retain wider blueprint work, physical drag, global hotkeys, expanded Spotlight coverage, query-result export, hookless/first-party host work and AccountSession consolidation in the backlog. No desired capability has been removed. Public Mac releases, Windows and Claude implementation tests remain paused. Account-wide automatic memory/shared-memory offering remains off.
- The owner authorizes reopening/operating required apps and routine setup without repeated click questions. Prevent concurrent/retrying sign-in sessions; verify visible dismissal. There is no fixed ten-working-day gate.
- Work on main; preserve the owner’s dirty `mac/Package.resolved` bytes, SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Preserve unrelated untracked files, prior test profiles, Finder domains and recovery copies. Never create another account, identity or tunnel.
- [Live project record](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=6ff8302b-a47e-4320-83f3-10df80c2536b), [existing changelog](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=f73442e3-0eae-41a9-8c90-2fa9c4b433b7), [reboot ledger](plans/reboot-acceptance.md), [product specification](plans/agent-notebook-product-spec.md). Use guarded writes; no duplicate records.
- Oracle operations use the [paired backup/deploy path](../release/oracle/README.md#paired-database-and-vault-backup). Earlier handoff history remains in Git (`a17f0ce1`, `f105457c`) and linked receipts rather than copied here.
