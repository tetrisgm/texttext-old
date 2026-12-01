# Explicit board status for an ordinary note

Local Mac verification used disposable PostgreSQL and file storage, actual browser and native API request handlers, isolated Chromium, and a focused Swift request test.

An ordinary note in a standard board began in Unsorted. Its editor assigned Done using the status control. The board sent the original note ID and current board definition hash. The file command checked current note and board revisions, saved the declared workflow status, and kept its original ID, path, prose and existing field values. A fresh MCP read displayed Done. A later guarded status change succeeded using the new declared field. The original note also matched a note query.

The real route rejected stale note and board hashes and a manual agent token. Repeating the accepted operation returned the same receipt. Chromium verified the first move from Unsorted and the subsequent selected status. The Swift test verified the app relay pins the item and both revisions. Changing the saved view alone leaves ordinary notes unchanged.

Run the [HTTP fixture](../../scripts/verify-project-memory-mcp.sh), [browser regression](../../src/local-vault/__tests__/task-board.browser.mjs), and the Mac test `LocalVaultCollaborationTests.testBoardAdoptionRelayPinsItemAndBothRevisions`. This covers the standard folder board. Physical installed interaction and deployed acceptance remain open.
