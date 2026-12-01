# Canonical item index

On December 1, package 2 at [9a7ea70e](https://github.com/tetrisgm/TextText/commit/9a7ea70e) passed against a loopback scratch PostgreSQL database on the Mac. The broad run passed 246 tests across 42 files. The final targeted run passed five tests, and TypeScript and targeted lint passed.

- **Search parity.** The original scan and the warm index returned the same single hit, title and snippet on the identical canonical candidate and query. One eligible archive went through the original scan. The instrumented warm query opened zero archives. The search still matches literal substrings against the indexed Markdown. Token-based PostgreSQL search and ranking remain open.
- **Receipt recovery.** The test interrupted delivery after the filesystem committed. Neither the index nor the audit row was present before replay. Reading the item replayed both with the accepted revision. Retrying the earlier receipt after a newer edit kept the newer projection. An out-of-band replacement rejected the stale candidate and refreshed the row at its new revision. Trash removed the active index row.
- **Rebuild.** Two directly seeded TextPacks began without write receipts. Two rebuilds each returned two candidates and two indexed rows with no incomplete result. SQL independently contained two rows afterward.

The vault's TextPacks, checkpoints, identity and path metadata, tombstones and operation receipts remain authoritative on disk. The receipt outbox delivers the audit and index update in one SQL transaction after filesystem publication. Queries take candidates from an authorized canonical manifest and verify each indexed result against its current path and revision. An incomplete projection triggers bounded filesystem search for existing search clients.
