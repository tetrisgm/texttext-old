# Agent Activity and text Undo

On December 1, [e10f2d57](https://github.com/tetrisgm/TextText/commit/e10f2d57) passed local API, browser and Mac bridge checks. Activity opens from the workspace menu or Command-K. A folder view can switch between its subtree and the whole workspace. The history is available to the owner in a browser session or the trusted native app.

- **Attribution and passages.** A canonical agent write saved the connection label and before/after hashes in its durable receipt. Activity reopened those retained revisions, checked the current item, and showed the changed span and its source when present. New receipts carry this data.
- **Undo.** Ten scratch PostgreSQL runs placed a later human edit before or after the agent edit. All ten reverted the agent's span and retained the complete human addition. Retrying the same Undo reported it as already reverted. A later human edit that overlapped the agent span refused Undo and retained its text.
- **Correction.** Marking a fixture as **Not a decision** preserved its text and item ID. The next recall returned it as a correction example and excluded it from current decisions.
- **Product checks.** The focused run passed 30 tests across six files. The isolated Chromium fixture passed folder and workspace views, passage review, guarded actions, and viewer exclusion. The Mac Swift test verified the relay's bound workspace and operation validation. All 14 hook tests, staged TypeScript, and lint passed. The scratch database stopped and the browser fixture closed.

Hosted Activity and an installed Mac click-through still need acceptance after delivery. Undo covers changed text and declared statement, reason and source fields. It refuses when the current revision or changed text cannot be reconciled with the retained edit.
