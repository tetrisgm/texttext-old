#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

report=${1:-}
phase=${2:-}
[[ "$report" == /* && ! -e "$report" ]] || { echo "Pass a new absolute report directory" >&2; exit 1; }
[[ "$phase" == --calibrate || "$phase" == --pilot || "$phase" == --pilot-sol || "$phase" == --acceptance ]] || exit 1
mkdir -m 700 "$report"
fixture=$(mktemp -d /Users/Shared/texttext-board-eval.XXXXXX)
cleanup() {
  pg_ctl -D "$fixture/db" -m immediate -w stop >/dev/null 2>&1 || true
  python3 -c 'from pathlib import Path; import shutil,sys; p=Path(sys.argv[1]); assert p.parent == Path("/Users/Shared") and p.name.startswith("texttext-board-eval."); shutil.rmtree(p)' "$fixture"
}
trap cleanup EXIT
initdb -D "$fixture/db" -A trust --no-locale >/dev/null
pg_ctl -D "$fixture/db" -o "-h '' -k $fixture -p 55475" -l "$fixture/postgres.log" -w start >/dev/null
createdb -h "$fixture" -p 55475 texttext_board_fixture
export DATABASE_URL="postgresql://$(id -un)@localhost:55475/texttext_board_fixture?host=$fixture"
export TEXTTEXT_VAULT_ROOT="$fixture/vault"
export TEXTTEXT_BOARD_EVAL_SOURCE=$(git rev-parse --verify --end-of-options "${TEXTTEXT_BOARD_EVAL_REF:-2bd8955b}^{commit}")
export NEXT_PUBLIC_ROOT_DOMAIN="127.0.0.1:3197"
export AUTH_URL="http://$NEXT_PUBLIC_ROOT_DOMAIN"
export AUTH_SECRET=$(openssl rand -hex 32)
export AUTH_DEV_LOGIN=1
export NEXT_TELEMETRY_DISABLED=1
export TEXTTEXT_ENABLE_SHARED_PROJECT_MEMORY=0
mkdir "$TEXTTEXT_VAULT_ROOT" "$fixture/source"
git archive "$TEXTTEXT_BOARD_EVAL_SOURCE" | tar -xf - -C "$fixture/source"
cp scripts/verify-saved-board-agent.ts scripts/project-evaluation-codex.ts "$fixture/source/scripts/"
ln -s "$PWD/node_modules" "$fixture/source/node_modules"
cd "$fixture/source"
npm run db:push >"$fixture/migration.log" 2>&1 || { tail -22 "$fixture/migration.log"; exit 1; }
node scripts/migrate-add-project-memory.mjs
node --import tsx scripts/verify-saved-board-agent.ts "$report" "$phase"
