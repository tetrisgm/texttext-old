# Installed Mac workspace hierarchy · 2026-11-29

Signed TextText build 1327, from [2608f81c](https://github.com/tetrisgm/TextText/commit/2608f81c), opened against an isolated local folder and an authenticated loopback TextText server. Both the manifest and the sidebar folder list started empty. The app showed its workspace home and no synthetic document-type sections.

In the installed app, I created and edited a root note, created the Research folder, and created a second note inside it. I reopened the root note from its sidebar row, moved it into Research with **File → Move to folder**, and picked Gallery in **Choose a look**. The moved item retained its ID, title and body at the new path. At workspace root, **More → New from template → Blog post** created a separate private document at root. I then added a real `Bookmarks` directory outside the app. The sidebar picked it up, and its **New note** action saved an ordinary note in that directory.

After quitting and launching a second process with the same fixture, the selected Bookmarks note reopened. I expanded Research and independently reopened both of its documents and the root article from the sidebar. The loopback manifest and both sets of TextPacks agreed on all four item IDs and final paths. Both sets contained the same saved titles, bodies and look references. The moved Gallery TextPack matched byte for byte.

Build 1327 exposed a remaining sidebar label defect. When I switched away from the root note, its sidebar row reverted to the generated `Untitled <id>` filename. After a fresh launch, all three unopened saved documents showed that fallback despite the saved titles in both copies of each TextPack. Selecting a row recovered its correct document and restored its title in the sidebar.

Both fixture app processes exited. The ordinary owner app was restored, and the isolated HTTP and PostgreSQL processes stopped.
