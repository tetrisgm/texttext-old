# Hosted workspace hierarchy

On Oracle build `texttext-oracle-20261130T005201Z-2608f81c`, a retained test account created **Hierarchy check dd861b7f** inside the existing disposable **Portable Source 9d100921a4** folder. The server returned the exact nested path. The new folder opened from the workspace hierarchy as an ordinary document view, without inheriting its parent's board.

From **Workspace home**, **New note** created a real TextPack at the workspace root and selected its sidebar row. The operator entered a name and body, then used **File → Move to folder** to file it in the new nested folder. The authenticated manifest contained the same item ID, `55a0d162-c763-4014-8727-9e61a92a3d3c`, exactly once and at the new path. The original root path was absent. Selecting the child from the sidebar reopened the saved title and body. A fresh page opened the same item link at the new path, and an independent authenticated download matched the 2,854-byte saved archive, SHA-256 `6426ee2e230c396bbd3fee46660e52752827c7ec47fbf98d2fd88e38539caf0b`.

The selected row showed the saved title. An independent installed-Mac trial observed the unselected row falling back to its generated **Untitled** filename after navigation, although the saved content retained its title. Hosted listing rows on this release also omit the document title. This receipt verifies visibility, selection, filing and stable reopen. Unselected saved-title display needs its own retest after the fix.

The test note was confirmed in recoverable Trash and the browser contexts closed. The single empty synthetic folder remains because the hosted file-vault folder endpoint supports creation and has no folder Trash action. Existing fixtures and owner records were preserved.
