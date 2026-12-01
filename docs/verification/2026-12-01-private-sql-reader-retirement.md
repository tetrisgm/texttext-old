# Private SQL reader retirement

December 1, 2026

## Removed

- Removed the private `/t/[handle]` SQL shell, its home, headline, profile, folder-reader and read-preference UI, and the old shared settings/layout wrappers that served that shell.
- Removed personalized-home, preference, and starter-feed HTTP routes and client methods; default RSS seeding from the maintenance tick; the starter catalog and its tests; and preference-only publisher targeting and AI tools.
- Removed the SQL home service, its home query-budget/scale tests and benchmark, and the obsolete home action/design benchmark commands. The remaining query-budget and scale checks continue to cover their other measured operations.
- Removed SQL private-shell rendering from published-item routes. Owners and collaborators with an authorized current workspace/vault grant enter the canonical file workspace; unsupported SQL-only scoped grants fail closed to the public profile. The public-origin profile and published-item paths remain available.
- Removed the unreachable `PostReadWorkspaceShell` branch. Its `canEdit && !isOwner` condition could not admit an owner because `getBlogEditAccess` grants editing only to owners.

## Retained

- Public profiles and published-item pages, reporting/comments/backlinks, item-scoped access, and exact document-capability editing remain. Matching editor capability opens `StandaloneUnifiedDocumentEditor`; private items without item access or a matching capability return not found.
- Canonical RSS subscribe/read, OPML import/export, bookmark HTML import/export, and per-viewer read state remain. The RSS maintenance tick still processes explicit subscriptions and its other maintenance work; it no longer seeds sources by default.
- Database schema and stored preference, read-state, grant, and document rows were not changed. Zero-caller preference/summary accessor functions were removed from application code after repository-wide caller search.

## Verification

- Focused authorization, redirect, capability-editor, public-reader, bookmark HTML, OPML, RSS channel and AI-tool checks: **12 test files, 106 tests passed**.
- Source-only TypeScript check passed against `src`, scripts, and root TS files while excluding stale generated Next route validators. The normal project config includes old generated route files, so its route errors do not reflect current source.
- Scoped ESLint passed with no errors; it reported the existing unused `randomBytes` and `CreatedDocumentCapability` warnings in `src/lib/store.ts`.
- Root will run the full project suite after this and the account-settings batches land.
