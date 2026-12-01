# Legacy Mac web-window retirement

Source-only follow-up to `fa7ab97b`, which removed the resource-less remote runtime and added native repair plus authentication cancellation. No installed application or browser was launched.

## Caller proof and removal

After that commit, repository Swift caller searches found no production owner or constructor for `WebAppWindowController`, `AppWebView` or `WebAppStartupNavigation`. The remaining references were tests of that retired implementation. `NativeWindowRestoration` was referenced only by that controller and a test-only AppDelegate restoration helper. `NativeWorkspaceMenu`, the server-command drag/import implementation and the lazy export button/promise were similarly confined to that old window and their tests.

Removed those implementations and tests, including the old window’s Codex deadline tests. These did not exercise the canonical native assistant. Retained `NativeItemDrop.accepts`, which canonical URL intake and bookmark import still call, and its hostile URL regression. No saved defaults, files, credentials, journals, Finder domains, recovery records or server endpoints were deleted. Canonical Finder and native Share/export remain separate code paths; their installed regression is still required.

## Verification

- Focused Swift compilation and 54 tests passed, zero failures: account-gate startup, fake browser callbacks, native repair/menu behavior, item links, external file/bookmark intake and URL validation. Command: `swift test --disable-automatic-resolution --filter 'AuthSessionCallbackTests|FileProviderStatusMonitorTests|AccountGateStartupTests|TextTextItemLinkTests|OpenFileHandlerTests|NativePlatformTests'`. Log: `/private/tmp/texttext-legacy-web-retirement-tests.log`.
- The agent interoperability verifier initially failed before reaching the Mac check. Running the unchanged HEAD verifier reproduced the same failure: its skill assertion still expected a connector-free Codex plugin. Updated it to validate the existing production OAuth connector manifest and current discovery guidance. Corrected the README’s contradictory remote-client paragraph. Final `npx tsx scripts/verify-agent-interoperability.ts` passed: 17 required tools, four resources, five prompts. Log: `/private/tmp/texttext-legacy-web-agent-check.log`. This is static contract verification, not a Claude implementation test or live host proof.
- No remaining Swift references to the removed types or test-only restoration helper. `git diff --check` passed. Owner package pin remains SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`.

Private 1358 remains installed and closed. These removals are not installed or physically verified. Full reboot acceptance, renderer-process recovery, account-session ownership and release gates remain open.
