# Mac watcher actor boundary · November 28

The startup watcher's 30-second fallback called main-actor `LocalVaultConnectionController.schedule()` directly from a `Timer` callback that Swift treats as nonisolated. The Mac build emitted an actor-isolation warning for that line. The callback now hops to the main queue before checking the current root generation and scheduling work. A queued callback from an old root still cannot schedule the new connection.

`swift test --package-path mac --filter 'LocalVaultStartupWatcherTests|StateStoreLocationTests'` passed: the startup watcher test and all 17 state location tests. The prior warning at `LocalVaultWindowController.swift:518` was absent from the new build log. Other existing warnings remain outside this change. The owner's uncommitted `mac/Package.resolved` was restored after SwiftPM resolution and rechecked at SHA-256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`.
