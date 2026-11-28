# TextPack recovery validity, November 28

The private local workspace copy at `~/Library/Application Support/TextTextRecovery/20261128-local-workspace-copy-1304/` was read without modifying it. This is the same 3,107-file copy verified against the original iCloud workspace and the NAS copy in the [recovery copy receipt](2026-11-28-nas-workspace-recovery-copy.md).

Using the current `src/local-vault/pack.ts` `openPack` parser and `validateDocumentSnapshot` schema validator, all 2,488 `.textpack` files opened and all 2,488 canonical `document.json` snapshots validated. There were zero parser or schema failures. This proves the preserved packs are readable by the current application code; it does not prove they are the latest server revisions or restore account, sharing, comments, and permission records.

Of those packs, 414 are outside the hidden `.texttext` directory. They represent 222 distinct TextText IDs. For 78 IDs, the visible copies contain more than one distinct canonical document snapshot. The distribution of distinct snapshots per ID is: 144 IDs with one, 9 with two, 57 with three, 9 with four, 2 with five, and 1 with nine. The hidden `.texttext` directory contains another 2,074 packs, including local history and recovery copies. There are 249 distinct IDs across all 2,488 packs.

Restoration must reconcile versions by identity and provenance before writing to a new server. Importing every pack blindly could replace newer content or create duplicate documents. Keep the original iCloud workspace, the private local copy, and the NAS copy intact while the replacement host and authoritative database/media source are decided.
