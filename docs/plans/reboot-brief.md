# TextText reboot brief

December 3, 2026. Owner decision. This replaces [texttext-reboot.md](texttext-reboot.md) and its acceptance ledger. That plan reused the collaborative editor, the vault service and TextPack, and carried their state problems with it. This one starts from an empty repository.

## Product

TextText is a notes app for agents: one notebook that all of a person's AIs share, where the person can watch them write and correct them.

- A person works with agents however they already do: ChatGPT, Claude, Codex, a terminal, an editor such as Obsidian, or the TextText web page. Each of them can read and write the same notes.
- Opening a note shows people and agents as the same kind of participant, with names in a presence row and cursors that type.
- The notebook is the durable memory for projects: decisions, discussions, instructions. Any agent can save to it and retrieve from it.
- A note can be drawn in different ways (plain note, article, bookmark card, board) by changing a few lines in its header.

The reason to use it is memory the person owns across AI vendors. Presence is how they trust and steer what agents write.

## Design

### Files

- A vault is a folder of plain Markdown files with a YAML header. The server and each synced computer hold the same files.
- Binary attachments are ordinary files in the vault, stored whole.
- There is one stored representation of a note: its Markdown text. Nothing else about a note is stored that must agree with it.

### Revisions

- The server keeps every file as an append-only list of revisions. Each revision records its parent or parents, its author (a person, or a labelled agent session of a person, or "edited on <computer name>" for a raw disk write), and its time.
- A write is `write(path, base revision, content)`. If the base is current, it becomes the next revision. If not, the server three-way merges it with the current text. Where both changed the same lines, the incoming text becomes current and the other remains one step back in history. The reply states what happened and returns the resulting text.
- No write is refused because of another writer. There are no locks, leases, fences or pending-proposal states. The database serialises writes to one file inside a transaction; that is the only ordering mechanism.
- Delete and move are revisions. Undo and restore write a new revision. No command destroys history.
- One merge function, in one library, is used by the server, the sync process and the web editor.

### Ways in

All of them produce revisions through the same six commands: `list`, `read`, `write`, `search`, `history` (including restore), `share`. Copying, moving, organising, restyling and importing are combinations of these and get no commands of their own.

- **Hosted MCP endpoint** for ChatGPT, Claude, Codex and other clients, with OAuth sign-in.
- **CLI** (`texttext`, TypeScript, run with `npx`), a thin client of the same HTTP API.
- **Disk.** A background sync process started by the CLI watches the vault folder, sends local changes as writes, and applies server revisions with an atomic file replace. It keeps a small state file of the last synced revision per path. If the vault folder is missing it does nothing.
- **Web page.**

Every write returns a link to the note. Agents hand that link to the person.

### Presence

Presence is a display of revisions, never a live session.

- The web page receives new revisions over a server-sent event stream.
- For each one it computes what changed, moves that author's cursor there and types the change at human speed, capped at a few seconds, then shows the final text. The person can keep editing meanwhile; their unsaved text is never discarded.
- The presence row lists everyone with a recent revision or an open page. Agents use the same pill as people with a distinct mark and label, for example "Claude Code".
- Recent agent changes stay highlighted with an inline Undo. There is no propose and accept flow.
- The editor saves a revision within a second of a pause. Closing the page has nothing to wait for.

### Steering and questions

- A person steers by editing. The agent's next write merges against their change and its reply shows it.
- An agent asks a question by writing a callout line (`> [!question]`) in a note. The person answers beneath it. The agent reads the answer on its next call.

### Rules and examples

- `AGENTS.md` at the vault root holds the filing rules: where things go, how decisions are recorded, when to update instead of adding. Terminal agents working in the folder read it natively; the MCP endpoint serves it as its instructions. The person can edit it.
- Notes under `Skills/` are offered to every connecting agent, so a person's instructions follow them across vendors.
- Notes under `Examples/` are the templates. An agent makes a blog post by copying `Examples/Blog post.md` and replacing the content. There is no template system, registry or picker.

### Rendering

- The header selects a layout and a few settings, for example `layout: article`, `accent`, `width`, `cover`. Unknown values fall back to `note`.
- Layout kinds are a small fixed set built into the web page: `note` and `article` first, then `card` and `board`. A layout is a view over the Markdown: on a board, headings are columns and list items are cards.
- Header settings are validated data. No HTML, CSS or script from a note is executed.

### Sharing

- One button, one link, a role (Editor or Read only), and the words "No account needed". A share covers a note or a folder. An agent's access can be limited to a folder the same way.

### Feeds

- A folder note (`_folder.md`) may carry `feed: <url>` and `keep: 30 days`. A server job writes each entry as a note in that folder and removes expired ones. Entries nobody edited are purged outright, the single exception to append-only history.
- There is no reader home.

## Interface

Taken from the reference products (Tenor, Excalidraw CLI, an Obsidian multiplayer plugin, a Slack-style agent board, MacRemote, Relay, pen.dev).

- The note fills the screen. Chrome is a folder list, a presence row and a Share button.
- Home is an activity feed: one line per change ("Codex added three decisions to Project X"), each with Undo. Open questions from agents appear here.
- Status is a short phrase ("Claude Code is writing"), never a log, tool call or token count.
- One accent colour per participant. Light and dark themes from the existing colour tokens. Terse copy, no em dashes.
- No settings screens, dashboards or permission tables. The worst error is a quiet status line such as "Not synced yet". Nothing blocks closing, quitting or typing.

## Setup

`npx texttext` signs the person in through the browser, picks the vault folder, starts the sync process, registers the MCP endpoint with each agent it finds on the computer (after showing what it will change), and prints the one sentence to say to an agent. ChatGPT and Claude on the web take one connector address.

Target: under one minute from that command to an agent returning a link to a note being written.

## Deliberately absent

Any of these changes the brief and needs an owner decision first.

- Real-time co-editing, Yjs, awareness, epochs
- Locks, leases, fences, journals, mirrors, replay queues, write proposals
- TextPack, TextBundle, stored document JSON, the schema-v1 snapshot
- Native Mac and Windows editor apps, offline editing beyond the sync process
- An in-app AI assistant
- Templates as a system, publishing, blogs, galleries, polls, the reader home
- End-to-end encryption (it would prevent server search and hosted agents)
- Blocking dialogs of any kind

## Reuse from this repository

New repository. Copy files in; never import from this one. A lifted file may not depend on `src/lib/store.ts`, `src/lib/documents`, `src/lib/collab*`, `src/sync`, `src/local-vault` or `src/lib/presentation`. If cutting those dependencies takes more than a day for a piece, rewrite it.

| Piece | Source | Note |
|---|---|---|
| Colour and type tokens, visual rules | `src/styles/tokens.css`, `DESIGN.md` | Clean |
| MCP protocol and transport | `src/lib/mcp/protocol.ts`, `streamable-http.ts` | Clean; rewrite tools and auth |
| Sign-in and OAuth server | `src/auth.ts`, `src/lib/oauth.ts`, `api-tokens.ts`, related tables | Cut project-memory hooks, account linking, device links |
| Audit log | `src/lib/audit.ts` | Clean |
| Feed parsing | `src/lib/reading/feed-parse.ts`, `feed-identity.ts`, `html-to-markdown.ts`, `opml.ts` | Clean; `bookmark-fetch.ts` after removing its store import |
| Web deployment | `release/oracle` units, Caddy, backup, smoke check | Rewrite migration packaging |
| Skill prose | `plugins/texttext/skills` | Rewrite every command and install step |

Everything else stays behind, including the renderer, the database schema, the Swift CLI, search and sharing.

## Build order

Each step ends with its proof before the next begins.

1. **Store.** Revision tables, the merge library, the six commands over HTTP, deployed to the Oracle server on a new database. Proof: the invariant test below.
2. **Agents.** Sign-in, OAuth, the MCP endpoint. Proof: ChatGPT and Claude each save a note and return its link; the other retrieves it.
3. **Page.** Render `note`, edit, event stream, replayed presence, activity feed with Undo, share link. Proof: watch an agent write, change a line during it, see the next write respect the change; a second person opens the link with no account and edits.
4. **Disk.** `npx texttext`, sync process, agent registration. Proof: edit a file in Obsidian while an agent writes the same note; kill the sync process mid-write and restart; both edits are present on disk, on the page and in history.
5. **Starter vault.** `AGENTS.md`, `Skills/`, `Examples/`, question callouts. Proof: a fresh agent files a decision in the right place unprompted and a different vendor's agent finds it the next day.
6. **Layouts.** `article`, `card`, `board`, with examples.
7. **Feeds.**
8. **Move the owner's notes** from the current app as Markdown, then retire it.

## Invariant test

One property, run with many random writers across MCP, CLI, disk and web, with crashes and disconnects injected: every accepted revision remains in history, and all replicas converge on the same current text. Calibrate it first on a run with a single writer and no faults. The one known gap is stated, not hidden: a version overwritten on disk by an outside tool before the sync process saw it was never accepted.

## Open decisions for the owner

- Name and location of the new repository, and the hostname it serves.
- Publishing `texttext` to npm, which needs an owner account.
- When the current Mac, Windows and web apps stop being updated, and what current users are told.
- Confirm ChatGPT permits write tools on a custom connector before step 2 depends on it.
