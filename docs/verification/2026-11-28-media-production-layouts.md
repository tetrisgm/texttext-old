# Media production layout acceptance

November 28, 2026. A real Claude Code session used the canonical TextText MCP
endpoint to author and save two validated folder layouts, then created one
private record using each resulting template. The browser imported and saved
the layouts in separate folders. Both test accounts and their grants were
disposable.

- In hosted Chromium, dragging the task from Not started to Done moved the
  existing record. Canonical MCP readback confirmed the persisted state. A
  separate fresh Codex session used its own read-only grant and reported
  the exact task title, item ID and Done status.
- The decision view moved its existing decision from Open to Adopted using the
  status control. Canonical MCP readback confirmed Adopted and the original
  rationale.
- The browser downloaded both designs. The export inspection checked fixture
  text and source URL, private item and workspace IDs, the earlier revision’s
  unique marker, and a saved comment. It also checked the template format for
  excluded example and starter records. The exported JSON round-trips unchanged
  through the application's portable design validator.
- An independent account workspace imported the older release's task layout.
  The new-item default control offered zero matching options. Commits
  `674af7aa` and `3fa47ca4` expose the imported workflow in that control and
  derive the starter status from the layout.

- On hosted build `texttext-oracle-20261128T220331Z-3fa47ca4`, the second
  account imported each exact exported layout into a separate folder.
  Each plan round-tripped through another browser download, saved its
  workflow as the new-item default, and created a record via **New note**.
  Direct TextPack and MCP reads confirmed the custom type and initial
  status. Dragging the two new records to Done and Adopted persisted
  both changes through MCP readback.
- A click while the default save was pending could create a generic note.
  Commit `42a9fae8` routes the save through the workspace's existing
  operation gate. A Chromium regression held the write and confirmed
  that **New note** becomes available only after the save settles.

The layouts and import steps are in
[Media production folder designs](../../presets/folder-designs/README.md).
