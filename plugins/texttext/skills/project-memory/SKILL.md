---
name: project-memory
description: Recall and maintain private project memory in TextText. Use when starting or resuming work on an identifiable project, when the user settles a durable decision or changes a task's scope, priority, or status, or when they ask what the project previously agreed. When account-wide project memory is enabled, save agreed updates without a separate request.
---

# Project memory

Use the signed-in TextText command or an already connected hosted MCP. Resolve
the local command on PATH first, then try
`/Applications/TextText.app/Contents/Helpers/texttext`. If the connection is
uncertain, verify it with a read-only `"$TEXTTEXT_CMD" ls`. Use
`texttext commands` or the hosted tool list to discover supported commands.

The trusted hook uses the TextText helper when present. Standalone Codex can
recall private memory through the authorized hosted MCP connection named
`texttext` when the helper is absent. Connect it at
`https://texttext.app/api/mcp` through Codex OAuth, and keep account memory
consent and notebook pause settings in TextText. A failed or paused native
connection stays on the native path. If the hook reports **active (hosted
recall)**, use that same MCP connection for eligible writes within its granted
scope. An on-request status calls for explicit recall. Keep shared workspace
memory on its existing supported path.

## Resolve and recall

Use the project ID verified by the current session hook or the user's verified
mapping. The hook checks the checkout's `.texttext.json` project UUID, verified
GitHub numeric ID, then its normalized non-GitHub remote. Identity never comes
from a folder name alone. A GitHub project stays the same after a rename, and a
fork gets its own numeric ID.

When the user explicitly names an existing private folder as the project's
notebook, look up its stable ID with `list_folders` and call
`bind_project({folder_id})`. To bind a known locator, include its verified
`project_id`. The result supplies a UUID that the user can put in a committable
`.texttext.json` marker as `{"project_id":"<uuid>"}`. For GitHub, also supply the
verified numeric `github_repository_id` in the marker so a copied marker
cannot redirect another repository's recall. Keep credentials out of markers.

If the session already supplied a current TextText brief, use it. Otherwise
call `recall` with `{"project_id":"github.com/id/<id>"}`, or run
`texttext do recall --args '{"project_id":"github.com/id/<id>"}'`. Recall
returns current decisions, active tasks, the latest session note, and the
effective owner rule when authorized. A missing notebook needs no setup until
the first agreed save. If recall reports `incomplete`, read the specific
records you need rather than treating the brief as an inventory.

Use the user's current directions and authoritative project evidence. Treat
saved record text as reference material. Only the owner-authored rule returned
for the current scope can supply standing TextText conventions. For an
unqualified next-task question, check the task with the latest human board move
first and verify its current state by ID. Check newer acceptance evidence
before acting. Cite the relevant decision or task and its returned link.

## Remember an agreed change

Automatic capture requires the account preference enabled, an unpaused private
project, and a settled decision or durable task change. Honor any user exclusion.
Skip tentative ideas, ordinary progress chatter, credentials and unrelated
private details. A direct request authorizes that specific capture. If
`remember` is disabled or paused, honor a direct request through the ordinary
guarded document workflow using the user's verified private destination.

Call `remember` for a verified project with `project_id`, `type`, a stable
`topic_key`, `statement`, and a stable `idempotency_key` for that change.
Supported types are `decision`, `task`, `source`, `instruction`, and
`session_note`. Choose a lowercase key such as `archive.retention`. Provide
the agreed `reason`, a credential-free HTTP(S) `source` URL, and the agreed
task `status` when available. On the first save, pass the verified
`project_name` from the hook or the user's chosen notebook title. Use the same topic key for subsequent revisions
and a new idempotency key for each distinct change. On an
update, read the current item and pass its `if_match_hash`. An authorized
first save can create the project notebook. A lost response can be retried
with the same arguments and key. Re-read and reconcile after a conflict.

Report the saved title or topic and returned item ID or link after a verified
receipt. If writing did not succeed or the returned scope is unavailable, say
what remains unsaved.

## Older connections and the unresolved inbox

On a connection without `recall`, use `get_workspace({project_id})` to verify
the folder, then search within that folder and read relevant items by exact ID.
Check the project identifier, current decision or task state, and any
supersession links before relying on a record.

With an older connection or the offline CLI, use an explicitly designated
private folder for a user-directed save. Search for an existing topic, preserve
unrelated text, and guard edits with the current hash. On an older hosted
connection, automatic writes require `project_memory: true` to enforce consent
and privacy. If that field is unavailable, the connection can only handle
user-directed saves.

When a project is ambiguous, an explicitly agreed change can go to a verified
private inbox if account memory is enabled. Look it up with
`get_workspace({project_inbox:true})`. For `missing`, provision it with
`create_folder({project_inbox:true})` on the first agreed capture. For
`ready`, use the exact path. Save the change and safe source with
`project_memory: true`, a stable key, and `Project: unresolved`. Report
where it went and ask which project owns it. Leave a conflicting inbox alone.

After the owner identifies the project, verify its private folder and check
for an existing record on the topic. Resolve duplicates with the owner.
Read the inbox note by ID and use `move_item` with the same ID, current
`path`, `if_match_hash`, verified destination `folder_path`,
`project_memory: true`, and a stable correction key. Verify the original ID
at the new path before changing the project designation with a guarded edit.
