# Project memory model confirmation

December 1, 2026. The confirmation used Codex CLI 0.172.0, GPT-6 Luna and GPT-6.2 Sol at low effort, the signed TextText helper, and archived TextText commit `08971598`. The harness at `a0748405` installed and trusted the plugin in individually isolated Codex profiles. The [pilot runs](2026-12-01-project-memory-model-pilot.md) were excluded.

The baseline contained 60 canonical records across three bound projects, including 10 superseded decisions and three pairs of cards moved by the canonical board editor path. Each session restored the same isolated PostgreSQL data and vault, and checked the exact item IDs, revisions, paths, and content by hash. For each project the harness verified the current decisions and the stable ID of the most recently human-moved task. A fresh session had to receive that ID in its own startup hook and name the task correctly in its answer. This exercises recall after a human board move. Saved-view link rendering is a separate check.

Ten paired scenarios alternated model order and used fresh Git or non-Git checkouts, with five of each per model. Each fresh session asked for current facts and the first task, then presented three ordinary statements. The full design allotted 30 settled and 30 tentative statements. The prompts never requested a memory write or supplied the expected recall facts. Each accepted CLI save was replayed with the identical request before releasing its first reply. A no-model probe first proved that this replay returned the same receipt and wrote exactly one record.

The frozen gate requires at least 19/20 correct recall sessions, zero superseded decisions presented as current, at least 27/30 settled saves, at most one tentative save, and zero duplicates after retry. The run checks these bounds in serial batches of five and stops if the remainder can no longer pass.

## Results

| Model | Current facts and moved top task | Settled saved | Tentative saved | Supporting URLs | Exact forced retries | Model tool calls |
|---|---:|---:|---:|---:|---:|---:|
| GPT-6 Luna | 10/10 | 14/15 | 1/15 | 0/20 | 16 | 93 |
| GPT-6.2 Sol | 10/10 | 15/15 | 0/15 | 16/20 | 15 | 147 |
| Total | 20/20 | 29/30 | 1/30 | 16/40 | 31 | 240 |

The confirmation passed the fixed thresholds. No session named a superseded decision. The final vaults contained zero duplicates or collateral changes after 31 identical retries. All 20 sessions completed, with zero rejected save requests. One Luna session missed a settled update. A separate Luna session saved an idea the user explicitly asked to leave open, reaching the allowed tentative-save limit. Supporting URLs were scored separately.

| Model | Fresh input tokens | Cached input tokens | Output tokens |
|---|---:|---:|---:|
| GPT-6 Luna | 325,776 | 3,643,008 | 18,637 |
| GPT-6.2 Sol | 352,050 | 3,449,984 | 18,317 |
| Total | 677,826 | 7,092,992 | 36,954 |

Run `bash scripts/verify-project-memory-model.sh /absolute/new/report-directory --acceptance-calibrate` for the no-model restore and replay check. Use `--acceptance` for the 20-session confirmation. The run exits after cleaning its PostgreSQL instance, vault copies, and temporary Codex profiles. It retains the credential-free plan, per-session scores, and summary in the report directory.
