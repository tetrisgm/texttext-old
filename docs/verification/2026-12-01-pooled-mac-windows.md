# Shared native workspace windows

Source work after `4c4797da`. Installed private 1358 remains closed and unchanged; staged 1359 predates this work. This receipt does not qualify either installed build.

## Production ownership

AppDelegate now supplies one shared connection pool to every normal canonical window. Initial folder attachment, credential recovery, folder selection and prepared workspace switching acquire leases from that owner. The pool owns each root's watcher, fallback timer, security access, connection and exact sync engine. Per-window renderers, selected items, agents, save barriers and collaboration relays remain separate. The unpooled constructor path remains for isolated local/test/stress callers; the normal AppDelegate factory always passes the shared owner.

Candidate attachment validation and persistence happen before replacing the old attachment. Failed precommit changes release only the candidate. Per-attachment generations fence asynchronous callbacks even when a later A-to-B-to-A transition reuses a connection object. Old relay cleanup is retained and awaited before releasing its lease. Server-manifest/Finder signaling comes once from the pool, and background attachment completion cannot steal active-window routing.

New window now constructs an independent controller for the active folder and starts at its library. A same-item open routes to its existing window, with a terminal `local_open_elsewhere` reply rather than repeated busy attempts. Opening intent is registered before the relay's asynchronous task starts. Document leases still enforce exclusive writable ownership. Fresh-library startup is one-shot; recovery resolves and reopens this window's retained item identity instead of trusting another window's last-location record.

## Teardown and adoption

The window registry tracks cleanup after removal. An empty visible-window list is not treated as completed teardown. Quit and sign-out hold every input fence across asynchronous window and pool retirement. Failed save or remote-stop decisions retain the windows and owner. A failed checked credential deletion also preserves the original attachments; actual credential state is refreshed without starting sign-in. After successful deletion, sign-out completion and the account gate wait until cleanup finishes. Dock reopen and new native work are refused during that transaction.

Saved-work adoption reserves the sole attachment's root, drains relays and preparation, stops the connection, rechecks account/root identity and performs the guarded mutation before releasing the reservation. Peer attachments refuse adoption. Concurrent release, retirement and acquisition share the same retirement barrier. The initiating window reacquires on success or mutation failure, retaining saved files and recovery records. Stale review tasks cannot mutate or show sheets after their window closes or changes attachment.

## Bridge lifetime

An integrated fixture initially completed several native requests, then stopped receiving replies while the page's handler again appeared as a native function. NativePageBridge now retains its wrapped WebKit handler on the document window, preserving the request-epoch wrapper for that document's lifetime. The epoch remains replaced on navigation. Fixtures also wait for native navigation completion before accepting JavaScript readiness, so a previous page cannot satisfy a new attachment's readiness check.

## Verification scope

The Developer ID source integration passed 125 focused Swift tests, zero failures/skips, before the final additional renderer-recovery fixture. The focused TypeScript shared-open suite passed 12 tests, including terminal existing-window routing. The final Store-edition run passed **127 focused Swift tests**, zero failures/skips, including the added renderer-recovery case. Logs: `/private/tmp/texttext-pooled-windows-developer-final.log` and `/private/tmp/texttext-pooled-windows-store-final.log`. The final Developer ID recovery/bridge subset passed **5 tests**, zero failures/skips, including all three pooled-controller fixtures (`/private/tmp/texttext-pooled-windows-developer-recovery.log`). No production source changed between these edition checks.

Real hidden WKWebViews exercise ordinary native bridge requests against one concrete shared connection and real isolated TextPacks. Fixtures cover independent checkpoints, continuing saves after a sibling shuts down, same-item routing, failed selection persistence and retired callback rejection. A third real-controller fixture terminates the renderer through its native callback, presses the hidden Reopen editor control, observes a fresh page reopen the original stable item identity, obtains a fresh session token and continues saving with the sibling’s original token. Additional controlled tests cover asynchronous registry cleanup/input fencing, credential-deletion failure, delayed sign-out completion and exclusive adoption ordering/failure. All network is blocked or intercepted; none of these checks authorizes live account access.

Actual New window keyboard/menu activation, visible light/dark presentation, Store sandbox folder grants, account switching with real data, Finder updates and installed two-window crash/Quit behavior remain physical acceptance. No normal app, real authorization, desktop input, signing dialog or public release was invoked.

All owned test jobs terminated. The exact owner package pin was restored after SwiftPM resolution and excluded from commits. `git diff --check` passed. Existing unrelated files, recovery records and installed builds were preserved.
