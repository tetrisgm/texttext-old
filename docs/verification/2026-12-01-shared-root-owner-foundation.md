# Shared-root owner foundation

Source work after `da83f710`. Installed private 1358 remains closed; staged 1359 predates these changes. This does not establish delivered multiple-window support.

The required native owner is one connection and exact sync actor for each canonical folder and account. A shared transport alone cannot satisfy the workspace-writer lease. The new pool provides attachment leases, per-attachment observations, bounded lifecycle ownership, account/root identity fences and one resource owner. Production window attachment migration remains required before enabling New window.

The connection preparation path joins an existing automatic discovery attempt, preserves its engine and refuses a stopped owner. Explicit preparation records the verified credential generation so a repeated attachment does not launch another discovery. Fixtures count actual intercepted discovery requests; no real service or authorization is used.

Collaboration cancellation previously removed operations from tracking and launched untracked document-session cleanup. A later `retireAndWait` could return while those leases were still held. Canceled operations now remain tracked until completion, and session-release tasks are retained and awaited. This keeps a shared connection from being retired before its departing window's own document sessions release.

A real-engine regression opens two different TextPacks through one exact actor, materializes both edits, closes one session and writes again through the other. It checks independent durable hashes, identities, same-name assets, checkpoints and lease exclusion against a competing actor. The test uses temporary files and local transport; it is not a two-window installed-app trial.

## Verification and limits

The final Developer ID source integration passed **75 focused Swift tests**, zero failures/skips: 74 app tests and one real shared-engine fixture. This includes 6 basic pool cases, 5 controlled race cases, 3 real connection/preparation cases, the session-retirement regression, 43 relay contract tests and 16 existing connection tests. Log: `/private/tmp/texttext-shared-root-pool-final-tests.log`. Fake connection cases count creations, watcher/security access, preparation, activation, refreshes, event deliveries and stops. A separate real-connection pool case verifies the exact shared engine survives the first attachment's release and is retired after the last.

The cleanup regression was run against the preceding relay implementation and failed because retirement returned with zero release notifications; the corrected implementation passes. Logs: `/private/tmp/texttext-relay-retirement-before.log` and `/private/tmp/texttext-relay-retirement-after.log`. The first fixture initially used a pre-normalization archive hash and was corrected to read after its controlled sync. Intermediate pool/default-argument and test generic-inference compile failures were corrected before the final passing integration.

Review corrections include logical detach before awaiting cleanup, waiting for a retiring owner before reacquiring, current root identity in the credential provider, credential-generation preparation invalidation, stale attempt fencing, and retaining every canceled-but-draining preparation until final retirement. Per-attachment asynchronous cleanup handlers finish before the shared connection stops. The last entry remains registered until all retirement work and security access release finish. Late watcher callbacks and old event closures cannot update a replacement entry.

**The pool is not yet wired into production window attachment.** Initial selection, credential recovery and prepared switching must all migrate together; the controller still owns its previous connection/watcher paths. New window continues to summon the existing window. Keep per-window attachment-generation fences even when the pooled connection object is reused; connection identity alone is insufficient. Exclusive saved-work adoption, same-item focus routing, awaited app-wide teardown and installed acceptance remain open in the [migration plan](../plans/mac-shared-root-session-owner.md).

No normal app, active desktop, browser authorization, signing dialog or public release was invoked. No Store-edition or installed-app acceptance is claimed by this Developer ID source run. All fixture transports are local or intercepted; no real account data was used.
