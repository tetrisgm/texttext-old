# TextText repo and delivery state — November 27, 2026

- `main` and `origin/main` are at `fe0ab640` (`Record deployed assistant surface cut`, October 25); no newer repository commit was present after `git pull --ff-only`.
- The October 22 remaining-work plan is absent. `docs/plans/finish-texttext.md` is the active plan and explicitly supersedes the old release/parity phases.
- The last verified Oracle delivery recorded in the checkout is `c774fcd6` on October 25 (`docs/verification/2026-10-25-web-c774fcd6.md`). The public version endpoint request attempted November 27 timed out after DNS resolution failed in the restricted attempt and the approved request timed out; present live state therefore remains unverified.
- No TextText app was found at `/Applications/TextText.app` or `~/Applications/TextText.app`. The last recorded Mac build reached signing and stopped because the SSH build session could not access the login keychain private key (`docs/verification/2026-10-25-local-mac-build-gate.md`). No November Mac install is established.
- The last recorded installed cross-platform baseline is web and Mac 0.203 build 1281 and Windows from `30f167df` (receipts dated October 23). No November installed acceptance is recorded.
- Source tracing confirms the open editor path uses `VaultDocumentSession` → `FileCollaborationClient` → Yjs, with native durable checkpoint calls. The Mac `LocalVaultSync` and Windows `SyncEngine` still provide closed-file watching/materialization, remote upload queues, and recovery journals. Removing either engine before a persistent shared host adapter owns those duties would leave a durability gap.
- The remaining workflow acceptance is one real multiplayer edit plus an ordinary external file edit, saved and verified after reopen/reconnect. Existing installed receipts are historical evidence and are not rerun as a matrix.

No user files or application data were read or changed during this status check. Owner checkout changes were preserved.
