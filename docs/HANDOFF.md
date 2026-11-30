# TextText handoff

Start with the [reboot plan](plans/texttext-reboot.md), [acceptance ledger](plans/reboot-acceptance.md) and [file workspace audit](plans/file-workspace-product-audit.md). The disposable project board is in **Saved project notebook → TextText reboot remaining work**. Use an existing card for a verified milestone. The owner’s changelog lives in **My workspace → Notes**. [Owner changelog](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=f73442e3-0eae-41a9-8c90-2fa9c4b433b7)

## Current product

The workspace contains folders and documents. A saved design controls how a folder presents its immediate children. A subscription produces ordinary files beside the source. Keep, editing, moving and Trash operate on the same story ID. Read status belongs to each viewer. A page promoted into a folder retains its original ID and links. Oracle and signed private Mac build 1339 are at `e98df02e`. The app, Finder and agents use the same recursive folder inventory. Read the [implementation and operating boundaries](plans/file-workspace-product-audit.md#recursive-workspace-follow-up), [page nesting checks](verification/2026-11-29-page-nesting-and-introduction.md) and [release receipt](verification/2026-11-29-folder-workspace-cutover.md).

The [agent notebook specification](plans/agent-notebook-product-spec.md) covers install, account-wide project memory and teaching. Use the [delivery ledger](plans/reboot-acceptance.md#agent-notebook-release-checks) for clean Codex profiles, live agents, board handoff, collaboration and external document editors. The [previous handoff](https://github.com/tetrisgm/TextText/blob/98f04b75/docs/HANDOFF.md) retains the earlier implementation and delivery history.

## Open acceptance and owner gates

- Unlock the physical Mac to repeat connected **Add subpage** in installed build 1339. The previous installed run exposed a mismatch between the local editor projection and hosted revision. The fixed revision passed the native checkpoint and external-edit tests plus the live web flow. The Mac locked before the click on 1339. Use the retained disposable workspace and restore the owner app afterwards. [Exact test and receipt](verification/2026-11-29-page-nesting-and-introduction.md)

- Keep Claude Code, Claude API and Artifact tests paused until the owner resumes them. Public Mac release also requires explicit authorization. Windows is deferred.
- Normal **Ask assistant → Connect Codex** in the installed Mac app needs browser authorization for its private Codex profile. The bundled helper passed a real read and guarded edit. Actual first-party chat-host rendering needs a supported client connected to TextText. The reference host and browser fallback have separate receipts. [Remaining setup and acceptance](plans/reboot-acceptance.md#owner-gates-and-next-checks)
- Oracle is dedicated to TextText. Use the project deploy scripts. The daily dump covers SQL. For a restorable copy of the documents and their authorization and recovery state, take the documented paired backup. [Operations guide](../release/oracle/README.md#paired-database-and-vault-backup)

## Preserve

The owner’s Mac package pin has SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Leave owner changes, untracked probes and caches, the demo Finder domain, pending writes and recovery copies intact. The old Oracle host and October release checklist are historical.
