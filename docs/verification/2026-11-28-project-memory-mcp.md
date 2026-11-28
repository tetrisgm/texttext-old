# Project memory over local MCP · 2026-11-28

Run `bash scripts/verify-project-memory-mcp.sh` on the Mac. The fixture mounts the real MCP POST handler over loopback HTTP and uses a private PostgreSQL socket, a temporary vault, and synthetic accounts and connections. It shuts down its processes and removes the fixture on exit.

- Passed 21 MCP calls across two accounts and three independent bearer connections. A lookup left the project absent, and provisioning was denied while account consent was off. After consent, two concurrent first saves returned identical folder receipts. A distinct fork identity returned a different, absent mapping.
- A fresh same-account connection retried note creation and received the same receipt. Folder-scoped search returned one item. A new read returned the original item, exact decision reason and source link, and draft status.
- The second account received a separate project mapping. Reads of the first account's note were denied before deletion and again after restoration.
- The MCP delete call staged a proposal and left the note readable. The owner decision service approved it. The fresh connection verified the note was unavailable, found it in Trash, then restored it. Replaying the restore returned the same receipt. The restored item retained its ID, path, decision content, and draft status.

This fixture exercises protocol clients against the local MCP route. It leaves hosted client authorization, automatic agent capture, cross-machine recall, repository discovery and rename, ambiguous filing and correction, tentative and superseded decision semantics, and the browser approval experience open.
