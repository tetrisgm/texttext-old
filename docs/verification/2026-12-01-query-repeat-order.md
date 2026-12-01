# Record query repeat ordering

Source correction only. A record query sorts authorized candidates by descending modification date, then stable item ID, **before** the index applies its 500-candidate scan budget. Previously only returned rows were sorted, so a different enumeration of an unchanged manifest could change query membership. Paths are not the tie-breaker; renaming a file with its identity and modification date preserved retains its place. Nonfinite or unavailable modification dates use zero.

The new fixture models the production index budget with 520 ordinary-note candidates. The same-input pair passes first; reversing the manifest then reproduced a failure before the correction. After the correction, both queries return the same ordered 500 identities and revisions and report `incomplete: true`. Separate fixtures cover equal-date path renames and source/item authorization before indexing. The source input array remains unchanged.

Validation on the Mac: four focused Vitest files, **25 tests passed** (`folder-record-query.server`, item index projections, folder collection projections, collection query). The index/database boundary is mocked in the new fixture; this does not constitute live PostgreSQL, installed Mac or browser acceptance. No application, authorization session or real account data was opened or modified. Logs: `/private/tmp/texttext-query-repeat-before.log` and `/private/tmp/texttext-query-repeat-after.log`.

The scan remains bounded. A matching record outside the first 500 authorized candidates may be omitted and the result remains explicitly incomplete. This change does not add pagination, persist a manual order, export query assets or prove idempotent view creation; those are separate contracts.
