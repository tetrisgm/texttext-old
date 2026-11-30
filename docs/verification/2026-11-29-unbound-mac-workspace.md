# Unbound Mac workspace

The signed private Mac build 1337 from `5a38c221` opened a disposable folder through the installed app with isolated sign-in state. A loopback endpoint refused account discovery throughout the trial. The folder had one preexisting TextPack and one bare subfolder.

- Opened and edited the existing note, then created, saved and reopened a second note through the app.
- Added and edited an introduction in the bare subfolder. The folder showed the saved text as its introduction. The menu offered Local recovery and omitted hosted folder move and subtree Trash. Recovery explained that it restores a retained version as a separate file.
- After quitting, an independent read of the three TextPacks confirmed both note bodies, the new note title and the introduction body. The folder had no hosted binding and contained exactly one introduction TextPack.

The owner app was reopened with its ordinary workspace. The disposable local fixture was removed, and its temporary device connection was revoked and confirmed absent on a fresh reload.

The focused Swift test rejects a same-path folder replacement, replays the original introduction and refuses to recreate an explicitly removed file. The TypeScript and Chromium checks cover the shared local and hosted introduction UI. The later `dc5a90f4` change corrects the local recovery wording in Search and actions and passed its Chromium regression.
