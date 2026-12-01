#!/usr/bin/env bash
# Disposable Mac-only restore proof using actual PostgreSQL and vault adapters.
set -euo pipefail
cd "$(dirname "$0")/../.."
fixture="$(mktemp -d /private/tmp/texttext-pair-proof.XXXXXXXX)"
cleanup() {
  pg_ctl -D "$fixture/postgres" -m fast -w stop >/dev/null 2>&1 || true
  if [[ "$fixture" == /private/tmp/texttext-pair-proof.* ]]; then rm -rf -- "$fixture"; fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM
port="$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
initdb -D "$fixture/postgres" -A trust --no-locale >/dev/null
pg_ctl -D "$fixture/postgres" -o "-h 127.0.0.1 -k $fixture -p $port" -l "$fixture/postgres.log" -w start >/dev/null
createdb -h "$fixture" -p "$port" paired_fixture
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$port/paired_fixture"
export TEXTTEXT_PAIR_PROOF="$fixture"
mkdir -p "$fixture/scratch-release/release/oracle" "$fixture/vault" "$fixture/backups"
chmod 700 "$fixture/backups"
ln -s "$PWD/node_modules" "$fixture/scratch-release/node_modules"
for name in start backup entrypoint shutdown-diagnostics paired-vault folder-tree; do
  cp "release/oracle/$name.mjs" "$fixture/scratch-release/release/oracle/"
done
migration_dir="$fixture/scratch-release/release/oracle/migrations"
node release/oracle/prepare-migrations.mjs --out "$migration_dir" >"$fixture/migration.log" 2>&1 || {
  tail -20 "$fixture/migration.log"; exit 1;
}
node release/oracle/bootstrap-database.mjs --migrations-dir "$migration_dir" >>"$fixture/migration.log" 2>&1 || {
  tail -20 "$fixture/migration.log"; exit 1;
}
TEXTTEXT_SHARED_PROJECT_MEMORY=enabled node --import tsx scripts/verify-paired-vault-backup.ts
