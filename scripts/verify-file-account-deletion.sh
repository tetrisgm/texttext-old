#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

fixture=$(mktemp -d /Users/Shared/texttext-account-deletion.XXXXXX)
cleanup() {
  pg_ctl -D "$fixture/db" -m fast -w stop >/dev/null 2>&1 || true
  python3 -c 'from pathlib import Path; import shutil,sys; p=Path(sys.argv[1]); assert p.parent == Path("/Users/Shared") and p.name.startswith("texttext-account-deletion."); shutil.rmtree(p)' "$fixture"
}
trap cleanup EXIT
initdb -D "$fixture/db" -A trust --no-locale >/dev/null
pg_ctl -D "$fixture/db" -o "-h '' -k $fixture -p 55494" -l "$fixture/postgres.log" -w start >/dev/null
createdb -h "$fixture" -p 55494 texttext_account_deletion
export DATABASE_URL="postgresql://$(id -un)@localhost:55494/texttext_account_deletion?host=$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1],safe=""))' "$fixture")"
export TEXTTEXT_ACCOUNT_DELETION_FIXTURE="$fixture"
export TEXTTEXT_VAULT_ROOT="$fixture/vault"
export TEXTTEXT_MEDIA_ROOT=""
export MEDIA_ORIGIN=""
mkdir "$TEXTTEXT_VAULT_ROOT"
node release/oracle/prepare-migrations.mjs --out "$fixture/release" >/dev/null
# Exercise the account-wide invariant with two owners' rows while production
# still limits each owner to one workspace.
sed '/CREATE UNIQUE INDEX "blogs_owner_idx"/d' "$fixture/release/schema.sql" |
  psql -X -q -v ON_ERROR_STOP=1 -h "$fixture" -p 55494 texttext_account_deletion
node scripts/migrate-add-file-account-deletion.mjs
node scripts/migrate-add-file-account-deletion.mjs
npx vitest run src/lib/__tests__/file-account-deletion.db.test.ts
