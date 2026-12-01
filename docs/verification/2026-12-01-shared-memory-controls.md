# Default-off shared project memory controls

On December 1, [3574339f](https://github.com/tetrisgm/TextText/commit/3574339f) passed local verification on the Mac. The deployment gate stayed unset. The HTTP controls and extra shared tool arguments stay hidden under the default setting. Existing account preference still applies to private memory.

A scratch PostgreSQL fixture enabled the gate locally. A shared notebook needed an owner enablement, the person's own folder preference, an active folder grant, and a connection scoped to that project. A viewer could recall and could not save. For an editor, omitting either opt-in or selecting a read-only connection blocked saves. Concurrent writes to one topic produced one record. Retrying the winning operation returned its receipt. A different author could not replace that record through automatic memory. Shared receipts named the folder and audience.

The fixture revoked an editor's folder grant inside a queued write's authorization check and confirmed that no new file appeared. Reinviting the same account required fresh opt-ins. Publishing the folder introduction blocked recall and save. Shared memory rejected session notes, private source records and a local file URL. Another agent's instruction appeared as attributed reference data. The shared hook recognized an explicitly selected workspace and a recall-only response, and left the owner-rule slot empty.

The staged snapshot passed 35 tests in five files, 15 hook tests, lint, and migration order checking. TypeScript found three typing errors in the scratch fixture that runtime tests did not catch. The follow-up corrected those declarations. TypeScript then exited successfully, and the corrected fixture and disabled-route tests passed. The migration reapplied successfully and the scratch PostgreSQL server stopped.

## Gated controls and author Undo

[0ef6c9ee](https://github.com/tetrisgm/TextText/commit/0ef6c9ee) added the private-record review and owner switch to Share, with a browser settings link on the Mac. Connect can set the person's folder mode and an individual connection's mode. In the isolated browser fixture, a disabled Share panel made zero shared-memory requests. When enabled, folder review showed the typed private-record count and blocked the owner switch until review. The fixture verified scoped settings and the Undo button.

The PostgreSQL fixture verified that a different author and a viewer could not undo the save, an owner pause while Undo was queued left the record in place, and undoing an unchanged creation used recoverable Trash. Undo of an edit kept the later human wording and restored the prior decision statement. A creation with later edits refused Trash, and retrying a completed Undo returned the previous outcome. This run also corrected an Activity bug that had prevented a field-only revert and kept combined text and field changes in one guarded save. The exact staged snapshot passed TypeScript, lint, 17 tests across six files, and the headless browser fixture. The scratch server stopped.

Production offering and activation remain gated by the owner decision. The real second-account agent trial and installed Mac click-through remain open. [Consent recommendation](../reviews/2026-12-01-claude-shared-memory.md)
