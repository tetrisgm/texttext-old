# Private SQL reader retirement

December 1, 2026

## Removed

- Removed the private `/t/[handle]` SQL shell, its home, headline, profile, folder-reader and read-preference UI, and the old shared settings/layout wrappers that served that shell.
- Removed personalized-home, preference, and starter-feed HTTP routes and client methods; default RSS seeding from the maintenance tick; the starter catalog and its tests; and preference-only publisher targeting and AI tools.
- Removed the SQL home service, its home query-budget/scale tests and benchmark, and the obsolete home action/design benchmark commands. The remaining query-budget and scale checks continue to cover their other measured operations.
- Removed SQL private-shell rendering from published-item routes. Owners and collaborators with an authorized current workspace/vault grant enter the canonical file workspace; unsupported SQL-only scoped grants fail closed to the public profile. The public-origin profile and published-item paths remain available.
- Removed the unreachable `PostReadWorkspaceShell` branch. Its `canEdit && !isOwner` condition could not admit an owner because `getBlogEditAccess` grants editing only to owners.

- Removed the unmounted outbound MCP manager and connection gallery, their styles, and tests specific to those components. The old notification webhook settings UI was retired with the same private SQL shell.

## Retained

- Public profiles and published-item pages, reporting/comments/backlinks, item-scoped access, and exact document-capability editing remain. Matching editor capability opens `StandaloneUnifiedDocumentEditor`; private items without item access or a matching capability return not found.
- Canonical RSS subscribe/read, OPML import/export, bookmark HTML import/export, and per-viewer read state remain. The RSS maintenance tick still processes explicit subscriptions and its other maintenance work; it no longer seeds sources by default.
- Database schema and stored preference, read-state, grant, and document rows were not changed. Zero-caller preference/summary accessor functions were removed from application code after repository-wide caller search.

- The canonical Connect page and hosted inbound MCP, AI provider configuration, and Ways to sign in remain. The native assistant still loads outbound MCP registrations and the cloud assistant still resolves enabled registrations for guarded calls. Outbound server actions and saved registrations remain.
- The historical owner-only notification channel and digest endpoints remain. The former supports listing, managing, and testing channels. The latter supports an on-demand digest with delivery to configured channels.

## Verification

- Focused authorization, redirect, capability-editor, public-reader, bookmark HTML, OPML, RSS channel and AI-tool checks: **12 test files, 106 tests passed**.
- Source-only TypeScript check passed against `src`, scripts, and root TS files while excluding stale generated Next route validators. The normal project config includes old generated route files, so its route errors do not reflect current source.
- Scoped ESLint passed with no errors; it reported the existing unused `randomBytes` and `CreatedDocumentCapability` warnings in `src/lib/store.ts`.
- Follow-up settings cleanup: nine focused test files passed (123 tests), including the assistant route, outbound MCP tools and transport, native hydration, account and provider settings, and the retirement contract. Fresh Next route generation and TypeScript passed from an isolated source archive with the patch applied.
