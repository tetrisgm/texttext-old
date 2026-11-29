# Shared folder board

On live Oracle build `texttext-oracle-20261129T195508Z-7c846853`, the owner opened the populated **Portable workflow 9d100921a4** board and shared its disposable folder with a separately signed-in viewer. Both accounts opened the same folder link and saw **Source task 9d100921a4** in **To do**. The viewer opened the original card with **Read only** visible. No drag controls, status pickers, or folder design controls were available. An authenticated TextPack PUT with the current ETag was rejected with HTTP 403.

The owner revoked the folder grant and confirmed it was no longer listed. The viewer's card and folder design requests both returned HTTP 404. Reloading removed the board and card. The independent owner download matched the exact previous bytes and ETag for the 5,232-byte card, SHA-256 `7aad61cf7ba9b30556fd8580f54f7d4a4ea2ead94ee835cc274ea1213d9812aa`, and the 3,732-byte design, SHA-256 `3e2b115456e88437e0ddb5db475e333eeb437b6742fb8b75f4467d82822cae3c`. Both headless Chromium contexts closed.

The [board regression](../../src/local-vault/__tests__/task-board.browser.mjs) passed in Chromium and headless WebKit. A folder grant read and rendered its saved board. An item-only grant showed the item in the standard document grid and made no folder design read. The 29 focused workspace permission and listing tests and TypeScript passed.
