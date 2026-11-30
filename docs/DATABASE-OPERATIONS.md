# Database operations

- Development, tests, and Mac builds use local PostgreSQL from `.env.local`. The November 28 replacement host `shared-products-arm` runs a separate PostgreSQL 16 instance at `127.0.0.1:5433`.
- The owner authorized a fresh database and credentials for the clean-start deployment at `https://texttext.app`. The owner subsequently confirmed there are no clients or historical data to migrate. Existing [workspace copies](verification/2026-11-28-host-recovery-inventory.md) are outside the reboot. The former Oracle VM and boot volume were intentionally terminated on November 7.
- The replacement holds production database and authentication secrets in root-owned mode-0600 files under `/etc/texttext`. The four formerly documented `texttext-oracle` Keychain entries were absent on this Mac during recovery. Never print credentials or pass them in command arguments.
- Use the human-invoked `release/ship.sh --web-only` from the Mac. The reserved address `146.235.201.5` now belongs to the replacement. The [canonical release](verification/2026-11-28-canonical-oracle-release.md) uses the apex hostname for application and connector traffic. Use the loopback database on Oracle for deployment migrations.
- [Oracle operations](../release/oracle/README.md) describes validated daily Oracle-local backups, recovery, resource limits, and deployment rollback. For an existing installation, deployment verifies the incoming release and uses that release's backup implementation before migrations. Application rollback does not undo schema changes.
- The daily PostgreSQL archive excludes canonical file content. Use the
  [paired backup and scratch restore](../release/oracle/README.md#paired-database-and-vault-backup)
  during an authorized quiet window to verify both stores and their folder grants.
- Local backup and deployment preflight reserve 2 GiB of free Oracle storage by default, configurable with `TEXTTEXT_STORAGE_MIN_FREE_BYTES`; a space refusal preserves existing validated archives.
- The owner deleted the Vercel Blob store on 2026-09-30 before copying its
  objects. Media and Mac release artifacts previously held there are unavailable.
  Database backups were local to the terminated Oracle VM by owner decision and
  did not protect against loss of that VM or its block storage. Identify a
  trusted backup before claiming production data recovery. On a replacement
  host, verify the newest archive with a real scratch restore.
  See the current [handoff](HANDOFF.md) and
  [Oracle procedure](../release/oracle/README.md).
