# Mac document reliability

1. Reproduce the installed 1363 failure: save a new nested note, rename it, go Home, reopen it, move it again, then export. The local archive and hosted body survived the original failure. The initiating checkpoint error is unknown.
2. Run the existing native regression with file observation enabled. If it does not reproduce the refusal, capture the next failure using a bounded local diagnostic with operation, error code and checkpoint metadata. Exclude document content, paths and credentials.
3. Fix the first incorrect transition identified by the trace. Verify that the check detects the old behavior and passes with the fix. Preserve recovery copies and access checks.
4. Run the corrected Mac app through edit, move, export, relaunch and hosted readback. Verify revocation separately with the existing test account. Run the required project checks and repeat only checks affected by subsequent changes.
5. Retire the old 14-row release ledger and remove duplicate checks that add no coverage. Keep the original 1363 failure as evidence. Record unrelated defects without expanding this repair.

The existing native test passed with file observation enabled. The installed-app failure remains unresolved.

Build 1364 records native checkpoint refusals. The export alert can also arise when the app-wide flush fails or when the returned durability record does not name the selected item. An empty checkpoint log cannot distinguish these cases. At the next refusal, capture both the recovery download and the native log before retrying. If the checkout remains clean in the log, inspect the export flush response and selected-item identity check.
