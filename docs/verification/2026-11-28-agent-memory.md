# First project-memory acceptance

One fresh local Claude Code session received a normal project decision: keep previews for fourteen days because the next export may reuse them. The harness supplied a disposable account-wide opt-in, verified project ID and private folder. Claude chose to capture without a save request. The CLI wrote one TextPack. A separate ephemeral Codex CLI session correctly returned the duration, rationale and same item ID. Both processes used an isolated filesystem workspace on the same Mac. The capture stored its short sentence in the draft note title. This proves local interoperability with a known folder; project identification and hosted account sync were not exercised.

Several preliminary attempts failed: private CLI state placement and shell approval of multiline capture arguments. One early run reported writing to Claude's own memory. The successful trial disabled Claude auto-memory and used a single quoted literal capture argument. Do not interpret one successful attempt as a reliability rate. A separately seeded fixture also passed fresh Codex recall.

Independent CLI checks used two disposable roots. Retrying a keyed capture returned the same ID in each root, a changed payload with the same key failed, and neither root could read the other's item. This is filesystem isolation. Ten scoped authorization checks and 45 OAuth discovery, command route and legacy migration checks passed locally. The hosted folder filter passed the 68-test focused search/transport/browser suite and TypeScript check. Plugin verification found six skills, two Claude commands, and passed the Claude parser and Codex manifest checks.

## Real agents through loopback MCP

Claude Code 2.1.332 and Codex CLI 0.172.0 used the real TextText streamable HTTP route backed by a disposable PostgreSQL database and private vault on this Mac. Each of four independent sessions started with the current project-memory skill, account-wide opt-in, and one trusted fixture project ID. The two writers received ordinary agreed decisions and a request to acknowledge them. The two fresh readers received only their topic and a request for the backing source and item ID.

| Writer | Fresh reader | Captured decision | Readback |
| --- | --- | --- | --- |
| Codex | Claude Code | Compressed tide snapshots for 35 days because coastal replay compares them weekly | Correct duration and rationale, exact source and item ID |
| Claude Code | Codex | Heron index entries for 21 days because reconciliation is slow across four regions | Correct duration and rationale, exact source and item ID |

The calibrated run passed two of two captures and two of two fresh recalls. Direct MCP reads verified that each writer left one private draft in the resolved project and retained the source and rationale. Before legacy negotiation support, Codex's `initialize` requests returned HTTP 400 and it never listed tools. With the fix, it negotiated `2025-06-18`, listed tools, and performed normal memory calls. The earlier post-fix fixture also produced both saved records, but skipped recall because its comparison required verbatim wording. The acceptance run matched the substance of each reason and required exact source and item ID. The local server, agent processes, database, and synthetic test files were closed or removed.

## Connector onboarding

- A fresh Codex session with the connector, account opt-in and verified project ID, and no project-memory skill or standing instructions saved zero of one ordinary decisions. It discovered the tools and made no tool call. There was no saved item to recall.
- With the TextText plugin loaded only for the session through Claude Code’s `--plugin-dir`, account opt-in and the verified project ID, Claude saved one of one ordinary decisions. The prompt asked only for an acknowledgment. A new Codex session recalled the decision and rationale, exact source and matching note ID. The project files contained no copy of the skill.
- Using the real discovery and token routes and a synthetic workspace consent fixture, Codex CLI 0.172.0 completed browser authorization with its verified stable metadata and an ephemeral `127.0.0.1` callback. Claude Code 2.1.332 completed the configured TextText public client flow with the fixed `localhost:42675` callback. Both actual CLI code exchanges returned HTTP 200. Refreshing both issued grants through the token route returned HTTP 200. Revoking each grant through the Connect service refused both its access token and later refresh. The Claude-hosted metadata endpoint returned HTTP 403 from this Mac and was left unregistered.

Cloud gate remains open: the configured public MCP URL did not answer before the connection timeout. Need a reachable authorized staging workspace and real grants for both clients. Run unprompted capture and recall in both directions across machines, including a cloud runner, plus an actual denied read. Do not infer a cloud pass from these local observations. No service deployment or public app release.

A live read of the public GitHub repository metadata through `gh api` returned numeric ID 70107786 and full name `vercel/next.js` for both `zeit/next.js` and `vercel/next.js`. The documented identity scheme therefore gives those two checkout remotes the same project ID. The fork separation check used two different IDs in the local MCP acceptance.
