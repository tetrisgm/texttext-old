# TextText handoff

Execute the [TextText reboot](plans/texttext-reboot.md). The next delivery gate is cross-machine project memory. Use the October implementation map as a reference for existing data and recovery behavior.

## Current state

November 28: account opt-in, first-save provisioning, private inbox correction, guarded automatic writes, editable task and decision views, and portable folder designs are on main. See the [MCP and page readback receipt](verification/2026-11-28-project-memory-mcp.md) and [local agent trial](verification/2026-11-28-agent-memory.md). The required hosted Claude/Codex Cloud round trip still needs a reachable authorized workspace.

The local MCP route passed two fresh cross-agent captures and recalls. Codex and Claude each found the other’s reason, exact source, and note ID. Two Chromium editors saw the named in-app assistant’s caret follow the accepted text, kept their focus, and reopened matching content after Stop. The model stream in the browser test was scripted. See [the live passage receipt](verification/2026-11-28-live-passage.md).

Three Chromium tabs passed [concurrent editing, offline reload, reconnect and permission downgrade](verification/2026-11-28-browser-collaboration.md). Two independent editing clients passed [local HTTP convergence, replay and revocation](verification/2026-11-28-vault-collaboration-http.md). The [external replacement checks](verification/2026-11-28-direct-file-replacement.md) cover the vault server and the stale native watcher read. The [offline import rehearsal](verification/2026-11-28-vault-import-rehearsal.md) preserved source copies, assets and pending work. Installed-native and live-host results remain open.

The November 27 baseline is recorded in the [delivery receipt](verification/2026-11-27-repo-delivery-state.md). The last recorded Oracle deployment is `c774fcd6` from October 25, documented in [its delivery receipt](verification/2026-10-25-web-c774fcd6.md). A November 27 request to the public version endpoint could not complete because the host did not resolve/reply, so current live delivery is unverified.

The one-document path is mapped in [Finish TextText](plans/finish-texttext.md): `VaultDocumentSession` routes open-file changes through `FileCollaborationClient` and Yjs; native checkpoints persist the collaboration journal. The observed-edit merge has a focused source receipt at [2026-10-24](verification/2026-10-24-observed-file-merge.md). Mac `LocalVaultSync` and Windows `SyncEngine` still own closed-file observation, remote materialization, upload queues, and recovery. Their responsibilities cannot be removed until a shared host adapter owns those durable duties.

The latest installed baseline in the repository is web and Mac 0.203 build 1281 plus Windows from `30f167df`; see the [Windows](verification/2026-10-23-windows-30f-path-recovery-installed.md), [Mac](verification/2026-10-23-30f167df-mac-acceptance.md), and [web](verification/2026-10-23-30f167df-web-convergence.md) receipts. No November installed acceptance is recorded. No TextText app is currently present in `/Applications` or `~/Applications`; a new Mac build previously stopped at signing because the SSH session could not access the login keychain key ([receipt](verification/2026-10-25-local-mac-build-gate.md)). The final real multiplayer plus external-file edit, save, reopen, and reconnect check remains open.

## Preserve

The checkout has owner changes in `mac/Package.resolved` and untracked `scripts/.probe-editor.ts`, plus untracked Python caches. Leave them untouched and coordinate before any overlapping work. Preserve user content, unsent operations, recovery records, and the owner's Mac package pin, SHA256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`.
