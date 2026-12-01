# Oracle scoped collaboration grants

The current Oracle release was `texttext-oracle-20261201T135306Z-58971b3c` at measurement. The database contained five active workspaces.

| Grant rows | Non-revoked | Revoked |
| --- | ---: | ---: |
| Legacy folder | 0 | 0 |
| Legacy item | 0 | 0 |
| Legacy workspace | 0 | Outside this check |
| Canonical folder in active workspaces | 0 | Outside this check |
| Canonical item in active workspaces | 0 | Outside this check |

No legacy scoped grants pointed to an active, deleted, or missing target. The exact item comparison required the same workspace, item UUID and principal, plus an equal or stronger effective role. Canonical folder grants store a relative path and directory signature. Those fields alone cannot bind a legacy folder UUID, so the audit made no name or path inference.

Two aggregate queries ran in one PostgreSQL `REPEATABLE READ READ ONLY` transaction. The session verified read-only mode before querying and explicitly rolled back. It emitted counts only and changed no data or configuration. These counts describe the measured release and database state.
