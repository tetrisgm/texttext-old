# Database operations

- Development, tests, and Mac builds use local Postgres from `.env.local`. The former production PostgreSQL instance was bound to `127.0.0.1:5433` on Oracle; its VM and boot volume were terminated by owner decision on 2026-11-07. Replacement hosting and data recovery remain undecided. Do not treat the old address as a live deployment target.
- Production database and authentication secrets stay in root-owned `/etc/texttext/runtime.env` (0600). The Mac keeps recovery credentials in login Keychain service `texttext-oracle`. Never print secrets or put them in command arguments.
- Use the human-invoked `release/ship.sh`; `--web-only --dry-run` verifies a web package without publishing or contacting a server. A non-dry web-only release requires a newly authorized host and restored runtime; the saved host in `~/.config/texttext/oracle-host` still names the terminated instance. Database preflight and migrations belong on the selected server, not through a public database port.
- The owner authorized a fresh production database rather than paying to export the suspended Neon database. Do not copy local development fixtures into production.
- [Oracle operations](../release/oracle/README.md) describes validated daily Oracle-local backups, recovery, resource limits, and deployment rollback. For an existing installation, deployment verifies the incoming release and uses that release's backup implementation before migrations. Application rollback does not undo schema changes.
- Local backup and deployment preflight reserve 2 GiB of free Oracle storage by default, configurable with `TEXTTEXT_STORAGE_MIN_FREE_BYTES`; a space refusal preserves existing validated archives.
- The owner deleted the Vercel Blob store on 2026-09-30 before copying its
  objects. Media and Mac release artifacts previously held there are unavailable.
  Database backups were local to the terminated Oracle VM by owner decision and
  did not protect against loss of that VM or its block storage. Identify a
  trusted backup before claiming production data recovery. On a replacement
  host, verify the newest archive with a real scratch restore.
  See the current [handoff](HANDOFF.md) and
  [Oracle procedure](../release/oracle/README.md).
