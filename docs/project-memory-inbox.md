# Project memory inbox

When an authorized agent saves an agreed decision and cannot verify its project, it can file the note in **Project Memory Inbox**. The note records that its project is unresolved. TextText creates the inbox on the first save using the same private folder provisioning as project notebooks.

To file an inbox note, tell the agent which project the note belongs to. The agent can verify the destination, check it for an existing note on the same topic, and move the original note. A successful move keeps the note's ID, contents and history. If the destination already contains a conflicting note or filename, the agent asks you which record to keep and leaves both in place.

The hosted connection supports this workflow when account-wide memory is enabled. Inbox lookup and provisioning require a workspace-owner connection. The agent checks for active folder sharing grants before using the inbox or a project destination.
Automatic writes recheck the account setting and sharing when they save. If the workspace, destination, or note has been shared since lookup, the automatic write stops.

## Connector workflow

1. Resolve the inbox with `get_workspace({ "project_inbox": true })`. Proceed if `project_inbox.memory_enabled` and `project_inbox.private` are true. Use the returned `folder_path` when its status is `ready`. When a first save is authorized and status is `missing`, call `create_folder({ "project_inbox": true })` and use the returned `relativePath`.
2. Create a private note with the unresolved project status, explicit `folder_path`, `project_memory: true`, and a stable idempotency key for the source event. Keep its returned item ID.
3. Once the owner confirms the project, resolve its private destination through `get_workspace` with the verified `project_id`, or use their confirmed private mapping. Check for an existing record on the same topic and resolve any ambiguity with the owner.
4. Call `read_item` for the inbox note's current path and hash. Call `move_item` with the same ID, source path, current hash, verified destination folder, `project_memory: true`, and a stable correction key. If the response is lost, retry the same request.
5. Read the note by its original ID and verify its new path. Update the filing metadata with the returned hash and `project_memory: true`, then confirm the final note.
