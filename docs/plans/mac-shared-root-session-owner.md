# Shared Mac workspace session owner

Status: [production window migration](../verification/2026-12-01-pooled-mac-windows.md) is implemented and source-tested. New window constructs an independent controller with the shared root owner and routes an already-open item to its existing window. Physical installed acceptance remains unfinished. The requirements below remain the design contract; test scopes and remaining limits are recorded in the linked receipt.

## Why the connection must be shared

Each window currently creates and stops its own connection in [selectRoot](../../mac/Sources/TextText/LocalVaultWindowController.swift#L873), [credentialsChanged](../../mac/Sources/TextText/LocalVaultWindowController.swift#L439), and [shutdown](../../mac/Sources/TextText/LocalVaultWindowController.swift#L290). A prepared workspace switch creates another connection in [openWorkspace](../../mac/Sources/TextText/LocalVaultWindowController.swift#L965).

Sharing only HTTP transport is insufficient. [beginSharedEditing](../../mac/Sources/TextTextFileProviderKit/LocalVaultSync.swift#L427) retains both the document lease and workspace-writer lease in each live shared session. [workspaceOwnership](../../mac/Sources/TextTextFileProviderKit/LocalVaultSync.swift#L379) reuses ownership within that actor. Different actors for the same root can block even when windows edit different items. All attached windows must receive the exact same connection and sync-engine actor. Keep existing per-document exclusive leases; simultaneous writable views of the same item are a separate feature.

## Ownership and interfaces

Add `WorkspaceConnectionPool.swift`, owned by AppDelegate on MainActor. Each entry owns one `LocalVaultConnectionController`, its policy/engine, filesystem watcher/fallback timer, and security-scoped root access. Window controllers own selection, renderer/page epoch, agent, pending capture, save barrier, and their own `LocalVaultCollaboration` relay and native session-token map.

Use these narrow interfaces; implementation may adjust Swift spelling:

- `WorkspaceConnectionPool.acquire(root:accountScope:workspaceId:) async throws -> WorkspaceConnectionLease`
- `WorkspaceConnectionLease.connection` returns the shared connection; `id` and `entryGeneration` identify this attachment. No credential bytes enter keys, logs, or files.
- `lease.observe(onEvent:) -> WorkspaceConnectionObservation` immediately delivers current status, then scoped events. `observation.cancel()` is idempotent.
- `lease.releaseAndWait() async` is idempotent and removes only this attachment. The caller first awaits its own collaboration relay retirement.
- `pool.credentialsChanged()` runs once per credential transition, not once per window.
- `pool.retireAllAndWait() async` fences acquisitions, drains all entries and releases root access before returning.

Key an entry by canonical resolved root plus normalized origin and verified account ID. Validate existing binding/workspace ID against the request; never create a second active entry for one physical root under a different principal or binding. Check root file identity to reject pathname replacement/aliases rather than treating a replaced directory as the old workspace. For legacy credentials without a verified ID, use a private opaque credential-lifetime identifier. Do not key by token or merge that lifetime with an account-ID entry merely because identity cache hydration finished.

The pool owns a credential provider independent of any window's lifetime and checks the captured principal before exposing a connection or accepting work. Same-account token refresh updates the existing transport through the connection's [configure](../../mac/Sources/TextText/LocalVaultConnectionController.swift#L389); it must preserve the live engine and editor leases. Another account immediately fences the entry and subscribers, then retires its work. No old callback can become a new principal's event.

## Attach, detach and events

An entry moves through opening, active, retiring and retired states. Concurrent acquisitions for the same key await one opening task. A new acquisition during retirement waits for the tracked retirement task to complete before constructing another engine. Keep the retiring entry registered until [stopAndWait](../../mac/Sources/TextText/LocalVaultConnectionController.swift#L120) finishes; refcount zero alone is not proof that leases were released.

On attach, retain one pool lease and subscribe with attachment ID, entry generation and window root/page generation. A callback applies only while all still match. A window refreshes its UI immediately from the shared status even if no future event occurs. Closing or switching one window cancels its observation, awaits [retireAndWait](../../mac/Sources/TextText/LocalVaultCollaboration.swift#L117) for its own document sessions, then releases its pool lease. It never calls shared `connection.stop()` or clears another window's callbacks. The last release stops and awaits the shared connection, watcher and timers, then ends security scope. Track asynchronous close cleanup in the registry; application teardown must await it rather than fire-and-forget.

The connection's existing [single callback slots](../../mac/Sources/TextText/LocalVaultConnectionController.swift#L73) belong exclusively to the pool. The pool fans out status and files-changed events using a subscriber snapshot and generation checks. One subscriber detaching during delivery must not affect others. Filesystem events schedule the one shared connection once and invalidate all attached renderers. Server-manifest/Finder signaling occurs once per entry event, not once per window. Spotlight remains app-owned and consumes an explicitly selected scope; windows do not stop its publisher.

## Workspace switching and account transitions

Replace `selectRoot(...preparedConnection:)` with an async installation path accepting a prepared pool lease. Root validation and opening resources must finish before changing active window state. During initial construction, keep the window explicitly loading and bridge operations fenced until the lease is ready; do not silently acknowledge an empty editor as durable.

For `openWorkspace`, acquire the destination lease through the pool with its expected workspace ID. Verify account/root generations after every await. Discovery/preparation may run with that lease while the old window remains intact. Flush and fence only the departing window, persist the new selection, retire its old collaboration relay, then atomically replace its attachment and page epoch. On cancellation or any precommit failure, release the candidate lease and preserve the old session. Release the old lease only after commit. If the destination is already attached elsewhere, reuse its connection and do not call `activate()` again; avoid duplicate watch loops. All connection creation paths, including credential recovery and prepared switching, must use the pool.

Whole-app signout/Quit first fence every window and native mutation ingress, then require all save/agent decisions. Cancellation releases fences without stopping shared engines. Signout performs checked credential deletion while the original sessions are intact, preserving them on deletion failure. Once deletion succeeds it fences the former principal, awaits every relay, removed-window cleanup and pool retirement, then closes windows and completes signout. This ordering refines the earlier teardown-before-deletion plan to preserve live sessions on a failed checked deletion. Capture the expected principal and recheck before deletion. Account adoption/rebinding requires exclusive root ownership: reject while peer attachments exist with a clear close-other-windows action, or explicitly fence/flush/retire all peers before adoption. Never stop a shared connection from the initiating window alone.

Do not allow a second writable view to open a leased item. Initially start a new window at the library without deleting saved locations. Route an attempted same-item opening to its existing owner, or present an explicit noneditable state; do not rely on exhausting `local_open_busy` retries as the normal UX. Different items in one root should edit concurrently through the shared actor.

## File plan and decisive checks

1. Add the pool/lease/observation and deterministic fake-connection tests. Keep the existing single-window behavior while integrating ownership.
2. Migrate AppDelegate credential transitions and all window connection construction/stop paths; move watcher/security-scope ownership into entries. Inject pool/factories for tests, without production auth or UI.
3. Add async attachment installation and prepared switching, then the same-item owner routing. Enable independent New window only after shared-root tests pass.

Required tests count work and identities, not elapsed usage days:

- Two same-root/account acquisitions create exactly one connection, engine, watcher, policy and server watch. Both receive initial/current events. Independent roots receive distinct owners.
- Two different documents remain writable and durable concurrently on that exact engine; closing A releases only A's document token and B continues saving/syncing. Another writable opening of B is routed/refused without replacing B's journal.
- One detaching subscriber cannot erase peer callbacks; root/page changes and late retired-entry callbacks cannot update a replacement window.
- Last detach awaits all pending runs, mirror-policy retirement and security-scope release. Reacquire during a deliberately delayed stop never overlaps engines or workspace leases.
- Same-account token rotation preserves engine/session identity. Cross-account/origin attachment fails closed. Legacy identity hydration does not relabel accepted recovery data. Root replacement and path aliases cannot create concurrent owners.
- Destination already attached elsewhere reuses it. Failed discovery, refused save, failed selection persistence and stale account after await retain the old attachment and release only the candidate reference.
- Failed aggregate save/remote Stop retains every window and shared connection. Late native capture/menu/import work cannot enter an already-flushed window. Signout success releases all document sessions before pool shutdown; failed credential deletion retains recoverable files.
- Adoption with another attachment cannot mutate shared state. Closing one of two windows cannot stop syncing, clear Spotlight authorization or release security access needed by the other.

Finally test the installed private app with two real windows, different items and roots, close/reopen, account switching, Finder updates, recovery and Quit. Store sandbox grants and actual keyboard/window behavior require separate physical acceptance. Keep public releases, Claude implementation tests and Windows paused.
