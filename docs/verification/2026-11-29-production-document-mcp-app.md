# Production document MCP App

Verified uncached build `texttext-oracle-20261129T084857Z-1f8b7cf9` with the retained disposable account, normal MXroute sign-in, and three separately authorized OAuth grants. An opaque-origin iframe in a Chromium reference host used the real public MCP endpoint through a per-viewer proxy. The authenticated `read_item` tool declared `ui://texttext/document-v1`. The resource matched the deployed static widget byte for byte.

- The read-only grant opened the private document, displayed **View only**, and hid **Save changes**. A direct write with that grant was denied.
- Two edit grants opened the same initial hash. Editor A saved new text and an independent MCP read returned the exact body. Editor B's stale save was refused and its unsaved text stayed visible. Reloading the document showed editor A's version.
- Revoking editor B's grant blocked both save and refresh from its still-open iframe. An independent read confirmed the saved body was unchanged. All six temporary OAuth families across the initial run and verification rerun rejected subsequent access and refresh.
- The [disposable document](https://texttext.app/vault/ac9ecf21-be75-4cb2-9f81-73e5f8bbe095?item=f986dbee-bb95-45c4-891f-7fdf710a2499) remains available to its owner. The browser contexts, loopback proxies, and temporary local session file were closed or removed.

The reference host verified the MCP Apps message flow. ChatGPT and other first-party host clients were outside this trial.
