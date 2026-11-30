# Page nesting and folder introductions

On November 29 Pacific time, hosted Chromium and independent owner readback verified Oracle builds `texttext-oracle-20261130T064542Z-ebc44836` and `texttext-oracle-20261130T071344Z-e98df02e` in the disposable workspace.

- **Add subpage** promoted the open note, then opened the standard creation picker inside the new folder. Creating a note there produced one child alongside the original introduction. An independent request at the original page ID returned the same authored content at its new landing-page path. The promoted folder used that same ID.
- A separate bare folder used **Add folder introduction** to open the ordinary note editor. After typing and returning to the folder, the saved body appeared once in the folder introduction. Independent requests confirmed one introduction TextPack and the original, distinct folder ID.
- The fixture went to recoverable Trash following the checks.

A browser fixture exercised a lost promotion response, a lost introduction response after file creation, and successful retry with the original operation IDs.

Signed Mac 1336 opened and edited an introduction in its ordinary note editor. The app displayed the saved body once, and independent Oracle readback matched the exact body and single TextPack. Its connected **Add subpage** request was refused because it used the mirrored file hash as the hosted revision. On 1337, the editor's clean checkpoint bound the exact on-disk file hash to the current hosted revision while the mirror baseline still held the prior local hash.

Commit `e98df02e` uses that acknowledged checkpoint when its path, file hash, and item identity match. The focused Mac checks passed 40 sync and 35 relay tests, including refusal with a pending editor journal or a same-item pack replaced by an external writer.

On November 30 Pacific time, signed Mac 1339 completed connected **Add subpage** against matching Oracle. Continue opened the standard template picker, and choosing Note opened a blank child editor with the promoted folder breadcrumb. Independent Oracle readback found exactly one new Note beneath that folder, the same original page and folder ID, and the exact original title and body. A later **Add folder introduction** action on a separate bare folder created one hosted pack, but the native mirror paused with a retained move intent and could not open that introduction in this run.
