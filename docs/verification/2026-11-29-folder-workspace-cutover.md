# File workspace cutover

On November 29, signed local Mac build 1329 and the Oracle release at `44dac402` passed the first folder and feed checks. The owner’s workspace was restored after the installed-app trials. The public Mac channel was kept paused.

- **Folder navigation.** Bookmarks and Research both opened as ordinary folders. Selecting Bookmark library for Research persisted across navigation. Selecting Plain list removed its reader. [Installed Mac trial](2026-11-29-mac-file-folder-views.md)
- **Bookmarks.** A Netscape HTML import by the disposable owner created one nested TextPack under **Bookmark transfer 1d7621c5**, ID `3ed8d0d0-28a1-48c6-8a60-b7b5b1b01f48`. Repeating the import skipped one item. Export returned its nested folder, source, save date, tags and description. A second account received HTTP 403 on import.
- **Feeds.** A subscribed folder received ten NASA articles with the browser closed. The installed Mac opened a retained article by its file identity. Keep preserved the current ID, path and child count. Dismiss moved that ID to Trash. [Feed producer checks](2026-11-29-unattended-file-feeds.md)
- **Recovery.** During a quiet window on the dedicated Oracle host the deployed backup tool created `texttext-20261130T032447Z-afb1683f.pair`. A scratch restore validated the 269,408-byte archive, 54 table counts and a 12,278,450-byte vault containing 2,110 files and 851 directories. Its vault digest was `53f4a153d07229a8f0db1412594d782742aca154a5017fefbff4426c0614a39b`. This production sample had zero folder grants requiring new filesystem identities. The independent fixture exercises valid and revoked folder grants, recovery operations and an interrupted write. The drill removed its scratch database and vault. The service restarted successfully. Scheduled daily backups cover SQL. Paired backups use the separate quiet-window procedure. [Recovery procedure and fixture](2026-11-29-paired-vault-backup.md)

The next Oracle web deployment, `texttext-oracle-20261130T033441Z-0355371a`, applied 50 migrations, passed authenticated write/retry/restore smoke checks and retained the preceding release. It includes guarded template creation, page promotion and retirement of historical SQL content writers. The authenticated owner’s legacy reading tick returned HTTP 410. An authorized disposable native connection also received HTTP 410 on the three retired file, folder and per-item capture mutation routes. The trial revoked its named grant and verified the bearer was refused. Windows acceptance remains deferred.

## Further installed and live checks

- On signed local Mac 1330, turning a standalone page into a folder kept its exact archive. **Show in Finder** selected it at the new physical path. On Oracle, the original item grant and URL worked after promotion, then a narrower child grant exposed only its child. [Page promotion](2026-11-29-page-promotion.md)
- On Oracle release `texttext-oracle-20261130T034336Z-4ef78f95` and signed local Mac 1331, marking an item read changed one person's state. The other account still saw it as unread and both accounts received the same archived bytes. Three portable reading layouts use this preference. [Private reading](2026-11-29-private-file-reading.md)
- Four concurrent requests for the owner's 367-item manifest returned one revision. The installed Mac CLI reopened the original changelog twice. Its 1329 and 1331 entries were saved through hash-guarded writes and verified by reading the original record. [CLI contention](2026-11-29-canonical-cli-inventory-contention.md)
- A controlled two-publisher fixture mixed subscriptions with a handwritten note and manual bookmark. The second publisher reused an entry key, failed one fetch, then delivered one new file on retry. Every previous ID, path and revision survived. The paired restore fixture also restored viewer-specific read state across 55 tables and 32 files. [Mixed-folder regression](../../src/lib/vault/rss-poll.db.test.ts) · [Restore fixture](../../scripts/verify-paired-vault-backup.ts)

After the private reading migration, a second production pair, `texttext-20261130T035152Z-31b115f1.pair`, restored 55 tables, including 2 private reading rows. The restored vault contained 3,109 files and 15,667,979 bytes, with SHA-256 `57230e470d7617b4d8b8cc5a872206634f65fc395b815d7b77cae59a9752df2b`. The TextText service restarted, and the drill removed its scratch database and vault.

## Final hosted verification

Oracle release `texttext-oracle-20261130T040443Z-4cf667e2` applied 51 migrations and passed the authenticated create, edit, retry, delete and restore smoke tests. Signed private Mac build 0.211 (1333) was installed from the same commit. Its signature and three extensions verified.

- The hosted page promotion trial preserved all 666 archive bytes, the original link and history. The folder rendered its introductory page once. Revoking parent access preserved a narrower child grant. [Promotion and grant checks](2026-11-29-page-promotion.md)
- An author selected one of two NASA links and closed the editor immediately after save confirmation. The independently downloaded TextPack retained all 228 authored bytes and 9,492 bytes of separate source text. A second account could read the saved source with zero extraction requests. The older affected checkpoint also reopened with the same epoch, archive bytes and ETag. [Linked-page checks](2026-11-29-note-linked-page-capture.md)
- On installed Mac 1333, **Save linked page** captured a NASA article. Leaving and reopening the note showed both original paragraphs, their link and the expandable article. An independent download confirmed the same ID, 186 unchanged authored bytes and 9,757 captured bytes. The owner’s workspace reopened and the disposable grant was revoked. [Installed trial](2026-11-29-note-linked-page-capture.md)

## Recursive child inventory

On signed private Mac 0.211 (1334), the workspace root opened an existing folder, whose saved layout linked to a nested folder. The nested folder’s plain Cards and List views both showed a document and an empty folder together. Opening the empty folder displayed its own path and empty state. Returning and opening the document displayed its original body. The trial restored the owner’s workspace and verified its window and selected workspace path.

The default view uses one ordered, paginated set of immediate children. The specialist board fixture retained its child-folder links. Regression checks covered a promoted page, restricted sharing and validated design records, including an ordinary file with the same filename. The browser fixtures and TypeScript checks passed. The installed app signature and its three arm64 extensions verified. The private installer reported advisory workflow and build-attestation warnings. The [remaining model gaps](../plans/file-workspace-product-audit.md#recursive-workspace-follow-up) include folder lifecycle and identity across filesystem restores.

Oracle release `texttext-oracle-20261130T045242Z-a276b25f` passed the authenticated deployment smoke test. The hosted browser reopened the same disposable note and read back all 2,677 archive bytes (SHA-256 `d16e7278683f4d2e3118690c9f04255ac08468192bc76a239caf0e59bc714a10`). The installed CLI independently listed all five folders in the owner’s workspace as immediate root items and opened one folder with two documents. The browser fixture’s empty directory remains under its disposable parent because folder Trash is pending.

An independent hosted agent listed exactly one folder and one document at the chosen level. Recursive listing returned two folders and one document. The empty leaf returned zero items. Each immediate child referenced the expected parent. The validated design was excluded, IDs were unique, and all three inventories were complete. The disposable note went to recoverable Trash. Both temporary credentials were revoked, the final agent call returned HTTP 401, and the browser sessions closed.

## Durable folder operations and file-based feeds

Oracle release `texttext-oracle-20261130T063342Z-986ffe56` passed the authenticated create, edit, retry, Trash and restore deployment smoke. The same revision installed as signed private Mac build 0.211 (1335). Code signature verification passed. The installer reported advisory runtime attestation and workflow warnings.

In the disposable workspace, anonymous requests to RSS, Atom and JSON feeds each omitted a private file, included its canonical public link after explicit publication, and omitted it after unpublish. All nine assertions passed. The fixture was moved to Trash.

A local paired backup and scratch restore exercised a trashed folder, its descendants and folder grants. A grant revoked while the folder was in Trash stayed revoked on restore. The core implementation is in `02a283cf` and the restore drill is in `24ee9fa3`.

## Private Mac 1339 and Oracle

- Signed Mac 0.211 (1339) and Oracle `texttext-oracle-20261130T071344Z-e98df02e` used commit `e98df02e`. The installed app passed deep signature verification. The installer reported advisory runtime attestation and workflow warnings. Oracle applied 51 migrations and passed its authenticated write, retry, Trash, restore and recovery smoke.
- The installed CLI opened an owner's ordinary folder by ID. Its stable URL and both immediate child IDs matched a separate hosted folder listing. Rechecking anonymous RSS, Atom and JSON feeds again passed all nine visibility checks. The temporary publication was unpublished and the file moved to Trash.
- The standard Mac-hosted `npm test` command passed its browser groups and Vitest suite. Vitest ran 5,652 passing cases and skipped 170. The database-enabled publication and paired restore checks ran separately.
- [Finder and OPML](2026-11-29-finder-structure-opml.md) · [Hosted subtree restore](2026-11-29-hosted-folder-trash.md) · [Page nesting](2026-11-29-page-nesting-and-introduction.md) · [Unbound local folder](2026-11-29-unbound-mac-workspace.md)

The original owner changelog received one verified 1339 entry. The existing reboot board card was updated and read back with the same workflow state. Its temporary OAuth connection was revoked. The next installed run completed connected **Add subpage** on 1339. A subsequent introduction reached Oracle while the Mac mirror paused. See the [nesting receipt](2026-11-29-page-nesting-and-introduction.md).
