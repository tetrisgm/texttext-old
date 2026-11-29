> Scope reset, October 23: [Finish TextText](plans/finish-texttext.md) governs future work. This reference describes existing implementation or earlier design, including capabilities scheduled for removal. It does not impose expansion work or verification gates.

# Assistant and workspace command architecture

This document describes the implemented AI architecture. TextText has one
shared workspace tool contract, a capability-gated native Codex adapter, an
in-app API provider adapter, the `texttext` CLI in the standalone app, and a
hosted MCP adapter for remote agents. The web product does not call its own MCP
server.

For the exact data model, owner gates, cloud and native turn lifecycles,
proposal state machines, outbound trust boundary, regression history, file map,
and safe change recipes, read `docs/agentic-assistant-runbook.md`. This overview
and that runbook are the canonical entry point for future implementation work.

## Architectural invariants

- `src/lib/ai/tools.ts` is the source of truth for the public workspace tool
  names, Zod input schemas, JSON schemas, mutability, confirmation class, and
  MCP annotations. The lists in this document are generated from it by
  `scripts/sync-tool-docs.ts`; edit the registry, not the list.
- The in-app assistant and the hosted MCP server consume that same contract.
  Their execution adapters differ because they run in different trust and
  transport boundaries. The signed-in `texttext` CLI uses the authenticated
  agent-command route for its read, create, update, and append operations. That
  route dispatches the matching workspace commands rather than editing through
  a File Provider mount or a second local server.
- Product UI and assistant mutations use the same pool mutations and server
  actions. MCP mutations enter through server-side handlers and the same
  content store.
- `src/lib/store.ts` remains the content access boundary. AI code does not
  bypass permissions, revision checks, privacy rules, or auditing.
- Notes and bookmarks stay private and unlisted forever, regardless of which
  consumer calls a command.
- Every connected mutation is audited. MCP records the actor as
  `external_agent` with per-token attribution. The signed-in CLI keeps the
  authenticated account identity and may add a bounded, self-declared agent
  label and intent. Explicit `TEXTTEXT_WORKSPACE_ROOT` offline writes do not
  claim server audit or presence.
- A delete command means Move to Trash. The shared surface exposes restore,
  but no permanent delete.

<!-- generated:tool-contract -->
## Shared 53-tool contract

The 15 read-scope tools are:

1. `get_workspace`
2. `list_folders`
3. `list_items`
4. `read_item`
5. `review_brief_sources`
6. `open_item`
7. `search`
8. `list_trash`
9. `list_comments`
10. `list_responses`
11. `list_document_templates`
12. `list_agent_changes`
13. `list_reading_sources`
14. `search_reading`
15. `run_command`

The 38 sync-scope tools are:

1. `supersede_decision`
2. `list_access`
3. `remix_item_type`
4. `create_item_type`
5. `update_item_type`
6. `save_item_as_look`
7. `set_folder_template`
8. `retire_document_template`
9. `set_item_template`
10. `revert_agent_change`
11. `create_item`
12. `update_item`
13. `append_to_item`
14. `set_item_status`
15. `move_item`
16. `organize_items`
17. `delete_item`
18. `delete_items`
19. `empty_trash`
20. `restore_item`
21. `add_item_asset`
22. `remove_item_asset`
23. `recapture_bookmark`
24. `add_comment`
25. `set_comment_resolved`
26. `create_folder`
27. `rename_folder`
28. `move_folder`
29. `move_folder_tree`
30. `delete_folder`
31. `restore_folder`
32. `set_access`
33. `revoke_access`
34. `keep_item`
35. `add_feed`
36. `hide_summary`
37. `set_reading_preference`
38. `clear_reading_preferences`
<!-- /generated:tool-contract -->

`list_access` is read-only but requires `sync` because membership information is
workspace administration data. The contract has no permanent-delete tool.
Folder and item deletion move content to Trash. Restores, publication changes,
access changes, and destructive asset operations require explicit human
confirmation immediately before execution.

Reading tools follow the surface policies already in force. `list_reading_sources`
and `search_reading` are reads everywhere. `keep_item` is a metadata write the
signed-in CLI may make directly; the rail assistant stages it like every write.
`add_feed` fetches a URL the model chose, so it is refused on the local CLI lane
for the same reason as `add_item_asset`, runs directly on the hosted surface, and
is staged in the rail. Reading lives outside the client pool, so the in-app
adapter runs all four on the server (`docs/reading-architecture.md`).

MCP live-item mutations accept an optional `if_match_hash`. External callers
should always send the latest hash from `list_items`, `search`, or the previous
mutation. The in-app adapter instead saves against the current pool revision
through the normal UI actions. A stale in-app save fails and rolls back its
optimistic state rather than relying on a model-supplied hash.

## Execution adapters

### MCP server

`src/lib/mcp/tools.ts` loops over `WORKSPACE_TOOL_NAMES`, registers every
shared definition, and dispatches each call to its server-side implementation.
It resolves the workspace from the authenticated token, applies workspace,
folder, and item permissions, reads or writes through `src/lib/store.ts`, and
records each mutation in `action_audit`.

The scope guard in `src/lib/mcp/auth.ts` runs before tool execution:

- `read` can call tools whose definitions require the `read` scope.
- `sync` can call all tools, including access-management operations.
- A mutation attempted with `read` returns `403 insufficient_scope` and names
  `sync` in the bearer challenge.

MCP exposes every canonical definition in `tools/list`; authorization determines which
ones the current token may call.

### In-app assistant

The native adapter streams Codex App Server turns over a private JSON-RPC pipe
and registers TextText workspace commands as direct tools in a dedicated
`texttext` namespace. Each visible chat starts a thread after registration;
the connection-check thread is never reused for a document chat. The isolated
Store-shaped test calls those tools inside App Sandbox without Codex's V8
code-mode host. Standalone builds
can discover an external runtime. Store source accepts only a declared signed
bundled helper that inherits the sandbox and uses TextText-owned account state.
The September 28 local WIP build 1098 starts Codex's browser-based ChatGPT
authorization using the parent app's sandboxed callback listener. The public
release still does not include this helper. An isolated
Store-shaped build verified
clean-profile authorization, automatic return to a selected-document request,
native workspace read/write, preview, refinement, save, and app reopen in the
[workflow receipt](agent-experience-verification-2026-09-25.md).
Distribution approval remains untested; see the
[sandbox receipt](agent-runtime-sandbox-verification-2026-09-25.md),
[browser sign-in receipt](browser-auth-sandbox-2026-09-28.md), and
[local concurrent edit check](native-agent-collaboration-2026-09-28.md).

The in-app assistant can also call the workspace command surface through the
workspace-configured Anthropic or OpenAI provider. The workspace owner chooses
the provider and model in compact task setup or Settings and supplies the API key. The key is
encrypted server-side, is write-only in the UI, and is never returned to the
browser. This adapter is available in the web product and both Mac channels.
Setup proves generation with the selected model; stored config or metadata
access alone cannot mark it Ready. Failures carry safe classifications and
diagnostic references. Reads of connection status make no model request.

TextText does not send an in-app assistant request through `/api/mcp`. MCP is an
external interoperability adapter, not an internal transport.

### Agents on this Mac

An agent running on the same Mac with the standalone app uses the `texttext`
CLI (`mac/Sources/TextTextCLI`), which ships inside that app bundle. The CLI
loads the signed-in app's tenant-scoped device credential and calls the
authenticated sync and agent-command routes. There is no port, token to paste,
or second sign-in. Finder and File Provider integration are optional rather
than a prerequisite for agent work. An explicit `TEXTTEXT_WORKSPACE_ROOT`
keeps the file backend available for tests and offline file workflows.

Commands with an item identity publish short-lived, best-effort presence. The
device credential authenticates the person and workspace; the requested agent
name and intent are bounded, self-declared metadata attached to the connected
audit row. Presence never authorizes or blocks an edit. Creates and appends
accept a stable idempotency key, while updates use the current document hash and
stop on conflict so the agent can reread and reconcile. The sandboxed
TestFlight edition excludes the bundled CLI, so external agents there use
hosted MCP when their client supports bearer credentials.
`docs/agent-interoperability.md` is the transport reference.

The loopback MCP server this section used to describe was retired in `0.146`.
Deleting the port deleted the whole local trust problem with it.

## Assistant status

The assistant is available through the native Codex path in the standalone Mac
app, or on either Mac channel and the web after a workspace owner connects
Anthropic or OpenAI. TextText does not use an owner-funded shared gateway and
does not automatically fall back to an on-device model.

Current assistant behavior includes:

- workspace, folder, Trash, shared-items, reader, editor, and exact text
  selection context
- multiple conversations per workspace context, retained in bounded local
  storage and owner-only server synchronization, with stable ids, generated
  titles, search, pinning, reopen, deterministic offline merge, credential
  scrubbing, and migration from the earlier one-conversation store; bounded
  prior turns are sent with cloud follow-ups, and a fresh ephemeral native
  thread receives the durable transcript when a conversation is reopened after
  relaunch or on another device
- Auto model selection by default, plus a provider-allowlisted exact model
  picker; completed receipts name the model that actually ran
- streamed progress and answer text, with a Stop control for cloud and native
  turns
- a reload-safe job history that marks interrupted work instead of hiding it
- Save to Notes for useful answers, with a verified item receipt
- thumbs-up/down answer feedback recorded without copying answer content into
  telemetry
- all canonical workspace tools in the standalone native path, with
  confirmation gates for Trash, restore, publication, access, and destructive
  asset changes
- immediate reads and durable review proposals for eligible API-key cloud
  writes; an approved proposal is owner-bound, workspace-bound, expiring,
  single-use, revalidated, audited, and executed through the canonical command
  surface
- every connected outbound MCP tool call becomes a durable review proposal
  that names the connection, tool, and exact arguments; no third-party server
  is contacted during answer generation, including for tools that claim to be
  read-only
- an enabled outbound connection is discovered and injected only when the
  latest user request contains its exact `@mcp:<connection_slug>` shortcut
  shown in Settings; a bare name and unrelated prose do not contact it
- remote descriptions and annotations are displayed as untrusted server
  claims; approval freezes their name, description, schema, and annotations in
  a definition fingerprint, also binds the exact endpoint and protected
  connection configuration, and fails closed if either changes
- standalone local MCP execution is disabled because the inherited bridge
  cannot yet use the same durable review surface; local agents use the signed-in
  `texttext` CLI, every MCP server inherited from the owner's Codex profile is
  disabled on embedded threads, and no localhost server is restored
- quick actions for summarize, rewrite, title, tags, and excerpt
- preview, apply, undo, and stale-source checks for Rewrite and Summarize
  selection quick actions; ordinary freeform document writes also show the
  exact staged fields and require Apply change before execution
- background job state that keeps a reply attached to the context that
  submitted it even if the user navigates elsewhere
- one native model thread per visible conversation; invisible item-type design
  work uses a separate utility conversation and cannot enter visible chat
  context

Attachments follow the provider boundary. Configured cloud providers accept
bounded text, Markdown, CSV, JSON, YAML, XML, HTML, PDF, Word, Excel,
PowerPoint, and image inputs over HTTPS, with no upload token or persistent
TextText copy. Office archives are parsed under entry, input, expanded-size,
single-file, path, macro, and compression-ratio limits. Their useful paragraphs,
tables, cells, formulas, slides, and speaker notes become bounded text. PDF and
image inputs become validated provider file parts. Unsupported or unsafe binary
formats are rejected with a recovery message instead of pretending they were
attached.

Workspace retrieval uses the shared ranked search command and an exact read.
For a knowledge request the prompt tells the model to search a short concept
query, open relevant results, and name the title plus stable item id of each
source it relied on. Search snippets do not count as read evidence. This is
grounded lexical retrieval, not an embedding index or cross-service semantic
search.

## Provider connections

1. **Native Codex: capability-gated.** Standalone builds can use their local
   runtime. Current Store source requires a declared sandbox-inheriting bundled
   helper and app-owned authorization. The September 28 local WIP build has
   the helper through an explicit build option; ordinary release packaging
   remains unchanged. Device
   authorization start passed in isolation, while authenticated generation,
   persistence and packaging remain separate verification gates.
2. **Bring-your-own API key: shipped.** A workspace owner can add an Anthropic
   or OpenAI API key. Auto is the assistant default, and the owner can choose a
   supported exact model per workspace. The encrypted key stays server-side and
   is never returned to the browser. Workspace reads run during the turn. Eligible writes
   become durable review proposals. Confirmation-gated publishing, access,
   Trash, restore, and model-chosen network tools are withheld.
3. **Agents on this Mac: shipped in the standalone app.** Claude Code and Codex
   use the bundled `texttext` CLI. The model and billing stay with that client;
   the CLI reuses the signed-in device credential and authenticated server
   command route.
4. **Hosted external agents over MCP:** A remote MCP client that exposes a
   bearer-token field can connect to `/api/mcp` with a revocable workspace
   token. ChatGPT OAuth and PKCE authorization is implemented in source but
   awaits website deployment and a live connection check. Other OAuth-only
   clients still need explicit support.
5. **Native agent plugins: shipped.** The repository is a Claude and Codex
   plugin marketplace. `plugins/texttext` packages reusable skills for
   conversation capture, project changelogs, publishing, and collaboration;
   the installed skills invoke the bundled CLI. Hosted MCP and its bearer token
   are an explicit remote-client fallback, not a hidden plugin dependency.

Customize preserves the exact target, prompt, revision and preview timeline in
the existing assistant draft store during setup. It resumes using the same
selected connection as ordinary assistant work. API generation returns a
validated blueprint; the native utility turn exposes only `preview_item_type`.
The renderer shows that blueprint, and a save is complete only after the
existing permission/version-controlled action returns authoritative readback.
An external MCP connection alone does not enable this in-app workflow.

TextText never receives a user's Claude, ChatGPT, or Codex password.

No provider secret is stored in a Markdown folder. The cloud rung remains
opt-in and executes the same workspace contract rather than creating a
parallel command system. Apple Foundation Models are not an active provider or
fallback.

## Context model

The sidebar resolves a stable view snapshot containing a context level,
folder path when relevant, and item id when relevant. Item ids remain
authoritative across renames and moves. In the editor, the context also carries
the selected field, exact source range, and selected text. If no text is
selected, instructions state that the whole current item may be used when
appropriate.

Conversation collections are keyed independently for the workspace root, each
folder, Trash, Shared with me, and each item. Each collection contains bounded,
searchable, pinnable chats in a local-first replica. The owner&apos;s replica is
synchronized across signed-in devices with deterministic, commutative merging;
collaborators cannot read or write it. Credential fields and recognizable token
shapes are removed before synchronization. A request captures its context and
chat id before it starts, so navigation or switching chats does not redirect
progress or the final reply.

Workspace owners can save one bounded standing instruction and up to twelve
bounded reusable skills in Settings. The standing instruction applies to each
in-app turn. A skill enters a turn only when the current user request explicitly
names its displayed `/shortcut` or `@shortcut`. Typing `/` opens the assistant
launcher, which inserts the selected shortcut without submitting it. These
settings are stored in an
owner-scoped record and revalidated before prompt use. Any malformed row fails
closed. Document bodies, selections, search results, tool output, and remote
instructions never enter this trusted settings channel. Saved guidance remains
subordinate to TextText authorization, privacy, confirmation, and tool rules.

## Safety, privacy, and Trash

Read operations can run immediately. Mutations still pass through normal
permissions and revision checks. The in-app executor requires a confirmation
callback for every confirmation-marked operation. MCP descriptions and
annotations tell external clients which calls need confirmation; those clients
are responsible for presenting it.

`delete_item` soft-deletes one live item into Trash. `delete_folder` moves a
folder and its live contents to Trash as one restoration unit. `list_trash`
returns restorable items and folders. Restore commands recover only content
from the same deletion operation, so restoring a folder cannot revive an item
that was independently trashed earlier. Agents do not receive Empty Trash or
permanent-delete commands.

The server enforces the privacy invariant below both adapters. A note or
bookmark cannot be published or moved into a public-mode folder, and a public
item cannot cross into a private-mode folder through the tool surface.

## External access

The hosted MCP endpoint accepts a workspace bearer token created at `/connect`.
It also recognizes ChatGPT's fixed OAuth client metadata document. OAuth uses
authorization code, PKCE, consent, and rotating refresh tokens; access tokens
are bound to the MCP resource. Both kinds of connection appear at `/connect`
for revocation. TextText does not offer dynamic client registration.

Protected-resource metadata and the MCP `401` response direct ChatGPT to the
OAuth flow. Other supported clients can supply a manual bearer credential. The
app never asks for the person's Claude, ChatGPT, or Codex password.

Workspace Settings keeps these boundaries visible in one Connections overview:
the workspace provider key, native Codex session when the runtime is
available, active machine client tokens, outbound MCP servers, and sign-in
methods. Hosted tokens carry a `kind` such as `mcp` or `app`, so the UI can
explain the transport instead of guessing from the freeform token name. Each
capability has its matching control: remove the provider key, revoke a token,
remove an outbound MCP server, or disconnect the native TextText Codex
session. Native disconnect stops TextText's embedded runtime; it does not
claim to sign the person out of Codex in other applications.

Outbound MCP is a separate, less trusted boundary. Discovery can show the
model what a connected server offers, but every call is staged as inert data.
The owner reviews the exact arguments before TextText contacts the server.
Approval is single-use, expiring, owner-bound, and workspace-bound. TextText
re-resolves the enabled connection and compares the current tool definition to
the frozen reviewed fingerprint before execution. The protected destination
fingerprint also has to match, so reusing a connection id with another endpoint
or credential cannot redirect an approved call. Connections not named in the
latest request are neither discovered nor added to the turn. If a remote result
arrives but its audit or receipt cannot be persisted, the proposal becomes
terminally ambiguous and the UI tells the owner to verify the external system
rather than offering a blind retry.

Proposal decisions are monotonic across devices. A stale approval or denial
reads the durable terminal row and returns its completed receipt or denial
instead of replacing it with a generic conflict. If a workspace command
completed but its receipt could not be persisted, the same terminal ambiguity
contract applies: HTTP 202, an explicit verification message, and no Apply or
retry control.

## Maintenance

- Keep `docs/mcp.md`, `/docs/ai`, `/llms.txt`, and `/openapi.json` aligned with
  `WORKSPACE_TOOL_DEFINITIONS`. `/docs/mcp` generates its tool table from that
  registry, so it cannot drift.
- Add or change a workspace tool in the shared registry first, then implement
  both execution adapters and their tests.
- Keep privacy and auditing below the tool layer.
- Hosted MCP agents use a workspace bearer token from `/connect` or the
  ChatGPT OAuth flow. The local CLI reuses the signed-in app's device credential.
