# Hosted folder Trash and restore

On November 29, 2026 Pacific time, Chromium ran against Oracle build `texttext-oracle-20261130T063342Z-986ffe56` in the disposable workspace. The owner used the workspace's **Move folder to Trash** and **Restore folder** actions. Independent owner and viewer HTTP requests checked the resulting state.

- Trash removed four folder paths, including an empty leaf, and made both descendant document links unavailable. The same two document IDs and four stable folder IDs returned after restore. Both restored documents matched their original structured content and path.
- A replacement folder at the original path caused HTTP 409. The retained folder appeared in Trash throughout. After the replacement was moved to Trash, the same restore request and operation ID succeeded.
- The viewer's two scoped folder grants were ineffective during Trash. After restore, the surviving grant resumed and the grant revoked while the folder was in Trash stayed ineffective.
- The two fixture grants were revoked and the fixture was moved to recoverable Trash.

Mac development checks covered the native request bridge and Finder's guarded structural routes. The [paired backup drill](../../release/oracle/README.md#paired-database-and-vault-backup) additionally restored nested archived folders, folder and item IDs, document content and asset bytes, and a dormant grant into scratch PostgreSQL and vault copies.
