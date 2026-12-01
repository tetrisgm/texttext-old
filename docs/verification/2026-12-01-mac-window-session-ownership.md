# Mac window-session ownership groundwork

December 1, 2026. Source work only, newer than staged private 1359. The installed app remains private 1358 and closed. No public release, actual window interaction, sign-in or consent trial ran for this change.

## Behavior and ownership

`WorkspaceWindowRegistry` retains editor sessions independently and routes menu/file operations to the last active workspace window. It observes only registered windows, so opening settings does not replace the workspace target. A saved native close retires that session's watchers, connection, collaboration and pending capture delivery; another registered session survives. Account identity refresh reaches every retained session. Only the active window can publish or clear the current single-workspace Spotlight scope.

Quit and sign-out acquire every session's native input fence before asking any renderer for its durability receipt. Each session flushes independently. The decision waits for all callbacks, refuses missing/failed saves or a changed session set, ignores duplicate callbacks, and holds every fence through the final credential-removal or termination decision. A failed sibling releases successful siblings' fences too. Quit during an existing account transition cancels immediately instead of leaving an unresolved `terminateLater` request. The normal Quit operation starts asynchronously so AppKit receives `terminateLater` before its reply.

Native capture, creation, undo/redo, file/link opening and queued filing do not accept new work into an already-flushed window during the aggregate decision. Original Share records stay unconsumed; accepted external-import payloads remain queued. Canceled transitions re-drive those queues after fences release. Original files and links delivered during the transition remain external originals; the activity message asks the person to reopen them afterward.

The app delegate now owns its mutable UI/session state on the main actor. Share watcher callbacks hop to that actor for scheduling; Share payload file reads remain off the UI thread. The AppKit entry point explicitly enters the main actor. The activation-prohibited health-check early exit remains before normal startup.

## Deliberate unfinished feature

**New window still summons the existing window. This is groundwork, not completed multiple-document-window support.**

The review found that simply constructing another controller for the same root is incorrect. Each controller currently owns a separate `LocalVaultConnectionController` and `LocalVaultSync`. An active shared editor retains a workspace writer lease as well as its document lease. Consequently, a second engine can be blocked even when opening a different document in that folder. The lease protects journal bytes; it does not make duplicate connection owners a usable window architecture.

Finish a shared native connection/engine owner per canonical root and account, fan out status/change notifications, and release that owner only after its final window/session detaches. Preserve each window's separate page epoch, editor state, agent passage and save acknowledgment. Simultaneous writable sessions for one item are separately protected by the document lease and require an explicit focus-existing or shared-session policy. Do not remove either lease or authorize exit from an absent renderer to make the feature appear to work.

The fresh-window renderer option skips restoring the last selected item without deleting saved locations or draft recovery. It remains groundwork until the shared-root owner can safely support a new window.

## Verification

`WorkspaceWindowRegistryTests` exercises independent retention/active fallback, all-window fencing before the first flush, failed sibling release, callback deduplication, credential-removal decisions under fences, changed session sets, and fence-acquisition refusal. The controller's isolated ingress test separately exercises a late capture and file open while its fence is held.

Existing `LocalVaultSharedEditingTests.testIndependentActorsCannotOwnTheSameDocument`, `testBackgroundPassRetainsWorkspaceOwnershipAcrossNetworkAwait`, and `LocalVaultSyncTests.testIdleActorReloadsNewBaselinesBeforeItsBoundedPass` document the underlying lease and journal-reload constraints. Their source was inspected for the architectural decision; that inspection is not a fresh test pass.

The final Store-edition integration passed **34 focused Swift tests**, zero failures/skips, including all five registry cases, actual hidden-controller native ingress refusal, export preparation and sign-in state. Log: `/private/tmp/texttext-parallel-mac-integration.log`. Intermediate actor-isolation compile failures were corrected before that passing run. No physical multiwindow interaction, same-root different-document editing, OS command routing, light/dark visual check, or installed sign-out/Quit trial is established by these source fixtures.

Final Developer ID edition integration passed **29 focused Swift tests**, zero failures/skips (`/private/tmp/texttext-parallel-mac-developer-final.log`). The final source change avoids sharing a mutable inbox reader across executor boundaries; the rebuilt app delegate has no new actor/Sendable warnings. Fresh source TypeScript checks and the canonical UI bundle passed. The exact owner package pin was restored after all Swift jobs stopped and is excluded from these changes. All owned jobs terminated.
