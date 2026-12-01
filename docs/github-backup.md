# GitHub repository integration retired

On December 1, 2026, TextText removed workspace GitHub App installation management and the GitHub repository backup integration. The old UI, setup/status routes, installation token and backup helpers, store operations, notification event, and their tests have been removed. No active runtime caller remained after the backup panel and endpoint were retired.

This cleanup preserves the `github_installations` database table and all existing rows. It does not run a migration, delete GitHub repositories or alter GitHub account installations. The table remains in the schema only for compatibility and retained data; the application no longer reads or writes it.

GitHub OAuth sign-in remains supported through `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`. GitHub repository exports are not part of sign-in. For workspace recovery, use the [paired database and vault backup](../release/oracle/README.md#paired-database-and-vault-backup); users can also export TextPacks or use [CLI Markdown checkout](verification/2026-12-01-cli-checkout-apply.md).

The caller inventory and checks are recorded in the [GitHub integration retirement receipt](verification/2026-12-01-github-installation-retirement.md).
