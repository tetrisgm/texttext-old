# Production document MCP App

Verified uncached build `texttext-oracle-20261129T084857Z-1f8b7cf9` with the retained disposable account, normal MXroute sign-in, and three separately authorized OAuth grants. An opaque-origin iframe in a Chromium reference host used the real public MCP endpoint through a per-viewer proxy. The authenticated `read_item` tool declared `ui://texttext/document-v1`. The resource matched the deployed static widget byte for byte.

- The read-only grant opened the private document, displayed **View only**, and hid **Save changes**. A direct write with that grant was denied.
- Two edit grants opened the same initial hash. Editor A saved new text and an independent MCP read returned the exact body. Editor B's stale save was refused and its unsaved text stayed visible. Reloading the document showed editor A's version.
- Revoking editor B's grant blocked both save and refresh from its still-open iframe. An independent read confirmed the saved body was unchanged. All six temporary OAuth families across the initial run and verification rerun rejected subsequent access and refresh.
- The [disposable document](https://texttext.app/vault/ac9ecf21-be75-4cb2-9f81-73e5f8bbe095?item=f986dbee-bb95-45c4-891f-7fdf710a2499) remains available to its owner. The browser contexts, loopback proxies, and temporary local session file were closed or removed.

The reference host verified the MCP Apps message flow. ChatGPT and other first-party host clients were outside this trial.

## A host-designed checklist

On release `texttext-oracle-20261129T112320Z-900d60bf`, a Codex-authored Chromium test host presented one checkbox over an ordinary Markdown task in the retained account. The host fetched the original record through hosted MCP, saved the checked state with its observed hash, and showed its save confirmation. TextText’s own MCP Apps editor opened the same stable ID and displayed the exact checked Markdown. A human-style edit in that editor unchecked the task and changed its label. Reloading the custom interface showed both changes. An independent MCP read matched the complete body and a new revision.

The host mediated authentication for its browser control. The temporary OAuth grant rejected access and refresh after revocation. This was a headless Chromium reference host with one account. First-party chat rendering and independent-account viewing still need separate acceptance. [Private checklist](https://texttext.app/vault/ac9ecf21-be75-4cb2-9f81-73e5f8bbe095?item=460f300c-dd56-41f3-83f6-0715f3eb1062)
