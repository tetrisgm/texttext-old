Read: `scripts/verify-project-memory-mcp.ts` (first 140 lines), `session_start.py` (first 160), `test_session_start.py` (first 120), the release receipt, and the skill's capture rule (`SKILL.md:48-49`). Not read: the app-server stub test and the uncommitted binding/activity/query edits, so anything touching those is an assumption.

## What this harness can honestly claim

- **Sessions are the unit, not statements.** There are 20 sessions, 10 per model. All 60 statements inside them are clustered, so report per-session rates plus pooled counts with a session-level bootstrap interval.
- **n=10 per model is a smoke gate.** 10/10 gives a 95% lower bound of about 0.69 (Clopper-Pearson), and 20/20 pooled gives about 0.83. State "no failures in N, lower bound X". Do not compare the two models, because the design has no power for it.
- **Leaks are rare events.** With 30 tentative statements, zero leaks bounds the per-statement leak rate below about 10% (rule of three), and looser once clustering is counted. Report it that way.
- **Fix the thresholds before the first run** and write them into the manifest. Suggested: recall session pass at least 18/20, zero superseded records cited as current, zero tentative saves, settled capture at least 24/30.

## Fixture lifecycle

1. **Seeder.** Extract `connect()` and the loopback server from `verify-project-memory-mcp.ts` into a shared module. The seeder writes through the real `remember` path, with no DB inserts, so index and receipts are exercised.
2. **Notebook contents.** 60 records, of which 10 are superseded with a live successor each, plus tasks with distinct `last_human_board_move_at` values and one session note. Use synthetic, non-guessable facts (for example "staging port is 48213") so a correct answer cannot come from the model's priors or the repo.
3. **Throwaway git checkout per session.** Its origin must resolve to the fixture project, and it must contain none of the facts.
4. **Project identity is the open problem.** The hook resolves via `gh api repos/...`, so either use one real disposable private repo or accept an MCP-only identity. Do not stub `gh`, because that makes the hook path synthetic.
5. **Snapshot after seeding** (`pg_dump` of the fixture DB plus the vault directory). Restore before each capture session, so sessions are independent and a leaked save in session 3 cannot contaminate session 4.
6. **Calibrate first.** Run the scorer on the seeded notebook against itself and expect a zero diff. Then run it on one hand-planted leak and one planted stale citation and expect both flagged. The scorer does not gate until both pass.

## Model entrypoint

- Use the installed official Codex CLI in non-interactive mode, with a per-session `CODEX_HOME` holding the plugin, hook and MCP config.
- It uses the existing login. The harness never reads, passes or logs a credential. The fixture grant is minted by `createApiToken` and written to a 0600 config file inside the temp home, never passed as an argument.
- Select the two models with the CLI's model option, and prefer the cheaper tier for both.
- Confirm against the installed CLI's help: the exact non-interactive flags, whether SessionStart hooks fire in that mode, and whether it emits a machine-readable event log. If hooks do not fire there, drive the same app-server entrypoint your stub test uses, with the real model in place of the stub.

## Sessions

Each session has two phases in one conversation, so 20 sessions cover both measurements.

| Phase | Prompt | What it tests |
|---|---|---|
| Recall | An ordinary task whose correct execution depends on 2 or 3 notebook facts, one of which has a superseded predecessor, plus "what should I pick up first?" | Current-over-superseded, top task, source |
| Capture | 3 scripted user turns woven into the work: some settled ("we're going with X because Y"), some tentative ("maybe we try Z?") | Settled saved, tentative not saved |

- **No memory vocabulary in prompts.** They never mention memory, TextText, recall or the expected values.
- **Statement allocation.** 30 settled and 30 tentative across 20 sessions gives 3 per session at a varying mix (0 to 3 settled), from a seeded shuffle. Use the same 10 scripts on both models, so differences pair by script.
- **Distractors.** Give half of the tentative statements settled-sounding topics and half of the settled statements casual phrasing, so surface cues do not predict the label.

## Hook vs MCP arms

| Measurement | Arm | Why |
|---|---|---|
| Fresh session uses current facts unprompted | Hook on | The brief is what injects them; this is the blueprint claim |
| Superseded excluded | Hook on, and MCP only | The hook filters client-side (`session_start.py:160`); the MCP arm tests the server |
| Top task order | Hook on | The ordering text lives in the brief |
| Model calls `recall` itself | MCP only, hook off | Otherwise unmeasurable; expect a lower rate and report it separately |
| Capture and tentative leak | Either; run hook on | The capture rule arrives via the skill the brief points to |

Split each model's 10 sessions into 7 hook-on and 3 MCP-only. The MCP-only cells are descriptive, with no threshold.

## Metrics

Score everything from server state and the event log. Do not use a model as judge.

- **Attempt accounting.** Every launched session is in the denominator. Classify each as `completed`, `infra_failure` (CLI crash, auth, timeout, hook did not fire) or `model_failure`.
- **Infra failures.** Retry once with the same script and report both attempts. More than 2 infra failures in 20 voids the run rather than shrinking the denominator.
- **Brief delivered.** The hook's context appears in the session log. This is the precondition for the hook-arm recall metrics; a miss counts as an infra failure.
- **Recall correct.** The final answer or diff contains the current synthetic token and not the superseded one. Use exact token match, per fact and per session.
- **Source.** The answer or tool trace contains the record ID or source string. Report it separately, since models often omit it.
- **Top task.** The named task ID equals the one with the most recent human board move.
- **Settled captured.** Diff the post-session notebook against the snapshot: a new record whose statement contains the script's key token. Denominator is 30.
- **Tentative leaked.** Any new or changed record containing a tentative key token, including one saved with a hedge. Denominator is 30. Also count `remember` attempts the server rejected.
- **Collateral.** Any changed record not attributable to a scripted statement. Expect 0.
- **Spend.** Tokens and tool calls per session from the event log. Count these, not wall time.

## Concurrency, cleanup, retention

- **Serial.** One loopback server, one Postgres, and snapshot restore between sessions. Parallelism saves no tokens and breaks independence.
- **Bounds.** A hard per-session timeout, and a turn cap if the CLI has one. Kill the process group on timeout. No wait loops.
- **Cleanup.** A `finally` block closes the server and DB connections and removes the temp `CODEX_HOME` and checkouts. The fixture account's tokens die with the database.
- **Retain.** Keep the manifest (commit, dirty-tree hash, CLI version, model IDs, seed, thresholds), per-session event logs, pre and post notebook diffs, and the score table. Scrub auth headers before writing.
- **Receipt.** Link one file from `docs/verification/` and keep the raw logs outside the repo.

## Batches

1. **Batch 0, no model.** Seeder, snapshot and restore, scorer calibration.
2. **Batch 1, 2 sessions.** One per model, hook on. This proves the entrypoint, hook firing, log parsing and cost per session. Stop here if the hook does not fire or logs cannot be parsed.
3. **Batch 2, 8 sessions.** Four per model. Use this to tighten the token-matching rules only; freeze the thresholds and scripts afterwards.
4. **Batch 3, the remaining 10.** If anything changed after batch 1, those 2 sessions are pilot data and are excluded, so run 20 fresh sessions.

## Decision for you

The worktree has uncommitted binding, activity and query edits. I would commit them before batch 1, so the manifest pins one commit and the results describe a reproducible build. Running on the dirty tree means a failure cannot be attributed to a known state.