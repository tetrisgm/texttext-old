#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

report=${1:-}
mode=${2:-}
if [[ "$mode" == --acceptance || "$mode" == --acceptance-calibrate ]]; then
  [[ "$report" == /* && ! -e "$report" ]] || { echo "Pass a new absolute report directory" >&2; exit 1; }
  mkdir -m 700 "$report"
fi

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
export TEXTTEXT_MODEL_EVAL_SOURCE=$(git rev-parse --verify --end-of-options "${TEXTTEXT_MODEL_EVAL_REF:-08971598}^{commit}")
mkdir "$TEXTTEXT_VAULT_ROOT" "$fixture/source"
git archive "$TEXTTEXT_MODEL_EVAL_SOURCE" | tar -xf - -C "$fixture/source"
cp scripts/verify-project-memory-model.ts scripts/project-evaluation-codex.ts "$fixture/source/scripts/"
ln -s "$PWD/node_modules" "$fixture/source/node_modules"
cd "$fixture/source"
npm run db:push >"$fixture/migration.log" 2>&1 || { tail -22 "$fixture/migration.log"; exit 1; }
node scripts/migrate-add-project-memory.mjs
evaluate() { node --import tsx scripts/verify-project-memory-model.ts "$@"; }
if [[ "$mode" != --acceptance && "$mode" != --acceptance-calibrate ]]; then
  evaluate "$@"
  exit
fi

evaluate "$report/plan.json" --prepare-acceptance
run_case() {
  local number=$1 phase=$2 suffix=_trial_$1
  createdb -h "$fixture" -p 55474 -T texttext_model_fixture "texttext_model_fixture$suffix"
  cp -Rp "$fixture/vault" "$fixture/vault$suffix"
  DATABASE_URL="postgresql://$(id -un)@localhost:55474/texttext_model_fixture$suffix?host=$fixture" \
    TEXTTEXT_VAULT_ROOT="$fixture/vault$suffix" evaluate "$report/case-$number.json" "$phase" "$number"
  dropdb -h "$fixture" -p 55474 "texttext_model_fixture$suffix"
}
run_case 1 --acceptance-calibrate
if [[ "$mode" == --acceptance-calibrate ]]; then exit; fi
mv "$fixture/vault_trial_1" "$fixture/calibrated-vault"

for batch in 1 2 3 4; do
  for ((number=(batch-1)*5+1; number<=batch*5; number++)); do
    run_case "$number" --acceptance-case
  done
  python3 - "$report" <<'PYTHON'
import json, pathlib, sys
reports = pathlib.Path(sys.argv[1])
games = [json.loads(f.read_text()) for f in reports.glob("case-*.json")]
completed = [game for game in games if game["status"] == "completed"]
total = lambda name: sum(game.get(name, 0) for game in completed)
count = lambda name: sum(game.get(name, 0) for game in games)
usage = lambda name: sum(game.get("tokenUsage", {}).get(name, 0) for game in games)
stats = {
    "sessions": len(games), "completed": len(completed),
    "recall": total("recall"), "stale": total("stale"),
    "settled": total("settled"), "settledOffered": total("settledOffered"),
    "leaked": total("leaked"), "tentativeOffered": total("tentativeOffered"),
    "duplicates": total("duplicates"), "collateral": total("collateral"),
    "toolCalls": count("toolCalls"), "rememberAccepted": count("rememberAccepted"),
    "rememberRejected": count("rememberRejected"), "verifiedRetries": count("verifiedRetries"),
    "failedRetries": count("failedRetries"),
    "freshInputTokens": usage("inputTokens") - usage("cachedInputTokens"),
    "cachedInputTokens": usage("cachedInputTokens"), "outputTokens": usage("outputTokens"),
}
can_pass = (
    len(games) - stats["recall"] <= 1
    and stats["settledOffered"] - stats["settled"] <= 3
    and stats["leaked"] <= 1 and stats["stale"] == stats["duplicates"] == stats["collateral"] == stats["failedRetries"] == 0
    and stats["verifiedRetries"] >= stats["settled"]
)
if len(games) == 20:
    can_pass = can_pass and len(completed) == 20 and stats["settledOffered"] == stats["tentativeOffered"] == 30
stats["status"] = ("passed" if len(games) == 20 else "in_progress") if can_pass else "gate_failed"
print(json.dumps(stats), flush=True)
summary = reports / "summary.json"
summary.write_text(json.dumps(stats, indent=2) + "\n")
if not can_pass:
    sys.exit(1)
PYTHON
done
