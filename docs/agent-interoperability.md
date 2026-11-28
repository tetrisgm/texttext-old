# Agent interoperability

TextText exposes one document model and one set of permission, validation,
audit, and conflict rules. How an agent reaches that model depends on where it
runs.

| Where the agent runs                 | Recommended path                                             | Authentication                                     |
| ------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------- |
| On this Mac with the standalone app  | Bundled `texttext` CLI through authenticated TextText routes | The signed-in app's device credential              |
| In a remote MCP client                | Hosted MCP at `https://texttext.app/api/mcp`                 | Browser sign-in for supported clients or a revocable workspace token |
| In an explicit offline file workflow | `texttext` CLI with `TEXTTEXT_WORKSPACE_ROOT`                | Local filesystem permissions                       |

The app never calls its own MCP endpoint. The local plugin does not start a
server, use a loopback port, or ask the person to paste a workspace token.

## Agents on this Mac

The standalone Developer ID app ships the `texttext` CLI at
`/Applications/TextText.app/Contents/Helpers/texttext`. Claude Code and Codex
plugins package skills that call that command. Running `texttext install` links
the same signed helper into `~/.local/bin` when a shorter command is useful.

The sandboxed TestFlight app does not include the CLI. A TestFlight user can
still use the in-app API-key assistant or a remote client that supports hosted
MCP with a bearer credential.

```text
texttext ls [folder]                     list documents
texttext search <query>                  ranked title, excerpt, and body search
texttext read <doc> [--section "## H"]   print content; --json adds its hash
texttext write <doc> [--from FILE]       replace the body (stdin by default)
texttext append <doc> [--from FILE]      append to the body
texttext edit <doc> --section "## H"     replace one section (stdin by default)
texttext open <doc> [--section "## H"]   open it in TextText
texttext sections <doc>                  list headings
texttext new <title> [--folder F]        create a document
texttext capture [TEXT] [--folder F]     route text or a URL and return a receipt
texttext lint [<doc>]                    validate readable content
texttext install                         put texttext on PATH
```

Global options are `--as NAME`, `--message TEXT`, `--idempotency-key KEY`,
`--if-match-hash HASH`, `--from FILE`, `--section NAME`, and `--json`.
`--idempotency-key` applies to `capture`, `new`, and `append`; reuse the same
key after a timeout so retrying cannot create or append the same content twice.
`--if-match-hash` applies to `write` and `edit`; use the hash returned by the
JSON read that the prepared change was based on.

Documents are addressed by workspace-relative path. A bare name works only
when it matches exactly one document.

### Authentication and transport

The signed-in standalone app stores one tenant-scoped device credential. The
CLI reads that app-owned state and sends the credential only as a bearer token
to its validated TextText HTTPS origin. It never accepts a token in an argument
or environment variable, and it does not fall back to a File Provider mount.
Loopback HTTP is accepted only when the saved app state explicitly names a
development origin.

Workspace and manifest sync routes provide path discovery. Content work goes
through the authenticated `/api/agent/commands` route, whose allowlist
dispatches the matching shared workspace commands.

That allowlist was five commands - search, read, create, update, append. It is
now an explicit decision per command, in `src/lib/agent-command-access.ts`,
where every command in the registry appears in exactly one of two lists and a
test fails when one appears in neither.

It was briefly derived from `confirmation === "none" && !openWorldHint`, which
reads well and is wrong: `confirmation` defaults to `"none"`, so a command
added later would have joined a local agent's authority silently. That pair of
properties is still asserted over the allowed list, as a check rather than as
the mechanism.

So an agent on this Mac can read the workspace, list and move items, work with
folders, comment and resolve comments, and design, change and apply looks: the
verbs it needs to work on a note the way a person would.

The local plugin still does not gain deletion, restoration, publishing,
collaborator management, or the two commands that fetch a bookmark URL. Those
carry a confirmation or open-world flag, and this route has no interactive
confirmation.

The executable reaches them through `texttext do <command> --args JSON`, a
passthrough rather than a verb per command. Wrapping each one would mean
rebuilding and reinstalling this binary every time the workspace gained a
command, and for a while the route allowed two dozen while the CLI could issue
about six: an agent on this Mac could be told it may move an item or comment on
one and have nothing to say it with. The named verbs above stay, because they
are what a person types.

### Identity, presence, and audit

The device credential authenticates the person and workspace. `--as` is a
bounded, self-declared agent label, not a second login or a security principal.
`--message` is optional intent metadata. Connected mutations keep the
authenticated account identity in the audit row and may add that agent label
and intent so the source of the change remains legible.

Commands with an item identity also publish short-lived, best-effort presence.
Presence can make the supplied agent label visible while work is in progress,
but it never authorizes an edit and never blocks a mutation if presence is
unavailable.

```bash
texttext read "Notes/Launch plan.textpack" --json
texttext edit "Notes/Launch plan.textpack" --section "## Pricing" \
  --if-match-hash "<hash from the read>" \
  --as Codex --message "Tighten the pricing copy"
```

### Connected correctness

- JSON reads return the current server document and version hash.
- Updates use that hash as a compare-and-swap guard. If the document changed,
  the CLI stops so the agent can reread and reconcile instead of overwriting
  concurrent work.
- When a person has the document open, the shared workspace command applies the
  edit through the live Yjs document path.
- Captures, creates, and appends accept `--idempotency-key`; the CLI also
  reuses its key for one bounded retry after a lost network response.
- A section edit computes an updated document and remains subject to the same
  whole-document version check. Two section edits can still conflict.

### Explicit offline mode

`TEXTTEXT_WORKSPACE_ROOT=/absolute/path` opts into the local file backend for
tests and intentional offline package work. In that mode the CLI preserves
TextText package structure and uses atomic local replacements. This is not the
default plugin path, does not use the signed-in server workspace, and does not
promise cloud presence, server audit rows, or live collaboration.

## Remote agents over hosted MCP

External clients connect to `https://texttext.app/api/mcp`. Clients with a
protected bearer field can use a manual `wsk_` workspace token from `/connect`.
Browser sign-in uses OAuth authorization code with PKCE, user consent, and
rotating refresh tokens. OAuth access tokens are bound to the MCP endpoint.
Use Connect to revoke the authorization, including its refresh grant. The
new CLI OAuth paths need a website deployment before public use.

- Codex CLI uses its pinned stable client metadata document and an ephemeral
  loopback callback. Add it with
  `codex mcp add texttext --url https://texttext.app/api/mcp` and follow the
  browser prompt. Use `codex mcp login texttext` if needed.
  [Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
- Claude Code uses the pre-registered public TextText native CLI client. Add
  it with `claude mcp add --transport http --scope user --client-id texttext-native-cli --callback-port 42675 texttext https://texttext.app/api/mcp`.
  Then run `claude mcp login texttext`. The callback uses
  `http://localhost:42675/callback`. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp#use-pre-configured-oauth-credentials)
- ChatGPT uses its existing pinned HTTPS client metadata and connector
  redirect. [OpenAI connector authentication](https://developers.openai.com/plugins/build/auth)

Hosted MCP exposes the complete shared tool contract, including comments,
guarded publishing, and collaborator management. Tool descriptions mark actions
that require confirmation; the client and agent are responsible for presenting
that confirmation before calling the tool. `docs/mcp.md` is the protocol
reference and `src/lib/ai/tools.ts` is the source of truth for tool names and
schemas.

### Bearer-capable client setup

Create one revocable workspace token at `/connect`. Keep the token itself in
the client's protected credential or environment manager, never in a repository
or command argument. These configurations contain only a credential reference.

Codex:

```sh
codex mcp add texttext --url https://texttext.app/api/mcp \
  --bearer-token-env-var TEXTTEXT_WORKSPACE_TOKEN
```

Claude Code project `.mcp.json`:

```json
{
  "mcpServers": {
    "texttext": {
      "type": "http",
      "url": "https://texttext.app/api/mcp",
      "headers": {
        "Authorization": "Bearer ${TEXTTEXT_WORKSPACE_TOKEN}"
      }
    }
  }
}
```

Cursor user or project `mcp.json`:

```json
{
  "mcpServers": {
    "texttext": {
      "url": "https://texttext.app/api/mcp",
      "headers": {
        "Authorization": "Bearer ${env:TEXTTEXT_WORKSPACE_TOKEN}"
      }
    }
  }
}
```

VS Code user `mcp.json` can prompt once and keep the value in secure storage:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "texttext-token",
      "description": "TextText workspace token",
      "password": true
    }
  ],
  "servers": {
    "texttext": {
      "type": "http",
      "url": "https://texttext.app/api/mcp",
      "headers": {
        "Authorization": "Bearer ${input:texttext-token}"
      }
    }
  }
}
```

Claude and Claude Desktop remote connectors currently accept authless or OAuth
servers, not a manually supplied bearer token. TextText's OAuth client allowlist
currently includes ChatGPT only. On this Mac, use the token-free Claude Code
plugin instead.

Every supported setup ends with the same proof: capture one private note with a
stable idempotency key, report its authoritative receipt title, item id, and
saved location, then read that exact item id back. Retry with the same key and
confirm that TextText returns the same item instead of creating a duplicate.

## The assistant inside TextText

The standalone Developer ID app can launch the local Codex runtime and use an
eligible account through its Codex App Server. The installed Store-capability
build 1.0 (1094) has no runtime and cannot offer account connection. Current
source can use a declared, signed, sandbox-inheriting bundled helper with
TextText-owned account state; ordinary Store packaging does not yet include one.
The isolated sandbox probe verified launch and device-authorization start, not
an authenticated editing session or App Store approval. See the
[dated sandbox receipt](agent-runtime-sandbox-verification-2026-09-25.md).

The API-key adapter is available in the web product and both Mac channels.
Setup tests the supplied key and selected model with a small real generation
request. Saved older configurations remain unchecked until a generation
succeeds; a confirmed provider failure changes the status to Needs attention.
Status reads do not generate model traffic. Provider API billing is separate from ChatGPT and Claude consumer subscriptions. An
external agent connected through hosted MCP uses the account and model in that
external product; TextText receives its workspace token, not the person's
provider password or subscription credential.

Customize retains its prompt, exact document revision, template and scope in
the existing assistant draft store while supported setup is open. It uses the
ordinary assistant connection and model selection. The API path produces a
schema-constrained preview; native utility turns may call only
`preview_item_type`. Neither preview is a save. Saving uses the existing
permission/version checks and authoritative readback before success. Connecting
an external MCP client does not enable either in-app path.

## Automation contracts

For the local CLI:

- Resolve an exact workspace-relative path before changing a document.
- Reread after a version conflict, reconcile, and retry deliberately.
- Retain the hash from `read --json` and pass it as `--if-match-hash` on a
  prepared whole-document write or section edit.
- Supply a stable `--idempotency-key` for retried `capture`, `new`, and
  `append` commands.
- Use `--as` and `--message` as honest display and intent metadata.
- Read back the changed document before reporting completion.

For hosted MCP:

- Read workspace and item state through MCP tools or resources.
- Pass `if_match_hash` when changing an existing item.
- Pass a stable `idempotency_key` to `create_item` and `append_to_item`.
- Reuse that key after timeouts or reconnects.
- Ask before publishing, changing access, moving to Trash, or restoring
  content.
- Treat returned item IDs as durable references. Do not infer storage URLs.

Use one TextText item per project. A repository URL or another durable project
identifier can serve as the creation identity, and a commit SHA, release
version, or source event ID can identify one changelog append. MCP hosts that
support prompts can use `maintain_project_documents`; other clients can retain
the returned item ID and call `append_to_item` with a stable idempotency key.

Use `capture_conversation` to save useful prompts, answers, decisions, and
source context as a portable TextText note.

## Invariants

Connected in-app, CLI, and hosted MCP operations share these boundaries:

- `src/lib/store.ts` is the content access boundary.
- Connected mutations write `action_audit`.
- Notes and bookmarks remain private and unlisted.
- Missing or unknown visibility means private.
- Delete means Move to Trash; the shared command surface has no permanent
  delete.

The explicit `TEXTTEXT_WORKSPACE_ROOT` offline mode is outside the connected
server path and therefore cannot claim server audit, presence, permissions, or
live collaboration.

## Verification

The release verifier and focused tests check the plugin package, the absence of
loopback MCP configuration, signed-in CLI routing, command allowlists,
idempotent create and append behavior, conflict handling, self-declared agent
metadata, and hosted MCP authentication. The live MCP loop runs only against an
isolated local workspace and refuses a non-local database.

## Connect an agent from an item

The owner can choose Add agent at the end of an item's participant row, or
search for Add agent in the command palette while the item is open. Settings
links back to items and retains the workspace-token management flow. The
primary item action opens the in-app assistant on that exact item, using the
owner's existing connection and account access. External clients are under
Other connection methods; opening the in-app assistant does not create an
item token or silently grant a new scope.

Under Other connection methods, Claude Code, Codex, or Cursor on this Mac can
use Prepare instruction. It produces
an exact-id `texttext do read_item` request with a unique self-declared `--as`
label. It uses the standalone app's existing signed-in credential. No new
credential, bridge, plugin installation, or disposable proof item is needed.
An authenticated read publishes presence. Keep the sheet open to see inline
verification, then give the agent editing instructions in its own client.
Local labels share the device credential: stop the session in its client;
revoking only one label is not a supported security operation.

Hosted MCP setup asks the owner to approve read-only or read and edit access
to this item. The existing token table stores a SHA-256 hash, an expiry seven
days away, and one `item:<uuid>:read` or `item:<uuid>:edit` scope. No database
migration is needed. Creation and revocation commit with `action_audit`.
The raw token is returned once, held only in the open sheet, masked, and
copied only by the explicit Copy token control. Closing the sheet or choosing
I saved the token discards it. If setup is interrupted, the connection remains
listed and revocable; remove it before making a replacement.

Configuration and agent instructions never contain the token. Codex, Claude
Code, and Cursor reuse their existing environment-variable configurations with
a unique variable and server name per grant. A protected environment manager
supplies the credential. Other clients must provide a protected bearer field.
Claude Desktop's remote OAuth connector cannot consume these bearer tokens;
the sheet explains the limitation and does not mint an unusable token.

Item grants can call `read_item`, plus `append_to_item` and content-only
`update_item` with edit access. They cannot browse other items, read backlinks
or resolve other item titles, manage metadata or access, publish, delete, stage
proposals, read MCP resources, or exchange the token for a browser app session.
All allowed content commands still execute through the shared workspace
command surface and retain their existing revision and live-content guards.
Reads and changes publish presence keyed to the verified token row id, so two
same-name grants cannot verify or revoke each other. The item popover and the
sheet's Item connections list revoke a grant after confirmation. Revocation
blocks subsequent authenticated requests; already admitted work may finish.
