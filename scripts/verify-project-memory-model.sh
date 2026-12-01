#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

fixture=$(mktemp -d /Users/Shared/texttext-memory-model.XXXXXX)
cleanup() {
  pg_ctl -D "$fixture/db" -m immediate -w stop >/dev/null 2>&1 || true
  python3 -c 'from pathlib import Path; import shutil,sys; p=Path(sys.argv[1]); assert p.parent == Path("/Users/Shared") and p.name.startswith("texttext-memory-model."); shutil.rmtree(p)' "$fixture"
}
trap cleanup EXIT

initdb -D "$fixture/db" -A trust --no-locale >/dev/null
pg_ctl -D "$fixture/db" -o "-h \"\" -k $fixture -p 55474" -l "$fixture/postgres.log" -w start >/dev/null
createdb -h "$fixture" -p 55474 texttext_model_fixture
export DATABASE_URL="postgresql://$(id -un)@localhost:55474/texttext_model_fixture?host=$fixture"
export TEXTTEXT_VAULT_ROOT="$fixture/vault"
export TEXTTEXT_MODEL_EVAL_REPO="$PWD"
export TEXTTEXT_MODEL_EVAL_SOURCE=$(git rev-parse --verify --end-of-options "${TEXTTEXT_MODEL_EVAL_REF:-162a708a}^{commit}")
mkdir "$TEXTTEXT_VAULT_ROOT" "$fixture/source"
git archive "$TEXTTEXT_MODEL_EVAL_SOURCE" | tar -xf - -C "$fixture/source"
cp scripts/verify-project-memory-model.ts "$fixture/source/scripts/"
ln -s "$PWD/node_modules" "$fixture/source/node_modules"
cd "$fixture/source"
npm run db:push >"$fixture/migration.log" 2>&1 || { tail -22 "$fixture/migration.log"; exit 1; }
node scripts/migrate-add-project-memory.mjs
node --import tsx scripts/verify-project-memory-model.ts "$@"
