# Page nesting and folder introductions

On November 29 Pacific time, hosted Chromium verified Oracle build `texttext-oracle-20261130T064542Z-ebc44836` in the disposable workspace.

- **Add subpage** promoted the open note, then opened the standard creation picker inside the new folder. Creating a note there produced one child alongside the original introduction. An independent request at the original page ID returned the same authored content at its new landing-page path. The promoted folder used that same ID.
- A separate bare folder used **Add folder introduction** to open the ordinary note editor. After typing and returning to the folder, the saved body appeared once in the folder introduction. Independent requests confirmed one introduction TextPack and the original, distinct folder ID.
- The fixture went to recoverable Trash following the checks.

The focused Mac bridge suite passed 34 tests. A browser fixture exercised a lost promotion response, a lost introduction response after file creation, and successful retry with the original operation IDs.

Signed Mac 1336 opened and edited an introduction in its ordinary note editor. The app displayed the saved body once, and independent Oracle readback matched the exact body and single TextPack. Its connected **Add subpage** trial found that the mirrored file hash and acknowledged hosted revision differed. The server refused that request before moving the page. The test account's app closed normally, its temporary authorization was revoked, and the owner app reopened. The Mac fix resolves the hosted revision from the exact acknowledged local baseline before it submits the existing promotion command.
