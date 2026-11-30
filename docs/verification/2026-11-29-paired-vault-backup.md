# Paired vault backup and scratch restore · 2026-11-29

On the Mac, the [paired proof](../../release/oracle/verify-paired-backup.sh) started a private PostgreSQL cluster, applied the release migration chain, and created a disposable workspace through the product store. A paired archive restored 54 PostgreSQL tables and 32 vault files into a new scratch database and vault.

The product read paths reopened the moved, deleted, and restored item at the expected path with its original item ID and accepted revision. Its Unicode body, exact image bytes, custom template version, and collaboration epoch survived. The reusable template, folder design, and original revision also reopened. An active item grant and one active folder grant still worked. A revoked grant and an older grant for a replaced same-name directory stayed ineffective. The restored pending write completed with one audit entry across two replays. The original fixture's write remained pending and its pre-existing database dump stayed unchanged.

The scratch database, scratch vault, and test cluster were removed. The Oracle service manager guard and live source inventory still require an authorized quiet-window run on Oracle. [Runbook](../../release/oracle/README.md#paired-database-and-vault-backup)
