# TextText download and gallery web release · 2026-12-01

Independent uncached HTTPS returned `texttext-oracle-20261201T120102Z-f3e9d3a4`. The official web-only release used the frozen source, took a pre-migration SQL backup, applied 54 ordered migrations and passed the authenticated read, write, retry and recovery smoke. Oracle retained the preceding release.

- The stable ZIP URL returned a direct HTTP 404 with no redirect, `Cache-Control: no-store`, and guidance to open the web workspace. Download and both signed-out and signed-in Connect pages explained why the public archive was unavailable. The web workspace opened and an authenticated hosted MCP request resolved the expected workspace.
- An already opted-in account copied the Codex setup command to an isolated Chromium clipboard. The [warm helper acceptance](2026-12-01-public-codex-distribution.md) covers actual helper use separately.
- A hosted disposable gallery measured a 54-pixel gap between the folder header and image grid in wide light, wide dark and narrow Chromium layouts, with no horizontal overflow. The preceding [local gallery walkthrough](2026-12-01-workspace-browser-walkthrough.md) measured 98 pixels before the fix. The live fixture went to recoverable Trash and all four temporary tokens were revoked.

The exact source passed 29 release and Connect tests, the Codex setup browser fixture, three gallery browser checks, the focused gallery walkthrough and the official production package checks. The unrestricted legacy walkthrough still reaches its outstanding first-action assertion. Signed Mac 1343 remains installed. Newly signed installation and physical input acceptance remain behind the [provisioning gate](../reviews/2026-12-01-claude-mac-provisioning.md).
