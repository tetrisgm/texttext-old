import { describe, expect, it } from "vitest";
import {
  WORKSPACE_FOLDER_MODES,
  WORKSPACE_SCOPE_CAPABILITIES,
  WORKSPACE_TOOL_DEFINITIONS,
  WORKSPACE_TOOL_NAMES,
  parseWorkspaceToolInput,
  workspaceToolModelSchema,
  workspaceToolModelDescription,
} from "@/lib/ai/tools";

const EXPECTED_NAMES = [
  "get_workspace",
  "recall",
  "remember",
  "bind_project",
  "list_folders",
  "list_items",
  "read_item",
  "supersede_decision",
  "review_brief_sources",
  "open_item",
  "search",
  "list_trash",
  "list_comments",
  "list_responses",
  "list_access",
  "list_document_templates",
  "remix_item_type",
  "create_item_type",
  "update_item_type",
  "save_item_as_look",
  "make_view",
  "set_folder_template",
  "retire_document_template",
  "set_item_template",
  "list_agent_changes",
  "revert_agent_change",
  "create_item",
  "update_item",
  "write_passage",
  "append_to_item",
  "set_item_status",
  "move_item",
  "organize_items",
  "delete_item",
  "delete_items",
  "empty_trash",
  "restore_item",
  "add_item_asset",
  "remove_item_asset",
  "recapture_bookmark",
  "add_comment",
  "set_comment_resolved",
  "create_folder",
  "rename_folder",
  "move_folder",
  "move_folder_tree",
  "trash_folder_tree",
  "restore_folder_tree",
  "promote_page",
  "delete_folder",
  "restore_folder",
  "set_access",
  "revoke_access",
  "list_reading_sources",
  "search_reading",
  "keep_item",
  "add_feed",
  "hide_summary",
  "set_reading_preference",
  "clear_reading_preferences",
  "run_command",
] as const;

const DESTRUCTIVE_TOOLS = new Set([
  "trash_folder_tree",
  "rename_folder",
  "move_folder",
  "delete_folder",
  "update_item",
  "move_item",
  "organize_items",
  "delete_item",
  "delete_items",
  "set_item_status",
  "revoke_access",
  "set_comment_resolved",
  "recapture_bookmark",
  "remove_item_asset",
  "retire_document_template",
  "empty_trash",
  "clear_reading_preferences",
]);

const IDEMPOTENT_WRITES = new Set([
  "remember",
  "bind_project",
  "make_view",
  "trash_folder_tree",
  "restore_folder_tree",
  "promote_page",
  "supersede_decision",
  "move_folder_tree",
  "hide_summary",
  "set_reading_preference",
  "revert_agent_change",
  "organize_items",
  "delete_items",
  "delete_folder",
  "restore_folder",
  "move_item",
  "delete_item",
  "restore_item",
  "set_item_status",
  "set_access",
  "revoke_access",
  "set_comment_resolved",
  "remove_item_asset",
  "set_folder_template",
  "retire_document_template",
  "set_item_template",
  "empty_trash",
  "keep_item",
]);

const CONFIRMED_TOOLS = new Set([
  "trash_folder_tree",
  "restore_folder_tree",
  "move_folder_tree",
  "clear_reading_preferences",
  "empty_trash",
  "delete_items",
  "delete_folder",
  "restore_folder",
  "delete_item",
  "restore_item",
  "set_item_status",
  "set_access",
  "revoke_access",
  "remove_item_asset",
  "retire_document_template",
]);

const OPEN_WORLD_TOOLS = new Set(["recapture_bookmark", "add_item_asset", "add_feed"]);

describe("workspace tool contract", () => {
  it("defines the complete safe workspace surface once", () => {
    expect(WORKSPACE_TOOL_NAMES).toEqual(EXPECTED_NAMES);
    expect(new Set(WORKSPACE_TOOL_NAMES).size).toBe(
      WORKSPACE_TOOL_NAMES.length,
    );
    expect(
      WORKSPACE_TOOL_NAMES.some((name) => name.includes("permanent")),
    ).toBe(false);
    expect(WORKSPACE_TOOL_NAMES.some((name) => /^(?:add|list|remove|set)_members?/.test(name))).toBe(
      false,
    );
  });

  it("publishes truthful current MCP annotations and JSON schemas", () => {
    for (const name of WORKSPACE_TOOL_NAMES) {
      const definition = WORKSPACE_TOOL_DEFINITIONS[name];
      expect(definition.annotations).toEqual({
        title: definition.title,
        readOnlyHint: definition.mutability === "read",
        destructiveHint: DESTRUCTIVE_TOOLS.has(name),
        idempotentHint:
          definition.mutability === "read" || IDEMPOTENT_WRITES.has(name),
        openWorldHint: OPEN_WORLD_TOOLS.has(name),
      });
      expect(definition.jsonSchema).toMatchObject({ type: "object" });
      expect(definition.jsonSchema).toHaveProperty("properties");
      expect(definition.confirmation === "none").toBe(
        !CONFIRMED_TOOLS.has(name),
      );
      if (CONFIRMED_TOOLS.has(name)) {
        expect(definition.description).toContain("explicit human confirmation");
      }
    }
  });

  it("makes model-facing content writes structurally safe", () => {
    const update = workspaceToolModelSchema("update_item");
    expect(update.properties).not.toHaveProperty("body");
    expect(update.properties).not.toHaveProperty("markdown");
    expect(
      WORKSPACE_TOOL_DEFINITIONS.update_item.jsonSchema.properties,
    ).toHaveProperty("body");

    const append = workspaceToolModelSchema("append_to_item");
    expect(append.required).toContain("if_match_hash");
    expect(
      WORKSPACE_TOOL_DEFINITIONS.append_to_item.jsonSchema.required,
    ).not.toContain("if_match_hash");
    expect(workspaceToolModelDescription("update_item")).toContain(
      "Full body and markdown replacement are not available to models",
    );
    expect(workspaceToolModelDescription("create_item")).toBe(
      WORKSPACE_TOOL_DEFINITIONS.create_item.description,
    );
  });

  it("exposes workspace identity and scoped access capabilities", () => {
    const workspace = WORKSPACE_TOOL_DEFINITIONS.get_workspace;
    expect(workspace.mutability).toBe("read");
    expect(workspace.annotations.readOnlyHint).toBe(true);
    expect(WORKSPACE_FOLDER_MODES).toEqual(["blog", "notes", "bookmarks"]);
    expect(WORKSPACE_SCOPE_CAPABILITIES).toMatchObject({
      fullAccess: "sync",
      readOnly: expect.arrayContaining(["read"]),
    });
    expect(WORKSPACE_TOOL_DEFINITIONS.list_access.requiredScope).toBe("sync");
  });

  it("strictly validates mutation inputs", () => {
    expect(
      parseWorkspaceToolInput("create_item", {
        body: "# Draft from body\n\nComplete text.",
      }),
    ).toEqual({ body: "# Draft from body\n\nComplete text." });
    expect(
      parseWorkspaceToolInput("create_item", {
        capture: "A thought worth keeping",
        idempotency_key: "capture:message-42",
      }),
    ).toEqual({
      capture: "A thought worth keeping",
      idempotency_key: "capture:message-42",
    });
    expect(() =>
      parseWorkspaceToolInput("create_item", {
        capture: "A thought worth keeping",
        body: "Conflicting structured body",
      }),
    ).toThrow("Pass capture by itself");
    expect(
      parseWorkspaceToolInput("create_item", {
        title: "Grounded launch brief",
        template_id: "texttext.brief",
        fields: {
          sources: [
            {
              sourceId: "research",
              title: "Research notes",
              itemId: "item-research",
              capturedHash: "sha256:research",
              status: "current",
            },
          ],
          claims: [
            {
              claimId: "claim-setup",
              claim: "Setup is the main source of friction.",
              sourceId: "research",
              evidence: "Four sessions stalled before the first edit.",
              status: "supported",
            },
          ],
        },
      }),
    ).toMatchObject({
      template_id: "texttext.brief",
      fields: {
        sources: [{ sourceId: "research" }],
        claims: [{ claimId: "claim-setup" }],
      },
    });
    expect(() =>
      parseWorkspaceToolInput("create_item", {
        markdown: "# Brief",
        template_id: "texttext.brief",
      }),
    ).toThrow();
    expect(() =>
      parseWorkspaceToolInput("create_item", {
        folder_path: "blog",
        title: "Draft",
        unexpected: true,
      }),
    ).toThrow();
    expect(() =>
      parseWorkspaceToolInput("update_item", { id: "post-1" }),
    ).toThrow("Pass content or metadata to update");
    expect(
      parseWorkspaceToolInput("set_item_status", {
        id: "post-1",
        status: "published",
      }),
    ).toEqual({ id: "post-1", status: "published" });
    expect(
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        tags: ["design", "notes"],
      }),
    ).toEqual({ id: "post-1", tags: ["design", "notes"] });
    expect(
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        pinned: true,
      }),
    ).toEqual({ id: "post-1", pinned: true });
    expect(
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        section: "## Pricing",
        expected_section_body: "Ten dollars.",
        body: "Twelve dollars.",
      }),
    ).toMatchObject({
      section: "## Pricing",
      expected_section_body: "Ten dollars.",
      body: "Twelve dollars.",
    });
    expect(() =>
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        section: "## Pricing",
        body: "Twelve dollars.",
      }),
    ).toThrow("requires body and expected_section_body");
    expect(() =>
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        section: "## Pricing",
        expected_section_body: "Ten dollars.",
        body: "Twelve dollars.",
        title: "Also rename it",
      }),
    ).toThrow("cannot change other content or metadata");
    expect(
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        text_edit: {
          field: "body",
          start: 2,
          end: 6,
          expected_text: "body",
          replacement_text: "draft",
        },
      }),
    ).toMatchObject({
      text_edit: {
        field: "body",
        start: 2,
        end: 6,
        expected_text: "body",
        replacement_text: "draft",
      },
    });
    expect(() =>
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        body: "A complete replacement",
      }),
    ).toThrow("Whole-item replacement requires if_match_hash");
    expect(
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        body: "A complete replacement",
        if_match_hash: "sha256:persisted",
      }),
    ).toMatchObject({
      body: "A complete replacement",
      if_match_hash: "sha256:persisted",
    });
    expect(() =>
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        markdown: "---\ntitle: Replacement\n---\n\nBody",
      }),
    ).toThrow("Whole-item replacement requires if_match_hash");
    expect(() =>
      parseWorkspaceToolInput("update_item", {
        id: "post-1",
        text_edit: {
          field: "body",
          start: 2,
          end: 5,
          expected_text: "body",
          replacement_text: "draft",
        },
      }),
    ).toThrow("range length must match expected_text");
    expect(
      parseWorkspaceToolInput("create_item_type", {
        blueprint: {
          name: "Tasks",
          styleReference: "Notion",
          fields: [
            {
              id: "status",
              label: "Status",
              type: "enum",
              options: [{ value: "todo", label: "To do" }],
            },
          ],
          item: { shape: "task" },
          collection: {
            layout: "board",
            groupBy: "status",
          },
        },
        folder_path: "notes/tasks",
      }),
    ).toMatchObject({
      blueprint: { name: "Tasks", styleReference: "Notion" },
      folder_path: "notes/tasks",
      apply_to_existing: false,
    });
  });
});

describe("update_item custom fields", () => {
  it("accepts a fields-only update, the agent field-write path", () => {
    // The refinement used to reject this with "Pass content or metadata to
    // update", which silently broke every agent field texttext: the error was
    // returned before the handler ran, no audit row, no change.
    const parsed = WORKSPACE_TOOL_DEFINITIONS.update_item.inputSchema.safeParse(
      {
        id: "00000000-0000-4000-8000-000000000000",
        fields: { rating: 4.5, status: "read", author: "Peter Watts" },
      },
    );
    expect(parsed.success).toBe(true);
  });

  it("accepts row-record values and null clears", () => {
    const parsed = WORKSPACE_TOOL_DEFINITIONS.update_item.inputSchema.safeParse(
      {
        id: "00000000-0000-4000-8000-000000000000",
        fields: {
          tasks: [{ done: false, task: "Ship it", priority: "high" }],
          stale: null,
        },
      },
    );
    expect(parsed.success).toBe(true);
  });

  it("still rejects an update with nothing to change", () => {
    const parsed = WORKSPACE_TOOL_DEFINITIONS.update_item.inputSchema.safeParse(
      {
        id: "00000000-0000-4000-8000-000000000000",
      },
    );
    expect(parsed.success).toBe(false);
  });
});


describe("item type save scope command contract", () => {
  it.each([{ mode: "version" }, { mode: "folder", folderPath: "A" }, { mode: "usages", folderPaths: ["A", "B"] }])("preserves explicit scope %j", (scope) => {
    const parsed = parseWorkspaceToolInput("update_item_type", { template_id: "tasks", base_version: 3, blueprint: { name: "Tasks", fields: [], collection: { layout: "list" } }, save_scope: scope });
    expect(parsed.save_scope).toEqual(scope);
  });
  it("rejects malformed scope instead of dropping it", () => {
    expect(() => parseWorkspaceToolInput("update_item_type", { template_id: "tasks", base_version: 3, blueprint: { name: "Tasks", fields: [], collection: { layout: "list" } }, save_scope: { mode: "folder" } })).toThrow();
  });
});

describe("remixed item type command contract", () => {
  it("loads one definition and rejects ambiguous edits", () => {
    expect(parseWorkspaceToolInput("list_document_templates", { template_id: "texttext.note" })).toEqual({ template_id: "texttext.note" });
    expect(parseWorkspaceToolInput("remix_item_type", { template_id: "texttext.note", template_version: 1, name: "My note", idempotency_key: "remix-note" })).toMatchObject({ name: "My note" });
    const base = { template_id: "my-note", base_version: 1 };
    expect(parseWorkspaceToolInput("update_item_type", { ...base, definition: { id: "my-note" } })).toMatchObject({ apply: false, apply_to_existing: false });
    expect(() => parseWorkspaceToolInput("update_item_type", base)).toThrow();
    expect(() => parseWorkspaceToolInput("update_item_type", { ...base, definition: {}, blueprint: { name: "My note", fields: [], collection: { layout: "list" } } })).toThrow();
  });
});

describe("text edit source precondition schema", () => {
  const source = {
    itemId: "item", field: "body", revision: 7, start: 2, end: 4,
    text: "📰", hash: "a".repeat(64),
  };
  const edit = { field: "excerpt", start: 0, end: 3, expected_text: "Old", replacement_text: "Generated" };
  it("preserves the independent source alongside the destination and keeps it optional", () => {
    expect(parseWorkspaceToolInput("update_item", { id: "item", text_edit: edit }).text_edit).toEqual(edit);
    const text_edit = { ...edit, source_precondition: source };
    expect(parseWorkspaceToolInput("update_item", { id: "item", text_edit }).text_edit).toEqual(text_edit);
    expect(WORKSPACE_TOOL_DEFINITIONS.update_item.jsonSchema).toMatchObject({ properties: { text_edit: { properties: { source_precondition: { properties: { itemId: { type: "string" }, field: { enum: ["title", "excerpt", "body"] } } } } } } });
    expect(workspaceToolModelSchema("update_item")).toMatchObject({ properties: { text_edit: { properties: { source_precondition: expect.any(Object) } } } });
    expect(workspaceToolModelDescription("update_item")).toContain("text_edit.source_precondition");
  });
  it.each([
    { itemId: "" }, { field: "tags" }, { revision: -1 }, { revision: 1.5 },
    { start: -1 }, { start: 1.5 }, { end: 3 }, { end: 1 },
    { text: "" }, { text: "x".repeat(4001), end: 4003 },
    { hash: "wrong" }, { extra: true }, { end: 1_000_001 },
  ])("rejects malformed source preconditions: %j", (patch) => {
    expect(() => parseWorkspaceToolInput("update_item", { id: "item", text_edit: { ...edit, source_precondition: { ...source, ...patch } } })).toThrow();
  });
  it("rejects null, incomplete sources and invalid destination ranges independently", () => {
    for (const source_precondition of [null, {}, { ...source, hash: undefined }]) {
      expect(() => parseWorkspaceToolInput("update_item", { id: "item", text_edit: { ...edit, source_precondition } })).toThrow();
    }
    expect(() => parseWorkspaceToolInput("update_item", { id: "item", text_edit: { ...edit, end: 4, source_precondition: source } })).toThrow();
  });
});

describe("type migration intent", () => {
  const blueprint = { name: "Review", fields: [], collection: { layout: "list" } };
  it("defaults create and update to preserving existing documents", () => {
    expect(parseWorkspaceToolInput("create_item_type", { blueprint, folder_path: "notes" })).toMatchObject({ apply_to_existing: false });
    expect(parseWorkspaceToolInput("update_item_type", { blueprint, template_id: "review", base_version: 1 })).toMatchObject({ apply: false, apply_to_existing: false });
    expect(parseWorkspaceToolInput("set_folder_template", { folder_path: "notes", template_id: "review", template_version: 1, if_match_hash: null, idempotency_key: "folder-default" }).apply_to_existing).not.toBe(true);
  });
  it("preserves explicit migration intent", () => {
    expect(parseWorkspaceToolInput("update_item_type", { blueprint, template_id: "review", base_version: 1, apply: true, apply_to_existing: true })).toMatchObject({ apply: true, apply_to_existing: true });
  });
});
