# Mac bridge operation dispatch

Source-only follow-up to `2b339ed6`. No installed app, browser or authentication was launched.

## Change

`LocalVaultBridgeOperation` inventories the 111 supported wire operations in one closed enum. Its exhaustive route switch replaces the long hosted/recovery string allowlists and open-ended agent prefix in `LocalVaultWindowController`. Unknown operation names now return an explicit workspace error before any handler or assistant is initialized. Existing main-frame and bundled-entry checks still precede parsing. Existing root, account, revision and cancellation guards remain in their handlers.

This is the routing seam of the typed-bridge recommendation, not completion of parameter typing, handler extraction or account-session ownership. The wire names and responses for supported methods are unchanged. Three folder mutations retain their connected/offline route split; recoveryList retains its engine-dependent route split.

## Checks

- Extracted the old operation names and dispatch groups from the pre-change controller. Compared all 111 operations over both connected states and both recovery-engine states: 444 observations. The comparison first passed a known-identical before/before pair with zero differences, then reported zero before/new route differences. A standalone Swift harness compiled the actual new enum and rejected six malformed/unknown names, including agent-prefixed names. Files: `/private/tmp/texttext-bridge-before-routes.json`, `/private/tmp/texttext-bridge-route-check/`.
- Checked all six native assistant UI operations against the inventory. The initial broad UI check also found agentRetarget; inspection proved that call is guarded by webAssistant and implemented by the separate web transport. It was not added as a native operation.
- `swift test --disable-automatic-resolution --filter 'AuthSessionCallbackTests|FileProviderStatusMonitorTests|AccountGateStartupTests|OpenFileHandlerTests|NativePlatformTests|LocalVaultAgentControllerTests'`: 77 passed, zero failures. Log: `/private/tmp/texttext-typed-bridge-tests.log`.
- Static agent interoperability check passed: 17 tools, four resources, five prompts. Log: `/private/tmp/texttext-typed-bridge-agent-check.log`. No Claude implementation test ran.
- Owner package pin unchanged; `git diff --check` passed. All owned checks terminated.

Installed 1358 does not contain this source change. Physical startup, Finder, Share/import, recovery and bridge acceptance remain gated by the current desktop testing boundary.
