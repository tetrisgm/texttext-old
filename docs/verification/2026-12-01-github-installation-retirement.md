# GitHub repository integration retirement

December 1, 2026. Removed the obsolete workspace GitHub App installation and repository backup integration after the backup UI, heartbeat, and endpoint had already been retired. The change removes the Settings panel, `/api/github/connect`, `/api/github/installation`, `/api/github/setup` routes, install-state cookie flow, app-installation/token/repository helpers, backup server module, installation/backup store methods, and related unit and database tests. The `github.backup` notification event is no longer offered. `github_installations` and its migration remain in place; no database table or row was deleted or changed.

## Caller evidence

A repository-wide source search before removal found these runtime consumers: `WorkspaceSettings.tsx` rendered `GithubSettings`; the component called the connect and installation APIs; those routes called setup-state, app installation/token, and `github_installations` store helpers; the retired backup module was referenced only by its own tests and those store helpers. After removal, searches for `GithubSettings`, `GithubInstallationStatus`, installation store methods, installation-token helpers, old API paths, and `github.backup` in `src` return no matches outside the preserved schema declaration. `github_installations` is now referenced only by `src/lib/db/schema.ts`; the migration remains idempotent for databases that already have the table.

GitHub sign-in remains available. `src/auth.ts` still imports `githubSignInConfig`; its only environment inputs are `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`. The replacement config test verifies those values alone enable the provider. GitHub's numeric OAuth subject format is unchanged. The separate stable repository ID used by project bindings is untouched. `src/lib/github/textpack.ts` and its callers remain because they implement canonical TextPack creation and parsing used by workspace import/export and sync; they do not provide repository connectivity.

## Verification

- `npx vitest run src/lib/github src/app/account/sign-in-methods/page.test.tsx src/app/editor/connect-provider-actions.test.ts src/lib/notifications`: 5 test files passed, 1 skipped; 23 tests passed, 3 skipped. Coverage includes TextPack, GitHub sign-in configuration and Auth.js provider registration, account sign-in methods, provider linking, and notifications.
- `git diff --check` passed. A fresh-source `next typegen && tsc --noEmit` passed from a Git archive with the repository `node_modules` symlinked. Touched-file ESLint passed with no errors; it reported two existing unused warnings in `src/lib/store.ts` (`randomBytes`, `CreatedDocumentCapability`), both also present at the base commit.
- Source search confirmed no runtime caller for removed installation/backup helpers and no retired backup event reference.
- The database schema and migration were not removed or migrated. Existing installation data remains untouched and is no longer read or written by the app.
