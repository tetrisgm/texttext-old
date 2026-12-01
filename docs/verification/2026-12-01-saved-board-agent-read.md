# Fresh agent reads after browser board moves

December 1, 2026. The confirmation uses TextText `2bd8955b`, the harness at `572b4ae4`, the signed TextText helper, and Codex CLI 0.172.0 with GPT-6.2 Sol at low effort. It uses isolated Auth.js development identities, PostgreSQL, and vaults. The browser is headless Chromium running the actual TextText web app.

Each case creates a saved built-in board with one `make_view` call, adds two new cards, and opens the returned stable link. A signed-in browser moves one card through its status selector and waits for confirmation. Reloading the exact link shows the moved card in the new lane and the other card in its original lane. Independent canonical reads confirm both hashes and states, one human move receipt with a current timestamp, and an unchanged decoy board with the same titles.

The fresh agent receives the saved link and a question about current card status. It receives neither the titles nor the expected states. Its owner has project memory disabled, the connection is read-only, and the startup hook injects no project context. A case passes only when the real signed command reads both cards from the exact linked folder and the answer reports each current card and status once. Repeated identical-state reads and a no-model command in the actual Codex sandbox calibrated the transport. The scorer accepts headings, Markdown and surrounding prose, and rejects stale, missing, duplicate, conflicting and decoy rows.

## Pilot observations

Two initial Luna cases never reached a canonical board read. Both browser moves and stable link reloads passed. The first Sol pilot read the exact current board, but its three-line answer failed the original two-line formatter and raw text was unavailable for rescoring. A fresh Sol pilot with the calibrated row matcher read the same kind of stable link, reported both current rows once, and passed. All four pilots are excluded from confirmation.

| Pilot | Exact linked read | Exact rows accepted | Fresh input tokens | Cached input tokens | Output tokens |
|---|---:|---:|---:|---:|---:|
| Luna before saved-link guidance | No | No | 34,865 | 133,376 | 450 |
| Luna with saved-link guidance | No | No | 15,313 | 198,144 | 460 |
| Sol with two-line formatter | Yes | No | 13,361 | 64,512 | 321 |
| Sol with calibrated row matcher | Yes | Yes | 7,410 | 70,912 | 322 |

## Confirmation

| Check | Result |
|---|---:|
| One-call saved links opened and reloaded after human moves | 10/10 |
| Current target and sibling rows in each fresh agent answer | 10/10 |
| Exact linked-board reads through the signed command | 10 |
| Human moves to In progress and Done | 5 each |
| Read-only sessions with unchanged target and decoy snapshots | 10/10 |
| Actual model tool calls | 27 |
| Fresh input, cached input, and output tokens | 111,366 / 612,224 / 3,145 |

Six shell calls returned exit code 1. Each affected session recovered within its one turn and completed a canonical linked-board read. The result covers the built-in board with Sol low and the isolated Chromium web app. Hosted or installed delivery and query-specific board acceptance have separate checks.

Run `bash scripts/verify-saved-board-agent.sh /absolute/new/report-directory --calibrate` for the isolated browser, scorer, and signed command controls. Use `--acceptance` for the Sol confirmation. The run cleans its browser, Next.js server, database, vaults, and temporary Codex profiles. Its report directory retains the plan and counts without credentials or transcripts.
