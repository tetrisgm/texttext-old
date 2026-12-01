# Mac legacy bookmark worker retirement

The Mac app no longer polls `/api/sync/v1/captures` to generate screenshots and reader extracts for the old SQL bookmark queue. This removes the worker, its only two tests, and the app’s `libwebp` dependency. The server routes and existing capture data were outside this change.

The current workspace writes bookmarks through `LocalVaultWindowController.captureURL` and `DocumentStore`. Share uses its durable inbox and `LocalShareInboxFiler`. Shortcuts use `TextTextAppIntents`, and the CLI has its own capture implementation. `ChangeListener` still refreshes legacy workspace metadata. The Quick Capture outbox and failed-capture review, both Finder handoffs, and draft recovery remain available through their existing paths.

## Verification

SwiftPM compiled the edited target on the Mac and 85 focused tests passed. The run covered account-gate startup (3), Quick Capture (21), Share inbox filing (7), CLI document creation (20), and App Intents (34). A source check found no remaining caller or package-manifest references to the worker or its helpers. The owner’s local package-resolution file retained its original bytes. Installed acceptance remains pending.
