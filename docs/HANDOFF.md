# TextText handoff

## Current work

Finish the [agent notebook blueprint](plans/agent-notebook-blueprint-execution.md), [reboot acceptance](plans/reboot-acceptance.md) and [product specification](plans/agent-notebook-product-spec.md). The only content primitives are documents and recursive folders; designs present their contents, and subscriptions create ordinary files. The [live project record](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=6ff8302b-a47e-4320-83f3-10df80c2536b) is the durable working backlog. The similarly named saved-notebook fixture is not authoritative. Account-wide automatic memory is off; update the existing record with guarded commands.

The immediate work is caller-proven retirement of the obsolete Mac architecture following the [Claude crash review](reviews/2026-12-01-claude-crash-refactoring.md). Remove unused implementations while retaining canonical Finder, Share/import, pending bytes and every recovery format. Next architectural work includes account/session ownership, typed bridge dispatch and renderer-independent durability. The review’s stress-actor binary-bloat claim is unproven: those sources are compile-gated.

## Installed and deployed

- Oracle: `texttext-oracle-20261201T190301Z-960b43e`. Fresh route types and 5,611 unit tests passed for that web delivery; unchanged browser surfaces retain their prior qualification. This is not evidence for newer Mac changes.
- Mac: private **0.211 (1358)** is installed and closed. It passed the two reproduced cold-start corrections and actual cold sign-in/folder selection plus setup-URL cancellation. Retry completion was not established. [1358 receipt](verification/2026-12-01-private-mac-1358.md).
- Source after 1358: passive setup URLs (`b4f99514`), request coalescing/no pending Retry (`6384e1aa`), explicit runtime (`5aa4ff76`), card-title fallback (`7abbd7a6`), unused capture-worker retirement (`e193e004`), unused device-controller retirement (`261b2561`), canonical stable item links (`99a9d087`), resource-less repair and Quit cancellation (`fa7ab97b`), and old web-window deletion (`f105457c`). These are **not installed**. [Removal receipt](verification/2026-12-01-mac-legacy-web-window-retirement.md): 54 focused offscreen Swift tests and static agent contract check passed. Fresh isolated types passed at `261b2561`; the broader test run was canceled, not passed.

Source `2b339ed6` removes the uncalled legacy Finder registration/rebuild and remote Spotlight lifecycle (80 focused tests). The [bridge dispatch receipt](verification/2026-12-01-mac-bridge-dispatch.md) records the subsequent 111-operation inventory, unchanged supported routing and 77 focused tests. Both remain source-only; canonical Spotlight publishing remains open.

The [sign-in persistence correction](verification/2026-12-01-mac-auth-persistence.md) checks the authoritative credential before advertising Linked or updating CLI handoff, removes legacy workspace warming from new sign-ins, and sends actual cancellation to the Store Apple controller. Developer ID 55 focused tests and Store 36 focused tests passed. Source-only; no live authorization ran. The [sign-out correction](verification/2026-12-01-mac-signout-safety.md) waits for checked deletion, rejects stale-account logout and preserves unknown directories (60 Developer ID and 27 Store tests).

The [single sign-in owner](verification/2026-12-01-mac-signin-session-owner.md) unifies browser/Apple gate state, cancellation and provider exclusivity, including cancel on gate Close. Both edition-specific focused suites passed 59 tests. Source-only; broader account/root/connection ownership remains open.

## Desktop boundary and release gates

Repeated real authorization trials caused intrusive macOS consent UI. The owner repeatedly reported a sign-in box after attempted dismissal. At the explicit request to kill the app, TextText, Safari, the Safari viewer and authentication UI process were force-closed. Process absence is not visual proof of dialog dismissal. **Do not reopen those apps, run real sign-in or desktop/browser tests, or install through a workflow that launches the app.** Continue source and fake-session checks. Do not infer dismissal from enabled browser controls.

Claude Code/API/Artifact implementation tests and public Mac releases remain paused. The new Claude review was read-only and does not resume those tests. Windows is deferred. Shared-memory offering remains default-off pending the owner decision; no standing consent may be widened by project grants. [Shared-memory receipt](verification/2026-12-01-shared-memory-controls.md).

## Open acceptance

- Qualify and install a successor only when the desktop boundary permits it; recheck cold launch, Markdown OS opening, stable links, account switching, Finder, Share/import, canonical menus and recovery after the removals. Cold four-action setup and supported first-party rendered MCP host remain open.
- Source now handles renderer process death with an in-window native recovery view, queued-message rejection before authorization/dispatch and a [per-load bridge epoch](verification/2026-12-01-mac-page-bridge-lifetime.md), failed save-ticket cancellation and explicit session-retiring reopen ([receipt](verification/2026-12-01-mac-renderer-recovery.md)). Close still requires a real durability receipt; unacknowledged typing and installed recovery remain unverified. The [native mirror-policy runtime](verification/2026-12-01-mac-native-mirror-policy.md) now removes the editor-page dependency from Mac sync decisions in source (215 golden vectors and a signed hardened-runtime probe passed). Do not replace this with unconditional Quit or auto-reload before proving accepted and unacknowledged edit preservation. [Follow-through](plans/agent-notebook-blueprint-execution.md#mac-crash-review-follow-through).
- Adapt old pending/rejected QuickCapture recovery into the canonical framework. Source `1169924a` adds a [read-only recovery adapter](verification/2026-12-01-mac-capture-recovery-quarantine.md) to Recover older drafts (62 Swift and three recovery tests, fresh types and local bundle passed). Installed menu/export remains open. Retain originals and do not automatically retry unbound captures. Mirror conflicts, legacy browser drafts and rejected captures are distinct formats.
- Installed controls, query-view repeat identity/order and design-asset export, and floating-cursor geometry remain open. Installed 1356 verified real Codex passage progress, Stop retaining 3,200 characters, later human editing and Quit during a second stream retaining 4,000 characters with independent readback. [1356 receipt](verification/2026-12-01-private-mac-1356.md).
- Actual two-account Finder write/revocation, human save status, hot replacement, Shortcut capture/move/publish/unpublish and local recovery passed on prior builds. Temporary prior viewer access was revoked and the regular account restored. A separate 1358 cold-sign-in trial device still needs exact-identity cleanup; do not revoke by its reused display name. [1354/1355 receipt](verification/2026-12-01-private-mac-1354.md).
- Ten-working-day dogfood began December 1 and is unfinished. Keep the working project record in TextText; do not claim the duration from protocol tests.

Canonical capture hotkeys are now wired in source ([receipt](verification/2026-12-01-canonical-capture-hotkeys.md)); actual global keyboard and capture saves remain unverified. Retire the remaining uncalled legacy panel/drain graph without deleting old records.

Canonical Spotlight is now wired in source through a serialized, account/root-fenced publisher ([receipt](verification/2026-12-01-canonical-spotlight-publisher.md)). Actual OS query and invalidation acceptance remain open. The existing live project record includes prior lifecycle milestones through `f2cb1814`, with installed state and unfinished acceptance retained.

## Preserve and operations

Owner package pin SHA-256: `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Preserve unrelated dirty/untracked files, the demo Finder domain, both prior profile bases, handoffs, markers, pending writes and recovery copies. Current mirror journal has 673 preserved conflicts and 673 acknowledgments, zero outbox; this does not describe the separate rejected capture record.

Regular workspace: **My workspace**, with the existing [changelog](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=f73442e3-0eae-41a9-8c90-2fa9c4b433b7). Retain the disposable Mac acceptance folder, Share fixture and Shortcut until their remaining checks finish, then use recoverable Trash. Old seeded content is already in recoverable Trash. Never create another personal/test account for these checks.

Oracle is dedicated to TextText. Use the official deployment scripts and [paired SQL/vault backup](../release/oracle/README.md#paired-database-and-vault-backup). The old host/checklist are historical. [Archived handoff before compaction](https://github.com/tetrisgm/TextText/blob/f105457c/docs/HANDOFF.md) retains earlier delivery detail; use the ledgers and receipts rather than repeating it here.
