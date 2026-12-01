# Portable Codex recall

The earlier startup hook used only the signed-in Mac helper. Hosted OAuth already supports on-request commands on Mac and Linux, including access-token rotation. The portable candidate uses Codex's app-server connection inside the same OAuth profile. It makes a read during the trusted hook and does not start a model turn. The server sees an ordinary MCP recall on that connection. Connect continues to report **On request** for such a connection because it has no trusted signal that the recall came from the startup hook.

On standalone Codex 0.172.0, an isolated loopback probe first initialized two configured MCP servers. With unmodified thread config, the unrelated server saw three requests. The same profile with its unrelated server disabled for that ephemeral thread gave it zero requests. TextText's stand-in still received initialization, catalog discovery, and one direct recall. The probe used fixture credentials and did not inspect Codex's credential store.

The initial candidate used an explicit transport override. Configure the canonical TextText hosted MCP connection named `texttext` and authorize it in Codex. For a terminal without a browser, configure the connection first and use `codex mcp login texttext --no-browser` with the ordinary approval and callback. Keep TextText's project-memory preference and Codex hook review as separate choices. Start standalone Codex with `TEXTTEXT_CODEX_MEMORY_TRANSPORT=hosted` to select the candidate. Without that setting, the installed Mac helper follows the existing path. Use a verified checkout identity. A hosted hook does not act on shared-workspace markers.

An isolated standalone 0.172.0 profile used the real OAuth consent and authorization-code exchange for the retained, already opted-in test workspace. Direct calls to the candidate hook with startup, resume and compact events each returned the existing canonical decision. A configured unrelated stdio sentinel was never launched. No provider login or model turn was used. The temporary browser-bootstrap app token and the new OAuth family were revoked, and the scratch profile was removed.

The hook uses one ephemeral app-server and at most one read tool per lifecycle event. Its RPC path sends five bounded requests and one initialize notification. It rejects static bearer/header configuration and pauses or denies scope through the existing TextText checks. The shared ten-second budget includes project resolution. The child output cap is 256 KiB, the tool result cap is 64 KiB, and the brief retains the existing 6,200-byte cap. The 24 hook tests cover native behavior, unrelated-server overrides, missing OAuth, private pause, timeout, cancellation and recursive entry. The plugin contract check passed.

## Installed candidate lifecycle on macOS

The official standalone Codex 0.172.0 CLI installed the candidate from a local marketplace frozen at `b1bdb61a`. Its one plugin hook initially reported untrusted. The fixture reviewed and recorded both the declaration and content fingerprints, then confirmed that Codex reported it trusted. The actual runtime dispatched startup on the first turn, resume following an app-server restart, and compact after `thread/compact/start`.

The signed-out control completed all three events without private content. After normal hosted OAuth approval with read-only scope in isolated Chromium, a direct MCP call matched the existing decision in the retained opted-in test workspace. Each of three plugin-dispatched events then included that exact decision in the next request to the loopback response fixture. Each event started one child app-server, each child exited, and the unrelated MCP sentinel never launched. The unrelated connector remained configured in the OAuth profile and was disabled only for the parent process by its launch argument. The child had to isolate it independently. Both arms used zero paid model requests. Cleanup revoked the one temporary app token, exact OAuth family and its access token, and removed the isolated profile.

## First hosted model save

One fresh standalone Codex 0.172.0 session on macOS used GPT-6.2 Sol at low effort with the trusted installed candidate and ordinary read/write hosted OAuth approval. The startup hook completed with hosted recall. An ordinary turn settled one synthetic project decision without asking the model to save it. The model called hosted `remember` once. An independent `recall` saw exactly one matching decision. Replaying the model's exact `remember` arguments through the same OAuth connection returned the same item ID, and a further recall still counted one match. The canonical TextPack SHA-256 matched its indexed revision. The test file went to recoverable Trash. Both temporary app tokens, the OAuth family and its access token were revoked.

The session used two model tool calls, 59,647 input tokens including 46,208 cached, and 323 output tokens. The lifecycle checks above used a loopback response fixture. This one hosted model trial does not enlarge the earlier 20-session confirmation.

## Fresh ARM64 Linux lifecycle

The dedicated Oracle ARM64 Linux host used the [official standalone 0.172.0 release](https://github.com/openai/codex/releases/tag/rust-v0.172.0) with its verified archive SHA-256. A fresh temporary home and Codex profile installed and trusted the local marketplace candidate at `b1bdb61a`. The profile had no model login. Codex completed read-only hosted OAuth using `mcp login texttext --no-browser`, normal approval in isolated Chromium, and the authorization callback submitted to the Linux process.

Independent MCP readback found the retained test decision. The trusted plugin injected that exact decision at startup, after reloading a saved thread in a new app-server, and after manual compaction. The three events each started and reaped one child app-server. The unrelated configured connector never ran. The response fixture received four loopback requests and no paid model requests were made.

The first signed-out startup assertion failed before the fixture had captured the hook notice and its child-launch file was absent. The cause was undetermined. An instrumented rerun and one separately installed fresh signed-out profile passed startup, resume and compact with no private brief. The authenticated run passed all three events on its first attempt. The test app token, OAuth family and access token were revoked. Process and directory cleanup passed on the Linux host.

## Default transport and public plugin

Commit `12d4fbd6` enables native-first routing. The trusted hook uses hosted Codex OAuth only when its native helper is absent. Native helper failures, native sign-out, account opt-out, and notebook pause keep their existing outcomes. Explicit `native` and `hosted` overrides remain supported. The 29 hook tests and the static Codex integration check passed.

Official Codex 0.172.0 installed public plugin `0.2.0+codex.20261201051712` from the normal GitHub marketplace commands in a fresh Mac profile. The installed hook, hosted transport, project-memory skill and manifest matched the source bytes. The served checker found all seven skills. On ARM64 Linux, a separate fresh profile installed the same bytes from the pinned local marketplace. On the Mac a process sandbox hid only the installed helper from the fixture and left the app installed. On Linux the helper was absent.

Both runs used ordinary read-only hosted OAuth and the trusted installed hook, with the transport override unset. Each recalled the exact private test decision at startup, resume and compact. Each produced three child app-servers that exited, zero unrelated connector launches, four loopback response requests and zero paid model requests. Both temporary app tokens, two OAuth families and their access tokens were revoked. The isolated directories were removed.

Hosted Connect continues to show **On request** until it has a trusted observation of automatic activation. Managed Codex Cloud and cold four-action setup remain open.
