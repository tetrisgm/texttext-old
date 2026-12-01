# One-command agent folder views

Verified on the Mac with the actual MCP and agent CLI command routes, disposable local PostgreSQL and file storage. The integration fixture made 81 MCP requests, including the existing project-memory and collaboration cases. TypeScript and 93 focused tests passed.

- **Create and open.** One call created an empty project board from the standard validated workflow. The returned folder link contained the canonical folder ID. A CLI retry returned the original receipt. A fresh folder listing opened the board by that ID. The list, gallery and reader layouts also opened.
- **Writeback.** An ordinary new card inherited the board's declared initial status. A guarded change moved it to In progress. Repeating the creation command preserved the card's identity, order and saved status. An existing ordinary note retained its original hash. A guarded switch to list preserved the folder and view IDs and their link.
- **Authority.** An existing record supplied a custom workflow without a manual template-library step. A source from another folder, a folder with ambiguous workflows, a foreign account, and read-only access were refused. Changing the layout needed the saved view hash. A reused operation key could not change its arguments.

The inline blueprint follow-up ran 118 MCP requests in the full fixture and saved a custom triage board in one call. Repeating the same request and an equivalent request under a different key kept the view identity. Mixed layout and blueprint arguments and executable fields were refused. An existing note kept its original hash. A new card inherited Queued, accepted a guarded move to Cleared, and surfaced the updated status in a fresh read.

The [loopback fixture](../../scripts/verify-project-memory-mcp.sh) verifies the command and file-backed result. Existing untyped notes initially remain visible as unsorted records. Follow-up receipts cover [explicit note adoption](2026-12-01-board-note-adoption.md) and [indexed query views](2026-12-01-query-folder-views.md). Installed and hosted acceptance remain open.
