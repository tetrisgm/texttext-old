# Mac renderer process recovery

Source follow-up to `9801550a`. Installed private 1358 remains closed and unchanged.

The WKWebView process-termination delegate now invalidates pending native save tickets, clears its prior durability receipt and stops agent activity. Close/sign-out cannot interpret a dead page or a late completion as a successful save. Further save attempts fail immediately rather than waiting for the dead renderer. Native sync remains independent.

A native, nonmodal recovery view replaces the failed editor in the existing window without activating the app. Its copy distinguishes saved files from recent typing that may never have reached storage. Explicit Reopen editor retires the old collaboration session before loading the bundled page again. Duplicate recovery clicks coalesce; account/root changes and shutdown invalidate an in-flight recovery. Existing account input fences remain enforced. No automatic reload or authorization starts, and no recovery files or journals are deleted.

This does not prove all keystrokes are native-durable, make Quit unconditionally safe, or complete installed crash acceptance. Those remain open. Actual light/dark presentation and killed-process interaction require private-build acceptance.

The final Store run passed six focused tests with zero failures (`/private/tmp/texttext-renderer-recovery-checked.log`). The actual controller test starts a pending close save, invokes the WK process-termination delegate, verifies immediate failure and no saved receipt, rejects a delayed navigation completion, confirms no sheet or window activation, then explicitly reopens twice and checks the editor returns without showing the window. Existing save-barrier tests cover coalescing and stale completion rejection. Tests use a temporary folder, ephemeral website data, a static fixture page, no connection and no file watcher. They never launch the installed app or real sign-in.

The final Developer ID run also passed the same six tests with zero failures (`/private/tmp/texttext-renderer-recovery-final-dev.log`). Both jobs terminated. SwiftPM-generated resolution drift was replaced with the exact pre-existing owner pin (SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`); that owner change is excluded from the commit. `git diff --check` passed.
