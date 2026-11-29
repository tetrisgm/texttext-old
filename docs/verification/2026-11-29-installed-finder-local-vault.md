# Installed Mac Finder edit in the current workspace

Installed TextText 0.211 (1319) signed into the current Oracle-backed workspace. Created one private test note with item ID `8eb8cf47-f23b-45a0-8fe5-f18774d89798`. Its exact baseline body was `Finder acceptance baseline 8c4e2a.` in the Mac note and in separately authenticated Safari.

The installed app displayed the selected iCloud Drive workspace path. In Finder, Go to Folder opened that workspace's Notes folder and showed the downloaded fixture TextPack. An external staging copy retained its item ID and all other archive entries, replacing only the marker in `Document.textbundle/text.md` with the equal-length `Finder acceptance external 8c4e2a.` The staged ZIP passed its integrity check. Finder Copy and Paste prompted to replace the same-named item. Selecting Replace wrote the staged TextPack to the selected workspace, with byte SHA-256 `23580a54ddde51b441782b27e59e423955f7200025fa6ed65e3f1e9ff3190e17`.

Safari showed the exact replacement spontaneously and again after Command-R on the same item. The authenticated current-item command read the same normalized body and returned hosted revision `2f55e1ead16689e43a84b90423b8524e227b50b85b66403f0513685ca957cb16`. After Command-Q and launching the installed bundle again, Mac TextText reopened the same relative path and displayed the exact replacement. The file SHA-256 identifies the raw replacement archive. The hosted revision identifies the accepted server representation.

The initial acceptance used the regular Finder path into the current app's selected folder. The TextText File Provider extension still uses the legacy Sync v1 route, and the installed local-vault window does not register that extension for the current account. The existing demo domain remained in place. Current-account Finder Locations acceptance is open.

Removed just the fixture using the Mac note's Delete action. The active local path disappeared and the authenticated Trash result showed the same UUID and hosted revision, available for recovery.

## Show in Finder

Signed local Mac 0.211 (1320) adds **File > Show in Finder** for the current TextPack. In the installed app the menu item was disabled in the Notes listing. Opening the existing changelog enabled the command. Selecting it brought Finder to the Notes folder with `TextText Changelog-f73442e3.textpack` selected in the current workspace. Returning to Workspace Home disabled the command again. The focused browser bridge check verified that opening the note reports its path and workspace root and that Home clears the selection. TypeScript passed. The installer verified the app and extensions and reported runtime-health warnings for the local candidate's build and workflow attestations.
