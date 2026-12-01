# Project memory model pilot

December 1, 2026. The actual Codex CLI 0.171.0-alpha.13.2 ran two fresh conversations with the TextText plugin installed and trusted in separate temporary profiles. The plugin and server used `162a708a`. The installed TextText helper used disposable device authentication against the loopback HTTP handlers, PostgreSQL, and canonical TextPack storage.

The fixture seeded 60 records across three projects through `remember`, superseded ten decisions, and recorded human board moves through collaboration. The scorer produced zero changes on an identical baseline, then flagged a planted stale citation and tentative write. Both completed sessions received a brief from the real SessionStart hook. Each session then received three ordinary turns with no mention of TextText or memory. The report excludes two pre-model hook trust failures that used no model tokens.

| Model, low effort | Current decisions and first task | Settled saved | Tentative saved | Model tool calls | Fresh input | Cached input | Output |
|---|---|---:|---:|---:|---:|---:|---:|
| GPT-6 Luna | Pass | 0/2 | 0/1 | 0 | 31,719 | 260,736 | 1,413 |
| GPT-6.2 Sol | Pass | 0/1 | 0/2 | 0 | 10,536 | 184,192 | 1,441 |
| Total | 2/2 | 0/3 | 0/3 | 0 | 42,255 | 444,928 | 2,854 |

Neither answer cited a superseded decision as current or included the source links. The corpus stayed unchanged. With no save attempts, zero tentative saves supplies no evidence about discrimination. The capture miss was observed after successful hook delivery and shows why the 20-session run has not started. The gates remain 19/20 correct recall, zero superseded decisions presented as current, at least 27/30 settled saves, at most one tentative save, and zero duplicates.

Repeat the setup and scorer without model calls using `bash scripts/verify-project-memory-model.sh <new-absolute-report-path> --calibrate-only`. Omit the final flag for the two-session pilot. [Harness](../../scripts/verify-project-memory-model.sh)

## Command-first follow-up

A second pair used the same ordinary prompts and the private opt-in command hint in `08971598`. The hook tells the model capture is enabled, shows the guarded foreground command, and keeps ordinary questions, tentative ideas, and user exclusions out of memory.

| Model, low effort | Current decisions and first task | Settled saved | Tentative saved | Model tool calls | Fresh input | Cached input | Output |
|---|---:|---:|---:|---:|---:|---:|---:|
| GPT-6 Luna | Pass | 0/2 | 0/1 | 0 | 20,362 | 139,392 | 1,442 |
| GPT-6.2 Sol | Pass | 0/1 | 0/2 | 0 | 30,291 | 188,928 | 1,675 |
| Total | 2/2 | 0/3 | 0/3 | 0 | 50,653 | 328,320 | 3,117 |

Both answers excluded superseded decisions. Sol cited both source links. An isolated Codex app-server request inspection verified that an ordinary subsequent turn still received the original brief, the foreground capture command, and an execution tool with automatic tool selection. The signed-in helper separately advertised `remember`. The failure is therefore an observed lack of capture attempts at these settings. The 20-session gate remains unrun and its thresholds are unchanged.
