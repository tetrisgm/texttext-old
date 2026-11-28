# Project memory over local MCP · 2026-11-28

Run `bash scripts/verify-project-memory-mcp.sh` on the Mac. The fixture mounts the real MCP POST handler over loopback HTTP and uses a private PostgreSQL socket, a temporary vault, and synthetic accounts and connections. It shuts down its processes and removes the fixture on exit.

- Passed 26 MCP calls across two accounts and three independent bearer connections. A lookup left the project absent, and provisioning was denied while account consent was off. After consent, two concurrent first saves returned identical folder receipts. A distinct fork identity returned a different, absent mapping before it was provisioned for the design reuse checks.
- A fresh same-account connection retried note creation and received the same receipt. Folder-scoped search returned one item. A new read returned the original item, exact decision reason and source link, and draft status.
- The second account received a separate project mapping. Reads of the first account's note were denied before deletion and again after restoration.
- The MCP delete call staged a proposal and left the note readable. The owner decision service approved it. The fresh connection verified the note was unavailable, found it in Trash, then restored it. Replaying the restore returned the same receipt. The restored item retained its ID, path, decision content, and draft status.

## Editable pages

- Four authenticated requests to the real collaboration routes opened and saved two separate TextPacks using the same field mutation as the web board. The task moved from Not started to Done and the decision moved from Open to Adopted. A fresh MCP connection read the new underlying field values, exact original note body and source link, and pinned template for each record.
- The fixture inspected the two portable designs for sample text, private references, and tags, then saved and reread each design in a separate project folder. The Chromium folder-controls fixture also downloaded a design, checked its privacy markers, and imported and saved it in a separate folder. The export serializes the validated layout and excludes source documents, comments, history, sample content, starter values, and project-specific filter values.
- Run `node src/local-vault/__tests__/task-board.browser.mjs` for the Chromium fixture. It exercises dragging, the focusable status select and focus after moving, resolution through the Decision review layout, allowed transitions, read-only records, and narrow light and dark layouts. This browser fixture uses synthetic records and an injected save callback. The HTTP fixture uses separate protocol connections and performs the real collaboration write and MCP readback.
- Native board editing uses the authenticated account, workspace, item and v4 handoff capability. Focused tests distinguished a matching durable local checkpoint from a server acknowledgement and rejected a foreign account and a stale checkpoint lifecycle. Physical Safari drag, hosted cross-machine agent readback, and installed native acceptance remain open.

This fixture exercises protocol clients against the local MCP route. It leaves hosted client authorization, automatic agent capture, cross-machine recall, repository discovery and rename, ambiguous filing and correction, tentative and superseded decision semantics, and the browser approval experience open.
