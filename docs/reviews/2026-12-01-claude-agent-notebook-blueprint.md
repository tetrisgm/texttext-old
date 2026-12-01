# TextText blueprint: shared project notebook for people and agents

Read-only pass over HANDOFF, the reboot plan, spec, ledger, audit, plugin, MCP contract and the Mac sources. Nothing was run, so "evidence" means code or a repo receipt, not a reproduction.

Labels: **[E]** evidence, **[I]** inference, **[D]** your stated decision, **[R]** my recommendation.

## Corrections to my earlier reviews

- **Commands versus files was a false binary.** [D] you value open file access and accept direct external writes. The plan already treats a file save as an intentional replacement (`texttext-reboot.md:18,63`), with receipts. [R] one source of truth with three peer interfaces (section 4).
- **"One owner" is a code limit, not a product limit.** [E] `vault-tools.ts:161` refuses non-owners, and the folder hash includes the user ID (`project-memory-folder.ts:7`). [R] shared project memory is P1.
- **Deferring arbitrary pages was wrong for this vision.** [R] pages stay central, with records separated from views (section 5).
- **Shortcuts did migrate, onto a retired write path.**
  - [E] App Intents now go through `ServerBackedWorkspaceIntentServer` to `/api/sync/v1` (`WorkspaceIntentServerBacked.swift:5-8`).
  - [E] Non-GET requests to `sync/v1/(files|folders|captures)` return 410 when `TEXTTEXT_VAULT_ROOT` is set (`src/app/api/sync/v1/auth.ts:48-50`).
  - [E] Intents still pick folders by `mode == "bookmarks"/"notes"` (`WorkspaceIntentActions.swift:141,158`).
  - [I] Shortcut create, move and publish fail on Oracle. Not exercised.
- **Share capture now files to the root.** [E] `LocalShareInboxFiler.swift:102`; the legacy folder applies only to records queued before that change.
- **"`sync/v1/files` is live" was half right.** Reads are; writes are retired on a file-storage deployment.
- **Hosted MCP already sends recall and save instructions.** [E] `streamable-http.ts:43-49`. The Linux trial still recorded zero automatic captures (`reboot-acceptance.md:25`), so instructions alone do not produce capture.
- **Still true:**
  - [E] The brief is IDs plus about 80 lines of prose, and fires on `startup` only (`session_start.py:203,221-301,315`).
  - [E] Search is a full unzip scan (`store.ts:364-386`).
  - [E] The Claude plugin has no hooks.
  - [E] `skills/texttext/SKILL.md:97` still says Notes and Bookmarks.
  - [E] The UI detects notebooks by name regex (`project-memory-path.ts:2-3`).
  - [E] `LocalVaultStarter.seed` has test callers only; `listFolders` is live (`LocalVaultWindowController.swift:1327`).

## 1. Positioning and workflows

**Position:** the notebook your agents and you both write in. Agents keep each project's decisions, tasks and sources current. You see, correct and reshape them live. Any of it can become a page: wiki, board, brief, blog, roadmap.

**Jobs**

| Who | Job |
|---|---|
| Agent | Start a session knowing what governs this project |
| Agent | Record what was settled without being asked |
| Agent | Produce a document or page from records |
| Person | Trust what was saved, fix it in place, watch an edit happen |
| Person | Get a usable page without assembling it |

**Against a Markdown folder plus skills.** The folder wins on zero setup and raw tool access, so TextText must match it on readable files (section 4). It then adds things a folder cannot do:

- Identity that survives moves and renames.
- Guarded, idempotent, audited writes.
- Supersession as data.
- Live co-editing with agent presence.
- Permissions and revocation.
- Views that write back to records.
- The same notebook from a second machine or a hosted chat.

**First run** [R]

1. Open the Mac app to an empty root with one input ("Write, paste, or connect an agent"). No starter folders.
2. Connect an agent: pick the client, one install action, authorize.
3. Answer one question: remember across projects, or only when asked.
4. Return to the agent. The first settled decision creates the project folder and shows a receipt link.

**Daily:** open a chat and the brief is already there. Work, and saves appear as one-line receipts. In the app, an Activity view shows what agents saved today, with undo.

## 2. Agent capabilities

**P0**

- **Recall with content.** One server command, `recall(project)`, returns current decisions with reason and source, active tasks with status, effective instructions and the last session note, in bounded bytes. Superseded records never appear as current. The hook injects it on startup, resume and compaction where the client exposes those events.
- **Remember as a command.** `remember(project, type, topic_key, statement, reason, source)`.
  - The server owns the destination, record shape, deduplication by `(project, type, topic_key)`, supersession and the receipt.
  - The skill shrinks to when to call it.
- **Typed records.** Decision, task, source, instruction and session note are documents with declared fields.
  - [E] Fields already carry `supersededBy` and status (`sync/engine/store.ts:2113-2116,2302`).
  - The project ID moves from body prose to a field.
- **Project identity beyond GitHub.** TextText issues a project UUID bound to a folder ID.
  - Locators map to it, in resolution order: a committable `.texttext.json` marker, GitHub numeric ID, normalized remote URL, then a user-picked folder.
  - Unresolved projects go to the inbox, as today.
  - Folders get readable names. The binding is metadata, so renames and moves are safe.
- **Visible status.** Every hook exit prints one line: active, paused, signed out, or unresolved project.

**P1**

- **Review and correction.** An Activity feed per project and across the account.
  - Each entry shows author agent, changed passage, source, and Undo, which reverts that edit without discarding later human edits.
  - "Not a decision" demotes a record and is stored as a correction example for the brief.
- **Capture sweep.** At session end or before compaction, a candidate pass proposes missed decisions into a review queue. They are not durable records until accepted. This needs owner decision 3.
- **Shared projects.** Memory rights follow folder grants. Consent to automatic capture stays per user. The privacy rule changes from "private" to "not public".
- **Multiple agents.** A named connection per client, the `subagent` label on edits ([E] already in `update_item`), and per-connection read-only or write scope.
- **Instructions.** [E] Account and notebook rules with inheritance and undo are verified. Keep them, and deliver the effective rule inside `recall`.

**Later:** semantic retrieval if a paraphrase test fails, cross-project recall ("how did we solve this elsewhere"), and trust tiers that auto-accept sweep candidates per agent.

**Editing and presence.** [E] Guarded section and range edits, `agent_target` pointing, presence and Stop exist. Progressive typing is verified only for the in-app assistant. [R] P1: external agents get a streamed edit command, so the human sees a cursor and can stop it.

## 3. Harness matrix

| Client | What runs where | Guaranteed by hook | Model discretion | Status |
|---|---|---|---|---|
| Codex CLI, Mac | Plugin hook calls the signed-in `texttext` helper | Recall at startup | Capture, document creation | [E] Verified. Capture was 4/5 on GPT-5.4 and weaker on mini |
| Codex CLI, no Mac app | Hosted MCP and server instructions | Nothing | Everything | [E] Zero automatic captures on Linux |
| Claude Code | Same plugin; needs a hooks file | Recall, once hooks exist | Capture | [E] No hooks declared. Session-start context is documented by the vendor (spec line 29), unverified here. Paused by you |
| Claude chat and Artifacts | Remote MCP connector | Nothing | Everything | Unverified: connector behaviour, Artifact access to MCP, writeback |
| ChatGPT | Remote MCP connector; `ui://texttext/document-v1` widget | Nothing | Everything | [E] Widget verified in a Chromium reference host only. First-party rendering unverified |
| Generic remote MCP | `/api/mcp` over OAuth | Nothing | Everything | [E] Guarded read and write verified by receipts |

**Setup and fallback** [R]

- The Connect page shows three honest states per connection: **Automatic** (hook observed), **On request** (tools only), **Needs attention**. [E] The activity fields exist (`recordProjectMemoryConnectionActivity`).
- A non-Mac hook path needs a small cross-platform helper, or the hook calling hosted MCP with a stored grant. That is unresolved research, not a promise.
- Hook-less clients get `recall` as the first tool the server instructions name, plus an MCP prompt "Start project session". Reliability there is measured, never claimed.

## 4. Architecture

**Sources of truth** [R], mostly existing [E]

| Thing | Authority | Rebuildable from |
|---|---|---|
| Item content | Hosted pack, plus the Yjs state for its current epoch | Nothing; covered by the paired backup |
| Identity, parent, grants, tombstones, operation receipts | Postgres | Nothing |
| Index (type, project, status, supersession, text) | Postgres table | Packs |
| Mac mirror | Cache with pending journal | Server, except pending edits |
| File projection | Derived view | Server |

**Components**

- **Workspace commands.** The only mutation path for UI, assistant, MCP and CLI ([E] an existing rule in `AGENTS.md`). `recall` and `remember` are added there.
- **Index.** One table keyed by item ID.
  - It is updated in the same transaction that records a write receipt, and can be rebuilt by a scan.
  - Postgres full-text search replaces the unzip scan.
  - Calibrate it against the scan on an identical fixture before it gates anything.
- **Collaboration.** [E] One Yjs document per item, with `epoch`, `seq` and `revision` (`sync/engine/collaboration.ts:16`).
  - A command edit and a human keystroke enter the same document.
  - A whole-file replacement bumps the epoch, and the displaced state is retained for one-boundary recovery (`collaboration.ts:300-310`).

**Files, without a binary choice**

1. **Commands (default for agents).** Section-level, guarded, with presence.
2. **Checkout and apply (P1).** `texttext checkout <folder> <dir>` writes plain `.md` files with `id` and base hash in frontmatter, plus an assets directory.
   - The agent uses its own grep and edit tools.
   - `texttext apply <dir>` submits changed files as guarded replacements, new files as creates, and deletions as Trash.
   - Sync points are explicit, so there is no watcher and no silent divergence.
   - [E] The CLI Markdown round trip is already verified.
3. **Live Finder mirror (existing).** [E] It stores `.textpack` zips; the Mac store accepts only that extension (`LocalVaultDocumentStore.swift:65,234`). Keep it for people. [R] Do not make it the agent interface until a plain-Markdown leaf form is a deliberate project.

**Mirror divergence.** [E] The 1343 defect was a read-after-create race across hosted files, Mac mirror and editor. [R] one rule: a create or edit receipt carries the revision, and the Mac reads through to the server whenever its mirror revision is behind the receipt. No retry loops.

**Failure cases**

| Case | Behaviour |
|---|---|
| Lost response | Same idempotency key returns the original receipt [E] |
| Stale section edit | Conflict; the agent rereads [E] |
| Stale whole-file replacement | Accepted, displaced revision kept in history [D] |
| Two `remember` calls on one topic | Unique `(project, type, topic_key)`; the second becomes an update |
| Revoked grant with queued upload | Refused at commit; local bytes kept [E] |
| Offline Mac | Edits journal locally; status shows unsynced; agents on hosted see the server state |
| Delete | Trash with identity; no permanent delete through agents [E] |

**Authorization.** [E] Workspace role, folder and item grants, per-connection scope and commit-time checks exist. [R] Add per-connection project scoping and a read-only connection type on Connect.

## 5. Records, views and artifacts

**Model:** a record is a document with a type and fields. A view is a saved presentation over a folder's children or a query. Changing a view never changes records. [E] Folder designs already work this way.

| Level | What it is | Writeback | Status |
|---|---|---|---|
| Built-in layouts | List, board, gallery, reader, publication | Field edits on the underlying record | [E] Shipped |
| Agent-authored blueprints | Validated declarative spec (`create_item_type`) | Declared fields and actions only | [E] Exists; attaching needs a script and eight parameters |
| Query views (P1) | A view over records by type, project and status across folders, for roadmaps and decision logs | Same | [R] New; needs the index |
| Host-designed interfaces | The agent's own Artifact or tool reading records by ID and revision, writing scoped edits | Guarded edit or conflict | [E] Reference host only |
| Custom tooling | Scripts in the agent's harness using CLI or checkout | Full | [E] CLI exists |

**Agent workflow** [R]: one command, `make_view(folder or query, layout or blueprint)`, returns a link. It replaces the multi-step skill prose and `attach_board.py`.

**Limits, stated plainly**

- TextText does not run agent-written HTML or JavaScript. [E] This is a project rule in `AGENTS.md`.
- A layout the block vocabulary cannot express must be built in the host, or the vocabulary extended.
- Lifting the rule is owner decision 1.

**Sharing and assets.** A design export carries layout and field definitions, never records ([E] verified, after a leak fix). Assets belong to the item that references them.

## 6. Information architecture

- **One window, one tree.** Root is home, with no fixed categories [D]. A folder opens as a page with introduction, children and its chosen view.
- **Navigation.** Tree, Cmd-K search, Activity, Trash. Projects are ordinary folders with a small badge and an "Agent" panel showing connections, instructions, pause and last recall.
- **Assistant.** The existing side panel: selection in, streamed edits with Stop out.
- **View picker.** On any folder: "Show as" list, board, gallery, reader, or a saved design. "New from records" creates a query view.
- **Sync state.** One indicator with three states: saved, saving, attention. Attention opens a list of the specific items and the action for each.
- **Settings.** Account, connected agents, memory default, AI providers.
- **Remove secondary surfaces:** the reader app shell, fixed-category shortcuts, bookmark library as a place.

**Worked example**

1. In Codex on repo X: "Keep Cloud optional; the cross-machine test passed."
2. The agent calls `remember` with type decision, topic `cloud-requirement` and the receipt as source. Reply: "Saved · Cloud requirement · X".
3. You open it, tighten the reason, and see the agent's edit attributed.
4. "Give me a roadmap page" calls `make_view` for tasks grouped by status and returns a link. You drag a card.
5. Next morning a fresh session's brief contains the decision, its reason and the moved task. No prompt mentions TextText.

## 7. Keep, remove, refine

| Item | Verdict | Note |
|---|---|---|
| Recursive item model, folder identity, Trash, promotion | Keep | [E] Verified |
| Guarded writes, idempotency, audit, supersession | Keep | Core |
| Yjs editor, presence, epoch fencing | Keep | Add external streamed edits |
| Templates and folder designs | Keep; simplify the agent path | `make_view`; authoring tools behind `texttext do` |
| File-backed RSS, public feeds | Keep, frozen | Just rebuilt |
| Notebook instructions | Keep | Deliver through `recall` |
| `Project Memory <hex>` naming, `Projects/<x>` regex | Replace | Binding metadata; migrate existing folders by ID |
| Hook prose, 150-line memory skill | Shrink | After `recall` and `remember` |
| 32 default tools | Reduce to about 14 | Handlers stay reachable |
| App Intents on `sync/v1`, mode dispatch | Fix | Point at workspace commands; root default |
| `LocalVaultStarter.seed` and presets | Remove (dead) | Keep `listFolders` |
| `api/feedbin`, `api/reader`, `api/github`, bookmarks HTML | Remove | [E] They already return 410 for writes. Inventory callers first |
| `sync/v1` write handlers | Remove after the intents fix | Reads stay until the legacy File Provider path is traced |
| SQL-era tables | Defer | Paired backup first |
| Windows, public Mac release | Deferred [D] | |

## 8. Implementation packages

| # | Package | Entry points | Finish check |
|---|---|---|---|
| 1 | Truthful surfaces | `WorkspaceIntentActions.swift`, `WorkspaceIntentServerBacked.swift`, `SKILL.md:97`, plugin README | A Shortcut, share, CLI and MCP capture each land at root on a file-storage server |
| 2 | Index | `schema.ts`, the write receipt path in `store.ts`, new rebuild script | Index equals scan on an identical fixture; bytes read per query bounded |
| 3 | `recall` and `remember` | `src/lib/ai/tools.ts`, `vault-contract.ts`, `vault-tools.ts`, `vault-mutations.ts` | 60 records with 10 superseded; 20 fresh sessions; at least 19 correct; zero superseded shown as current |
| 4 | Hook and skill | `session_start.py`, `session-start.json`, `project-memory/SKILL.md` | At most two helper calls; content in context; reason line on every exit |
| 5 | Project binding | `project-memory-folder.ts`, `project-memory-path.ts`, `VaultApp.tsx:41` | A non-GitHub directory and a renamed folder both recall |
| 6 | Activity and undo | `action_audit`, new view in `src/local-vault` | Undo of an agent edit keeps a later human edit |
| 7 | `make_view` and query views | `vault-templates.ts`, `folder-view.ts`, `folder-collection.ts` | One call returns a working board link; repeat keeps IDs and ordering |
| 8 | Checkout and apply | `mac/Sources/TextTextCLI` | Edit with plain tools, apply, read back; conflict and delete cases |
| 9 | Shared project memory | `vault-tools.ts:160-172`, grants | A second account's agent recalls and saves; revocation stops both |
| 10 | Claude Code hooks, Artifact writeback | Plugin | After you resume Claude |
| 11 | Legacy deletion | Routes above | Suite green; no imports remain |

Packages 1, 2, 4 and 5 are bounded single-worker tasks. Package 3 needs the coordinator to review the contract. Packages 7 and 9 touch permissions and should not be the cheapest assignment.

## 9. Tradeoffs and acceptance

**Rejected alternatives**

- **Plain Markdown as the only truth.** Loses guarded edits, presence and permissions.
- **Commands only.** Fails your file-access requirement.
- **A vector store first.** Nothing shows substring recall failing at this scale.
- **Running agent HTML inside TextText.** Against the current project rule; open as decision 1.

**Main risks**

- Capture stays model-dependent on every client.
- The sweep sends conversation text to the server.
- A second local representation is another copy unless sync points stay explicit.

**Acceptance matrix**

| Area | Measure |
|---|---|
| Recall | 19 of 20 fresh sessions give the current decision and top task; zero superseded shown as current |
| Capture | Of 30 settled and 30 tentative statements on two models: at least 27 settled saved, at most 1 tentative saved, zero duplicates after forced retries |
| Concurrency | Two people and one agent on one document: expected words after reconnect, 20 of 20 |
| Data ownership | Checkout, edit, apply and readback match by hash; paired backup restore matches hashes |
| Setup | A clean profile reaches a first saved decision in at most four user actions, counted |
| Interactive pages | One call yields a page; a card move is read by a fresh agent, 10 of 10 |
| Human editing | Undo of an agent edit preserves a later human edit, 10 of 10 |
| Dogfood | The handoff lives in TextText for 10 working days |

## 10. First three commits, decisions, research

**Commits for Codex**

1. Route App Intents through workspace commands with root as the default, remove mode dispatch, and correct the skill and README filing lines. Include a test against a file-storage server.
2. Add the item index table, the write-path update and a rebuild command, with an equality test against the scan.
3. Add `recall` and `remember` on the index, and replace the hook brief with `recall` output plus the status line.

**Owner decisions**

1. Whether sandboxed agent-written views may ever run in TextText, or pages stay declarative with host Artifacts for the rest. I recommend declarative now.
2. Whether shared project memory may relax "private only" to "not public".
3. Whether a capture sweep may send session text to TextText for candidate extraction.
4. When to resume Claude. Rows two to four of the matrix cannot be verified without it.

**Unresolved research**

- Which Codex hook events exist beyond SessionStart.
- Claude Code plugin hook packaging and trust flow.
- Whether Claude Artifacts and ChatGPT can call a connected MCP server from rendered UI.
- A hook path without the Mac helper.
- Whether the legacy File Provider path (`LiveTextTextSyncAPI`) still serves any installed domain.
- Whether a plain-Markdown leaf form in the Finder mirror is feasible under File Provider.