# Connection and filing exceptions

## Connection unavailable, offline, or missing modern commands

Standalone Codex with no native helper can use the
authorized hosted MCP connection named `texttext` at
`https://texttext.app/api/mcp` through Codex OAuth. Keep memory consent and
notebook pause settings in TextText.

If `recall` is unavailable but the hosted connection supports project lookup,
verify the folder with `get_workspace({project_id})`, then search inside it
and read matching items by exact ID. Verify the project, current state and any
supersession links.

For offline or older connections, use an explicitly designated private folder
for a user-directed save. Match an existing topic, preserve unrelated text,
and guard edits with the current hash. Automatic hosted writes on an older
connection require `project_memory: true` to enforce privacy and consent.
Without that guard, use only user-directed saves.

## Explicit binding of an existing private notebook

When the user designates the folder, use its stable folder ID with
`bind_project`. Supply the verified project locator when known. The user
can put the returned UUID in a committable `.texttext.json` as `project_id`.
For GitHub checkouts also include the verified numeric `github_repository_id`
so a copied marker cannot redirect another repository's recall. Keep
credentials out of the marker.

## Unresolved project or inbox correction

For a settled change with an ambiguous project, an enabled account can use its
verified private inbox. Look it up with `get_workspace({project_inbox:true})`.
Provision a missing inbox on the first agreed save with
`create_folder({project_inbox:true})`. Use the exact path when ready and leave
a conflicting inbox alone. Save with the safe source, a stable idempotency key,
`project_memory: true`, and `Project: unresolved`. Report the location and
ask which project owns the note.

After the owner identifies the project, verify its private folder and check
for a matching topic. Resolve duplicates with the owner. Read the inbox
record by ID, then move that same item with its current path and hash, the
verified private destination, `project_memory: true`, and a stable correction
key. Verify the original ID at the new path before changing its project
designation with a guarded edit.
