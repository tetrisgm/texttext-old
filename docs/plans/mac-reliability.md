# Mac document reliability

1. Reproduce the installed 1363 failure: save a new nested note, rename it, go Home, reopen it, move it again, then export. The local archive and hosted body survived the original failure. The initiating checkpoint error is unknown.
2. Run the existing native regression with file observation enabled. If it does not reproduce the refusal, capture the next failure using a bounded local diagnostic with operation, error code and checkpoint metadata. Exclude document content, paths and credentials.
3. Fix the first incorrect transition identified by the trace. Verify that the check detects the old behavior and passes with the fix. Preserve recovery copies and access checks.
4. Run the corrected Mac app through edit, move, export, relaunch and hosted readback. Verify revocation separately with the existing test account. Run the required project checks and repeat only checks affected by subsequent changes.
5. Retire the old 14-row release ledger and remove duplicate checks that add no coverage. Keep the original 1363 failure as evidence. Record unrelated defects without expanding this repair.

Installed 1396 passed the nested rename, Home, reopen, move and export sequence with an exact exported TextPack and a clean Quit (`065585ff`). Installed 1399 also recovered a pending edit when the first replay scan happened before the hosted move could be applied locally (`9eab4fc2`). The original retired edit was recovered as a separate hosted note with its exact body (`f10959fd`).

Build 1364 records native checkpoint refusals. The export alert can also arise when the app-wide flush fails or when the returned durability record does not name the selected item. An empty checkpoint log cannot distinguish these cases. At the next refusal, capture both the recovery download and the native log before retrying. If the checkout remains clean in the log, inspect the export flush response and selected-item identity check.

## Closed-note replay

The mirror protects a pending collaboration checkpoint from ordinary file uploads. The collaboration session that can send the checkpoint currently opens when the note is selected. Startup and reconnect need to discover and resume the pending session even when the workspace opens at Home.

- Enumerate completed, pending checkpoints for the verified account and workspace. Report incomplete transactions and reuse native recovery before replay. Revalidate the item's identity and projected file when acquiring its lease.
- Resume one item at a time through the existing collaboration owner. Let the editor attach to an existing owner if the note opens during replay. Native exclusive leases still arbitrate across windows and processes. Background acquisition must avoid the UI focus path.
- Use the journal's persisted batch ID and authoritative confirmation. Claude Fable 5.2 Low recommended a read-only replay worker. The existing engine must checkpoint an acknowledged state and its converged projection, so reuse that transaction under the lease.
- Stop scheduling on Quit or account change. Fence each request and checkpoint by account lifetime and use existing epoch reconciliation before clearing pending state. Log operation and outcome codes without raw item IDs, paths or text.
- Verify offline close followed by restart at Home, an editor opening during replay, lost acknowledgment followed by restart, account switch, and an epoch change. Compare the full hosted and local document and require each accepted edit exactly once.

The stress relay rejects a success receipt when the actor remains alive past the shutdown bound. A controlled-clock run verified the nonzero exit. The coordinator’s existing negative controls also rejected missing and duplicate edits, missing actors and drift on reopen. Signed AppKit probes verify diagnosed modals and sheets without diagnostics (`4c8eab44`, `adfa8fc8`). The signed actor built from `9d5b103b` also rejected an unlogged app-modal alert before replying, persisted `actor.failed`, and returned a failed result even though the workspace flush succeeded. Receipt: `~/Downloads/.TextTextStress20261010/mac-app-1395-unlogged-modal-1796225654/gen-0001`. Authenticated physical Windows editing and a live switch to a second hosted account remain open.

The signed 1399 stress app repeated account withdrawal with the same shared connection pool as the regular app. It held the offline note’s replay lease open, withdrew the account, and verified that the lease retired without modifying the local file or uploading its new marker. Reopening Home with the original account uploaded the marker once and produced byte-identical local and hosted Markdown. All three actors exited cleanly. Receipts: `~/Downloads/.TextTextStress20261010/mac-app-1399-pooled-account-{stage-1796225846,replay-1796225850,restore-1796225854}`. The withdrawal uses the actor’s in-memory credential provider and does not switch to a second hosted identity.
