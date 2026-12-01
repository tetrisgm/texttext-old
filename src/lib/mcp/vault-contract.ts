import { sharedProjectMemoryAvailable } from "@/lib/vault/shared-memory-feature";
import { WORKSPACE_TOOL_DEFINITIONS, type WorkspaceToolName } from "@/lib/ai/tools";
export const VAULT_TOOL_NAMES = ["add_feed", "get_workspace", "recall", "remember", "list_folders", "create_folder", "bind_project", "list_items", "read_item", "supersede_decision", "search", "create_item", "update_item", "write_passage", "append_to_item", "add_item_asset", "remove_item_asset", "list_comments", "add_comment", "set_comment_resolved", "move_item", "delete_item", "list_trash", "restore_item", "list_document_templates", "set_item_template", "create_item_type", "save_item_as_look", "update_item_type", "remix_item_type", "retire_document_template", "set_folder_template", "make_view", "move_folder_tree", "trash_folder_tree", "restore_folder_tree", "promote_page"] as const;
const fields: Partial<Record<WorkspaceToolName, readonly string[]>> = {
  add_feed: ["url", "parent_path", "name", "idempotency_key"],
  remove_item_asset: ["id", "asset_id", "if_match_hash", "idempotency_key"],
  set_folder_template: ["folder_path", "template_id", "template_version", "source_item_id", "source_hash", "if_match_hash", "idempotency_key", "target"],
  update_item_type: ["template_id", "base_version", "source_item_id", "source_hash", "blueprint", "definition", "idempotency_key"],
  create_item_type: ["blueprint", "idempotency_key"],
  add_comment: ["id", "body", "parent_comment_id", "idempotency_key"],
  create_item: ["capture", "markdown", "title", "body", "excerpt", "kind", "fields", "folder_path", "idempotency_key", "template_id", "template_version", "project_memory"],
  write_passage: ["id", "workspace_id", "subagent", "start", "end", "expected_text", "expected_path", "replacement_text", "if_match_hash", "idempotency_key"],
  update_item: ["id", "workspace_id", "subagent", "markdown", "title", "body", "excerpt", "tags", "fields", "asset_metadata", "section", "expected_section_body", "text_edit", "if_match_hash", "expected_path", "idempotency_key", "project_memory"],
};
const descriptions: Partial<Record<WorkspaceToolName, string>> = {
  add_feed: "Follow one public feed as a private subscription TextPack in parent_path. Pass an empty path for the workspace root. TextText checks the source in the background and saves new articles as ordinary private TextPacks beside the subscription. Keep marks those same files and Dismiss moves them to Trash. Requires a stable idempotency_key. The exact URL and destination are reviewed before fetching. The name defaults to the URL hostname.",
  remove_item_asset: "Detach one asset by its ID from document references and gallery. Requires current hash and stable idempotency key. Original archive bytes are retained for recovery; this is not permanent media deletion.",
  set_folder_template: "Activate a live folder layout with target: collection, or omit target to set the pinned template for future generic items. Read list_items with include_folder_view first for the current folder view hash, or pass null if there is no definition. Supply an exact template version, stable idempotency_key, and source_item_id/source_hash for a custom template. The collection contains the original records and preserves their IDs and ordering.",
  retire_document_template: "Retire a custom template identity from future creation and pickers using a file-backed library record. Requires source_item_id, source_hash and stable idempotency_key. Existing embedded documents stay unchanged. Explicitly deleting the retirement record restores availability; retrying this operation never recreates a deleted marker.",
  remix_item_type: "Copy an exact built-in or accessible workspace template into a new Templates TextPack with its own identity and version 1. Requires a new name, stable idempotency_key and library editing access. Custom templates require source_item_id/source_hash from list_document_templates. Preserves validated presentation and authoring source; does not copy private document writing/assets or change existing items.",
  update_item_type: "Create the next immutable workspace template version in a new Templates TextPack. Requires source_item_id/source_hash and base_version from list_document_templates, current source/library editing authority and a stable idempotency_key. Send the full edited blueprint for authored templates, or a full compatible definition for source-less looks. Existing files and pinned items remain unchanged; apply the new version separately with set_item_template.",
  create_item_type: "Create a new reusable look from a validated blueprint as a Templates TextPack. Requires a stable idempotency_key and template library editing permission. Does not modify folders or existing items.",
  save_item_as_look: "Save the current validated presentation and theme of an accessible item as a new Templates TextPack. Requires if_match_hash from read_item and a stable idempotency_key. Source writing and assets are not copied or changed; only declared template example content is retained.",
  get_workspace: "Return workspace capabilities. Pass a verified project_id or project_inbox: true to look up the corresponding folder without creating it.",
  list_folders: "List accessible folders throughout the workspace with stable IDs, links, current paths and accessible parent paths. Folder IDs survive moves and Trash restore. Copies receive their own IDs. Use the folder ID as folder_id in list_items to browse its children, and use a promoted folder's page_id with read_item to read its page. Owners receive the base_manifest_revision used to stage folder Trash.",
  create_folder: "Provision a private project memory folder with project_id and optional project_name, or pass project_inbox: true alone. Ordinary folder creation requires parent_path (empty for workspace root), name, and a stable idempotency_key.",
  list_document_templates: "List validated built-in presentation templates and accessible Templates/*.textpack look definitions. Custom looks include source_item_id and source_hash; pin those when applying. This command does not edit or create templates.",
  set_item_template: "Apply a validated presentation while preserving document content, assets and audience. Requires current if_match_hash and a stable idempotency_key. Custom looks require source_item_id and source_hash from list_document_templates. Live editors receive the new presentation in their existing session.",
  list_trash: "List currently deleted files you can access, with original paths and hashes. Workspace owners also receive deleted folder trees with their original paths and Trash IDs.",
  restore_item: "Restore a deleted file privately with its same identity and a new editing session. Requires original path/hash from list_trash and a stable idempotency_key. Optionally choose folder_path if the original location is occupied. Requires destination folder editing permission.",
  move_item: "Move a file to a destination folder, preserving its filename and contents. Requires source path and if_match_hash from read_item, plus a stable idempotency_key. Destination folder editing permission is required.",
  delete_item: "Remove a file from the workspace while retaining its recovery copy. Requires path and if_match_hash from read_item and a stable idempotency_key. Permanent deletion is not supported. Use list_trash and restore_item to restore.",
  add_comment: "Add a file comment or reply, up to 4000 characters. Pass idempotency_key for retry safety. Quote anchors are not supported yet.",
  list_comments: "Read accessible file comment threads filtered by open, resolved or all state.",
  create_item: "Create a private file using title, body, excerpt, kind and optional fields. Uses the workspace root unless folder_path is supplied. The filing location is independent of the selected look. Pass idempotency_key for retry safety. Pass capture for text or a standalone URL, or markdown for a complete Markdown file with frontmatter. These are alternatives to structured fields. Pass template_id to create from the latest accessible template artifact, or template_version to pin a version. Explicit fields override starter defaults.",
  update_item: "Pass markdown to replace the whole Markdown file, preserving its identity and protected metadata. Supplied title, excerpt and tags can change. Or edit title, body, excerpt, tags, declared template fields (null clears one), one exact text_edit range, one guarded Markdown section, or one image's summary and tags via asset_metadata with its stable asset id. A text_edit uses UTF-16 offsets and the exact expected and replacement text. Null image summary clears it; original bytes and neighboring photos remain unchanged. Requires the current if_match_hash from read_item. An actual subagent can use its same subagent name to carry editor attribution from its read or selection into the edit.",
  append_to_item: "Append markdown or markdown_fragment to a file using the current if_match_hash from read_item. Pass a stable idempotency_key so a lost response can be retried exactly once.",
  list_items: "List accessible files, optionally restricted to the immediate children of folder_id or folder_path. Set recursive to include descendants or omit both selectors to list the workspace. Set sort to modified to list the most recently modified files first. Set include_folders to include folder items alongside files. Use read_item to open a directory ID or read a page_id. A promoted page retains its document read contract. Pass its folder ID to list_items for its children. For one exact folder, include_folder_view returns its view hash, stable link, typed workflow_status, workflow_stage when the board defines a status workflow, and last_human_board_move_at when the latest recorded human move matches the current column. Publication status is separate.",
  read_item: "Open a folder by ID for its immediate children and optional page_id, or read an accessible file’s complete DocumentSnapshot, editable body, Markdown projection, path, link and current content hash. Typed task status appears as workflow_status, separately from publication status. After reading, pass agent_target with the current hash, exact text and UTF-16 range to point to that passage without changing the note. Supply subagent only for an actual delegated agent.",
};
export function vaultToolDefinitions() {
  return VAULT_TOOL_NAMES.map((name) => {
    const definition = WORKSPACE_TOOL_DEFINITIONS[name];
    const inputSchema = structuredClone(definition.jsonSchema) as { properties?: Record<string, unknown>; required?: string[]; [key: string]: unknown };
    const allowed = fields[name];
    if (allowed && inputSchema.properties) inputSchema.properties = Object.fromEntries(Object.entries(inputSchema.properties).filter(([key]) => allowed.includes(key)));
    if (allowed && inputSchema.required) inputSchema.required = inputSchema.required.filter(key => allowed.includes(key));
    if ((name === "recall" || name === "remember") && inputSchema.properties && !sharedProjectMemoryAvailable()) {
      delete inputSchema.properties.workspace_id;
      delete inputSchema.properties.subagent;
    }
    if (name === "add_feed" && inputSchema.properties) {
      inputSchema.properties.parent_path = { ...(inputSchema.properties.parent_path as object), description: "Workspace-relative destination folder for the private subscription TextPack and its incoming articles. Use an empty string for the workspace root." };
      inputSchema.properties.name = { ...(inputSchema.properties.name as object), description: "Subscription title; defaults to the URL hostname." };
    }
    if (name === "make_view") inputSchema.oneOf = [
      { required: ["layout"], not: { required: ["blueprint"] } },
      { required: ["blueprint"], not: { anyOf: [{ required: ["layout"] }, { required: ["source_record_id"] }] } },
    ];
    if (name === "add_feed") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "idempotency_key"])];
    if (name === "set_folder_template") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "template_version", "if_match_hash", "idempotency_key"])];
    if (name === "remove_item_asset") inputSchema.required = ["id", "asset_id", "if_match_hash", "idempotency_key"];
    if (name === "add_item_asset") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "if_match_hash", "idempotency_key"])];
    if (name === "add_comment" && inputSchema.properties?.body) inputSchema.properties.body = { type: "string", minLength: 1, maxLength: 4000 };
    if (name === "move_item" || name === "delete_item" || name === "restore_item") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "path", "if_match_hash", "idempotency_key"])];
    if (name === "create_folder") inputSchema.anyOf = [
      { required: ["parent_path", "name", "idempotency_key"], maxProperties: 3 },
      { required: ["project_id"], maxProperties: 2 },
      { required: ["project_inbox"], maxProperties: 1 },
    ];
    if (name === "create_item_type" || name === "save_item_as_look") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "idempotency_key"])];
    if (name === "update_item_type" || name === "retire_document_template") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "source_item_id", "source_hash", "idempotency_key"])];
    if (name === "save_item_as_look") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "if_match_hash"])];
    if (name === "set_item_template") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "if_match_hash", "idempotency_key"])];
    if (name === "update_item") {
      inputSchema.required = [...new Set([...(inputSchema.required ?? []), "if_match_hash"])];
      const range = inputSchema.properties?.text_edit as { properties?: Record<string, unknown> } | undefined;
      if (range?.properties) {
        delete range.properties.selection_envelope;
        delete range.properties.source_precondition;
      }
    }
    if (name === "append_to_item") inputSchema.required = [...new Set([...(inputSchema.required ?? []), "if_match_hash"])];
    return { name, ...(name === "read_item" && { _meta: { ui: { resourceUri: "ui://texttext/document-v1" } } }), title: name === "delete_item" ? "Delete file" : definition.title, description: descriptions[name] ?? definition.description, inputSchema, annotations: definition.annotations };
  });
}
