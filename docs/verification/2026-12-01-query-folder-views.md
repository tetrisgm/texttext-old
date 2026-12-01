# Indexed query folder views

Verified on the Mac with disposable local PostgreSQL and file storage, the actual MCP and workspace listing routes, and isolated Chromium. TypeScript passed. The integration fixture made 100 MCP requests across its project-memory, view and collaboration cases.

- One saved list projected two original tasks in different folders. A guarded layout change kept its stable link and narrowed the scope to one source folder. An explicit source record supplied its board workflow. Updating the original task to Done removed it from the In progress query on a fresh read.
- A second account could open the query view without receiving either source record. Giving it access to one exact record showed only that record. Revoking the grant removed it again. The exported layout excluded the source folder ID, record ID and private prose.
- Chromium showed the cross-folder card, omitted an unrelated immediate child and sent the move to the original record path. After the move, the refreshed query no longer showed the card. Narrow light and dark layout checks passed in the same fixture.

Run the [loopback fixture](../../scripts/verify-project-memory-mcp.sh) and [isolated browser regression](../../src/local-vault/__tests__/task-board.browser.mjs). The browser fixture supplies an authorized projection and exercises rendering and writeback routing. The HTTP fixture independently verifies live filtering and authorization. Native query delivery, deployed verification and explicit board adoption of existing untyped notes remain open.
