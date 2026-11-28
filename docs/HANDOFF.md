# TextText handoff

Execute [Finish TextText](plans/finish-texttext.md), the sole active plan. Keep direct agent file editing and multiplayer; retire duplicated machinery only after its persistence and recovery duties have a safe replacement. Old phase plans and parity requirements no longer govern work.

## Current state

The current `main` and `origin/main` are both `fe0ab640` (October 25); the October 22 checklist named in the continuation request is absent. The last recorded Oracle deployment is `c774fcd6` from October 25, documented in [its delivery receipt](verification/2026-10-25-web-c774fcd6.md). A November 27 request to the public version endpoint could not complete because the host did not resolve/reply, so current live delivery is unverified.

The one-document path is mapped in [Finish TextText](plans/finish-texttext.md): `VaultDocumentSession` routes open-file changes through `FileCollaborationClient` and Yjs; native checkpoints persist the collaboration journal. The observed-edit merge has a focused source receipt at [2026-10-24](verification/2026-10-24-observed-file-merge.md). Mac `LocalVaultSync` and Windows `SyncEngine` still own closed-file observation, remote materialization, upload queues, and recovery. Their responsibilities cannot be removed until a shared host adapter owns those durable duties.

The latest installed baseline in the repository is web and Mac 0.203 build 1281 plus Windows from `30f167df`; see the [Windows](verification/2026-10-23-windows-30f-path-recovery-installed.md), [Mac](verification/2026-10-23-30f167df-mac-acceptance.md), and [web](verification/2026-10-23-30f167df-web-convergence.md) receipts. No November installed acceptance is recorded. No TextText app is currently present in `/Applications` or `~/Applications`; a new Mac build previously stopped at signing because the SSH session could not access the login keychain key ([receipt](verification/2026-10-25-local-mac-build-gate.md)). The final real multiplayer plus external-file edit, save, reopen, and reconnect check remains open.

## Preserve

The checkout has owner changes in `mac/Package.resolved` and untracked `scripts/.probe-editor.ts`, plus untracked Python caches. Leave them untouched and coordinate before any overlapping work. Preserve user content, unsent operations, recovery records, and the owner's Mac package pin, SHA256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`.
