# TextText handoff

## Current work

Build 1371 is installed. Its quick installer Quit replay reproduced the **Keep editing** prompt on the restored test note. Mac unified logs at 01:13:17 show `selected-note` as the refusal stage (subsystem `app.texttext.mac`, category `dialog`).

- `df94e147` lets a verified clean native note close while sync connects and logs the save receipt outcome on refusal. Claude Fable 5.2 Low reviewed the change in save ordering that was considered and rejected. Focused collaboration and Mac lifecycle tests passed.
- Packaged renderer replay in headless WebKit with a stalled collaboration read reproduced `selected-note / pending` on 1371 and returned a durable Quit receipt on 1372. Both runs wrote zero checkpoints. A 1372-to-1372 comparison matched. Replay: `/private/tmp/texttext-1372-renderer-replay.cjs`. The remaining check is the native AppKit Quit in a signed-in, isolated Mac session.

- The [Mac reliability plan](plans/mac-reliability.md) and [prior ledger](plans/private-mac-beta-acceptance.md) retain the earlier workflow context.

## Blockers and known gaps

- **Second move/export:** 1363 passes first rename, hosted acknowledgment and home/reopen. Moving the same note again, then exporting, fails flush and leaves the editor in recovery. The hosted path remains the first renamed path; the local archive/checkpoint hold the second path and exact expected body. Evidence: `~/Library/Application Support/TextTextVerification/private-beta/1363/move-export-failure`. The suspected stale-path correction was discarded because the stricter browser test also passed shipped code. The extended native test also passes without reproducing the failure. Root cause remains unproven; the completed Astra review requires capturing the exact checkpoint diagnostic before reopening/quitting, then a regression that fails shipped code before another correction.
- Current preserved state is **673 conflicts / zero valid archive acknowledgments**, not the older 673-ack checkpoint. No automatic re-ack, deletion or migration. Calibrated conflict manifest: 1,348 files / 4,451,463 bytes, SHA-256 `41535cbd1033bffe975e031bbacd38d974ebe4971f99b56249bd84b626d1a341`; local per-file manifest is linked in the installed receipt. Prove old conflicts do not block normal new work.

## Deferred from this beta phase and operating references

- Retain wider blueprint work, physical drag, global hotkeys, expanded Spotlight coverage, query-result export, hookless/first-party host work and AccountSession consolidation in the backlog. No desired capability has been removed. Public Mac releases, Windows and Claude implementation tests remain paused. Account-wide automatic memory/shared-memory offering remains off.
- The owner authorizes reopening/operating required apps and routine setup without repeated click questions. Prevent concurrent/retrying sign-in sessions; verify visible dismissal. There is no fixed ten-working-day gate.
- Work on main; preserve the owner’s dirty `mac/Package.resolved` bytes, SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Preserve unrelated untracked files, prior test profiles, Finder domains and recovery copies. Never create another account, identity or tunnel.
- [Live project record](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=6ff8302b-a47e-4320-83f3-10df80c2536b), [existing changelog](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=f73442e3-0eae-41a9-8c90-2fa9c4b433b7), [reboot ledger](plans/reboot-acceptance.md), [product specification](plans/agent-notebook-product-spec.md). Use guarded writes; no duplicate records.
- Oracle operations use the [paired backup/deploy path](../release/oracle/README.md#paired-database-and-vault-backup). Earlier handoff history remains in Git (`a17f0ce1`, `f105457c`) and linked receipts rather than copied here.
