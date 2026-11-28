# TextText handoff

Execute the [TextText reboot](plans/texttext-reboot.md). The next delivery gate is cross-machine project memory. Use the October implementation map as a reference for existing data and recovery behavior.

## Current state

November 28: account opt-in, first-save provisioning, private inbox correction, guarded automatic writes, editable task and decision views, and portable folder designs are on main. See the [MCP and page readback receipt](verification/2026-11-28-project-memory-mcp.md) and [local agent trial](verification/2026-11-28-agent-memory.md). The required hosted Claude/Codex Cloud round trip still needs a reachable authorized workspace.

Actual Codex CLI and Claude Code browser sign-in, refresh and revocation passed on loopback. The installed Claude plugin captured an ordinary decision. Connector-only Codex made no save in one trial. The local MCP route passed two fresh cross-agent captures and recalls. Codex and Claude each found the other’s reason, exact source, and note ID. Two Chromium editors saw the named in-app assistant’s caret follow the accepted text, kept their focus, and reopened matching content after Stop. The in-app stream was scripted. Two real Claude Code calls also produced attributed recent-edit carets and matching audit records. See [the live passage receipt](verification/2026-11-28-live-passage.md).

Three Chromium tabs passed [concurrent editing, offline reload, reconnect and permission downgrade](verification/2026-11-28-browser-collaboration.md). Two independent editing clients passed [local HTTP convergence, replay and revocation](verification/2026-11-28-vault-collaboration-http.md). The [external replacement checks](verification/2026-11-28-direct-file-replacement.md) cover the vault server and the stale native watcher read. The [offline import rehearsal](verification/2026-11-28-vault-import-rehearsal.md) preserved source copies, assets and pending work. Installed-native and live-host results remain open.

The November 27 baseline is recorded in the [delivery receipt](verification/2026-11-27-repo-delivery-state.md). The last recorded Oracle deployment is `c774fcd6` from October 25, documented in [its delivery receipt](verification/2026-10-25-web-c774fcd6.md). A November 27 request to the public version endpoint could not complete because the host did not resolve/reply, so current live delivery is unverified.

The one-document path is mapped in [Finish TextText](plans/finish-texttext.md): `VaultDocumentSession` routes open-file changes through `FileCollaborationClient` and Yjs; native checkpoints persist the collaboration journal. The observed-edit merge has a focused source receipt at [2026-10-24](verification/2026-10-24-observed-file-merge.md). Mac `LocalVaultSync` and Windows `SyncEngine` still own closed-file observation, remote materialization, upload queues, and recovery. Their responsibilities cannot be removed until a shared host adapter owns those durable duties.

The last recorded installed web, Mac and Windows results predate the reboot. The Mac now passes open/edit/quit/reopen in an isolated [native development bundle](verification/2026-11-28-native-development-acceptance.md). The [fresh CLI regression](verification/2026-11-28-reverse-agent-memory.md) verifies recovery after a guarded write. The Mac bridge passed [direct replacement, history recovery and reopen](verification/2026-11-28-native-external-replacement.md). Rerun the patched raw-file scenario in the visible editor after unlocking the Mac. Windows retains its prior merge behavior. Signed release installation, File Provider and current Windows installed acceptance remain open. The old Windows receipt predates the PC reset.

## Preserve

The checkout has owner changes in `mac/Package.resolved` and untracked `scripts/.probe-editor.ts`, plus untracked Python caches. Leave them untouched and coordinate before any overlapping work. Preserve user content, unsent operations, recovery records, and the owner's Mac package pin, SHA256 `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`.
