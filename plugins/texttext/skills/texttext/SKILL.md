---
name: texttext
description: Use TextText as the durable document home for notes, articles, bookmarks, and project records. The signed-in local command and hosted MCP capture, find, read, create, and edit documents. Use the TextText app or web workspace for publication and sharing. Use for TextText content, when given a TextText workspace or saved-view link, and when turning project records into a draft, brief, or editable view.
---

# TextText

TextText is the source of truth for the documents it manages.

## Use the local command first

Resolve the command before doing anything else:

```sh
if command -v texttext >/dev/null 2>&1; then
  TEXTTEXT_CMD="$(command -v texttext)"
elif test -x /Applications/TextText.app/Contents/Helpers/texttext; then
  TEXTTEXT_CMD=/Applications/TextText.app/Contents/Helpers/texttext
else
  echo "TextText command not found"
fi
```

When `TEXTTEXT_CMD` is set, verify the connection with the harmless read
`"$TEXTTEXT_CMD" ls`. Use that same resolved command for the rest of the task.
Do not start MCP, request a workspace token, or ask the user to relaunch the
agent from a special Terminal session.

The command owns the document format so an edit cannot corrupt a package.
During a connected edit, TextText may show short-lived collaborator presence.
The durable action audit records the supplied agent name and intent.

```sh
"$TEXTTEXT_CMD" ls                                    # what is here
"$TEXTTEXT_CMD" search "exact phrase" --json          # find matching content
"$TEXTTEXT_CMD" sections <doc>                        # the headings
"$TEXTTEXT_CMD" read <doc> --json                    # content and current hash
"$TEXTTEXT_CMD" edit <doc> --section "## Heading" --if-match-hash <hash> --as codex --message "why"
"$TEXTTEXT_CMD" write <doc> --if-match-hash <hash> --as codex --message "why"
"$TEXTTEXT_CMD" append <doc> --as codex --message "why"
"$TEXTTEXT_CMD" open <doc>                            # open it in the app
"$TEXTTEXT_CMD" new <title> --folder <folder>         # create a document
printf '%s' "one thing to keep" \
  | "$TEXTTEXT_CMD" capture --json --as codex \
      --message "Save this note" --idempotency-key <stable-key>
```

Always pass `--as <your name>` and `--message "<what this change is for>"`.
They label the durable action audit, and may also label best-effort presence
while the edit is connected. Input comes from stdin, so pipe it or use
`--from FILE`.

Prefer `--section` over rewriting a whole document because it narrows the
intended change. If TextText reports a conflict, read the latest document,
merge only that section, and retry.

For operations beyond the common local verbs, run `texttext commands` to see
which commands are available through `texttext do` and which actions can be
staged for owner approval through `texttext propose`. This includes comment
and template commands on supported connections.

An already-connected hosted MCP can serve requests from another machine or
provide an action the local command cannot run. Discover the connected tools
before relying on them. Hosted tools can cover comments, templates, live folder
designs, feed subscriptions, and recoverable Trash actions. Use the app or web
workspace for publication and sharing.

To follow a public feed from hosted MCP, use `add_feed` with the chosen
`parent_path` and a stable `idempotency_key`. An empty path means the workspace
root. The subscription and incoming articles are private TextPacks in that
folder. List or open them through the usual file tools.

## Read a linked workspace view

For a private TextText link such as `/vault/<workspace-id>?folder=<folder-id>`,
use the signed-in TextText command or connected hosted MCP. Read the exact
folder by its link ID:

```sh
"$TEXTTEXT_CMD" do list_items --args '{"folder_id":"<folder-id>","include_folder_view":true}'
```

On a board, use each card's current `workflow_status` for its column. The
separate `status` field describes publication. If the connection cannot
read the linked folder, report that access limit.

## Find before inventory

For a simple find, retrieval, or "what did I write about" request, call
`texttext search "<query>" --json` directly. Do not list the workspace or poll
folders first. Search returns the same title, body, and excerpt matches as the
in-app assistant and hosted MCP, with an item id and snippet. Read the exact
result with `texttext read <id> --json`.

Use `texttext ls` only when the user actually asked for an inventory, when no
search term can be inferred, or when choosing among folders for a precise
creation request.

## Start with context

With the CLI: search for the relevant item, then use `texttext sections <id>`
and `texttext read <id> --json` before changing anything. Retain the returned
`hash` and pass it as `--if-match-hash` on the prepared write or section edit.

With MCP:

1. Call `get_workspace`.
2. Call `search` directly for a simple retrieval. Do not list folders first.
3. Call `list_folders` only before a precise create or when the user asked for
   workspace organization.
4. Read an item before changing it, and retain its content hash for guarded
   updates.

For a direct request such as "save this," do not make the user choose a folder
or document shape. With the CLI, pipe the exact content to `texttext capture`.
With hosted MCP, call `create_item` with `capture` and a stable
`idempotency_key`. Both surfaces save at the workspace root by default. Text
becomes a private note and a standalone URL becomes a private bookmark. An
empty `saved_to` in the receipt means the root. Report the returned receipt,
then read the item back when the user requested verification or the next step
needs its content.

## Make an output from project records

Resolve the active notebook from the current verified project or the user's
chosen destination. Read the exact evidence and keep its returned links.
An explicit request for a saved draft or page works with automatic capture off.
If the user wants an answer only in chat, keep it in chat.

- **Private draft or release brief.** Search the destination for the same
  purpose and edition. If you find the requested edition, open it, verify its private draft status and return the link. A repeat request ends there. Revising an existing edition requires a requested change. For a new edition, call `create_item` through MCP or `texttext do create_item` with exactly the structured article fields: `{"kind":"article","title":"…","body":"…","folder_path":"<verified notebook>","idempotency_key":"<edition key>"}`. Put Markdown prose and links in `body`. Omit `markdown` and `capture` for this operation. Read the returned ID and confirm `kind: article`, private draft status and exact folder before reporting success. Give a new draft a stable creation key
  based on notebook, purpose and edition. Link evidence from the passage it
  supports, and label open questions in the draft. If the document already
  exists, keep its ID and revise only what the current request changes.
  Use guarded edits and preserve human wording. Return the saved document link
  when provided, or open the saved item with the CLI.
- **Live project view.** Use the verified notebook's folder path and call
  `make_view` through MCP or `texttext do make_view`. For a task board, pass
  `{"folder_path":"<verified notebook>","layout":"board","idempotency_key":"<stable view key>"}`.
  List, gallery and reader are also available. If the schema advertises
  `blueprint`, use it instead of `layout` for an authored collection with
  declared fields. Existing records keep their own schema. An empty standard
  board uses the project workflow for new cards. When the folder has multiple workflows, pass a known
  `source_record_id` from that folder. Return the stable URL from the receipt.
  To replace a different saved design at the user's request, first read
  `list_items` with `include_folder_view: true` and pass its current hash as
  `if_match_hash`. Keep the key and arguments identical when retrying.
  The standard board can assign a status when an editor explicitly moves an
  ordinary note for the first time. Its existing writing stays intact. Report
  `workflow_status.value` and its label for a typed card. Item `status` is its
  publication state. If the server's command schema includes `query`, add
  filters such as `{"record_type":"task","workflow_status":"in-progress"}` to
  use matching records from the viewer's accessible folders.
- **Older connectors.** If the server does not advertise `make_view`, a board
  over an existing typed task can use
  `python3 scripts/attach_board.py <verified project id> <existing task id>`
  relative to this skill directory. Return the confirmed page URL.

## Mutation rules

- Read an existing item before changing it. A new quick capture does not need a
  workspace inventory or an unrelated read first.
- For a CLI write or section edit, retain the `hash` from `read --json` and pass
  it as `--if-match-hash`. For MCP, use the corresponding `if_match_hash`.
- Pass a stable `--idempotency-key` to CLI capture, new, and append commands
  when an automation may retry. Use `idempotency_key` with MCP `create_item`
  and `append_to_item`.
- Use `if_match_hash` for guarded item mutations.
- Report the durable receipt after capture. Read the item back when the user
  asks for verification or the next step needs its content.
- Keep captures private. Publication is a separate action in the app or web workspace.
- Ask before publishing, changing audience, deleting, or revoking access unless
  the user already gave explicit permission for that exact action.
- Use recoverable Trash for deletion. Hosted `delete_item` and
  `trash_folder_tree` retain recovery copies.

## Common work

- Work in one open item with the `live-document` skill.
- Capture a useful answer with the `capture-conversation` skill.
- Recall decisions and maintain agreed task changes with the `project-memory` skill.
- Maintain project records with the `project-changelog` skill.
- Shape and publish a finished document with the `publish-collaborate` skill.
- For document appearance, inspect available templates, apply a known template,
  or use constrained template operations. Do not invent HTML, CSS, or JavaScript.

## Failure handling

If a guarded mutation conflicts, read the item again and reconcile the user's
change with the current content. Do not blindly replay stale content. If a retry
follows a transport failure, reuse the same idempotency key.
