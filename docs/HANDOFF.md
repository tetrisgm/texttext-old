# TextText handoff

Start with the [reboot plan](plans/texttext-reboot.md), [acceptance ledger](plans/reboot-acceptance.md) and [file workspace audit](plans/file-workspace-product-audit.md). The disposable project board is in **Saved project notebook → TextText reboot remaining work**. Use an existing card for a verified milestone. The regular Mac profile opens **My workspace**, which holds the [project changelog](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=f73442e3-0eae-41a9-8c90-2fa9c4b433b7). Use the retained test identities for acceptance. The operator does not need a personal TextText account.

## Current product

The workspace contains folders and documents. A saved design controls how a folder presents its immediate children. A subscription produces ordinary files beside the source. Keep, editing, moving and Trash operate on the same story ID. Read status belongs to each viewer. A page promoted into a folder retains its original ID and links. Oracle serves `7370bba6` and passed [hosted notebook, Activity, views, checkout and collaboration verification](verification/2026-12-01-web-notebook-release.md). Shared project memory remains off. Signed private Mac 1343 still uses `1cac4e15`. The [hosted reboot audit](verification/2026-11-30-reboot-workspace-audit.md) passed writing, immediate page promotion, folder introductions and design, move, rename, Trash, restore and Cmd-K. Earlier signed installations passed [Back and Quit under lease contention](verification/2026-11-30-native-startup-navigation.md) and [connected page nesting and introduction editing](verification/2026-11-29-page-nesting-and-introduction.md). The app, Finder and agents use the same recursive workspace inventory. [Operating boundaries](plans/file-workspace-product-audit.md#recursive-workspace-follow-up)

The [agent notebook specification](plans/agent-notebook-product-spec.md) covers install, account-wide project memory and teaching. Use the [delivery ledger](plans/reboot-acceptance.md#agent-notebook-release-checks) for clean Codex profiles, live agents, board handoff, collaboration and external document editors. The [previous handoff](https://github.com/tetrisgm/TextText/blob/98f04b75/docs/HANDOFF.md) retains the earlier implementation and delivery history.

## Open acceptance and owner gates

- Keep Claude Code, Claude API and Artifact tests paused until the owner resumes them. Public Mac release also requires explicit authorization. Windows is deferred.
- Installed **Ask assistant → Connect Codex** passed on private Mac 1340 with the remembered browser account. A native assistant edit passed independent hosted readback. [Receipt](verification/2026-11-30-native-codex-connect.md). Actual first-party chat-host rendering still needs a supported client connected to TextText.
- The [physical 1343 workflow](verification/2026-11-30-installed-mac-reboot-workspace.md) passed writing, promotion, child creation, saved design, move and rename, Trash and restore, Cmd-K, native Codex editing, and fresh-process reopen. It reproduced a delayed editor and preview for a new folder introduction. The native mirror-read fix passed regression checks. The signed 1345 candidate includes that fix. Its [launch check](verification/2026-12-01-hosted-project-memory-release.md#hosted-project-memory-release) needs refreshed Developer ID provisioning profiles for the current login certificate before installation and physical retest.
- Oracle is dedicated to TextText. Use the project deploy scripts. The daily dump covers SQL. For a restorable copy of the documents and their authorization and recovery state, take the documented paired backup. [Operations guide](../release/oracle/README.md#paired-database-and-vault-backup)

## Preserve

The owner’s Mac package pin has SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Leave owner changes, untracked probes and caches, the demo Finder domain, pending writes and recovery copies intact. The old Oracle host and October release checklist are historical.

## Workspace cleanup

November 30: moved the five seeded folders and their 666 demo/test documents to recoverable hosted Trash. Moved the existing changelog to the root with its identity preserved. Hosted inventory verified zero folders and one document. After restart, the local mirror and installed Mac workspace showed the same single root document. Opening it and returning to Workspace home worked on build 1341. The five local demo folders remain in the [cleanup recovery run](verification/2026-11-30-native-startup-navigation.md). The three later Mac walkthrough folders are in hosted Trash. Their stale Mac mirror copies are retained separately, and the reopened workspace again shows only the changelog. [Walkthrough receipt](verification/2026-11-30-installed-mac-reboot-workspace.md)

## Blueprint project record

The [live TextText reboot project](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=6ff8302b-a47e-4320-83f3-10df80c2536b) was created and independently read on December 1. Its repository identity is GitHub numeric ID `1286514238`, verified through the GitHub API. Account-wide memory is off, so explicit guarded document updates are used. This begins actual project use; the ten-working-day acceptance and moving the full handoff remain open. Installed 1343 convenience `new` still tried the removed note category; canonical `do create_item` saved to root. Verify the newer CLI before closing that discrepancy.
