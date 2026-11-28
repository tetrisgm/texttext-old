# Canonical HTTPS and CLI OAuth

November 28, 2026. Oracle deployment
`texttext-oracle-20261128T213451Z-de910f96` answered on
[https://texttext.app](https://texttext.app) with a publicly trusted certificate.
The normal Mac resolver reached the apex. The sign-in page, OAuth discovery and
protected resource metadata returned HTTP 200. Discovery named the apex as both
issuer and authorization server and identified the public `/oauth/token` and
`/api/mcp` URLs.

Both www and reboot hosts presented trusted certificates. Each redirected HTML
navigation to the canonical URL, preserving the path and query. Each returned
HTTP 404 without a redirect for `/api/mcp`, `/oauth/token`, OAuth discovery,
and a browser request with an Authorization header. An alias TLS SNI with a
forged canonical Host header received HTTP 421. The switch used the existing
standalone HTTPS service and kept the original Caddy configuration on disk.

## Native browser authorization

The trials used fresh connector settings, disposable TextText identities, and a
Chromium consent page backed by the live app. The test supplied a synthetic
browser session. Provider login and the cloud connector interfaces were
outside these trials.

- **Codex CLI 0.172.0** installed the connection with
  `codex mcp add texttext --url https://texttext.app/api/mcp`.
  It used the verified Codex metadata and native ephemeral loopback callback.
  Its saved access token authenticated the public MCP endpoint. The test marked
  the disposable local cache expired. Codex app-server refreshed it, replaced
  the access and refresh tokens, and the new access token authenticated the
  public MCP endpoint.
- **Claude Code 2.1.332**, using the checksum-verified Linux ARM64 package and
  a fresh Oracle CLI home, installed the public client
  `texttext-native-cli` and completed `claude mcp login --no-browser texttext`
  with the real browser callback returned to the terminal. A fresh Claude
  process reported Connected. Its saved grant returned the exact fixture
  workspace through the public MCP `get_workspace` tool. After the test
  marked the disposable CLI cache expired, a new Claude process rotated the
  refresh token and the new grant returned the same workspace.
- The Mac Claude test exchanged the callback and received a grant family,
  but the isolated credential store failed to save it. The stable 2.1.326
  run reproduced the local storage write failure and a fresh process had
  no token. The Linux run used its own file-backed CLI credentials.

The fixture accounts and their grants were removed after the trials.
