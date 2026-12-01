# File account deletion verification

On the Mac, `bash scripts/verify-file-account-deletion.sh` generated the release schema, applied the additive migration twice and passed against a private Unix-socket PostgreSQL cluster and temporary vault. The fixture allows two workspaces per owner to exercise the account-wide invariant. The production owner index is unchanged.

- The linked sign-in resolved the account ID and kept the primary subject for recovery. The summary counted five unique documents across two owned vaults, including individual and folder Trash, one publication, an overlapping SQL copy and a SQL-only document.
- Closing revoked both sign-ins, the manual and OAuth access tokens, the OAuth refresh family and the outstanding authorization code. New owned workspaces and credential issuance were refused. Public document and asset reads and both owned and shared workspace access were denied before physical cleanup.
- A concurrent writer held the vault lock while the account closed. Cleanup waited, removed the first vault, then stopped at a symlink substituting for the second. The pending records retained both exact targets. Restoring the fixture directory let the linked sign-in finish cleanup. The separate workspace and backup remained byte-identical. Repeating the request completed without a second deletion audit. Audit history retained its row with the actor cleared.
- A SQL-only account completed through the same flow. A previously issued linked JWT stayed revoked after a later sign-in.

The hosted purge leaves an empty workspace control directory with a closure marker and writer lock. Hosted TextPacks, embedded assets, Trash, recovery data and database projections were removed from the fixture.

Fresh Next route type generation and TypeScript, 83 focused tests, the release migration inventory, shell syntax and scoped ESLint passed. ESLint reported two existing unused declarations in `src/lib/store.ts`.

## Review follow-up

- Real editor and legacy sync asset requests paused after authorization and returned 404 when their bodies were released after the purge. A media write already holding the workspace lock completed before closure, and the sweep removed its bytes. The separate media regression erased payload-only files, metadata-only files and interrupted staging files with the neighboring workspace and backup bytes intact.
- A pending tombstone from the earlier single-workspace implementation fenced both owned workspaces and the linked identity before a staged filesystem failure. The two targets remained recorded after the failure. The linked identity completed the retry after the fixture directory returned.
- Auth accepted a newly minted Mac session after reopening in the same second. An equally recent cookie carrying the previous account ID was refused.

The disposable PostgreSQL and vault fixture, 63 focused tests, fresh Next type generation, TypeScript and scoped lint passed for the follow-up.
