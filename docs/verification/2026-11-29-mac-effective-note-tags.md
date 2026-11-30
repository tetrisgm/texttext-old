# Markdown tags in Notes previews

The focused Mac regression opened a stamped disposable TextPack whose `text.md` changed from `original` to `changed` while `document.json` stayed byte-identical. The original native preview returned `original`, and the shared full reader returned `changed`. The fix uses effective tag precedence in native and hosted previews and leaves the archive untouched. Twenty-five focused Swift tests and 31 shared preview and reader tests passed. They cover Markdown-only edits, the JSON-only control and explicit tag clearing.

In signed installed TextText 0.211 (1326), an isolated offline workspace initially showed **#original** and the independent **#control**. External replacement changed only the Markdown entry. The installed Notes view removed **#original** and added **#changed** without reopening the folder. Choosing **#changed** left only the changed card. Opening that card showed its exact title and unchanged body in the installed read-only view. The headless Notes reader separately showed the same effective tag inside the open card.

The selected archive remained byte-identical to the replacement after opening. The fixture app quit, and the owner's normal workspace reopened. The hosted preview change was checked locally.
