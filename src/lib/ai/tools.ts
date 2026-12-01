import { folderRecordQuerySchema } from "@/lib/documents/folder-record-query";
import { selectionEnvelopeSchema } from "@/lib/ai/selection-envelope";
import { validFolderAgentPath } from "@/lib/ai/folder-agent-boundary";
import { z } from "zod";
import { documentAssetMetadataPatchSchema } from "@/lib/documents/model";
import { itemTypeSaveScopeSchema } from "@/lib/presentation/item-type-update";
import { itemTypeBlueprintSchema } from "@/lib/presentation/item-type-blueprint";

type WorkspaceToolMutability = "read" | "write";
type WorkspaceToolConfirmation = "none" | "destructive" | "audience";
type WorkspaceToolRequiredScope = "read" | "sync";

type WorkspaceToolAnnotations = {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export const WORKSPACE_FOLDER_MODES = ["blog", "notes", "bookmarks"] as const;
export const WORKSPACE_SCOPE_CAPABILITIES = Object.freeze({
  fullAccess: "sync",
  readOnly: ["read"] as const,
});

type WorkspaceToolDefinition<Schema extends z.ZodType = z.ZodType> = {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  jsonSchema: Record<string, unknown>;
  mutability: WorkspaceToolMutability;
  requiredScope: WorkspaceToolRequiredScope;
  confirmation: WorkspaceToolConfirmation;
  audienceChanging: boolean;
  annotations: WorkspaceToolAnnotations;
};

type DefinitionOptions<Schema extends z.ZodType> = {
  title: string;
  description: string;
  inputSchema: Schema;
  mutability?: WorkspaceToolMutability;
  confirmation?: WorkspaceToolConfirmation;
  destructive?: boolean;
  idempotent?: boolean;
  openWorld?: boolean;
  requiredScope?: WorkspaceToolRequiredScope;
};

const CONFIRMATION_COPY: Record<
  Exclude<WorkspaceToolConfirmation, "none">,
  string
> = {
  destructive:
    "This changes or removes existing workspace state. Obtain explicit human confirmation immediately before calling it.",
  audience:
    "This can change what readers can see. Obtain explicit human confirmation immediately before calling it.",
};

function defineTool<Name extends string, Schema extends z.ZodType>(
  name: Name,
  options: DefinitionOptions<Schema>,
): WorkspaceToolDefinition<Schema> & { name: Name } {
  const mutability = options.mutability ?? "read";
  const requiredScope =
    options.requiredScope ?? (mutability === "write" ? "sync" : "read");
  const confirmation = options.confirmation ?? "none";
  const destructive = options.destructive ?? confirmation === "destructive";
  const audienceChanging = confirmation === "audience";
  const description =
    confirmation === "none"
      ? options.description
      : `${options.description} ${CONFIRMATION_COPY[confirmation]}`;

  return {
    name,
    title: options.title,
    description,
    inputSchema: options.inputSchema,
    // MCP 2026-07-28 defaults to JSON Schema 2020-12 when a schema carries no
    // $schema, and recommends it. Emitting draft-7 shapes without saying so
    // would leave a conforming client validating against the wrong dialect.
    jsonSchema: z.toJSONSchema(options.inputSchema, {
      target: "draft-2020-12",
    }) as Record<string, unknown>,
    mutability,
    requiredScope,
    confirmation,
    audienceChanging,
    annotations: {
      title: options.title,
      readOnlyHint: mutability === "read",
      destructiveHint: destructive,
      idempotentHint: options.idempotent ?? mutability === "read",
      openWorldHint: options.openWorld ?? false,
    },
  };
}

const emptyInput = () => z.object({}).strict();
const canonicalProjectId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const projectId = z.union([
  canonicalProjectId,
  z.string().regex(/^remote\/[a-f0-9]{64}$/),
  z.string().min(3).max(260).regex(/^[a-z0-9][a-z0-9.-]*(?:\/[a-z0-9][a-z0-9._-]*){2,}$/),
]).describe("TextText project UUID, verified repository identity such as github.com/id/12345, or normalized remote locator digest.");
const projectName = z.string().trim().min(1).max(80).optional().describe("Readable folder name for the first save. Existing notebook names are preserved.");
const projectInbox = z.literal(true).describe("Use the private project memory inbox for agreed records whose project is unresolved.");
const projectMemoryWrite = z.literal(true).optional().describe("Require current account opt-in and private source and destination for an automatic project memory write.");
const id = z.string().trim().min(1).max(128).describe("The workspace item id.");
const documentWorkspaceId = z.uuid().optional().describe("Workspace ID from the TextText document link. Omit to use your own workspace.");
const folderId = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .describe("The stable workspace folder id.");
const folderPath = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .describe('A full folder path from list_folders, such as "blog/ideas".');
const ifMatchHash = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .optional()
  .describe(
    "The hash returned by list_items, search, or the previous mutation. A stale hash rejects the write.",
  );
const itemKind = z.enum([
  "article",
  "gallery",
  "talk",
  "note",
  "bookmark",
  "media_post",
  "video_post",
]).describe("Use article, gallery, talk, note, or bookmark. media_post and video_post are legacy aliases for gallery and talk.");
const tags = z
  .array(z.string().trim().min(1).max(48))
  .max(24)
  .describe("The complete tag list; replaces existing tags.");
const templateId = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9.-]{2,159}$/)
  .describe("A document template identifier.");
const customTemplateId = templateId.refine(
  (value) => !value.startsWith("texttext."),
  "Workspace templates cannot use the reserved texttext. prefix.",
);
const templateVersion = z.number().int().positive();

const scopeType = z.enum(["workspace", "folder", "item"]);
const accessRole = z.enum(["member", "guest", "editor", "commenter", "viewer"]);
const accessTargetInput = {
  scope_type: scopeType,
  scope_id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "Required for folder and item scopes. Omit for the current workspace.",
    ),
} as const;

function validateAccessTarget(
  value: {
    scope_type: z.infer<typeof scopeType>;
    scope_id?: string;
    role?: z.infer<typeof accessRole>;
  },
  context: z.RefinementCtx,
) {
  if (value.scope_type !== "workspace" && !value.scope_id) {
    context.addIssue({
      code: "custom",
      path: ["scope_id"],
      message: "Folder and item access require a scope_id.",
    });
  }
  if (value.scope_type === "workspace" && value.scope_id) {
    context.addIssue({
      code: "custom",
      path: ["scope_id"],
      message:
        "Workspace access uses the current workspace and does not accept scope_id.",
    });
  }
  if (!value.role) return;
  const valid =
    value.scope_type === "workspace"
      ? ["member", "guest"].includes(value.role)
      : ["editor", "commenter", "viewer"].includes(value.role);
  if (!valid) {
    context.addIssue({
      code: "custom",
      path: ["role"],
      message:
        value.scope_type === "workspace"
          ? "Workspace roles are member or guest."
          : "Folder and item roles are editor, commenter, or viewer.",
    });
  }
}

const createItemInput = z
  .object({
    project_memory: projectMemoryWrite,
    idempotency_key: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe(
        "Stable caller key for retry-safe creation. Reuse the same key after timeouts to receive the original item instead of creating a duplicate.",
      ),
    folder_path: z.union([folderPath, z.literal("")])
      .optional()
      .describe("The destination folder path. An empty path or omission files at the workspace root."),
    capture: z
      .string()
      .trim()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe(
        "The raw thought, passage, transcript, or URL to save quickly. TextText derives the title and kind and returns a save receipt.",
      ),
    title: z.string().trim().min(1).max(300).optional(),
    body: z.string().max(1_000_000).optional(),
    excerpt: z.string().max(2_000).nullable().optional(),
    kind: itemKind.optional(),
    template_id: templateId
      .optional()
      .describe(
        "Create the item with this document template. Omit to inherit the folder look.",
      ),
    template_version: templateVersion.optional(),
    fields: z
      .lazy(() => fieldValues)
      .optional()
      .describe(
        "Structured values for the selected template, including rows such as sources and claims.",
      ),
    markdown: z
      .string()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe(
        "A complete TextText markdown file. Use this instead of title, body, excerpt, and kind.",
      ),
  })
  .strict()
  .superRefine((value, context) => {
    const structured =
      value.title !== undefined ||
      value.body !== undefined ||
      value.excerpt !== undefined ||
      value.kind !== undefined ||
      value.template_id !== undefined ||
      value.template_version !== undefined ||
      value.fields !== undefined;
    if (
      !value.capture &&
      !value.template_id &&
      !value.markdown &&
      !value.title &&
      !value.body?.trim()
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Pass a template, capture text, markdown, a title, or body text for the new item.",
      });
    }
    if (value.capture && (value.markdown || structured)) {
      context.addIssue({
        code: "custom",
        path: ["capture"],
        message:
          "Pass capture by itself. Use structured fields or markdown when you need to control the item shape.",
      });
    }
    if (value.markdown && structured) {
      context.addIssue({
        code: "custom",
        message: "For a titled draft, pass title, body (Markdown prose), kind, folder_path and idempotency_key. Omit markdown and capture.",
      });
    }
    if (
      value.template_version !== undefined &&
      value.template_id === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["template_version"],
        message: "template_version requires template_id.",
      });
    }
  });

/** Custom field values, keyed by the field ids the item's template declares.
 * The same value shapes DocumentSnapshot stores: scalars, string lists, or
 * row-record lists for rows fields. Server-side validation re-checks against
 * documentFieldValueSchema; a null clears a value. */
const fieldValues = z
  .record(
    z.string().regex(/^[a-z][A-Za-z0-9_.-]{0,119}$/),
    z.union([
      z.string().max(2_000_000),
      z.number().finite(),
      z.boolean(),
      z.null(),
      z.array(z.string().max(20_000)).max(500),
      z
        .array(
          z.record(
            z.string().regex(/^[a-z][A-Za-z0-9_.-]{0,119}$/),
            z.union([
              z.string().max(20_000),
              z.number().finite(),
              z.boolean(),
              z.null(),
            ]),
          ),
        )
        .max(500),
    ]),
  )
  .describe(
    "Custom field values keyed by the template's declared field ids. Merged into the item's existing fields; null clears one.",
  );

const subagent = z.string().trim().min(1).max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/)
  .optional().describe("Name of the actual subagent making this hosted call. Reuse the same name on later calls from that subagent and omit for the parent agent.");

const agentTarget = z.object({
  field: z.enum(["title", "excerpt", "body"]),
  start: z.number().int().min(0).max(1_000_000),
  end: z.number().int().min(0).max(1_000_000),
  expected_text: z.string().min(1).max(512),
  if_match_hash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().optional().describe("Highlight a passage from a previous read of this item. Use its hash, editable text and UTF-16 offsets. This does not modify the note.");

const updateItemInput = z
  .object({
    id,
    workspace_id: documentWorkspaceId,
    expected_path: z.string().min(1).max(4096).optional().describe("Require this exact workspace-relative TextPack path at commit time, even if a move retained its revision."),
    subagent,
    project_memory: projectMemoryWrite,
    asset_metadata: documentAssetMetadataPatchSchema.optional().describe("Update one image's summary or tags by stable asset id. Null summary clears it. Other photos and original bytes stay unchanged. Requires the current if_match_hash."),
    idempotency_key: z.string().trim().min(1).max(500).optional(),
    title: z.string().trim().min(1).max(300).optional(),
    excerpt: z.string().max(2_000).nullable().optional(),
    body: z.string().max(1_000_000).optional(),
    section: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Replace only this Markdown heading's body. Pass body and expected_section_body with it.",
      ),
    expected_section_body: z
      .string()
      .max(1_000_000)
      .optional()
      .describe(
        "The section body returned by read_item. A different live value rejects the surgical edit.",
      ),
    text_edit: z
      .object({
        field: z.enum(["title", "excerpt", "body"]),
        start: z.number().int().min(0).max(1_000_000),
        end: z.number().int().min(0).max(1_000_000),
        expected_text: z.string().max(1_000_000),
        replacement_text: z.string().max(1_000_000),
        selection_envelope: selectionEnvelopeSchema.optional(),
        source_precondition: selectionEnvelopeSchema.optional().describe(
          "An independent source passage in this same item. Its itemId, field, revision, UTF-16 start/end, exact text and SHA-256 hash use the selection envelope format. Validated atomically with the destination edit; any source change rejects the edit as a stale passage.",
        ),
      })
      .strict()
      .optional()
      .describe(
        "Replace one exact text range. The current text at start..end must equal expected_text, so unrelated live edits merge and a changed selection is rejected.",
      ),
    tags: tags.optional(),
    slug: z.string().trim().min(1).max(120).optional(),
    accent: z
      .union([z.string().regex(/^#[0-9a-fA-F]{6}$/), z.literal(""), z.null()])
      .optional(),
    cover: z.string().max(2_048).nullable().optional(),
    cover_caption: z.string().max(2_000).nullable().optional(),
    cover_height: z.number().int().min(180).max(860).nullable().optional(),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe(
        "Publication date for an already-published item, as YYYY-MM-DD.",
      ),
    pinned: z.boolean().optional(),
    fields: fieldValues.optional(),
    markdown: z
      .string()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe(
        "A complete TextText markdown file. Content and owner metadata may change, but status, kind, and folder cannot.",
      ),
    if_match_hash: ifMatchHash,
  })
  .strict()
  .superRefine((value, context) => {
    const replacesWholeItem =
      value.asset_metadata !== undefined ||
      value.markdown !== undefined ||
      (value.body !== undefined && value.section === undefined);
    if (replacesWholeItem && !value.if_match_hash) {
      context.addIssue({
        code: "custom",
        path: ["if_match_hash"],
        message:
          "Whole-item replacement requires if_match_hash from read_item. Targeted text_edit and section edits use their own live-content guards.",
      });
    }
    if (value.text_edit !== undefined) {
      if (value.text_edit.end < value.text_edit.start) {
        context.addIssue({
          code: "custom",
          path: ["text_edit", "end"],
          message: "text_edit end must be at or after start.",
        });
      }
      if (
        value.text_edit.end - value.text_edit.start !==
        value.text_edit.expected_text.length
      ) {
        context.addIssue({
          code: "custom",
          path: ["text_edit", "expected_text"],
          message: "text_edit range length must match expected_text.",
        });
      }
      const incompatible = [
        value.title,
        value.excerpt,
        value.body,
        value.section,
        value.expected_section_body,
        value.tags,
        value.slug,
        value.accent,
        value.cover,
        value.cover_caption,
        value.cover_height,
        value.date,
        value.pinned,
        value.fields,
        value.markdown,
      ].some((entry) => entry !== undefined);
      if (incompatible) {
        context.addIssue({
          code: "custom",
          message: "A text_edit cannot change other content or metadata.",
        });
      }
    }
    if (value.section !== undefined) {
      if (
        value.body === undefined ||
        value.expected_section_body === undefined
      ) {
        context.addIssue({
          code: "custom",
          message: "A section update requires body and expected_section_body.",
        });
      }
      const incompatible = [
        value.title,
        value.excerpt,
        value.tags,
        value.slug,
        value.accent,
        value.cover,
        value.cover_caption,
        value.cover_height,
        value.date,
        value.pinned,
        value.fields,
        value.markdown,
      ].some((entry) => entry !== undefined);
      if (incompatible) {
        context.addIssue({
          code: "custom",
          message: "A section update cannot change other content or metadata.",
        });
      }
    } else if (value.expected_section_body !== undefined) {
      context.addIssue({
        code: "custom",
        message: "expected_section_body requires section.",
      });
    }
    const structured =
      value.text_edit !== undefined ||
      value.title !== undefined ||
      value.excerpt !== undefined ||
      value.body !== undefined ||
      value.tags !== undefined ||
      value.slug !== undefined ||
      value.accent !== undefined ||
      value.cover !== undefined ||
      value.cover_caption !== undefined ||
      value.cover_height !== undefined ||
      value.date !== undefined ||
      value.pinned !== undefined ||
      value.fields !== undefined ||
      value.asset_metadata !== undefined;
    if (!value.markdown && !structured) {
      context.addIssue({
        code: "custom",
        message: "Pass content or metadata to update.",
      });
    }
    if (value.markdown && structured) {
      context.addIssue({
        code: "custom",
        message: "Pass markdown or structured item fields, not both.",
      });
    }
  });

export const WORKSPACE_TOOL_DEFINITIONS = {
  get_workspace: defineTool("get_workspace", {
    title: "Get workspace",
    description:
      "Return this workspace's handle, name, your effective access, and server capabilities.",
    inputSchema: z.object({ project_id: projectId.optional(), project_inbox: projectInbox.optional() })
      .strict().refine(({ project_id, project_inbox }) => !project_id || !project_inbox, "Choose the project or its inbox."),
  }),
  recall: defineTool("recall", {
    title: "Recall project memory",
    description: "Return the current decisions, active tasks, effective instructions and latest session note for a verified private project. A lookup never creates a notebook.",
    inputSchema: z.object({ project_id: projectId, project_name: projectName, workspace_id: documentWorkspaceId }).strict(),
  }),
  remember: defineTool("remember", {
    title: "Remember project record",
    mutability: "write",
    idempotent: true,
    description: "Save an agreed record in the opted-in project's private notebook. Reuse the stable topic key. Supply its current hash to revise it, or omit the hash for a first save. Retry with the same arguments and key.",
    inputSchema: z.object({
      project_id: projectId,
      project_name: projectName,
      workspace_id: documentWorkspaceId,
      subagent,
      type: z.enum(["decision", "task", "source", "instruction", "session_note"]),
      topic_key: z.string().min(1).max(120).regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/),
      statement: z.string().trim().min(1).max(2000),
      reason: z.string().trim().min(1).max(2000).optional(),
      source: z.url({ protocol: /^https?$/ }).max(2048).refine(value => {
        const url = new URL(value);
        return !url.username && !url.password;
      }, "Use a source URL without credentials.").optional(),
      status: z.enum(["accepted", "proposed", "declined", "open", "todo", "in-progress", "done", "archived", "active"]).optional(),
      if_match_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      idempotency_key: z.string().trim().min(1).max(500),
    }).strict(),
  }),
  bind_project: defineTool("bind_project", {
    title: "Bind project notebook",
    description: "Bind the owner's explicit current private folder to a TextText project. Use the folder's stable ID from list_folders. Returns the project UUID for a .texttext.json checkout marker.",
    inputSchema: z.object({ folder_id: folderId, project_id: projectId.optional() }).strict(),
    mutability: "write",
    idempotent: true,
  }),
  list_folders: defineTool("list_folders", {
    title: "List folders",
    description:
      "List every accessible folder with its ID, path, link and visible parent relationship.",
    inputSchema: emptyInput(),
  }),
  list_items: defineTool("list_items", {
    title: "List items",
    description:
      "List the live items in one folder with their ids, titles, tags, status, and content hash.",
    inputSchema: z
      .object({
        folder_path: z.union([folderPath, z.literal("")]).optional(),
        folder_id: folderId.optional(),
        recursive: z.boolean().optional().describe("Include descendants of the selected folder. Omit both folder selectors to list the whole accessible workspace."),
        include_folders: z.boolean().optional().describe("Include folder items alongside documents."),
        sort: z.literal("modified").optional().describe("Show the most recently modified documents first."),
        include_folder_view: z.boolean().optional().describe("Include the selected folder's design and each card's workflow status. Requires folder_id or folder_path."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Defaults to 50."),
      })
      .strict(),
  }),
  read_item: defineTool("read_item", {
    title: "Read item",
    description:
      "Read one item's markdown, metadata, tags, outbound links, backlinks, and assets by id.",
    inputSchema: z.object({ id, workspace_id: documentWorkspaceId, subagent, agent_target: agentTarget }).strict(),
  }),
  supersede_decision: defineTool("supersede_decision", {
    title: "Supersede a decision",
    mutability: "write",
    idempotent: true,
    description: "Mark one accepted decision superseded by a different accepted record in the same private notebook. Requires explicit user direction, the earlier record's current hash and a stable retry key.",
    inputSchema: z.object({ id, replacement_id: id, if_match_hash: z.string().regex(/^[a-f0-9]{64}$/),
      idempotency_key: z.string().trim().min(1).max(500) }).strict(),
  }),
  review_brief_sources: defineTool("review_brief_sources", {
    title: "Review brief sources",
    description:
      "Compare a Living brief's captured workspace-source versions with the current documents. Return changed or missing sources and the exact claim ids that need review. Read-only.",
    inputSchema: z.object({ id }).strict(),
  }),
  open_item: defineTool("open_item", {
    title: "Open item",
    description:
      "Open one exact item in TextText for the user and join its live collaboration session.",
    inputSchema: z
      .object({
        id,
        mode: z.enum(["read", "edit"]).optional().describe("Defaults to read."),
      })
      .strict(),
  }),
  search: defineTool("search", {
    title: "Search items",
    description:
      "Search item titles, excerpts, and bodies you can access, and return matches with snippets.",
    inputSchema: z
      .object({
        mode: z.enum(["literal", "ranked"]).optional().describe("Defaults to literal substring matching. Ranked matches whole tokens in indexed Markdown and orders by relevance."),
        query: z.string().trim().min(1).max(500),
        folder_path: z.string().min(1).max(1024).refine(validFolderAgentPath, "Use a workspace-relative folder path.")
          .optional().describe("Limit search to this exact folder path and its subfolders."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Defaults to 25."),
      })
      .strict(),
  }),
  list_trash: defineTool("list_trash", {
    title: "List Trash",
    description:
      "List soft-deleted items and folder restore-units. Nothing here is permanently deleted.",
    inputSchema: emptyInput(),
  }),
  list_comments: defineTool("list_comments", {
    title: "List comments",
    description:
      "List comment threads on one item, with anchored quotes and resolution state.",
    inputSchema: z
      .object({ id, state: z.enum(["open", "resolved", "all"]).optional() })
      .strict(),
  }),
  list_responses: defineTool("list_responses", {
    title: "List responses",
    description:
      "List reader responses to one item's poll nodes: per-option tallies plus individual responses. Responder identity is a name only when the reader was signed in.",
    inputSchema: z.object({ id }).strict(),
  }),
  list_access: defineTool("list_access", {
    title: "List access",
    description:
      "List who can access the workspace, one folder, or one item, and their role.",
    inputSchema: z
      .object(accessTargetInput)
      .strict()
      .superRefine(validateAccessTarget),
    requiredScope: "sync",
  }),
  list_document_templates: defineTool("list_document_templates", {
    title: "List item types",
    description:
      "List the kinds of item this workspace has: the built-in ones and any designed here. Each entry says what it is for, what fields it holds, and how a folder of them is laid out.\n\n" +
      // The description said only "templates available for shaping documents",
      // so a model asked to change an existing type listed them five times
      // and never worked out that changing one was possible.
      "Types under `editable` were designed from a blueprint and can be changed with update_item_type. For a source-less workspace look, request its full definition with template_id, then change that validated definition. A built-in must first be copied with remix_item_type. `needsMigration` and `unreadable` retain their old rendering and cannot be edited here.\n\n" +
      "Call this first whenever someone wants a kind of item to be different. Supply template_id to inspect one complete render definition before editing it.",
    inputSchema: z.object({ template_id: z.string().trim().min(1).max(160).optional() }).strict(),
  }),
  remix_item_type: defineTool("remix_item_type", {
    title: "Remix an item type",
    description:
      "Copy one exact built-in or workspace item type into a new personal type. The copy keeps its fields, item layout, folder layout, theme, and example. It is a separate type with a new id; the source and items using it are unchanged. Use this before modifying a built-in. Then inspect the copy with list_document_templates(template_id) and change it with update_item_type.",
    inputSchema: z.object({
      template_id: z.string().trim().min(1).max(160),
      template_version: z.number().int().positive(),
      name: z.string().trim().min(1).max(160),
      source_item_id: z.string().trim().min(1).max(160).optional(),
      source_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      idempotency_key: z.string().trim().min(1).max(500),
    }).strict(),
    mutability: "write",
  }),
  create_item_type: defineTool("create_item_type", {
    title: "Create item type",
    description:
      "Create one reusable item type from a complete blueprint. The blueprint defines the fields, the item page, the folder layout, example content, and safe theme tokens together. Use this when someone asks for a new kind of thing, such as a Medium-like blog, a Notion-like task board, or Apple Notes-like notes. If folder_path is supplied, the new type becomes that folder's default. Existing items change only when apply_to_existing is explicitly true.\n\n" +
      "Use the document's existing title, body and assets before adding custom fields. Notes and blog articles can use fields: [] with showBody: true. Do not add Area, Description or other metadata merely to fill a quota. Add fields only when the requested workflow needs them.\n" +
      '{"name":"Blog","styleReference":"Medium","fields":[],"item":{"shape":"article","showBody":true,"showMetadata":false},"collection":{"layout":"list"}}\n' +
      "A board needs a single-select enum to group by, and a calendar or heatmap needs a date field to place items on: declare that field, or choose a layout the available content supports. Respect the requested reading and editing experience.",
    inputSchema: z
      .object({
        blueprint: itemTypeBlueprintSchema,
        idempotency_key: z.string().trim().min(1).max(500).optional(),
        folder_path: folderPath.optional(),
        apply_to_existing: z
          .boolean()
          .default(false)
          .describe(
            "When folder_path is supplied, restyle the items already in that folder. Content is never changed.",
          ),
      })
      .strict(),
    mutability: "write",
  }),
  update_item_type: defineTool("update_item_type", {
    title: "Change an item type",
    description:
      "Change a workspace item type: another field, a different folder view, a bigger title, or a new accent. For blueprint-authored types, send the whole edited blueprint from list_document_templates. For an assembled or remixed workspace type, request list_document_templates with its template_id and send the whole edited definition. Only one of blueprint or definition is allowed. Definitions are validated render data, never HTML, CSS, JavaScript, or component names.\n\n" +
      "Send base_version exactly as reported so an edit made against a stale copy is refused. Keep the definition id and version unchanged in the request; the save creates a new immutable version.\n\n" +
      "The old version is kept and the items already using it keep rendering as they were. Use save_scope to name the selected folder or the exact listed usages, or to save only a version. Calls without save_scope save only a version unless apply is explicitly true. Only items pinned to that exact base reference are restyled. Existing field ids, storage kinds and enum values must stay compatible; change enum labels to rename options.\n\n" +
      "Built-in types cannot be changed in place; first make a copy with remix_item_type. A type with an unreadable or outdated source needs manual recovery before editing.",
    inputSchema: z
      .object({
        source_item_id: z.string().trim().min(1).max(128).optional(),
        source_hash: ifMatchHash,
        idempotency_key: z.string().trim().min(1).max(500).optional(),
        template_id: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .describe(
            "The id of the type to change, as list_document_templates reported it.",
          ),
        base_version: z
          .number()
          .int()
          .positive()
          .describe(
            "The version you read before editing. If the type has moved on since, the change is refused rather than applied on top.",
          ),
        blueprint: itemTypeBlueprintSchema.optional(),
        definition: z.record(z.string(), z.unknown()).optional().describe(
          "The complete validated definition returned by list_document_templates(template_id), with only the requested render-data changes. Use this for a source-less workspace look or built-in remix.",
        ),
        save_scope: itemTypeSaveScopeSchema.optional().describe(
          "Explicit save scope, overriding apply: version only, one selected folder, or the exact listed usage paths approved for this update. Only items pinned to base_version are restyled. Enum option values are stable ids: rename labels, not values.",
        ),
        apply: z
          .boolean()
          .default(false)
          .describe(
            "Apply the new version to the folders already using this type. Defaults to false, saving a version without changing folders.",
          ),
        apply_to_existing: z
          .boolean()
          .default(false)
          .describe(
            "Restyle the items already in those folders. Content is never changed.",
          ),
      })
      .strict()
      .superRefine((input, ctx) => {
        if ((input.blueprint === undefined) === (input.definition === undefined)) {
          ctx.addIssue({ code: "custom", message: "Send exactly one of blueprint or definition." });
        }
      }),
    mutability: "write",
  }),
  save_item_as_look: defineTool("save_item_as_look", {
    title: "Save this item's look",
    description:
      "Take the way one item currently renders and save it as a reusable look, under a name. The look then appears in the look pickers and can be applied to other items or given to a folder with set_folder_template. This replaced an operations-based authoring API: shape a document the ordinary way, with update_item and the item's own theme, then save what you made. It never changes the item.",
    inputSchema: z
      .object({
        id,
        if_match_hash: ifMatchHash,
        idempotency_key: z.string().trim().min(1).max(500).optional(),
        name: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .describe("What to call the look."),
      })
      .strict(),
    mutability: "write",
  }),
  make_view: defineTool("make_view", {
    title: "Make a folder view",
    description: "Save an editable folder presentation over its files or a record query and return its stable link. Choose list, board, gallery, reader, or a declarative blueprint. Standard boards use a compatible record's declared status field or the standard project workflow for new cards. A different saved design requires the current folder view hash.",
    mutability: "write",
    idempotent: true,
    inputSchema: z.object({
      folder_path: z.union([folderPath, z.literal("")]),
      layout: z.enum(["list", "board", "gallery", "reader"]).optional(),
      blueprint: itemTypeBlueprintSchema.optional().describe("A declarative collection and fields. Use instead of layout."),
      query: folderRecordQuerySchema.optional().describe("Match existing records across the viewer’s accessible folders."),
      source_record_id: id.optional().describe("For a board, use a readable record’s declared workflow. It must be in the view’s source."),
      if_match_hash: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
      idempotency_key: z.string().trim().min(1).max(500),
    }).strict().refine(value => Boolean(value.layout) !== Boolean(value.blueprint), "Choose a layout or a blueprint.")
      .refine(value => !value.source_record_id || value.layout === "board", "A source record is only supported for a standard board."),
  }),
  set_folder_template: defineTool("set_folder_template", {
    title: "Set folder look",
    description:
      "Choose a folder default type, or activate a live folder layout with target: collection. Existing items retain their pinned types.",
    inputSchema: z
      .object({
        folder_path: z
          .string()
          .trim()
          .min(0)
          .max(255)
          .describe(
            'Folder path inside the workspace, e.g. "blog" or "blog/ideas".',
          ),
        template_id: templateId,
        template_version: templateVersion,
        source_item_id: z.string().optional(),
        source_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        if_match_hash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
        idempotency_key: z.string().min(1),
        target: z.literal("collection").optional().describe("Activate the folder collection layout. Omit to pin the default type for future items."),
        apply_to_existing: z
          .boolean()
          .optional()
          .describe(
            "Restyle the items already in the folder. Defaults to false; enable only for an explicit migration request. Content is never touched.",
          ),
      })
      .strict(),
    mutability: "write",
    idempotent: true,
  }),
  retire_document_template: defineTool("retire_document_template", {
    title: "Retire a look",
    description:
      "Stop offering one workspace look. It disappears from the look pickers and from list_document_templates, and every document and folder already using it keeps rendering exactly as it does now, because template versions are immutable and nothing is deleted. Built-in looks cannot be retired. Use this when someone says a look they made is no longer wanted, rather than leaving a picker full of abandoned experiments.",
    inputSchema: z
      .object({
        template_id: templateId,
        source_item_id: z.string().uuid().optional(),
        source_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        idempotency_key: z.string().trim().min(1).max(200).optional(),
      })
      .strict(),
    mutability: "write",
    confirmation: "destructive",
    idempotent: true,
  }),
  set_item_template: defineTool("set_item_template", {
    title: "Set item template",
    description:
      "Apply one document template to an item without changing its content or audience. Omit template_version to use the look's current version, which is almost always what you want.",
    inputSchema: z
      .object({
        id,
        template_id: templateId,
        // Optional since 2026-08-15. Requiring it meant an agent had to call
        // list_document_templates purely to learn a number, and getting it
        // wrong was a failed call rather than a sensible default.
        template_version: templateVersion.optional(),
        if_match_hash: ifMatchHash,
        source_item_id: id.optional(),
        source_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        idempotency_key: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
    mutability: "write",
    idempotent: true,
  }),
  list_agent_changes: defineTool("list_agent_changes", {
    title: "Review agent changes",
    description: "List durable agent text changes for an item. Only item editors can read removed text. Returns up to 50 records, newest first.",
    inputSchema: z.object({ id, before: z.object({ created_at: z.iso.datetime(), id: z.uuid() }).strict().optional() }).strict(),
  }),
  revert_agent_change: defineTool("revert_agent_change", {
    title: "Revert agent change",
    description: "Undo one agent text change, preserving unrelated later edits. Overlapping changes return a comparison without changing the document. Does not alter human undo history or visibility.",
    inputSchema: z.object({ id, change_id: z.uuid() }).strict(),
    mutability: "write",
    idempotent: true,
  }),
  create_item: defineTool("create_item", {
    title: "Create item",
    description:
      "Save something to TextText. For quick capture, pass capture alone: text becomes a private Note and a URL becomes a Bookmark, with a receipt in the result. For precise creation, pass fields or a full markdown file and choose a folder. New items are never published or pinned. Automated clients should pass a stable idempotency_key so retries cannot create duplicates.",
    inputSchema: createItemInput,
    mutability: "write",
  }),
  update_item: defineTool("update_item", {
    title: "Update item",
    description:
      "Update one item's content or metadata: title, body, excerpt, tags, slug, cover, pin, publication date, and custom template fields via the fields map. A full body or markdown replacement requires if_match_hash from read_item. Targeted text_edit and section edits use their own expected-content guards. text_edit.source_precondition optionally guards a separate source passage in the same item at commit time, using the selection envelope format. Cannot publish, unpublish, or move an item.\n\n" +
      // Highlighting was asked for and had no syntax, so the model bolded
      // things instead, which means something else on the page.
      "To highlight a passage, wrap it in double equals signs: ==like this==. It renders as a real highlight. Bold and italic still mean bold and italic. Use a highlight when someone asks for the important parts to stand out, and mark the few that matter rather than most of the paragraph.",
    inputSchema: updateItemInput,
    mutability: "write",
    destructive: true,
  }),
  write_passage: defineTool("write_passage", {
    title: "Write a passage progressively",
    description: "Commit a guarded body passage visibly in TextText. The replacement is supplied in full. Repeat the exact request while state is in_progress. When a person stops the edit, retain its accepted text and wait for new instructions.",
    mutability: "write",
    inputSchema: z.object({
      id,
      workspace_id: documentWorkspaceId,
      subagent,
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
      expected_text: z.string().max(12_000),
      replacement_text: z.string().max(12_000),
      if_match_hash: z.string().regex(/^[a-f0-9]{64}$/),
      idempotency_key: z.string().trim().min(1).max(500),
    }).strict().refine(value => value.end - value.start === value.expected_text.length,
      "The start and end UTF-16 offsets must match the length of expected_text."),
  }),

  append_to_item: defineTool("append_to_item", {
    title: "Append to item",
    description:
      "Append a markdown block to the end of one item's body without touching its metadata. Pass the text as `markdown`. Automated clients should pass an idempotency_key derived from the source event or commit.",
    inputSchema: z
      .object({
        id,
        // `markdown` matches create_item and update_item. This tool shipped
        // with `markdown_fragment`, which cost every agent one failed call to
        // discover, so both are accepted and the old name stays valid for the
        // clients already written against it.
        markdown: z.string().min(1).max(1_000_000).optional(),
        markdown_fragment: z.string().min(1).max(1_000_000).optional(),
        if_match_hash: ifMatchHash,
        idempotency_key: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .optional()
          .describe(
            "Stable event key for exactly-once append behavior. Reuse it when retrying the same update.",
          ),
      })
      .strict(),
    mutability: "write",
  }),
  set_item_status: defineTool("set_item_status", {
    title: "Set item status",
    description:
      "Publish or unpublish one blog item. Notes and bookmarks can never be published.",
    inputSchema: z
      .object({
        id,
        status: z.enum(["draft", "published"]),
        if_match_hash: ifMatchHash,
      })
      .strict(),
    mutability: "write",
    confirmation: "audience",
    destructive: true,
    idempotent: true,
  }),
  move_item: defineTool("move_item", {
    title: "Move item",
    description: "Move one item to another folder or to the workspace root.",
    inputSchema: z
      .object({ id, folder_path: z.union([folderPath, z.literal("")]), if_match_hash: ifMatchHash, path: z.string().min(1).max(4096).optional(), idempotency_key: z.string().trim().min(1).max(500).optional(), project_memory: projectMemoryWrite })
      .strict(),
    mutability: "write",
    destructive: true,
    idempotent: true,
  }),
  organize_items: defineTool("organize_items", {
    title: "Organise several items",
    description:
      "Tag or move several items in one go. Say what to do once and name the items it applies to.\n\n" +
      "Use this instead of repeating update_item when the same change goes to more than one thing: 'tag all of these review', 'move these into Ideas'. A turn has a limited number of steps, so doing twenty items one at a time runs out before it finishes and leaves the job half done.\n\n" +
      "This changes how items are filed and labelled. It never touches what they say, so it needs no content hash. For a change that differs per item - a different sentence in each - read and update them one at a time.\n\n" +
      "Each item is handled on its own and the answer says what happened to each.",
    inputSchema: z
      .object({
        ids: z.array(id).min(1).max(50).describe("The items to change."),
        add_tags: z
          .array(z.string().trim().min(1).max(60))
          .max(20)
          .optional()
          .describe("Tags to add. Ones already there are left as they are."),
        remove_tags: z
          .array(z.string().trim().min(1).max(60))
          .max(20)
          .optional()
          .describe("Tags to take off. Ones not there are ignored."),
        folder_path: folderPath
          .optional()
          .describe(
            "Move them all into this folder. Folders can contain different item kinds.",
          ),
      })
      .strict()
      .refine(
        (value) =>
          Boolean(value.add_tags?.length) ||
          Boolean(value.remove_tags?.length) ||
          Boolean(value.folder_path),
        {
          message:
            "Say what to change: tags to add or remove, or a folder to move into.",
        },
      ),
    mutability: "write",
    destructive: true,
    idempotent: true,
  }),
  delete_item: defineTool("delete_item", {
    title: "Move item to Trash",
    description:
      "Move one item to Trash. It stays restorable; this never permanently deletes.",
    inputSchema: z.object({ id, if_match_hash: ifMatchHash, path: z.string().min(1).max(4096).optional(), idempotency_key: z.string().trim().min(1).max(500).optional() }).strict(),
    mutability: "write",
    confirmation: "destructive",
    idempotent: true,
  }),
  delete_items: defineTool("delete_items", {
    title: "Move items to Trash",
    description:
      "Move several items to Trash in one go. They stay restorable; this never permanently deletes.\n\n" +
      'Use this when someone asks to get rid of more than one thing. Name every item explicitly by id: there is no "everything matching" form, because a request to delete has to say what it is deleting.\n\n' +
      "Each item is handled on its own. One that has changed since you read it, or that has already gone, is reported and the rest still go. The answer says what happened to each.",
    inputSchema: z
      .object({
        ids: z
          .array(id)
          .min(1)
          .max(50)
          .describe("The items to move to Trash, named one by one."),
        expected_revisions: z
          .record(z.string(), z.number().int().nonnegative())
          .optional()
          .describe(
            "Only delete an item if it is still exactly as it was, keyed by id. The approval flow fills this in from what the owner was shown; you do not need to.",
          ),
      })
      .strict(),
    mutability: "write",
    confirmation: "destructive",
    idempotent: true,
  }),
  empty_trash: defineTool("empty_trash", {
    title: "Empty Trash",
    description:
      "Permanently delete every item and folder currently in Trash. This cannot be undone and always requires owner approval.",
    inputSchema: z.object({}).strict(),
    mutability: "write",
    confirmation: "destructive",
    idempotent: true,
  }),
  restore_item: defineTool("restore_item", {
    title: "Restore item",
    description: "Restore a deleted file privately with the same identity.",
    inputSchema: z.object({ id, path: z.string().min(1).max(1000).optional(), if_match_hash: ifMatchHash, idempotency_key: z.string().trim().min(1).max(500).optional(), folder_path: z.union([folderPath, z.literal("")]).optional() }).strict(),
    mutability: "write",
    confirmation: "audience",
    idempotent: true,
  }),
  add_item_asset: defineTool("add_item_asset", {
    title: "Add item asset",
    description:
      "Import one public image URL into TextText and attach it as cover, body, or gallery.",
    inputSchema: z
      .object({
        id,
        source_url: z.string().url().max(2_048),
        placement: z.enum(["cover", "body_end", "gallery"]),
        alt_text: z.string().max(500).optional(),
        caption: z.string().max(2_000).optional(),
        if_match_hash: ifMatchHash,
        idempotency_key: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
    mutability: "write",
    openWorld: true,
  }),
  remove_item_asset: defineTool("remove_item_asset", {
    title: "Remove item asset",
    description:
      "Remove references to one asset URL from an item's cover, body, and gallery.",
    inputSchema: z
      .object({
        id,
        asset_url: z.string().url().max(2_048).optional(),
        asset_id: z.string().min(1).max(120).optional(),
        idempotency_key: z.string().trim().min(1).max(500).optional(),
        if_match_hash: ifMatchHash,
      })
      .strict(),
    mutability: "write",
    confirmation: "destructive",
    idempotent: true,
  }),
  recapture_bookmark: defineTool("recapture_bookmark", {
    title: "Recapture bookmark",
    description:
      "Re-fetch one bookmark from its saved URL. The current capture stays visible until the new one lands.",
    inputSchema: z.object({ id, if_match_hash: ifMatchHash }).strict(),
    mutability: "write",
    destructive: true,
    openWorld: true,
  }),
  add_comment: defineTool("add_comment", {
    title: "Add comment",
    description:
      "Add a comment or reply on one item, optionally anchored to an exact quote. Pass a stable idempotency_key for safe retries.",
    inputSchema: z
      .object({
        id,
        body: z.string().trim().min(1).max(20_000),
        idempotency_key: z.string().trim().min(1).max(500).optional(),
        parent_comment_id: z.string().trim().min(1).max(128).optional(),
        anchor_field: z.enum(["title", "excerpt", "body"]).optional(),
        anchor_exact: z.string().min(1).max(4_000).optional(),
        anchor_start: z.number().int().min(0).optional(),
        anchor_end: z.number().int().min(0).optional(),
      })
      .strict()
      .superRefine((value, context) => {
        const anchorValues = [
          value.anchor_field,
          value.anchor_exact,
          value.anchor_start,
          value.anchor_end,
        ];
        const hasAnchor = anchorValues.some((entry) => entry !== undefined);
        if (hasAnchor && (!value.anchor_field || !value.anchor_exact)) {
          context.addIssue({
            code: "custom",
            path: ["anchor_field"],
            message: "Anchored comments require anchor_field and anchor_exact.",
          });
        }
        if (
          (value.anchor_start === undefined) !==
          (value.anchor_end === undefined)
        ) {
          context.addIssue({
            code: "custom",
            path: ["anchor_start"],
            message: "Pass both anchor_start and anchor_end, or neither.",
          });
        }
        if (
          value.anchor_start !== undefined &&
          value.anchor_end !== undefined &&
          value.anchor_end < value.anchor_start
        ) {
          context.addIssue({
            code: "custom",
            path: ["anchor_end"],
            message: "Anchor end must not precede start.",
          });
        }
      }),
    mutability: "write",
  }),
  set_comment_resolved: defineTool("set_comment_resolved", {
    title: "Resolve or reopen comment",
    description: "Resolve or reopen one comment thread.",
    inputSchema: z
      .object({
        id,
        comment_id: z.string().trim().min(1).max(128),
        resolved: z.boolean(),
        idempotency_key: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
    mutability: "write",
    destructive: true,
    idempotent: true,
  }),
  create_folder: defineTool("create_folder", {
    title: "Create folder",
    description:
      "Create a subfolder under an existing folder path; it inherits the parent's mode and privacy.",
    inputSchema: z.object({
      parent_path: z.union([folderPath, z.literal("")]).optional().describe("The existing parent folder path."),
      idempotency_key: z.string().trim().min(1).max(500).optional(),
      name: z.string().trim().min(1).max(80).optional().describe("The new display name."),
      project_id: projectId.optional(),
      project_name: projectName,
      project_inbox: projectInbox.optional(),
    }).strict().refine(
      ({ project_id, project_name, project_inbox, parent_path, name, idempotency_key }) => project_id === undefined && !project_inbox
        ? parent_path !== undefined && name !== undefined && project_name === undefined
        : !(project_id && project_inbox) && (!project_name || Boolean(project_id)) && parent_path === undefined && name === undefined && idempotency_key === undefined,
      "Pass project_id or project_inbox alone, or name and parent_path for an ordinary folder.",
    ),
    mutability: "write",
  }),
  rename_folder: defineTool("rename_folder", {
    title: "Rename folder",
    description: "Rename one folder. Its id and path do not change.",
    inputSchema: z
      .object({
        folder_id: z.string().trim().min(1).max(128),
        name: z.string().trim().min(1).max(80),
      })
      .strict(),
    mutability: "write",
    destructive: true,
  }),
  move_folder: defineTool("move_folder", {
    title: "Move folder",
    description: "Move a folder and its descendants under another folder, or to the workspace root. Preserves items and RSS subscriptions. Built-in root folders cannot move.",
    inputSchema: z.object({
      folder_id: folderId,
      parent_folder_id: folderId.nullable().describe("Destination folder ID, or null for the workspace root."),
    }).strict(),
    mutability: "write",
    destructive: true,
  }),
  move_folder_tree: defineTool("move_folder_tree", {
    title: "Move folder",
    description: "Move or rename an ordinary folder tree to an exact workspace-relative destination path. Stages a review of every file, folder and inherited access before execution. File contents and identities are preserved. Requires a stable idempotency key.",
    inputSchema: z.object({
      source_path: folderPath,
      destination_path: folderPath,
      idempotency_key: z.string().trim().min(1).max(500),
    }).strict(),
    mutability: "write",
    confirmation: "audience",
    idempotent: true,
  }),
  trash_folder_tree: defineTool("trash_folder_tree", {
    title: "Move folder to Trash",
    description: "Stage an owner review to move an entire folder to Trash. Use the folder ID, path and manifest revision from list_folders.",
    inputSchema: z.object({
      folder_id: folderId, folder_path: folderPath,
      base_manifest_revision: z.string().regex(/^[a-f0-9]{64}$/),
      idempotency_key: z.string().trim().min(1).max(500),
    }).strict(),
    mutability: "write",
    confirmation: "destructive",
    idempotent: true,
  }),
  restore_folder_tree: defineTool("restore_folder_tree", {
    title: "Restore folder from Trash",
    description: "Restore a deleted folder and all its contents to its original location. Use the folder ID, path and Trash ID from list_trash. If the original location is occupied, move the item currently there first. Existing grants resume and previously public documents can be republished.",
    inputSchema: z.object({
      folder_id: folderId, folder_path: folderPath, trash_id: z.string().regex(/^[a-f0-9]{64}$/),
      idempotency_key: z.string().trim().min(1).max(500),
    }).strict(),
    mutability: "write",
    confirmation: "audience",
    idempotent: true,
  }),
  promote_page: defineTool("promote_page", {
    title: "Turn page into a folder",
    description: "Turn a document into the landing page of a new sibling folder. The page keeps its identity, content and link. Use its current path and hash from read_item.",
    inputSchema: z.object({
      id, path: z.string().min(1).max(1000), if_match_hash: z.string().regex(/^[a-f0-9]{64}$/),
      folder_path: folderPath, idempotency_key: z.string().trim().min(1).max(500),
    }).strict(),
    mutability: "write",
    idempotent: true,
  }),
  delete_folder: defineTool("delete_folder", {
    title: "Move folder to Trash",
    description:
      "Move one folder subtree to Trash. Restorable; never permanently deleted.",
    inputSchema: z.object({ folder_id: folderId }).strict(),
    mutability: "write",
    confirmation: "destructive",
    idempotent: true,
  }),
  restore_folder: defineTool("restore_folder", {
    title: "Restore folder",
    description: "Restore one folder subtree from Trash.",
    inputSchema: z.object({ folder_id: folderId }).strict(),
    mutability: "write",
    confirmation: "audience",
    idempotent: true,
  }),
  set_access: defineTool("set_access", {
    title: "Set access",
    description:
      "Grant or change one person's role by email: member or guest on a workspace; editor, commenter, or viewer on a folder or item. Item and workspace invitations report email delivery status.",
    inputSchema: z
      .object({
        ...accessTargetInput,
        email: z.string().trim().email().max(320),
        role: accessRole,
      })
      .strict()
      .superRefine(validateAccessTarget),
    mutability: "write",
    confirmation: "audience",
    idempotent: true,
  }),
  revoke_access: defineTool("revoke_access", {
    title: "Revoke access",
    description:
      "Revoke one person's access to the workspace, a folder, or an item.",
    inputSchema: z
      .object({
        ...accessTargetInput,
        access_id: z.string().trim().min(1).max(128),
      })
      .strict()
      .superRefine(validateAccessTarget),
    mutability: "write",
    confirmation: "audience",
    destructive: true,
    idempotent: true,
  }),
  list_reading_sources: defineTool("list_reading_sources", {
    title: "List reading sources",
    description:
      "List the feeds this workspace follows: each one's folder path, publisher, state, health, and when it last delivered. Read-only.",
    inputSchema: emptyInput(),
  }),
  search_reading: defineTool("search_reading", {
    title: "Search reading",
    description:
      "Search imported articles and saved bookmarks the person can see, optionally within one folder and its subfolders. Combines word matching with meaning-based matching when the workspace has embeddings, and says which found each result. Every result carries the item id, folder, publisher, and original link to cite. Read-only.",
    inputSchema: z
      .object({
        query: z.string().trim().min(1).max(500),
        folder_path: folderPath.optional().describe("Limit to this folder and its subfolders."),
        limit: z.number().int().min(1).max(50).optional().describe("Defaults to 20."),
      })
      .strict(),
  }),
  keep_item: defineTool("keep_item", {
    title: "Keep item",
    description:
      "Keep one imported article past its source's cleanup window, or stop keeping it. Keeping never removes another reason the item is kept, such as a star or a comment.",
    inputSchema: z.object({ id, keep: z.boolean().optional().describe("Defaults to true.") }).strict(),
    mutability: "write",
    idempotent: true,
  }),
  add_feed: defineTool("add_feed", {
    title: "Add feed",
    description:
      "Follow a feed: a feed or site address becomes its own folder under a bookmarks folder and fills with articles over time. The address is fetched and verified before anything is created.",
    inputSchema: z
      .object({
        url: z.string().trim().url().max(2048),
        parent_path: z.union([folderPath, z.literal("")]).describe("The destination folder. An empty string selects the canonical workspace root."),
        name: z.string().trim().min(1).max(120).optional().describe("Folder name; defaults to the feed's title."),
        idempotency_key: z.string().trim().min(1).max(500).optional(),
        retention_days: z.number().int().min(0).max(3650).optional().describe("0 keeps articles until deleted; omitted uses the workspace default."),
      })
      .strict(),
    mutability: "write",
    openWorld: true,
  }),
  hide_summary: defineTool("hide_summary", {
    title: "Hide a Summary",
    description:
      "Hide one Summary from this person's For You and topic views on the home page, or show it again. Articles are untouched: nothing is read, kept, or deleted, and Latest, folders, search, and digests do not change.",
    inputSchema: z.object({ summary_id: z.string().uuid(), hidden: z.boolean().optional().describe("Defaults to true.") }).strict(),
    mutability: "write",
    idempotent: true,
  }),
  set_reading_preference: defineTool("set_reading_preference", {
    title: "Set a reading preference",
    description:
      "Ask for more or less of a topic, or less from a source, in this person's For You on the home page. A soft ranking rule, listed in Settings and undone there: not an unsubscribe, not a filter on Latest, folders, search, digests, or external clients. Topics come from list_reading_sources or the home page's topic strip (ids like source:<folder path>, search:<id>, derived:<id>).",
    inputSchema: z
      .object({
        kind: z.enum(["topic_more", "topic_less", "source_less"]),
        target: z.string().trim().min(1).max(300).describe("A topic id, or for source_less a source folder path."),
        label: z.string().trim().min(1).max(120).optional().describe("How Settings names the rule; defaults to the target."),
      })
      .strict(),
    mutability: "write",
    idempotent: true,
  }),
  clear_reading_preferences: defineTool("clear_reading_preferences", {
    title: "Clear reading preferences",
    description: "Remove every reading preference rule and unhide every hidden Summary for this person on this workspace. For You falls back to freshness and coverage.",
    inputSchema: emptyInput(),
    mutability: "write",
    confirmation: "destructive",
  }),
  run_command: defineTool("run_command", {
    title: "Run a command from a sentence",
    description:
      "Take one plain sentence and map it onto one existing workspace command with its arguments, using the workspace's own model. Returns the chosen command, its arguments, and why. Reads run immediately. A write runs only when execute is true and this connection may call that command; otherwise the mapped call is returned for the caller to make. There is no new capability here: every command it can pick is one the connection could already call directly, with the same permissions, proposals, and audit.",
    inputSchema: z
      .object({
        text: z.string().trim().min(1).max(2000).describe("What to do, in one sentence."),
        execute: z.boolean().optional().describe("Run the mapped command even when it writes. Defaults to false: writes are returned as a plan."),
        item_id: z.string().trim().min(1).max(200).optional().describe("The item the sentence is about, when it says 'this' or 'it'."),
        folder_path: folderPath.optional().describe("The folder the sentence is about, when it says 'here'."),
      })
      .strict(),
  }),
} as const;

export type WorkspaceToolName = keyof typeof WORKSPACE_TOOL_DEFINITIONS;

/**
 * The canonical parser permits hashless targeted metadata edits, but a model
 * cannot express that conditional requirement faithfully in JSON Schema. Make
 * the concurrency guard structurally required on append. Whole-body replacement
 * is omitted from the model's update schema: models use exact text/section edits
 * or append instead. Non-model clients keep the canonical compatibility surface.
 */
export function workspaceToolModelSchema(
  name: WorkspaceToolName,
): Record<string, unknown> {
  const schema = WORKSPACE_TOOL_DEFINITIONS[name].jsonSchema;
  if (name === "update_item") {
    const properties =
      schema.properties &&
      typeof schema.properties === "object" &&
      !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, unknown>)
        : {};
    const safeProperties = { ...properties };
    delete safeProperties.body;
    delete safeProperties.markdown;
    return { ...schema, properties: safeProperties };
  }
  if (name !== "append_to_item") return schema;
  const required = Array.isArray(schema.required) ? schema.required : [];
  return {
    ...schema,
    required: [...new Set([...required, "if_match_hash"])],
  };
}

export function workspaceToolModelDescription(name: WorkspaceToolName): string {
  const description = WORKSPACE_TOOL_DEFINITIONS[name].description;
  if (name !== "update_item") return description;
  return (
    "Update one item's metadata or make a targeted content edit. For content, " +
    "use text_edit or section_edits with their expected-content guards. Full " +
    "body and markdown replacement are not available to models. " +
    "text_edit.source_precondition optionally guards a separate source passage in the same item at commit time, using the selection envelope format. Use " +
    "append_to_item after read_item when adding content to the end. Cannot " +
    "publish, unpublish, or move an item.\n\n" +
    "To highlight a passage, wrap it in double equals signs: ==like this==."
  );
}

export type WorkspaceToolInput<Name extends WorkspaceToolName> = z.output<
  (typeof WORKSPACE_TOOL_DEFINITIONS)[Name]["inputSchema"]
>;

export const WORKSPACE_TOOL_NAMES = Object.freeze(
  Object.keys(WORKSPACE_TOOL_DEFINITIONS) as WorkspaceToolName[],
);

export function isWorkspaceToolName(value: string): value is WorkspaceToolName {
  return Object.prototype.hasOwnProperty.call(
    WORKSPACE_TOOL_DEFINITIONS,
    value,
  );
}

export function parseWorkspaceToolInput<Name extends WorkspaceToolName>(
  name: Name,
  input: unknown,
): WorkspaceToolInput<Name> {
  return WORKSPACE_TOOL_DEFINITIONS[name].inputSchema.parse(
    input,
  ) as WorkspaceToolInput<Name>;
}
