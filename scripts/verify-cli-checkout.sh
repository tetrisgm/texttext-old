#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cli=${1:-"$PWD/mac/.build/debug/texttext"}
[[ "$cli" = /* && -x "$cli" ]] || { echo "Pass the absolute path to a built texttext executable." >&2; exit 1; }

fixture=$(mktemp -d /Users/Shared/texttext-checkout.XXXXXX)
cleanup() {
  pg_ctl -D "$fixture/db" -m immediate -w stop >/dev/null 2>&1 || true
  python3 -c 'from pathlib import Path; import shutil,sys; p=Path(sys.argv[1]); assert p.parent == Path("/Users/Shared") and p.name.startswith("texttext-checkout."); shutil.rmtree(p)' "$fixture"
}
trap cleanup EXIT
initdb -D "$fixture/db" -A trust --no-locale >/dev/null
pg_ctl -D "$fixture/db" -o "-h '' -k $fixture -p 55478" -l "$fixture/postgres.log" -w start >/dev/null
createdb -h "$fixture" -p 55478 texttext_fixture
export DATABASE_URL="postgresql://$(id -un)@localhost:55478/texttext_fixture?host=$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1],safe=""))' "$fixture")"
export TEXTTEXT_VAULT_ROOT="$fixture/vault"
mkdir "$TEXTTEXT_VAULT_ROOT"
npm run db:push >"$fixture/migration.log" 2>&1 || { tail -25 "$fixture/migration.log"; exit 1; }
node --import tsx scripts/verify-cli-checkout.ts "$cli"
