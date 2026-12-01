# Retire the legacy Mac capture runtime

Source follow-up to `bede9f08`. Installed private 1358 is unchanged and closed.

## Caller proof and removal

The old `QuickCaptureController`, recovery controller, category filer, retry/drain and capture-specific Undo graph had no callers outside AppDelegate and its own classes/tests. Current canonical menus already excluded those selectors, and the old outbox initializer was no longer reachable. The canonical launcher now uses the existing workspace capture form and normal create/flush/enrichment paths. Generic document Activity/Undo remains separate and supported; this removal does not implement replay of a historical receipt against a new account or workspace.

Removed the uncalled AppDelegate panel/drain/retry/Undo handlers and menu validation, `QuickCapture.swift`, `QuickCaptureController.swift`, and tests exercising their retired behaviors. Retained and renamed the live canonical hotkey registrations and termination cleanup. A source search finds no remaining `QuickCapture` runtime symbol. No existing background job was removed: these paths were already uninitialized. Source line removal is not a measured binary-size or performance claim.

## Preserve old bytes

The frozen `LegacyCaptureRecovery` reader does not depend on the deleted record/writer classes. Pending and rejected files stay unchanged. It now also exports exactly `quick-capture-outbox/recent-receipts.json`, under the same size/regular-file/symlink/aggregate limits, without reading other JSON files in that directory. A receipt array remains an exact raw export, not an invented draft, automatic retry, deletion or cross-account Undo. No original record is edited, moved, acknowledged or removed.

Literal historical fixtures cover notes and bookmarks, raw source, original workspace handles, millisecond dates, attempts/errors and saved revision receipts. The tests verify exact byte preservation, unchanged directory contents and exclusion of unrelated private files. Existing missing-location, divergent-copy, credential exclusion, symlink and oversized-format checks remain. Older formats remain data to recover, not active content primitives.

## Verification

- 24 focused Store Swift tests passed, zero failures/skips: read-only recovery, canonical capture delivery/close guards, canonical menu/status behavior and shared capture input (`/private/tmp/texttext-capture-runtime-retirement-swift.log`).
- 11 TypeScript tests passed across recovery export, native handoff/dirty-close state and capture parsing (`/private/tmp/texttext-capture-runtime-retirement-node.log`). The new receipt test preserves the exact raw array and deliberately declines a draft preview.
- The obsolete tests for the retired panel, old filing/retry/receipt writer and legacy delete-based Undo were removed with those implementations. They are not counted as current canonical coverage. Recovery compatibility is checked independently with frozen bytes.

Actual installed capture/keyboard/recovery-menu/export acceptance remains open. No installed app, browser test, real authorization or active-session input was used. All owned jobs terminated. `git diff --check` passed; the exact pre-existing owner package pin was restored after SwiftPM resolution and excluded from this commit.
