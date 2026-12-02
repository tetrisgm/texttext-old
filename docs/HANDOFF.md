# TextText handoff

## Current work

Finish the [active blueprint](plans/agent-notebook-blueprint-execution.md), preserving the agentic-notes vision: ordinary items and recursive folders only, templates as presentation, subscriptions producing ordinary files. The owner requested a [Fable finish-line review](reviews/2026-12-01-fable-private-beta-finish-line.md) after repeated scope expansion. Use the [fixed private-beta acceptance phase](plans/private-mac-beta-acceptance.md): land tested changes, fix the sibling-window blocker, freeze one candidate, run its 14 lines once. No broad refactoring or new features during that pass. This phase does not erase the wider objective or authorize removals/privacy decisions.

- Installed Mac: **0.211 (1361)**, open and usable, signature verified. [Installed receipt](verification/2026-12-01-private-mac-1361.md): real renderer and app-restart capture recovery, Quit refusal, one stable saved item with hosted readback, explicit cancellation and byte-identical save-panel export passed. Completed capture fixtures were canceled or recoverably Trashed. These do not credit a later candidate.
- Source after 1361: `b3c2e76e` typed eight-operation recovery handler (21 focused Developer tests, actual WK bridge and seven Store tests passed); `b76f4b1c` bounded three-path account preview with full recovery access (rendered regression passed). Sibling-owner handoff correction is current work.
- Oracle unchanged: `texttext-oracle-20261201T190301Z-960b43e`; its 5,611 tests and route checks prove that delivery only.

## Blockers and known gaps

- **Sibling open/close:** B opening X owned by A focuses A but leaves B in false recovery/unsaved state, blocking navigation/Close. Fix successful owner handoff and never-opened session retirement; dirty B must still refuse unsafe navigation. Reproduce and qualify on the frozen successor.
- Current preserved state is **673 conflicts / zero valid archive acknowledgments**, not the older 673-ack checkpoint. No automatic re-ack, deletion or migration. Calibrated conflict manifest: 1,348 files / 4,451,463 bytes, SHA-256 `41535cbd1033bffe975e031bbacd38d974ebe4971f99b56249bd84b626d1a341`; local per-file manifest is linked in the installed receipt. Prove old conflicts do not block normal new work.
- The [14-line candidate pass](plans/private-mac-beta-acceptance.md) is pending on the successor. Do not mix build receipts into a passing candidate count. Missing release attestations and wider onboarding/host/privacy requirements remain explicit.

## Deferred from this beta phase and operating references

- Retain wider blueprint work, physical drag, global hotkeys, expanded Spotlight coverage, query-result export, hookless/first-party host work and AccountSession consolidation in the backlog. No desired capability has been removed. Public Mac releases, Windows and Claude implementation tests remain paused. Account-wide automatic memory/shared-memory offering remains off.
- The owner authorizes reopening/operating required apps and routine setup without repeated click questions. Prevent concurrent/retrying sign-in sessions; verify visible dismissal. There is no fixed ten-working-day gate.
- Work on main; preserve the owner’s dirty `mac/Package.resolved` bytes, SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Preserve unrelated untracked files, prior test profiles, Finder domains and recovery copies. Never create another account, identity or tunnel.
- [Live project record](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=6ff8302b-a47e-4320-83f3-10df80c2536b), [existing changelog](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=f73442e3-0eae-41a9-8c90-2fa9c4b433b7), [reboot ledger](plans/reboot-acceptance.md), [product specification](plans/agent-notebook-product-spec.md). Use guarded writes; no duplicate records.
- Oracle operations use the [paired backup/deploy path](../release/oracle/README.md#paired-database-and-vault-backup). Earlier handoff history remains in Git (`a17f0ce1`, `f105457c`) and linked receipts rather than copied here.
