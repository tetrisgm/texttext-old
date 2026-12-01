# Claude crash and refactoring review

Requested by the owner December 1, 2026. Claude Fable 5.2 low, read-only tools, one review; reported cost $2.31. Reviewed source through `c503103e` while private 1357 was building. This is an independent critique, not an accepted implementation specification. Hypotheses require reproduction and compatibility removals require caller proof. Current data/recovery protections and release gates remain in force.

Operator cross-check: the release bundle unconditionally includes LocalVault; `linkController`, `statusItem` and Store `nativeAppleSignIn` remain implicitly unwrapped after the first auth fix; native window code has no `webViewWebContentProcessDidTerminate` handler. Follow-up: the setup-URL crash was reproduced by invoking the actual prelaunch AppDelegate open callback in isolated XCTest. It exited signal 5; the macOS report identifies `signIn` line 1769, called from `application(_:open:)` line 340. A focused correction queues incoming requests until startup is ready and initializes controller dependencies early; its final test/install status is tracked separately. Broad claims that tests merely mirror modules are review judgments, not a test-by-test audit. Native-only durability cannot certify keystrokes not yet handed off by WebKit; any exit redesign must preserve and verify that boundary before changing refusal behavior. Preserved conflict copies are not all legacy-draft formats; inventory recovery types before grouping or retiring code. Correction to the stress-harness recommendation: inspected `NativeStress*.swift` files start with `#if TEXTTEXT_STRESS_ACTOR`, and ordinary Package/build scripts do not define that flag. Moving their source may improve organization, but the review has not shown that this code ships in the normal binary.

---

# TextText refactoring review (read-only, December 1)

Scope: I read about 20 source files plus `AGENTS.md`, `HANDOFF.md`, the reboot plan and the 1357 receipt. I did not open the 1356 receipt, the product spec or the earlier blueprint. Nothing was run or edited. Line counts are measured; anything marked **hypothesis** I inferred from code and did not observe failing.

## 1. Verdict

The app is not crashing for lack of tests. It crashes because the Mac composition root is one 3,536-line object with no explicit state. It is bloated because every past architecture is still compiled in, wired at launch, and guarded by fences instead of being removed.

### The crash class is still open
`e25d9efa` fixed one instance of it.

- `AppDelegate.applicationDidFinishLaunching` calls `warmMainWindow()` at `AppDelegate.swift:191`, on purpose, before its dependencies exist (the comment at :180 says so).
- `linkController` is still an implicitly unwrapped optional (`:45`), assigned at `:210`. `statusItem` is the same (`:52`, assigned at `:249` via `setupStatusItem`). `nativeAppleSignIn` is the same in the Store build (`:48`, `:234`).
- Only `authSession` was made non-optional (`:39`, `:46`).
- `signIn()` dereferences `linkController.isLinking` at `:1769`.
- **Hypothesis, high plausibility:** a cold, signed-out launch through a `texttext-app://` Codex setup URL crashes the same way. `application(_:open:)` at `:336` calls `signIn` at `:340`, and AppKit normally delivers launch URLs before `applicationDidFinishLaunching`. That is exactly the "cold four-action setup" path `HANDOFF.md` lists as open.
- Early returns at `:171` and `:174` also leave the delegate alive with those fields nil.

### The regression test does not test launch
`AccountGateStartupTests.swift` constructs `AppDelegate(store:)` and calls `makeAccountGateWindow()` directly. It never runs `applicationDidFinishLaunching`, so the next reordering of that method passes it. Only three test files reference `AppDelegate(`, `warmMainWindow` or `applicationDidFinishLaunching` at all.

### App mode is implicit and re-derived everywhere
There is no "signed out / workspace / legacy" state. Mode is inferred from three optionals plus a filesystem probe:

- `accountGateWindow`, `localVaultWindow` and `primaryWebWindow`.
- `LocalVaultWindowController.entryURL` (`LocalVaultWindowController.swift:31-35`), which calls `fileExists` on every access.
- `usesLegacyWorkspace` (`AppDelegate.swift:647-660`) combines them.
- The decision is repeated at `:204`, `:256-262`, `:325`, `:366`, `:630`, `:1734-1748`, `:1815` and `:3201`. Each site is a chance to disagree during a transition, since `handleSignedIn` and `finishSignOut` tear down and re-warm windows mid-function.

### A whole previous product is still wired in
- `mac/scripts/build-app.sh:123` copies `LocalVault` into the bundle. If that copy is unconditional (I saw only that line), `usesLegacyWorkspace` is always false in the shipped app.
- That would make the `:262-280` block and everything behind it unreachable there: `CaptureAgent.swift` (2,742 lines), `WebAppWindowController.swift` (2,441), `ChangeListener`, `WorkspaceMaterialization`, `QuickCapture*` (about 1,300), the File Provider schema-repair state (`AppDelegate.swift:116-136`), and much of `AppHealthReporter` (1,346).
- It is still constructed, branched on and tested. This is **compatibility requiring caller proof**, not proven dead: the Store edition, development builds without the bundle, and the File Provider extension may use parts.

### Identity is layered six deep
"Who is signed in to what" is answered independently by:

- `credentials.json`, polled ad hoc through `store.loadCredentials()`.
- The `account.json` cache.
- The window's captured `profileAccount` and `forWindow(initial:current:)` (`LocalVaultWindowController.swift:135-140`).
- `credentialGeneration` and `connectedCredentialGeneration` in `LocalVaultConnectionController.swift:20-21`.
- The WebKit data-store UUID derived from the account (`:208-216`).
- Root-ownership and portable-binding files on disk.

Sign-in itself has three controllers (`LinkController`, `AuthSessionController`, `NativeAppleSignInController`) plus a web-minted token path (`handleAppLinked`, `AppDelegate.swift:3260`). `refreshUI` merges their states by override order (`:3356-3401`). The UUID window title fixed in `2859c5be` is a symptom: the title had no single owner to ask.

### StateStore decides which profile exists inside a constructor
`StateStore.init` (`StateStore.swift:37-78`) picks between two base directories, opens a security-scoped root, validates five files, writes a marker and migrates, all under `try?`. It runs from `AppDelegate`'s `convenience init`, before launch. Any silent failure there presents as "signed out", which lands on the cold path. That fits the receipt's observation that the returning profile hid the cold crash.

### Save and close ownership round-trips through the web view
- Quit, close and sign-out all funnel into `flushForSignOut` (`LocalVaultWindowController.swift:389`).
- It is guarded by `terminationPending`, `windowClosePending`, `windowCloseApproved`, `inputFences`, `nativeSaveBarrier`, `passageExitDecision` and `passageExitConfirmation`.
- It asks JavaScript `window.texttextFlushForNativeClose` whether work is durable. The JS editor (`CollaborativeVaultEditor.tsx:230-251`) answers by calling back into native through the bridge.
- So native asks the web view whether native has saved. If the page is hung or loading, the 8 s or 22 s timeout returns `false` and `applicationShouldTerminate` replies `false` (`AppDelegate.swift:504-507`): the app refuses to quit.
- **Hypothesis:** I did not check whether web-content-process termination is handled; if not, this is a can't-quit trap that users will report as "crashing".

### The window controller is an untyped RPC server
`LocalVaultWindowController.userContentController` (`:788` onward) dispatches about 70 method strings through an if-chain, including one roughly 60-name list at `:834`. Agent bootstrapping (`:897-1020`) and recovery operations (`:1041-1205`) are inline in the same function. Its `init` does disk I/O and root selection (`:159-164`) and stores failures as a string in `openError`.

### Why 5,611 tests do not help
- They are TypeScript unit tests shaped like the implementation, for example one `mirror-*.test.ts` per `mirror-*.ts` in `src/sync/engine`.
- The Swift "focused" runs (15, 44, 150) are scoped to each fix.
- Window-controller tests inject `TestDependencies` (`:66-75`: `syncPass`, `connectsAutomatically`, `createWatcher`), so the real composition is never exercised.
- Installed acceptance runs on the returning owner profile.
- Each fence is tested; no lifecycle is.

## 2. Minimal target architecture

Keep the hosted store, Yjs collaboration and the file mirror. Replacing any of them is a rewrite that breaks a stated promise (live collaboration, or plain external writes). What must change is the direction of authority, which today is circular.

| Concern | Single owner | Notes |
|---|---|---|
| Documents, tree, revisions, permissions, passages | Server store (`src/sync/engine/store.ts`, `src/lib/store.ts`) | Already canonical. Agents work with the Mac app closed. |
| Local files and local journal | One Swift actor (`LocalVaultSync`) | A file is a projection plus an inbound replacement source. |
| Editing | Web editor through `VaultDocumentSession` | Holds only un-handed-off keystrokes. |
| Account | One `AccountSession` object | The only reader and writer of credentials. |
| Presentation and mode | An app coordinator with an explicit mode enum | No optionals as state. |
| Agent tools | Hosted workspace commands (`src/lib/mcp/*`) | CLI and the native Codex panel are clients, not second implementations. |

Invariants:

1. **Launch:** every delegate dependency is constructed in `init`. No callback (open URL, reopen, menu, terminate) can observe a half-built app, in any order.
2. **Mode:** exactly one of `signedOut`, `workspace(account, root?)`, and `legacyWeb` if it survives. It changes only inside one transition function.
3. **Account:** nothing outside `AccountSession` reads `credentials.json`. Consumers receive an account value and a change notification.
4. **Durability:** native decides "safe to quit" from the sync actor's journal alone. The web view is asked once, with a short bound, to hand over pending input. A dead web view can never block quit; the fallback is a recovery copy plus exit.
5. **Sync independence:** mirror policy and sync never require a live `WKWebView`. `policyFactory` and `evaluateMirrorPolicy` at `LocalVaultWindowController.swift:570-597` suggest they do today; confirm.
6. **Open documents:** the hosted collaboration document is authoritative while open. An external file write is one ordered replacement with the displaced content preserved (the reboot plan's row 3), never a merge.
7. **Agent independence:** an agent save or recall never depends on Mac app state.

Alternatives considered: server-only with on-demand export is the smallest system but drops plain external writes. Files-only local-first drops observable live editing. Neither is worth it.

## 3. Keep / amputate / replace / defer

| Module | Capability | Call | Proof needed |
|---|---|---|---|
| Server store, MCP tools (`vault-tools.ts`, `registry.ts`), passage engine | Agent memory, Stop, recall | **Keep** | None; verified live |
| Yjs editor, `VaultDocumentSession`, presence | Live collaboration | **Keep** | None |
| `DocumentRenderer`, templates, folder views | Boards, wiki, blog from ordinary notes | **Keep** | None |
| `LocalVaultSync` core (baseline, pending, send, conflict copy) | Plain files | **Keep** | None |
| Canonical Finder domain | Finder access | **Keep** | None |
| `AppDelegate` lifecycle and mode | Launch, sign-in | **Replace** with coordinator and mode enum | Launch-order tests first |
| Three sign-in controllers plus `handleAppLinked` | Sign-in | **Replace** with one `AccountSession` facade; keep device-code for CLI | Store-build decision |
| Bridge if-chain in `LocalVaultWindowController` | All web-to-native calls | **Replace** with a typed method table | Method list is the contract |
| JS-mediated quit flush | Save on quit | **Replace** with native-owned durability | Invariant 4 test |
| Legacy web window, `CaptureAgent`, `ChangeListener`, `WorkspaceMaterialization`, schema repair | Old File Provider replica | **Amputate from app target** | Confirm `build-app.sh:123` is unconditional; Store edition retired; extension dependencies listed |
| `QuickCapture*`, hot keys, Spotlight indexing | Capture and search | **Defer** | Only wired under the legacy branch (`:263-265`); owner decides whether to re-home |
| `NativeStress*` (about 1,500 lines) and `#if TEXTTEXT_STRESS_ACTOR` hooks in the production controller (`:82-116`, `:835`) | Test harness | **Move** to a test-only target | None |
| `LegacyDraftsWindowController`, `legacy-recovery.ts`, legacy draft key (`CollaborativeVaultEditor.tsx:197`), `StateStore` legacy placement | 673 preserved copies | **Keep data, freeze code** behind one read-only "Recovered copies" surface | No data deletion |
| Folder-case rename, saved-move reconcile, shared rename, replacement registry (about 2,500 lines in `FileProviderKit`) | Finder edge cases | **Defer** (freeze; no new branches) | Count real occurrences in journals |
| Windows entry points (`windows-main.tsx`, `windows-agent-tools.ts`) | Windows | **Defer** (already) | Exclude from the Mac bundle if included |

## 4. Ordered packages

**P0. Emergency: close the launch crash class.** Small and reviewable; 1356/1357 stay as rollback.

- Construct `linkController` in `init`, as was done for `authSession`. Make `statusItem` optional-safe. Remove all three implicitly unwrapped optionals.
- Wire the callbacks before `warmMainWindow()`; that costs microseconds, not the network head start.
- Add launch tests that call the real `applicationDidFinishLaunching` with an empty store, with a signed-in store, and with `application(_:open:)` delivered first.
- Write a launch-phase breadcrumb file so the next launch can report "previous launch died in phase X".
- Verify, and add if missing, web-content-termination handling and a "Quit and keep a recovery copy" exit when the flush times out.
- Acceptance: installed build passes cold LaunchServices launch from an empty profile three ways (Dock, setup URL, opening a `.md`), plus the owner profile.

**P1. Explicit mode and `AccountSession`.**
- Seam: introduce the enum and route the eight mode checks through it without changing behavior, then move the sign-in and sign-out transitions into it.
- Acceptance: sign-out then sign-in as a second account, with no window reuse and the correct title.
- Rollback: single revert; no data format change.

**P2. Remove the legacy branch from the app target.**
- Prerequisite: the caller proof in the table.
- Deletion targets: about 9,000 lines and roughly 30 of `AppDelegate`'s stored properties.
- Acceptance: the binary launches and Finder, Share and import still pass.

**P3. Typed bridge.**
- One table mapping method name to handler and required state (root, connection, account).
- Move agent bootstrap and recovery calls into their own handlers.
- Acceptance: every existing method name has one handler; unknown methods fail loudly.

**P4. Native-owned durability and web-view-independent sync.**
- Seam: add a sync-actor "pending accepted work" query; quit consults it, with the JS flush as a hint only.
- Acceptance: kill the web content process mid-edit, quit, relaunch, text intact.

**P5. Recovery quarantine.** Legacy recovery code moves behind one read-only module with frozen formats. The current 673 copies and acknowledgments stay untouched.

**P6. Server store seams.** Split `store.ts` (4,562 lines) along ownership lines (tree and items, collaboration, passages, recovery) only after P4 defines what native still calls.

Tests that give false confidence:

- `AccountGateStartupTests`, because it bypasses launch.
- Any window-controller test using `TestDependencies.syncPass` or `connectsAutomatically`.
- Module-mirroring `mirror-*` tests when read as system proof.
- Installed receipts taken only on the returning profile.
- "5,611 passed" quoted alongside Mac changes it does not cover.

## 5. Product coherence and agents

- **Nouns:** the docs and UI use workspace, vault, notebook, project record, board and memory for overlapping things. Pick folder and document, with "notebook" as the name for a project's top folder. Templates are "how this folder shows its children", never a separate object type.
- **One save status:** the user should see one of "Saved here", "Synced" or "Needs attention", driven by the sync actor, not by whichever layer spoke last.
- **One recovery place:** there are four today (legacy drafts window, conflict archive review, saved-file-move list, folder-sync-move list). Merge them into "Recovered copies".
- **Agent reliability:** `StateStore.swift:93-111` writes the CLI credential handoff to the legacy path, while the app may choose the group path. **Hypothesis:** a placement flip silently signs the CLI out. `AccountSession` should own that file, and the CLI should print one actionable line when it is missing.
- **Agent discoverability:** every agent write should return a stable item link. Stop semantics are verified and should be documented as the contract.

## Top five next actions

1. Land P0 and re-run the cold acceptance on 1357 or its successor, including the setup-URL launch.
2. Confirm whether `build-app.sh:123` is unconditional and whether the Store edition is alive; that settles P2.
3. Check web-content-termination handling and the quit timeout path.
4. Introduce the mode enum and `AccountSession` (P1) before any further feature work on the Mac.
5. Move `NativeStress*` out of the product binary.

## Owner decisions

1. Is the old web-window and File Provider replica edition (and the Mac App Store build) retired?
2. When a save cannot be confirmed, may the app quit after writing a recovery copy?
3. Do Quick Capture, hot keys and Spotlight get re-homed into the current app, or deferred?
4. Is "external file write replaces, prior version preserved" the permanent rule, letting the Finder edge-case machinery freeze?
5. Shared memory remains default-off pending your decision, per `HANDOFF.md`.