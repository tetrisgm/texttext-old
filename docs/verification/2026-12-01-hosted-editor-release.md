# Hosted editor release

Oracle serves `texttext-oracle-20261201T130413Z-bf651299`. The official web-only release used a frozen `bf651299` source archive, took a pre-migration SQL backup, applied 54 migrations, and passed authenticated create, edit, retry, deletion, restore and recovery checks. The previous release remains available for rollback.

The source passed all standard browser stages and 5,710 Vitest tests across 637 passing files; 176 tests and 41 files were skipped. Clean-source TypeScript passed. The working checkout's generated Next validators still referenced the retired GitHub backup route; those stale generated files were absent from the frozen source. Packaging installed its own pinned dependencies rather than following the checkout's dependency symlink. The existing local PostgreSQL instance was started for release checks and stopped afterward; no persistent service was installed.

An isolated Chromium session independently verified the exact live deployment before and after editing. It created one disposable story, saved a changed title and plain `Link` as a control, used Cmd-K and Add link, then selected all linked text and typed `Heading`. Selection and `beforeinput` both covered the whole link; the resulting editor body was exactly `Heading`. An independent read-only connection returned the same title and exact body before and after the writer closed, with unchanged revision `35c28251e5dcebe205796f93ab0f2a98c61deef96e87d89f02fe2376c5e6c993`.

The fixture made 13 explicit HTTPS calls and no model calls. Its item went to recoverable Trash. Both temporary credentials were revoked and independently returned HTTP 401. Browser and fixture processes stopped. The existing TextText changelog received one guarded entry for this deployment.

This verifies hosted story editing. The [embedded-asset regression](2026-12-01-local-editor-embedded-assets.md) and [removed-file recovery](2026-12-01-retained-conflict-review.md) passed their focused source checks but still require the newer private Mac build and installed acceptance. Public Mac releases remain paused.
