# Preserved capture recovery in the canonical Mac app

Source-only follow-up to `704bf0b2`. The old QuickCapture recovery action had no canonical menu caller; retaining its codecs alone did not provide usable access.

## Behavior

The existing File → Recover older drafts action now includes read-only copies of old pending and rejected capture JSON alongside the original browser drafts. Known active, legacy and configured group state locations are considered; isolated or development profiles are restricted to their own base. Equivalent locations are deduplicated, but divergent pending/rejected copies remain distinct. Only the known capture subdirectories are read; credentials and other state files are excluded.

Native reads and serialization run off the UI thread. Root/account changes, a newer request or shutdown fence a delayed presentation. Reopening the read-only recovery window refreshes native capture files; its Read again action refreshes browser drafts using the existing snapshot. Raw records, unfamiliar fields and original workspace identity remain in the recovery download. Plain text previews use inert text nodes. Failed reads, symlinks and size/count limits leave originals untouched and report that copies remain on this Mac. An unreadable browser source cannot hide separately readable native captures; a partial download records that warning.

No capture is retried, deleted, acknowledged, migrated or uploaded. No writer, legacy SQL filer, credential or network transport is installed in this reader. Canonical retry/import remains an explicit later action with verified destination ownership; this change provides safe access and export rather than silently assigning old captures to the current account.

## Checks

- 62 focused Swift tests passed, zero failures, including three new read-only capture tests and StateStore isolation. Fixtures prove exact divergent raw copies, unchanged source files, no missing-directory creation, credential exclusion, symlink refusal, preserved future formats and untouched oversized originals. The script payload is base64 encoded and does not interpolate captured HTML. Command: `swift test --package-path mac --disable-automatic-resolution --filter 'LegacyCaptureRecoveryTests|StateStoreLocationTests|AccountGateStartupTests|FileProviderStatusMonitorTests|OpenFileHandlerTests'`. Log: `/private/tmp/texttext-capture-recovery-swift.log`.
- Three Vitest recovery tests passed: raw-copy export/merge, original link input, unfamiliar formats and byte limits. Log: `/private/tmp/texttext-capture-recovery-node.log`.
- The complete local UI bundle built into `/private/tmp/texttext-recovery-bundle-ZrzOXu`, without launching a browser. Fresh isolated route type generation and TypeScript passed; log `/private/tmp/texttext-recovery-types.log`, snapshot path in `/private/tmp/texttext-recovery-types-path`.
- `git diff --check` passed. Owner package pin unchanged at `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. Checks are terminal. Two initial test-setup commands used the wrong working directory; their file writes failed. The final commands above used the actual new test files and are the reported qualification.

Installed 1358 stays closed and does not include this change. Actual menu/export operation and light/dark rendering have not been physically checked under the current desktop boundary. The existing Canvas/CanvasText recovery styles are retained. Full recovery unification and native durability remain open; this receipt does not qualify those broader requirements.
