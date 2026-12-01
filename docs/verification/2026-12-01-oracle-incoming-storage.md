# Oracle incoming archive storage

The first `f27460af` deployment stopped at its required SQL backup, before migrations or switching `current`. Preflight had passed with 7,622,848,512 bytes free, but transfer and unpacking reduced available space below the unchanged 7 GiB backup budget and floor. The site continued serving `58971b3c`.

Read-only inventory found 35 unpacked releases (27 GiB), incoming archives (8.1 GiB), backups (101 MiB) and runtime state (115 MiB). Under the owner's authorization to remove older TextText versions, the manual [incoming pruner](../../release/oracle/prune-incoming.mjs) selected only duplicate incoming archives whose matching unpacked releases and archive checksums verified. Its stable dry-run plan was reviewed before applying the exact plan hash.

Apply removed 31 incoming directories totaling 8,030,287,392 file bytes. All 35 unpacked releases remained. The current `58971b3c`, preceding `ffd1e011` and new `f27460af` incoming archives remained. Free space rose to 14,770,655,232 bytes. TextText, PostgreSQL and HTTPS stayed active; the current symlink did not change. The pruner cannot address backups, runtime state or unpacked releases. No timer, job or automatic retention was installed.

Four fixture tests and eight adjacent storage/backup tests passed. They cover stable identical plans, counted application, unknown files, missing releases, checksum mismatch, symlinks, path normalization, current-version and file changes after planning, and preservation of release/state/backup sentinels. [Manual procedure](../../release/oracle/README.md#prune-duplicate-incoming-archives).
