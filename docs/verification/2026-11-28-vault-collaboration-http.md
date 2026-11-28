# Vault collaboration over local HTTP · 2026-11-28

Run `bash scripts/verify-vault-collaboration-http.sh` from the checkout on the Mac. The fixture uses the current vault route handlers over loopback HTTP with a private PostgreSQL socket, temporary vault, and disposable owner and editor accounts. It shuts down its processes and removes the fixture on exit.

- Two independent Yjs editing clients made 11 requests. Two edits started from the same baseline and two more overlapped while the editor's update was held until reconnect.
- Four distinct saves advanced the sequence to 4. Replaying the editor's last operation returned the same receipt and added no save or audit row.
- A fresh Yjs document reopened with all five expected text markers exactly once. The persisted TextPack contained the same text. All four expected operations had an audit row.
- Revoking the editor's access before sending its next queued update returned 404. The final sequence remained 4.

This covers the local vault transport, permission check, canonical save, and reopen. The fixture represents offline work by withholding an update. Browser and installed desktop editing, offline restart and local journal recovery, live agent presence and Stop, external file replacement, and hosted delivery require separate observation.

The older database relay evaluation initially stopped at the revision check because `npm run db:push` alone omitted `migrate-add-revision.mjs`. With that migration installed in a new scratch database, the legacy check passed with four clients, four updates, four presence rows, a revision advance of 1, and one audit row. The release migration list already includes that migration.
