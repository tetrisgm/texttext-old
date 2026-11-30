# TextText handoff

Start with the [reboot plan](plans/texttext-reboot.md), [acceptance ledger](plans/reboot-acceptance.md) and [file workspace audit](plans/file-workspace-product-audit.md). The disposable project board is in **Saved project notebook → TextText reboot remaining work**. Use an existing card for a verified milestone. The regular Mac profile opens **My workspace**, which holds the [project changelog](https://texttext.app/vault/d792b082-9b7c-4b1b-a145-ab39eb77272a?item=f73442e3-0eae-41a9-8c90-2fa9c4b433b7). Use the retained test identities for acceptance. The operator does not need a personal TextText account.

## Current product

The workspace contains folders and documents. A saved design controls how a folder presents its immediate children. A subscription produces ordinary files beside the source. Keep, editing, moving and Trash operate on the same story ID. Read status belongs to each viewer. A page promoted into a folder retains its original ID and links. Oracle runs `e98df02e`. Signed private Mac build 1341 includes the startup navigation fix in `15e7223e` and passed Back and Quit while a separate process held a document lease. The earlier installed build 1340 passed connected page nesting followed by editing a separate folder introduction. The app, Finder and agents use the same recursive folder inventory. Read the [implementation and operating boundaries](plans/file-workspace-product-audit.md#recursive-workspace-follow-up), [startup navigation checks](verification/2026-11-30-native-startup-navigation.md), [page nesting checks](verification/2026-11-29-page-nesting-and-introduction.md) and [release receipt](verification/2026-11-29-folder-workspace-cutover.md).

The [agent notebook specification](plans/agent-notebook-product-spec.md) covers install, account-wide project memory and teaching. Use the [delivery ledger](plans/reboot-acceptance.md#agent-notebook-release-checks) for clean Codex profiles, live agents, board handoff, collaboration and external document editors. The [previous handoff](https://github.com/tetrisgm/TextText/blob/98f04b75/docs/HANDOFF.md) retains the earlier implementation and delivery history.

## Open acceptance and owner gates

- Keep Claude Code, Claude API and Artifact tests paused until the owner resumes them. Public Mac release also requires explicit authorization. Windows is deferred.
- Installed **Ask assistant → Connect Codex** passed on private Mac 1340 with the remembered browser account. A native assistant edit passed independent hosted readback. [Receipt](verification/2026-11-30-native-codex-connect.md). Actual first-party chat-host rendering still needs a supported client connected to TextText.
- Oracle is dedicated to TextText. Use the project deploy scripts. The daily dump covers SQL. For a restorable copy of the documents and their authorization and recovery state, take the documented paired backup. [Operations guide](../release/oracle/README.md#paired-database-and-vault-backup)

## Preserve

The owner’s Mac package pin has SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Leave owner changes, untracked probes and caches, the demo Finder domain, pending writes and recovery copies intact. The old Oracle host and October release checklist are historical.

## Workspace cleanup

November 30: moved the five seeded folders and their 666 demo/test documents to recoverable hosted Trash. Moved the existing changelog to the root with its identity preserved. Hosted inventory verified zero folders and one document. After restart, the local mirror and installed Mac workspace showed the same single root document. Opening it and returning to Workspace home worked on build 1341. The five local demo folders remain in the [cleanup recovery run](verification/2026-11-30-native-startup-navigation.md).
