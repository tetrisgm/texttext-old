// Drizzle schema for PostgreSQL. All content access
// goes through src/lib/store.ts, which reads and writes these tables.

import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uuid,
  varchar,
  uniqueIndex,
  pgEnum,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { BookmarkCapture, GalleryItem, LinkRef } from "../content";
import type { DocumentSnapshot, DocumentVisibility } from "../documents/model";
import type { TemplateDefinition } from "../presentation/schema";
import type { AuthoringSource } from "../presentation/authoring-source";

// No TypeScript file imports this, and it must still be exported. drizzle-kit
// builds its model from the objects this module exports, so dropping the
// declaration makes `drizzle-kit push` try to DROP the sequence that posts.revision
// and folders.revision default from. A 2026-08-14 dead-export sweep cut it on
// the evidence that nothing referenced the symbol; the next push failed with
// "cannot drop sequence texttext_change_seq because other objects depend on it",
// which is the database refusing to be broken. Leave it here.
export const textTextChangeSequence = pgSequence("texttext_change_seq");

export const postStatus = pgEnum("post_status", ["draft", "published"]);
export const fileRepresentation = pgEnum("file_representation", [
  "textbundle",
  "markdown",
  "text",
  "textpack",
]);
// article/project/talk live in the Blog folder; note and bookmark are the
// item kinds of the Notes and Bookmarks folders (always unlisted).
export const postType = pgEnum("post_type", [
  "article",
  "media_post",
  "video_post",
  "note",
  "bookmark",
]);
export const itemCommentAnchorField = pgEnum("item_comment_anchor_field", [
  "title",
  "excerpt",
  "body",
]);

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** Apple `sub` claim; the primary identity (Sign in with Apple) */
  appleSub: text("apple_sub").unique(),
  /** public route segment, served as /@{username} */
  username: text("username"),
  email: text("email"),
  name: text("name"),
  projectMemoryEnabled: boolean("project_memory_enabled").notNull().default(false),
  projectMemoryRevision: integer("project_memory_revision").notNull().default(0),
  /** pricing tier: "free" | "paid" (guests have no user row at all) */
  plan: text("plan").notNull().default("free"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  deletedAt: timestamp("deleted_at"),
}, (t) => [uniqueIndex("users_username_idx").on(t.username)]);

// One person, several ways to sign in.
//
// users.appleSub holds exactly one subject, so before this a user WAS a
// sign-in method: signing in a different way than last time did not reach your
// workspace, it made a second account, and that looked exactly like losing
// everything. Each row here is one way in; a user can carry all three.
//
// subject keeps the format the app already used: the raw Apple subject,
// "google:<sub>", or the user row's own id for an emailed link. Sessions carry
// that string, so nothing about a session had to change.
//
// The unique index on subject is the point: it makes "one human, two accounts"
// impossible rather than merely unlikely. Deleting a user cascades their
// identities, which is what lets an account be deleted and the person come
// back later as somebody new.
export const userIdentities = pgTable(
  "user_identities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** "apple" | "google" | "email" */
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("user_identities_subject_idx").on(t.subject),
    uniqueIndex("user_identities_user_provider_idx").on(t.userId, t.provider),
    index("user_identities_user_idx").on(t.userId),
  ],
);

// A reader telling us a published page should not be there.
//
// Public pages are readable without an account, so reporting must work without
// one too; reporterEmail is whatever they chose to leave, not an identity.
// postId is SET NULL on delete so a report can never become the row that blocks
// deleting the account that published the content; path keeps the record
// meaningful after the post is gone. Review is a human reading the open rows,
// newest first, via the partial index.
export const contentReports = pgTable(
  "content_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    path: text("path").notNull(),
    postId: uuid("post_id").references(() => posts.id, { onDelete: "set null" }),
    reason: text("reason").notNull(),
    reporterEmail: text("reporter_email"),
    /** "open" | "resolved" | "dismissed" */
    status: text("status").notNull().default("open"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at"),
  },
  (t) => [index("content_reports_post_idx").on(t.postId)],
);

// What is left after an account is deleted. NOT an account record and NOT
// content: the users row, the workspace and every document are gone by the time
// a row here is completed.
//
// It exists for two things that still have to hold afterwards. A session is a
// JWT with no server-side session table, so a cookie minted before the deletion
// still verifies after it, and upsertUser would insert the users row straight
// back; the sub hash is what refuses that. And a handle and a username are
// addresses other people linked to, so they stay held rather than being handed
// to the next signup.
//
// subHash is a one-way SHA-256 of the sign-in subject, never the subject: enough
// to recognise the same identity returning, useless as a record of who it was.
//
// No .references() on any column, deliberately. userId and blogId name rows that
// are about to be deleted, and nine NO ACTION references into users already
// block that delete. A tenth here would make the tombstone the thing preventing
// the deletion it exists to record.
export const deletedAccounts = pgTable("deleted_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  subHash: text("sub_hash").notNull().unique(),
  userId: uuid("user_id"),
  blogId: uuid("blog_id"),
  username: text("username"),
  handle: text("handle"),
  requestedAt: timestamp("requested_at").defaultNow().notNull(),
  /** null while the purge is still owed; scripts/finish-pending-account-deletions.ts finds these */
  completedAt: timestamp("completed_at"),
  /** The person deliberately signed in again, but older sessions stay revoked. */
  reopenedAt: timestamp("reopened_at"),
}, (t) => [index("deleted_accounts_user_idx").on(t.userId)]);

/** Close records every owned vault before removing its workspace row. */
export const deletedAccountWorkspaces = pgTable("deleted_account_workspaces", {
  workspaceId: uuid("workspace_id").primaryKey(),
  userId: uuid("user_id").notNull(),
  handle: text("handle").notNull(),
  vaultRoot: text("vault_root"),
}, (t) => [
  index("deleted_account_workspaces_user_idx").on(t.userId),
  index("deleted_account_workspaces_handle_idx").on(t.handle),
]);

// Collaboration seed: a person granted a role on a workspace, folder, or a
// single item. Realtime editing arrives later; the permission shape lands
// now so no new surface hardcodes owner-only access.
export const collaborators = pgTable(
  "collaborators",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** "workspace" | "folder" | "item" */
    scopeType: text("scope_type").notNull(),
    scopeId: uuid("scope_id").notNull(),
    /**
     * Invites are created by email before the person has ever signed in, so
     * userId can start null and later be bound by an explicit accept/auth
     * action. Permission reads must still honor the email match.
     */
    userId: uuid("user_id").references(() => users.id),
    /** normalized (lowercased, trimmed) invite address */
    invitedEmail: text("invited_email"),
    /** workspace: "admin" | "member" | "guest"; folder/item: "editor" | "viewer" */
    role: text("role").notNull().default("viewer"),
    invitedById: uuid("invited_by_id").references(() => users.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    revokedAt: timestamp("revoked_at"),
  },
  (t) => [
    uniqueIndex("collaborators_scope_user_idx")
      .on(t.scopeType, t.scopeId, t.userId)
      .where(sql`${t.revokedAt} is null and ${t.userId} is not null`),
    uniqueIndex("collaborators_scope_email_idx")
      .on(t.scopeType, t.scopeId, t.invitedEmail)
      .where(sql`${t.revokedAt} is null and ${t.invitedEmail} is not null`),
    index("collaborators_user_id_active_idx")
      .on(t.userId)
      .where(sql`${t.revokedAt} is null and ${t.userId} is not null`),
    index("collaborators_invited_email_active_idx")
      .on(t.invitedEmail)
      .where(
        sql`${t.revokedAt} is null and ${t.invitedEmail} is not null and ${t.userId} is null`,
      ),
  ],
);

export const blogs = pgTable(
  "blogs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** subdomain, e.g. "acme" -> acme.{ROOT_DOMAIN} */
    handle: text("handle").notNull(),
    name: text("name").notNull(),
    tagline: text("tagline"),
    /** hex accent, e.g. "#065ec6" */
    accent: text("accent"),
    /** one-line standing bio for the reader end card */
    bioLine: text("bio_line"),
    /**
     * How Home lays its items out: list | column | grid. A new workspace opens
     * as a list, because a list of documents reads as a list and cards are a
     * deliberate choice. The column default said grid, so every workspace
     * started on cards no matter what the app said its default was.
     */
    homeLayout: text("home_layout").notNull().default("list"),
    /**
     * Days an imported article stays before automatic cleanup may consider
     * it, unless its source folder overrides it or a hold protects it. Only
     * feed-imported items ever carry an expiry; manual items never do.
     */
    readingRetentionDays: integer("reading_retention_days")
      .notNull()
      .default(90),
    /** UTC hour for the daily reading digest email; null means no digest. */
    readingDigestHour: integer("reading_digest_hour"),
    readingDigestSentOn: text("reading_digest_sent_on"),
    ownerId: uuid("owner_id").references(() => users.id),
    /**
     * Durable workspace change high-water-mark: the largest `revision` ever
     * assigned to any of this blog's posts or folders, bumped by an AFTER trigger
     * on every insert/update. It is the sync change cursor. Unlike `max(revision)`
     * over surviving rows, it never falls when a trashed row is hard-deleted, so a
     * soft-delete the client has not yet seen can never be erased from the cursor
     * (which would otherwise leave a permanent client ghost). See
     * scripts/migrate-add-revision.mjs.
     */
    changeSeq: bigint("change_seq", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("blogs_handle_idx").on(t.handle),
    // One blog per owner (today): the editor provisions and resolves exactly
    // one, and this lets ensureOwnerBlog rely on the DB to settle the race on a
    // first sign-in rather than a read-then-write.
    uniqueIndex("blogs_owner_idx").on(t.ownerId),
  ],
);

/** Rebuildable content index. The vault remains authoritative for paths and revisions. */
export const vaultItemIndex = pgTable("vault_item_index", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  itemId: text("item_id").notNull(),
  revision: text("revision").notNull(),
  projection: jsonb("projection").$type<import("../vault/item-index").VaultIndexProjection>(),
  indexedAt: timestamp("indexed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.itemId] }),
  index("vault_item_index_search_idx").using("gin", sql`to_tsvector('simple'::regconfig, coalesce(${t.projection} ->> 'markdown', ''))`),
]);

/** Personal state for stable canonical file IDs. The file may move or be restored. */
export const vaultPersonalRead = pgTable("vault_personal_read", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  itemId: text("item_id").notNull(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.itemId] })]);

// File-vault grants are deliberately separate from collaborators. Those rows
// refer to legacy posts/folders; a TextPack's portable id is only unique inside
// its workspace. A folder grant also pins the server directory identity, so a
// newly created folder at an old path cannot inherit its predecessor's access.
export const vaultGrants = pgTable("vault_grants", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  scopeType: text("scope_type").notNull(), // item | folder
  scopeKey: text("scope_key").notNull(), // TextPack id | relative folder path
  folderSignature: text("folder_signature"),
  invitedEmail: text("invited_email").notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // viewer | commenter | editor
  invitedById: uuid("invited_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  revokedAt: timestamp("revoked_at"),
}, (t) => [
  check("vault_grants_scope_check", sql`${t.scopeType} in ('item', 'folder')`),
  check("vault_grants_role_check", sql`${t.role} in ('viewer', 'commenter', 'editor')`),
  check("vault_grants_folder_signature_check", sql`(${t.scopeType} = 'item' and ${t.folderSignature} is null) or (${t.scopeType} = 'folder' and ${t.folderSignature} is not null)`),
  uniqueIndex("vault_grants_active_email_idx").on(t.workspaceId, t.scopeType, t.scopeKey, t.invitedEmail)
    .where(sql`${t.revokedAt} is null`),
  index("vault_grants_user_active_idx").on(t.userId, t.workspaceId).where(sql`${t.revokedAt} is null and ${t.userId} is not null`),
]);

// Durable metadata reservation for one coordinated filesystem subtree move.
// Share writers serialize on the workspace row and refuse while reserved.
export const vaultFolderMoves = pgTable("vault_folder_moves", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  operationId: text("operation_id").notNull(),
  requestHash: text("request_hash").notNull(),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
  plan: jsonb("plan").notNull(),
  status: text("status").notNull().default("reserved"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  completedAt: timestamp("completed_at"),
}, t => [
  primaryKey({ columns: [t.workspaceId, t.operationId] }),
  check("vault_folder_moves_status_check", sql`${t.status} in ('reserved', 'applied', 'aborted')`),
  uniqueIndex("vault_folder_moves_reserved_idx").on(t.workspaceId).where(sql`${t.status} = 'reserved'`),
]);

export const notebookInstructions = pgTable("notebook_instructions", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  folderKey: text("folder_key").notNull(),
  text: text("text"),
  revision: uuid("revision").defaultRandom().notNull(),
}, t => [
  primaryKey({ columns: [t.workspaceId, t.ownerId, t.folderKey] }),
  check("notebook_instructions_folder_key_check", sql`${t.folderKey} = '' or ${t.folderKey} ~ '^[0-9a-f]{64}$'`),
  check("notebook_instructions_text_check", sql`${t.text} is null or char_length(${t.text}) between 1 and 4000`),
]);

export const notebookMemoryPreferences = pgTable("notebook_memory_preferences", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  folderKey: text("folder_key").notNull(),
  paused: boolean("paused").notNull(),
  revision: uuid("revision").defaultRandom().notNull(),
}, t => [
  primaryKey({ columns: [t.workspaceId, t.ownerId, t.folderKey] }),
  check("notebook_memory_preferences_folder_key_check", sql`${t.folderKey} ~ '^[0-9a-f]{64}$'`),
]);

// Shared project memory has independent owner, participant and connection consent.
export const sharedProjectMemoryFolders = pgTable("shared_project_memory_folders", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  folderId: text("folder_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
}, t => [primaryKey({ columns: [t.workspaceId, t.folderId] })]);

export const sharedProjectMemoryPreferences = pgTable("shared_project_memory_preferences", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  folderId: text("folder_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  grantFence: text("grant_fence").notNull(),
  mode: text("mode").$type<"off" | "recall" | "recall_save">().notNull().default("off"),
}, t => [primaryKey({ columns: [t.workspaceId, t.folderId, t.userId] }),
  check("shared_project_memory_preferences_mode_check", sql`${t.mode} in ('off', 'recall', 'recall_save')`),
]);

export const sharedProjectMemoryConnections = pgTable("shared_project_memory_connections", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  folderId: text("folder_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull(),
  grantFence: text("grant_fence").notNull(),
  mode: text("mode").$type<"off" | "recall" | "recall_save">().notNull().default("off"),
}, t => [primaryKey({ columns: [t.workspaceId, t.folderId, t.userId, t.connectionId] }),
  check("shared_project_memory_connections_mode_check", sql`${t.mode} in ('off', 'recall', 'recall_save')`),
]);

// Workspace-scoped cloud AI credentials. The raw key never enters this table:
// workspace-ai-config.server.ts encrypts it with a server secret before storage
// and is the only module that decrypts it for a provider request.
export const workspaceAiConfigs = pgTable(
  "workspace_ai_config",
  {
    blogId: uuid("blog_id")
      .primaryKey()
      .references(() => blogs.id, { onDelete: "cascade" }),
    /** "anthropic" | "openai" */
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    apiKeyCiphertext: text("api_key_ciphertext").notNull(),
    /** Generation proof and last safe failure, never provider response text. */
    checkedAt: timestamp("checked_at"),
    failureCode: text("failure_code"),
    failureRequestId: text("failure_request_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    check(
      "workspace_ai_config_provider_valid",
      sql`${t.provider} in ('anthropic', 'openai')`,
    ),
  ],
);

// Owner-authored, workspace-scoped instructions for the in-app assistant.
// Unlike document content, these values are explicitly promoted to assistant
// authority in Settings. The prompt builder revalidates every row and activates
// a reusable skill only when the current request names its shortcut.
export const workspaceAgentConfigs = pgTable(
  "workspace_agent_config",
  {
    blogId: uuid("blog_id")
      .primaryKey()
      .references(() => blogs.id, { onDelete: "cascade" }),
    instructions: text("instructions").notNull().default(""),
    skills: jsonb("skills")
      .$type<Array<{ name: string; trigger: string; instructions: string }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    check(
      "workspace_agent_config_instructions_length",
      sql`char_length(${t.instructions}) <= 8000`,
    ),
    check(
      "workspace_agent_config_skills_array",
      sql`jsonb_typeof(${t.skills}) = 'array'`,
    ),
  ],
);

// An external MCP server this workspace's assistant may call: the outbound
// half of "MCP in both directions". Inbound, agents connect to us; here, we
// connect to Figma or anything else that speaks MCP.
//
// `enabled` is the approval and it starts false. A saved connection is inert
// until the owner turns it on, because turning it on means a remote server's
// tool list and tool descriptions start entering the model's prompt, and those
// are somebody else's text. Storing a connection is not consenting to use it.
//
// The bearer token is encrypted with the same secret box as the workspace AI
// key and is never returned to any client.
export const mcpConnections = pgTable(
  "mcp_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    /** what the owner calls it, and the namespace its tools get */
    name: text("name").notNull(),
    /** absolute https URL of the remote MCP endpoint */
    url: text("url").notNull(),
    tokenCiphertext: text("token_ciphertext"),
    enabled: boolean("enabled").notNull().default(false),
    /** last successful tools/list, for showing what it offers without a round trip */
    toolNames: jsonb("tool_names").$type<string[]>(),
    lastCheckedAt: timestamp("last_checked_at"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("mcp_connections_blog_idx").on(t.blogId),
    uniqueIndex("mcp_connections_blog_name_idx").on(t.blogId, t.name),
  ],
);

// Owner-only assistant conversation replicas. The browser remains local-first;
// this bounded row lets the owner's devices converge without exposing chats to
// workspace collaborators or storing provider credentials.
export const workspaceAssistantConversationHistories = pgTable(
  "workspace_assistant_conversation_history",
  {
    blogId: uuid("blog_id")
      .primaryKey()
      .references(() => blogs.id, { onDelete: "cascade" }),
    conversations: jsonb("conversations")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    check(
      "workspace_assistant_conversation_history_array",
      sql`jsonb_typeof(${t.conversations}) = 'array'`,
    ),
    check(
      "workspace_assistant_conversation_history_count",
      sql`jsonb_array_length(${t.conversations}) <= 500`,
    ),
    check(
      "workspace_assistant_conversation_history_size",
      sql`octet_length(${t.conversations}::text) <= 4000000`,
    ),
  ],
);

// A cloud assistant write is first stored here as inert, validated data. The
// browser can preview it, but only the workspace owner who created it can move
// it out of `pending`. Approval claims the row exactly once before the shared
// workspace or outbound command executor runs. Connection deletion nulls the
// reference while immutable display metadata survives; a later approval then
// fails closed because the enabled connection can no longer be resolved.
export const aiWriteProposals = pgTable(
  "ai_write_proposals",
  {
    id: uuid("id").primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    proposalKind: text("proposal_kind").notNull().default("workspace"),
    connectionId: uuid("connection_id").references(() => mcpConnections.id, {
      onDelete: "set null",
    }),
    toolName: text("tool_name").notNull(),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    status: text("status").notNull().default("pending"),
    receipt: jsonb("receipt").$type<Record<string, unknown>>(),
    failureCode: text("failure_code"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    decidedAt: timestamp("decided_at"),
    completedAt: timestamp("completed_at"),
  },
  (t) => [
    check(
      "ai_write_proposals_status_valid",
      sql`${t.status} in ('pending', 'executing', 'completed', 'denied', 'failed')`,
    ),
    check(
      "ai_write_proposals_kind_valid",
      sql`${t.proposalKind} in ('workspace', 'outbound_mcp')`,
    ),
    index("ai_write_proposals_owner_status_idx").on(
      t.actorUserId,
      t.blogId,
      t.status,
    ),
    index("ai_write_proposals_pending_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
  ],
);

// Every mutation through the action layer records who did what to what,
// so AI/agent edits stay auditable and reversible-by-inspection. actorType
// distinguishes a human in the UI from the AI sidecar from an external agent.
//
// Deleting an account NULLs actorUserId on these rows and never deletes them.
// The history is the accountability record for every mutation, including ones
// made by AI and by external agents, and it has to survive the person leaving;
// nulling the actor severs the identity while keeping what happened. This is
// also why actorUserId is nullable rather than notNull.
export const agentChanges = pgTable("agent_changes", {
  id: uuid("id").defaultRandom().primaryKey(),
  postId: uuid("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  actorType: text("actor_type").notNull(),
  // Opaque capability row id (or authenticated in-app session identity), never a token.
  connectionId: text("connection_id").notNull(),
  runId: text("run_id").notNull(),
  changes: jsonb("changes").$type<import("@/lib/agent-changes").AgentTextChange[]>().notNull(),
  revision: bigint("revision", { mode: "number" }).notNull(),
  captureGeneration: text("capture_generation"),
  collabEpoch: integer("collab_epoch"),
  collabSeq: bigint("collab_seq", { mode: "number" }),
  revertsId: uuid("reverts_id").unique().references((): AnyPgColumn => agentChanges.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [index("agent_changes_post_created_idx").on(t.postId, t.createdAt, t.id)]);

export const actionAudit = pgTable("action_audit", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorUserId: uuid("actor_user_id").references(() => users.id),
  /** "human" | "ai" | "external_agent" | "system" */
  actorType: text("actor_type").notNull().default("human"),
  actionName: text("action_name").notNull(),
  /** "workspace" | "folder" | "item" | "mode" */
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  inputSummary: text("input_summary"),
  outputSummary: text("output_summary"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Content-blind health reports emitted by the installed app. The report JSON
// schema accepts stable check IDs and numeric metrics only, so document text,
// filenames, paths, and credentials cannot enter this diagnostics channel.
export const appHealthReports = pgTable(
  "app_health_reports",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id),
    installationId: uuid("installation_id").notNull(),
    appIdentifier: text("app_identifier").notNull(),
    appVersion: text("app_version").notNull(),
    buildNumber: text("build_number").notNull(),
    trigger: text("trigger").notNull(),
    status: text("status").notNull(),
    report: jsonb("report").notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("app_health_reports_user_received_idx").on(t.userId, t.receivedAt),
    index("app_health_reports_installation_received_idx").on(
      t.installationId,
      t.receivedAt,
    ),
    index("app_health_reports_release_received_idx").on(
      t.appVersion,
      t.buildNumber,
      t.receivedAt,
    ),
    index("app_health_reports_app_received_idx").on(
      t.appIdentifier,
      t.receivedAt,
    ),
    index("app_health_reports_received_idx").on(t.receivedAt),
  ],
);

// Device-link handshake: an app shows a short code and opens the browser;
// the signed-in owner approves; the app's poll then mints its api_token.
// The row is the handshake state only: the raw token is never stored (it is
// minted at claim time), and rows are single-use and short-lived.
export const deviceLinks = pgTable(
  "device_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** short human-checkable code shown by the app and in the approve page */
    code: text("code").notNull(),
    /** SHA-256 of the app-held poll secret; the actual credential */
    pollTokenHash: text("poll_token_hash").notNull(),
    /** the requesting app's self-reported name, shown at approval */
    appName: text("app_name").notNull(),
    status: text("status").notNull().default("pending"),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    claimedAt: timestamp("claimed_at"),
  },
  (t) => [
    uniqueIndex("device_links_code_idx")
      .on(t.code)
      .where(sql`${t.claimedAt} is null`),
    uniqueIndex("device_links_poll_idx").on(t.pollTokenHash),
  ],
);

// Scoped bearer tokens for the machine surface (sync API and hosted MCP).
// Only the SHA-256 hash is stored; the raw token is shown once at creation.
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    /** How this capability is used, so connection management can explain it. */
    kind: text("kind").notNull().default("manual"),
    tokenHash: text("token_hash").notNull(),
    /** Bound connector audience. Null keeps older manually issued tokens working. */
    audience: text("audience"),
    /** space-separated scopes; "sync" grants read/write on owned content */
    scopes: text("scopes").notNull().default("sync"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    /** null for manually-created tokens; OAuth access tokens expire */
    expiresAt: timestamp("expires_at"),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
  },
  (t) => [
    uniqueIndex("api_tokens_hash_idx").on(t.tokenHash),
    check(
      "api_tokens_kind_valid",
      sql`${t.kind} in ('manual', 'mcp', 'cli', 'native', 'app', 'other')`,
    ),
  ],
);

export const projectMemoryConnectionActivity = pgTable("project_memory_connection_activity", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull(),
  startupAt: timestamp("startup_at", { withTimezone: true }),
  recallAt: timestamp("recall_at", { withTimezone: true }),
  saveAt: timestamp("save_at", { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.userId, t.connectionId] })]);

export const projectMemoryNotebookRecall = pgTable("project_memory_notebook_recall", {
  workspaceId: uuid("workspace_id").notNull().references(() => blogs.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  folderId: varchar("folder_id", { length: 128 }).notNull(),
  recallAt: timestamp("recall_at", { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.ownerId, t.folderId] })]);

// OAuth 2.1 authorization-code + PKCE grants for public connector clients.
// The raw authorization code is shown only in the redirect response; only its
// SHA-256 hash is stored here. Rows are single-use and short-lived.
export const oauthAuthorizationCodes = pgTable(
  "connector_oauth_authorization_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    codeHash: text("code_hash").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    scope: text("scope").notNull().default("sync"),
    privateMemoryRevision: integer("private_memory_revision"),
    resource: text("resource").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at"),
  },
  (t) => [uniqueIndex("connector_oauth_authorization_codes_hash_idx").on(t.codeHash)],
);

export type OAuthAuthorizationCode =
  typeof oauthAuthorizationCodes.$inferSelect;
export type NewOAuthAuthorizationCode =
  typeof oauthAuthorizationCodes.$inferInsert;

// A refresh-token family is one OAuth authorization grant. Rotations retain the
// original absolute deadline, slide the inactivity deadline, and revoke the
// whole family if any consumed refresh token is presented again.
export const oauthRefreshTokenFamilies = pgTable(
  "connector_oauth_refresh_token_families",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    scope: text("scope").notNull(),
    resource: text("resource").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at").defaultNow().notNull(),
    absoluteExpiresAt: timestamp("absolute_expires_at").notNull(),
    inactivityExpiresAt: timestamp("inactivity_expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
    replayDetectedAt: timestamp("replay_detected_at"),
  },
  (t) => [
    index("connector_oauth_refresh_families_user_idx").on(t.userId),
  ],
);

// OAuth access-token metadata is separate from api_tokens so existing manual
// tokens preserve their current lifecycle. The api_tokens row remains the
// single bearer identity; audience-bound connector tokens work only at MCP.
export const oauthAccessTokens = pgTable(
  "connector_oauth_access_tokens",
  {
    apiTokenId: uuid("api_token_id")
      .primaryKey()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    refreshTokenFamilyId: uuid("refresh_token_family_id")
      .notNull()
      .references(() => oauthRefreshTokenFamilies.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("connector_oauth_access_tokens_family_idx").on(t.refreshTokenFamilyId),
  ],
);

// Raw refresh tokens are returned once and never persisted. Only their SHA-256
// hashes live here; consumed_at makes rotation/replay detection atomic.
export const oauthRefreshTokens = pgTable(
  "connector_oauth_refresh_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    refreshTokenFamilyId: uuid("refresh_token_family_id")
      .notNull()
      .references(() => oauthRefreshTokenFamilies.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    accessTokenId: uuid("access_token_id").references(() => apiTokens.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    consumedAt: timestamp("consumed_at"),
  },
  (t) => [
    uniqueIndex("connector_oauth_refresh_tokens_hash_idx").on(t.tokenHash),
    index("connector_oauth_refresh_tokens_family_idx").on(t.refreshTokenFamilyId),
  ],
);

export type OAuthRefreshTokenFamily =
  typeof oauthRefreshTokenFamilies.$inferSelect;
export type NewOAuthRefreshTokenFamily =
  typeof oauthRefreshTokenFamilies.$inferInsert;
export type OAuthAccessToken = typeof oauthAccessTokens.$inferSelect;
export type NewOAuthAccessToken = typeof oauthAccessTokens.$inferInsert;
export type OAuthRefreshToken = typeof oauthRefreshTokens.$inferSelect;
export type NewOAuthRefreshToken = typeof oauthRefreshTokens.$inferInsert;

// A workspace (blogs row) holds folders; folders hold items (posts rows). The
// folder's mode decides how its items are rendered and edited: "blog" today,
// "notes" and "bookmarks" as they land. Every blog has at least the default
// "blog" folder (ensured lazily and by backfill).
export const folders = pgTable(
  "folders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id),
    name: text("name").notNull(),
    /**
     * Full URL-safe relative path inside the workspace, e.g. "blog",
     * "blog/ideas". Subfolders carry their whole ancestry here so the sync
     * tree, manifests, and the unique index all keep working unchanged;
     * parentId is the structural link (renames rewrite descendant paths).
     */
    path: text("path").notNull(),
    /** null for the three system roots; a folders.id for subfolders */
    parentId: uuid("parent_id"),
    mode: text("mode").notNull().default("blog"),
    /**
     * Presentation applied to new documents in this folder. Folder mode remains
     * a compatibility projection for older clients; this immutable template
     * reference is the canonical default.
     */
    defaultTemplateId: text("default_template_id")
      .notNull()
      .default("texttext.article"),
    defaultTemplateVersion: integer("default_template_version")
      .notNull()
      .default(1),
    position: integer("position").notNull().default(0),
    /**
     * Monotonic per-mutation version from the shared `texttext_change_seq`
     * sequence: the compare-and-swap token for optimistic locking and the source
     * of the workspace change cursor (max revision). Globally unique and strictly
     * increasing, so same-millisecond writes get distinct revisions and a value
     * is never reused (a cursor string can never alias a different state). The
     * column default assigns it on insert; a BEFORE UPDATE trigger bumps it on
     * every update, so no mutation path can forget to advance it. DDL and trigger
     * live in scripts/migrate-add-revision.mjs.
     */
    revision: bigint("revision", { mode: "number" })
      .notNull()
      .default(sql`nextval('texttext_change_seq')`),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("folders_blog_path_idx")
      .on(t.blogId, t.path)
      .where(sql`${t.deletedAt} is null`),
  ],
);

// Auth.js email magic-link verification tokens (the only auth state the
// database holds; sessions stay JWT). `token` is stored pre-hashed: @auth/core
// SHA-256-hashes `${token}${secret}` before it ever reaches the adapter, both
// when creating and when consuming, so a leaked row cannot forge a link.
// Rows are single-use (consumed via delete ... returning) and short-lived.
export const verificationTokens = pgTable(
  "verification_tokens",
  {
    /** the normalized (lowercased, trimmed) email address */
    identifier: text("identifier").notNull(),
    /** SHA-256 hash of the raw link token + auth secret */
    token: text("token").notNull(),
    expires: timestamp("expires").notNull(),
  },
  (t) => [
    primaryKey({
      name: "verification_tokens_identifier_token_pk",
      columns: [t.identifier, t.token],
    }),
  ],
);

export const posts = pgTable(
  "posts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id),
    /** owning folder; public URLs and slug uniqueness are scoped through it */
    folderId: uuid("folder_id")
      .notNull()
      .references(() => folders.id),
    /**
     * Local file representation selected when the post is created. Defaults to a
     * `.textpack` (a single zipped textbundle) - one inode, so name and content
     * cannot drift (phantom-free) while still bundling assets and importing into
     * Bear/Ulysses. See DEFAULT_FILE_REPRESENTATION in content.ts. Immutable per
     * post, so files we did not create keep their own format.
     */
    representation: fileRepresentation("file_representation")
      .notNull()
      .default("textpack"),
    /**
     * Canonical portable document state. Legacy content columns below are
     * maintained as search, listing, and old-client projections while clients
     * migrate to this snapshot.
     */
    document: jsonb("document").$type<DocumentSnapshot>().notNull(),
    /** Explicit, fail-closed reader visibility. */
    visibility: text("visibility")
      .$type<DocumentVisibility>()
      .notNull()
      .default("private"),
    templateId: text("template_id").notNull().default("texttext.article"),
    templateVersion: integer("template_version").notNull().default(1),
    type: postType("type").notNull().default("article"),
    slug: text("slug").notNull(),
    /** previous public slugs, newest first; maintained atomically by a trigger */
    slugHistory: text("slug_history")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    title: text("title").notNull(),
    /** short dek/standfirst */
    excerpt: text("excerpt"),
    /** legacy unused eyebrow label */
    kicker: text("kicker"),
    /** hex accent override; falls back to the blog accent */
    accent: text("accent"),
    cover: text("cover"),
    coverCaption: text("cover_caption"),
    coverHeight: integer("cover_height"),
    gallery: jsonb("gallery").$type<GalleryItem[]>(),
    links: jsonb("links").$type<LinkRef[]>(),
    videoUrl: text("video_url"),
    venue: text("venue"),
    duration: text("duration"),
    /** markdown */
    body: text("body").notNull().default(""),
    /** cached count of body tokens for list reading-time metadata */
    wordCount: integer("word_count"),
    /**
     * Bookmark capture pipeline: null (not a capturable item or nothing
     * requested) | "pending" (waiting for a capture agent, normally the Mac
     * app) | "captured" | "failed". The web sets pending at bookmark
     * creation; the agent claims it via the sync captures API.
     */
    captureStatus: text("capture_status"),
    /** artifacts of a completed capture; see BookmarkCapture in this file */
    capture: jsonb("capture").$type<BookmarkCapture>(),
    status: postStatus("status").notNull().default("draft"),
    pinned: boolean("pinned").notNull().default(false),
    /** Personal workspace favorite. Deliberately independent from public pinning. */
    starred: boolean("starred").notNull().default(false),
    /**
     * How the item arrived: "manual" for anything a person or agent authored
     * or saved, "feed" for an article a feed connection imported. Imported
     * items are ordinary items in every way but one: the whole-workspace pool
     * payload the client hydrates on load (getAllPosts) leaves them out, and
     * reading views page them from the server instead. Fifty thousand
     * articles must not become fifty thousand rows in every workspace load.
     * See docs/reading-architecture.md.
     */
    origin: text("origin").notNull().default("manual"),
    publishedAt: timestamp("published_at"),
    /**
     * Monotonic per-mutation version from the shared `texttext_change_seq`
     * sequence; the optimistic-lock (compare-and-swap) token and the source of
     * the workspace change cursor. See the folders.revision note and
     * scripts/migrate-add-revision.mjs.
     */
    revision: bigint("revision", { mode: "number" })
      .notNull()
      .default(sql`nextval('texttext_change_seq')`),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    // Partial: a soft-deleted (trashed) post releases its slug, so writing a
    // new post with the same URL never collides with, or resurrects, a
    // trashed row.
    uniqueIndex("posts_folder_slug_idx")
      .on(t.folderId, t.slug)
      .where(sql`${t.deletedAt} is null`),
    index("posts_folder_id_idx")
      .on(t.folderId)
      .where(sql`${t.deletedAt} is null`),
    index("posts_slug_history_gin_full_idx").using("gin", t.slugHistory),
    index("posts_tags_gin_full_idx").using("gin", t.tags),
    index("posts_blog_visibility_order_idx")
      .on(t.blogId, t.visibility, t.status, t.pinned.desc(), t.publishedAt.desc(), t.createdAt.desc())
      .where(sql`${t.deletedAt} is null`),
    index("posts_blog_workspace_order_idx")
      .on(t.blogId, t.pinned.desc(), t.updatedAt.desc(), t.createdAt.desc())
      .where(sql`${t.deletedAt} is null`),
    index("posts_blog_starred_order_idx")
      .on(t.blogId, t.starred.desc(), t.updatedAt.desc(), t.createdAt.desc())
      .where(sql`${t.deletedAt} is null`),
    // The pool query's predicate: every live manual item of a workspace.
    index("posts_blog_origin_idx")
      .on(t.blogId, t.origin)
      .where(sql`${t.deletedAt} is null`),
    check(
      "posts_visibility_valid",
      sql`${t.visibility} in ('private', 'link', 'public')`,
    ),
    check("posts_origin_valid", sql`${t.origin} in ('manual', 'feed')`),
    check(
      "posts_document_schema_v1_valid",
      sql`coalesce((
        jsonb_typeof(${t.document}) = 'object'
        and ${t.document} ->> 'schemaVersion' = '1'
        and jsonb_typeof(${t.document} -> 'content') = 'object'
        and jsonb_typeof(${t.document} -> 'content' -> 'title') = 'string'
        and jsonb_typeof(${t.document} -> 'content' -> 'body') = 'string'
        and jsonb_typeof(${t.document} -> 'content' -> 'fields') = 'object'
        and jsonb_typeof(${t.document} -> 'content' -> 'tags') = 'array'
        and jsonb_typeof(${t.document} -> 'content' -> 'assets') = 'array'
        and jsonb_typeof(${t.document} -> 'presentation') = 'object'
        and jsonb_typeof(${t.document} -> 'presentation' -> 'template') = 'object'
        and jsonb_typeof(${t.document} -> 'presentation' -> 'theme') = 'object'
        and ${t.document} -> 'presentation' -> 'template' ->> 'id' = ${t.templateId}
        and case
          when ${t.document} -> 'presentation' -> 'template' ->> 'version'
            ~ '^[1-9][0-9]*$'
          then (${t.document} -> 'presentation' -> 'template' ->> 'version')::integer
            = ${t.templateVersion}
          else false
        end
      ), false)`,
    ),
  ],
);

// An exposed URL remains owned by the item that first published there. The
// target is nullable so deleting the item keeps the path reserved while making
// it resolve to the same generic 404 as every other unavailable page.
export const publicUrlTombstones = pgTable(
  "public_url_tombstones",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    postId: uuid("post_id").references(() => posts.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("public_url_tombstones_blog_path_idx").on(t.blogId, t.path)],
);

// Immutable workspace template versions. Built-ins ship in code; only
// forked/AI-authored definitions need rows. A published document pins an exact
// version so a later edit never changes old pages by accident.
export const documentTemplates = pgTable(
  "document_templates",
  {
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    templateId: text("template_id").notNull(),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    definition: jsonb("definition").$type<TemplateDefinition>().notNull(),
    /**
     * How this look was authored, when it was authored rather than assembled.
     *
     * The definition is a render tree, and the assistant does not write render
     * trees: it writes a blueprint, which is compiled into one. Storing only
     * the output threw the source away, so changing a look afterwards meant
     * re-authoring it blind from compiled output. "Make the date bigger on my
     * recipe type" had no path at all.
     *
     * Nullable, and permanently so. Built-ins are compiled in code, a look
     * saved from a document was never authored as a blueprint, and every row
     * that predates this column has none. Absent means "this one is edited by
     * hand", not "this one is broken".
     */
    authoringSource: jsonb("authoring_source").$type<AuthoringSource>(),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    /**
     * Retiring a look hides it from the pickers; it never deletes the row.
     * Template versions are immutable and documents pin exact ones, so deleting
     * a version would leave documents pointing at nothing. Set on every version
     * of a template id, so a retired look stops being offered while the
     * documents already wearing it keep rendering.
     */
    retiredAt: timestamp("retired_at"),
  },
  (t) => [
    primaryKey({
      name: "document_templates_blog_template_version_pk",
      columns: [t.blogId, t.templateId, t.version],
    }),
    check("document_templates_version_positive", sql`${t.version} > 0`),
  ],
);

// Bearer capability links make collaboration possible without an account. The
// raw secret appears only in the URL fragment/client; the database stores its
// SHA-256 digest. A grant is scoped to one document and can be revoked.
export const documentCapabilityLinks = pgTable(
  "document_capability_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    role: text("role").notNull().default("viewer"),
    label: text("label"),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at"),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
  },
  (t) => [
    uniqueIndex("document_capability_links_token_hash_idx").on(t.tokenHash),
    index("document_capability_links_post_active_idx")
      .on(t.postId, t.createdAt)
      .where(sql`${t.revokedAt} is null`),
    check(
      "document_capability_links_role_valid",
      sql`${t.role} in ('viewer', 'commenter', 'editor')`,
    ),
  ],
);

// Durable discussion belongs to an item but is deliberately not part of the
// post row: it never enters Markdown, sync files, or public reader payloads.
// Deleting a post permanently removes its comments in the database, while a
// soft-deleted post keeps its discussion intact for restore.
export const itemComments = pgTable(
  "item_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references(
      (): AnyPgColumn => itemComments.id,
      { onDelete: "cascade" },
    ),
    body: text("body").notNull(),
    anchorField: itemCommentAnchorField("anchor_field"),
    anchorQuote: text("anchor_quote"),
    anchorStart: integer("anchor_start"),
    anchorEnd: integer("anchor_end"),
    /** Base64 Y.RelativePosition anchors; quote/offsets remain fallbacks. */
    anchorStartRelative: text("anchor_start_relative"),
    anchorEndRelative: text("anchor_end_relative"),
    authorUserId: uuid("author_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** display-name snapshot supplied by the authorized caller */
    authorName: text("author_name"),
    /** "human" | "ai" | "external_agent" */
    authorActorType: text("author_actor_type").notNull(),
    editedByUserId: uuid("edited_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    editedByActorType: text("edited_by_actor_type"),
    resolvedAt: timestamp("resolved_at"),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    resolvedByActorType: text("resolved_by_actor_type"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("item_comments_post_created_idx").on(t.postId, t.createdAt, t.id),
    index("item_comments_parent_created_idx").on(t.parentId, t.createdAt, t.id),
    index("item_comments_post_resolved_created_idx").on(
      t.postId,
      t.resolvedAt,
      t.createdAt,
    ),
    check("item_comments_body_not_blank", sql`length(btrim(${t.body})) > 0`),
    check(
      "item_comments_anchor_complete",
      sql`(
        (${t.anchorField} is null and ${t.anchorQuote} is null and
          ${t.anchorStart} is null and ${t.anchorEnd} is null)
        or
        (${t.anchorField} is not null and ${t.anchorQuote} is not null and
          length(btrim(${t.anchorQuote})) > 0)
      )`,
    ),
    check(
      "item_comments_anchor_offsets_valid",
      sql`(${t.anchorStart} is null or ${t.anchorStart} >= 0) and
        (${t.anchorEnd} is null or ${t.anchorEnd} >= 0) and
        (${t.anchorStart} is null or ${t.anchorEnd} is null or
          ${t.anchorEnd} >= ${t.anchorStart})`,
    ),
    check(
      "item_comments_actor_types_valid",
      sql`${t.authorActorType} in ('human', 'ai', 'external_agent') and
        (${t.editedByActorType} is null or
          ${t.editedByActorType} in ('human', 'ai', 'external_agent')) and
        (${t.resolvedByActorType} is null or
          ${t.resolvedByActorType} in ('human', 'ai', 'external_agent'))`,
    ),
    check(
      "item_comments_edit_actor_complete",
      sql`${t.editedByUserId} is null or ${t.editedByActorType} is not null`,
    ),
    check(
      "item_comments_resolution_complete",
      sql`(
        ${t.resolvedAt} is null and ${t.resolvedByUserId} is null and
          ${t.resolvedByActorType} is null
      ) or (
        ${t.resolvedAt} is not null and ${t.resolvedByActorType} is not null
      )`,
    ),
  ],
);

// Reader responses to poll nodes. One row per (post, poll field, responder);
// re-voting updates the row. The responder key is the signed-in user id or an
// anonymous cookie value, so results stay one-per-reader without requiring an
// account. Values are the selected option labels from the document's own
// options rows. Responses are reader data, deliberately outside the document
// snapshot: editing the poll never rewrites history, and deleting the post
// cascades the votes away.
export const documentResponses = pgTable(
  "document_responses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    fieldId: text("field_id").notNull(),
    responderKey: text("responder_key").notNull(),
    /** display-name snapshot for signed-in responders; null for anonymous */
    responderName: text("responder_name"),
    values: jsonb("values").$type<string[]>().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("document_responses_one_per_responder_idx").on(
      t.postId,
      t.fieldId,
      t.responderKey,
    ),
    index("document_responses_post_field_idx").on(t.postId, t.fieldId),
    check(
      "document_responses_responder_not_blank",
      sql`length(btrim(${t.responderKey})) > 0`,
    ),
  ],
);

// Idempotency for sync creates: a create carries a client-generated
// Idempotency-Key so an ambiguous response (the POST committed but the reply was
// lost) can be retried without duplicating the post or folder. The row is
// claimed first (resultId null) and updated with the created id, so even
// concurrent retries with the same key produce exactly one item. Keyed per
// workspace so keys never collide across tenants.
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id),
    key: text("key").notNull(),
    /** "post" | "folder" once known */
    resultKind: text("result_kind"),
    /** the created item's id; null while the create is still in flight */
    resultId: uuid("result_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    primaryKey({
      name: "idempotency_keys_pk",
      columns: [t.blogId, t.key],
    }),
  ],
);

// Realtime co-editing: the append log of Yjs document updates for a post.
// Clients POST their local CRDT updates here and long-poll for others' by
// sequence, so two people editing the same post converge without a websocket
// server (the same serverless long-poll shape as the sync change cursor). The
// `seq` is a global monotonic cursor; a reader asks for everything after the
// last seq it applied. Updates are stored base64-encoded (they are small
// binary diffs). Compaction collapses the log into one equivalent snapshot past
// a threshold (maybeCompactCollab in collab.ts), so an active post's log stays
// bounded.
export const collabUpdates = pgTable(
  "collab_updates",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id),
    /** base64 of a Yjs update (Y.encodeStateAsUpdate / update event) */
    update: text("update").notNull(),
    /**
     * The log GENERATION this row belongs to. Retiring a stale between-sessions
     * log bumps collab_state.epoch; rows from a retired epoch are ignored by the
     * relay (never deleted, so no orphaned delta), and an append fenced on an old
     * epoch is rejected. Verified by scripts/verify-collaboration-epoch.ts.
     */
    epoch: integer("epoch").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("collab_updates_post_seq_idx").on(t.postId, t.seq)],
);

// Per-post co-editing generation + body provenance, so a log left stale between
// sessions cannot overwrite an out-of-band body write (hole 2). `epoch` is the
// current log generation; `materializedRevision` is the posts.revision the log
// last wrote into posts.body (a collab autosave / session-end materialize). On
// the catch-up GET, when no session is live, the log has been quiescent, and
// posts.revision has moved past materializedRevision, the epoch is bumped
// (single-writer upsert CAS) and the next editor reseeds from posts.body instead
// of replaying the stale log. See the hole-2 plan for the full race analysis.
export const collabState = pgTable("collab_state", {
  mutationVersion: bigint("mutation_version", { mode: "number" }).notNull().default(0),
  postId: uuid("post_id")
    .primaryKey()
    .references(() => posts.id),
  epoch: integer("epoch").notNull().default(0),
  /** Complete Yjs update generated from the canonical document at epoch start. */
  baselineUpdate: text("baseline_update"),
  /** posts.revision used to generate baselineUpdate. */
  baselineRevision: bigint("baseline_revision", { mode: "number" }),
  materializedRevision: bigint("materialized_revision", { mode: "number" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Ephemeral presence for co-editing: who is in a post right now and where
// their cursor is. Rows are upserted on a heartbeat and treated as stale
// after a short window; nothing here is durable state.
export const collabPresence = pgTable(
  "collab_presence",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id),
    /** the editor client's random per-tab id */
    clientId: text("client_id").notNull(),
    userName: text("user_name").notNull(),
    /** display color for the cursor caret */
    color: text("color").notNull(),
    /** Base64 y-protocols Awareness update for cursor and selection state. */
    awareness: text("awareness"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.clientId] }),
    index("collab_presence_post_idx").on(t.postId, t.updatedAt),
  ],
);

// ---------------------------------------------------------------------------
// Reading: feed connections, receipts, provenance, read state, holds, jobs.
//
// Everything below is a sidecar to ordinary items. An imported article is a
// posts row like any other (kind bookmark, origin "feed"); these tables say
// where it came from, why it is still here, who has read it, and what work is
// pending for it. Deleting a post cascades its sidecars; deleting a sidecar
// never touches a post. docs/reading-architecture.md is the overview.
// ---------------------------------------------------------------------------

/**
 * One feed subscription, owned by exactly one source folder. The folder is an
 * ordinary bookmarks-mode subfolder; this row is what makes it a source.
 */
export const feedConnections = pgTable(
  "feed_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id),
    folderId: uuid("folder_id")
      .notNull()
      .references(() => folders.id),
    /** The URL actually fetched. May carry a private token: display through
     * `redactedEndpoint`, never log it, never put it in a prompt. */
    endpointUrl: text("endpoint_url").notNull(),
    /** Credential-free normalized identity used for one-per-workspace. */
    endpointKey: text("endpoint_key").notNull(),
    /** "rss" | "atom" | "jsonfeed" once known */
    feedFormat: text("feed_format"),
    publisherTitle: text("publisher_title"),
    siteUrl: text("site_url"),
    /** The subject whose tab this source feeds; null means no channel. */
    channel: text("channel"),
    /** When the channel was last decided, by placement or by the owner. Null
     * means nothing has decided yet, which is the only state a poll fills. */
    channelPlacedAt: timestamp("channel_placed_at"),
    /** "active" | "paused" | "detached" */
    state: text("state").notNull().default("active"),
    /** Health vocabulary from the plan; "checking" until the first fetch. */
    health: text("health").notNull().default("checking"),
    healthDetail: text("health_detail"),
    etag: text("etag"),
    lastModified: text("last_modified"),
    lastCheckedAt: timestamp("last_checked_at"),
    lastSuccessAt: timestamp("last_success_at"),
    lastImportAt: timestamp("last_import_at"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    nextCheckAt: timestamp("next_check_at"),
    /** null inherits blogs.readingRetentionDays; 0 means until deleted */
    retentionDays: integer("retention_days"),
    /** Entries whose title or text contains one of these never become items. */
    mutedKeywords: text("muted_keywords").array().notNull().default(sql`'{}'::text[]`),
    /** Adaptive cadence: halves when a check brings news, stretches when it does not, within bounds. */
    pollIntervalMinutes: integer("poll_interval_minutes").notNull().default(30),
    /** Where the publisher now serves the feed, when a check followed a permanent redirect; offered, never adopted silently. */
    movedToUrl: text("moved_to_url"),
    initialImportLimit: integer("initial_import_limit").notNull().default(100),
    policyVersion: integer("policy_version").notNull().default(1),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("feed_connections_blog_endpoint_idx")
      .on(t.blogId, t.endpointKey)
      .where(sql`${t.deletedAt} is null and ${t.state} <> 'detached'`),
    // One active feed per source folder (V1 rule).
    uniqueIndex("feed_connections_folder_active_idx")
      .on(t.folderId)
      .where(sql`${t.deletedAt} is null and ${t.state} <> 'detached'`),
    index("feed_connections_due_idx")
      .on(t.nextCheckAt)
      .where(sql`${t.deletedAt} is null and ${t.state} = 'active'`),
    check(
      "feed_connections_state_valid",
      sql`${t.state} in ('active', 'paused', 'detached')`,
    ),
    check(
      "feed_connections_health_valid",
      sql`${t.health} in ('healthy', 'checking', 'stale', 'failing', 'rate_limited', 'moved', 'auth_required', 'unsupported', 'degraded', 'disabled')`,
    ),
    check(
      "feed_connections_retention_valid",
      sql`${t.retentionDays} is null or ${t.retentionDays} >= 0`,
    ),
  ],
);

/**
 * One row per (connection, feed entry) ever seen. This is the idempotency
 * and retention ledger: a retransmitted entry updates lastSeenAt and nothing
 * else; an expired entry keeps its row as the tombstone that stops the next
 * poll from importing it again.
 */
export const feedReceipts = pgTable(
  "feed_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => feedConnections.id, { onDelete: "cascade" }),
    blogId: uuid("blog_id").notNull(),
    /** Stable external entry identity; see feed-identity.ts. */
    externalKey: text("external_key").notNull(),
    postId: uuid("post_id").references(() => posts.id, { onDelete: "set null" }),
    firstImportedAt: timestamp("first_imported_at").defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
    contentHash: text("content_hash"),
    /** Retention lease: null means no automatic expiry. */
    expiresAt: timestamp("expires_at"),
    /** Tombstone: automatic cleanup removed the item at this time. */
    expiredAt: timestamp("expired_at"),
    /** "active" | "expired" | "detached" */
    status: text("status").notNull().default("active"),
  },
  (t) => [
    uniqueIndex("feed_receipts_connection_key_idx").on(
      t.connectionId,
      t.externalKey,
    ),
    index("feed_receipts_post_idx").on(t.postId),
    index("feed_receipts_expiry_idx")
      .on(t.blogId, t.expiresAt)
      .where(sql`${t.status} = 'active' and ${t.expiresAt} is not null`),
    check(
      "feed_receipts_status_valid",
      sql`${t.status} in ('active', 'expired', 'detached')`,
    ),
  ],
);

/**
 * Publisher facts about an imported item, kept beside the document rather
 * than inside it so a person's own title or folder changes never rewrite
 * what the publisher said.
 */
export const readingProvenance = pgTable(
  "reading_provenance",
  {
    postId: uuid("post_id")
      .primaryKey()
      .references(() => posts.id, { onDelete: "cascade" }),
    blogId: uuid("blog_id").notNull(),
    connectionId: uuid("connection_id").references(() => feedConnections.id, {
      onDelete: "set null",
    }),
    publisherTitle: text("publisher_title").notNull(),
    publisherName: text("publisher_name"),
    authors: text("authors")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    /** The feed entry's own permalink. */
    permalink: text("permalink"),
    /** The link the entry points at, when it is not the permalink. */
    externalUrl: text("external_url"),
    /** Tracking parameters stripped; identity hint, not proof. */
    canonicalUrl: text("canonical_url"),
    /** Set at import when an earlier live feed item in this workspace already carries the same canonical link; lists hide it. */
    duplicateOfPostId: uuid("duplicate_of_post_id"),
    /** One representative image: an enclosure, a Media RSS element, the first
     * picture in the body the feed sent, or the page's own social card. */
    imageUrl: text("image_url"),
    /** When the page behind the link was asked for a picture. Set whether or
     * not one was found, so a page with none is asked exactly once. */
    imageCheckedAt: timestamp("image_checked_at"),
    publishedAt: timestamp("published_at"),
    sourceUpdatedAt: timestamp("source_updated_at"),
    /** "full" | "excerpt" | "metadata": what the feed actually supplied. */
    availability: text("availability").notNull(),
    language: text("language"),
    /** Hash of the normalized source content this item currently shows. */
    sourceHash: text("source_hash").notNull(),
    normalizationVersion: integer("normalization_version").notNull().default(1),
    capturedAt: timestamp("captured_at").defaultNow().notNull(),
    revisionCount: integer("revision_count").notNull().default(1),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("reading_provenance_blog_published_idx").on(t.blogId, t.publishedAt),
    index("reading_provenance_canonical_idx").on(t.blogId, t.canonicalUrl),
    index("reading_provenance_duplicate_idx").on(t.blogId, t.duplicateOfPostId),
    check(
      "reading_provenance_availability_valid",
      sql`${t.availability} in ('full', 'excerpt', 'metadata')`,
    ),
  ],
);

/**
 * Immutable capture of one source version. The item's document is what a
 * reader sees; a revision is what a citation can pin to when the publisher
 * changes the text later.
 */
export const readingSourceRevisions = pgTable(
  "reading_source_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    sourceHash: text("source_hash").notNull(),
    title: text("title").notNull(),
    bodyMarkdown: text("body_markdown").notNull(),
    availability: text("availability").notNull(),
    capturedAt: timestamp("captured_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("reading_source_revisions_post_hash_idx").on(
      t.postId,
      t.sourceHash,
    ),
    index("reading_source_revisions_post_idx").on(t.postId, t.capturedAt),
  ],
);

/** Per-person read state. Absent row means unread. */
export const readingReadState = pgTable(
  "reading_read_state",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    /** null after an explicit Mark unread; a row with null is still unread */
    readAt: timestamp("read_at"),
    readRevisionId: uuid("read_revision_id"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.postId] }),
    index("reading_read_state_post_idx").on(t.postId),
  ],
);

/**
 * Why an imported item may not be cleaned up. Independently addressable:
 * removing one reason never removes another, and cleanup checks the whole
 * set at commit time, not a cached flag.
 */
export const retentionHolds = pgTable(
  "retention_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    blogId: uuid("blog_id").notNull(),
    reason: text("reason").notNull(),
    /** The originating object, so the hold can be found and released with it. */
    sourceId: text("source_id").notNull().default(""),
    /** Pinned source revision for evidentiary holds. */
    revisionId: uuid("revision_id"),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    /** Leases only; durable user work never expires on its own. */
    expiresAt: timestamp("expires_at"),
    releasedAt: timestamp("released_at"),
  },
  (t) => [
    uniqueIndex("retention_holds_active_idx")
      .on(t.postId, t.reason, t.sourceId)
      .where(sql`${t.releasedAt} is null`),
    index("retention_holds_blog_idx").on(t.blogId, t.postId),
    check(
      "retention_holds_reason_valid",
      sql`${t.reason} in ('manual_save', 'starred', 'keep', 'comment', 'reference', 'keep_summary', 'proposal_lease', 'processing_lease', 'used_in_work')`,
    ),
  ],
);

/**
 * Durable bounded work. A request handler enqueues; a bounded runner leases
 * and executes; effects are idempotent so at-least-once is safe. Nothing here
 * polls on its own: the runner is invoked by requests and by the owner.
 */
export const readingJobs = pgTable(
  "reading_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id").notNull(),
    kind: text("kind").notNull(),
    /** Idempotency: kind + target + version. A queued duplicate is a no-op. */
    opKey: text("op_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    /** "queued" | "running" | "done" | "failed" | "dead" | "cancelled" */
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    leaseUntil: timestamp("lease_until"),
    leaseOwner: text("lease_owner"),
    runAfter: timestamp("run_after").defaultNow().notNull(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => [
    uniqueIndex("reading_jobs_open_op_idx")
      .on(t.blogId, t.opKey)
      .where(sql`${t.status} in ('queued', 'running')`),
    index("reading_jobs_runnable_idx")
      .on(t.runAfter)
      .where(sql`${t.status} = 'queued'`),
    check(
      "reading_jobs_status_valid",
      sql`${t.status} in ('queued', 'running', 'done', 'failed', 'dead', 'cancelled')`,
    ),
  ],
);

/**
 * One embedding per item, for semantic retrieval over retained reading.
 * Stored as a plain real[] with unit length, so cosine similarity is a dot
 * product in SQL and no extension is required; a pgvector index is a later
 * change to this one table, not to the retrieval contract. text_hash makes
 * re-indexing idempotent: unchanged text is never sent to a provider twice.
 */
export const readingEmbeddings = pgTable(
  "reading_embeddings",
  {
    postId: uuid("post_id")
      .primaryKey()
      .references(() => posts.id, { onDelete: "cascade" }),
    blogId: uuid("blog_id").notNull(),
    model: text("model").notNull(),
    dims: integer("dims").notNull(),
    vector: real("vector").array().notNull(),
    textHash: text("text_hash").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [index("reading_embeddings_blog_idx").on(t.blogId)],
);

/**
 * Model-written text for a Summary, cached by the set of member articles it
 * was written from. Regenerated only when the membership changes, so a
 * folder view never pays for a model call twice for the same grouping.
 */
export const readingSummaryTexts = pgTable(
  "reading_summary_texts",
  {
    clusterKey: text("cluster_key").primaryKey(),
    blogId: uuid("blog_id").notNull(),
    model: text("model").notNull(),
    text: text("text").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("reading_summary_texts_blog_idx").on(t.blogId)],
);

/** A saved reading search: a query that behaves like a feed, with an unread count. */
export const readingSavedSearches = pgTable(
  "reading_saved_searches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    query: text("query").notNull(),
    /** "" means every reading folder the person can see. */
    folderPath: text("folder_path").notNull().default(""),
    /** Alert: new matches are kept and lead the daily digest. */
    notify: boolean("notify").notNull().default(false),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("reading_saved_searches_blog_idx").on(t.blogId)],
);

// Retained legacy table for GitHub installation/backup data. Runtime integration
// was retired; keep this schema and existing rows without reading or deleting them.
export const githubInstallations = pgTable(
  "github_installations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    /** The GitHub account the app is installed on. */
    accountLogin: text("account_login").notNull(),
    /** "User" | "Organization" */
    accountType: text("account_type").notNull(),
    /** "all" | "selected" */
    repositorySelection: text("repository_selection").notNull(),
    /** The GitHub login that completed the setup. */
    connectedByLogin: text("connected_by_login"),
    connectedByUserId: uuid("connected_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Backup target and cadence (item 2). Null until chosen. */
    backupRepository: text("backup_repository"),
    backupBranch: text("backup_branch"),
    /** "off" | "hourly" | "daily" | "weekly" */
    backupSchedule: text("backup_schedule").notNull().default("off"),
    backupLastRunAt: timestamp("backup_last_run_at"),
    backupLastStatus: text("backup_last_status"),
    backupLastDetail: text("backup_last_detail"),
    backupLastCommit: text("backup_last_commit"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("github_installations_blog_idx").on(t.blogId)],
);

// Where a workspace speaks when nothing is calling in: Apprise-style
// notification URLs (ntfy, Discord, Slack, Telegram, Pushover, a JSON
// endpoint, or a self-hosted Apprise API) and plain outgoing webhooks. The
// URL carries its own credential, as Apprise URLs do, so it is shown masked
// and never leaves the server except toward the service it names.
export const notificationChannels = pgTable(
  "notification_channels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    /** "apprise" for a known scheme, "webhook" for a plain https endpoint */
    kind: text("kind").notNull(),
    url: text("url").notNull(),
    label: text("label").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Which events reach this channel; empty means all. */
    events: jsonb("events").$type<string[]>().notNull().default([]),
    lastUsedAt: timestamp("last_used_at"),
    lastStatus: text("last_status"),
    lastDetail: text("last_detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("notification_channels_blog_idx").on(t.blogId)],
);

// ---------------------------------------------------------------------------
// The home page as a news front page: shared, derived facts once per
// workspace, personal state once per person. None of this edits a document.

/**
 * A Summary, materialized. The grouping rule is the same one the reading
 * views use; what this table adds is identity that survives members
 * joining (stable_key is the oldest member's id), a coverage revision that
 * moves only when a non-duplicate member joins or leaves, and the evidence
 * hash the cached text was written against, so a line based on old
 * evidence can say so instead of pretending.
 */
export const readingSummaries = pgTable(
  "reading_summaries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id").notNull(),
    stableKey: text("stable_key").notNull(),
    memberIds: uuid("member_ids").array().notNull(),
    coverageRevision: integer("coverage_revision").notNull().default(1),
    evidenceHash: text("evidence_hash").notNull(),
    headline: text("headline").notNull(),
    text: text("text"),
    textModel: text("text_model"),
    textEvidenceHash: text("text_evidence_hash"),
    topicIds: text("topic_ids").array().notNull().default(sql`ARRAY[]::text[]`),
    sourceNames: text("source_names").array().notNull().default(sql`ARRAY[]::text[]`),
    representativePostId: uuid("representative_post_id"),
    imageUrl: text("image_url"),
    firstAt: timestamp("first_at").notNull(),
    latestAt: timestamp("latest_at").notNull(),
    /** Set when this Summary merged into another; readers follow the pointer. */
    retiredInto: uuid("retired_into"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    // Live rows only: a retired row keeps its key for history without
    // blocking the key from coming back when a story regroups later.
    uniqueIndex("reading_summaries_blog_key_idx").on(t.blogId, t.stableKey).where(sql`retired_into is null`),
    index("reading_summaries_blog_latest_idx").on(t.blogId, t.latestAt),
  ],
);

/** Cross-source views: a saved search, a source folder, or a derived cluster of the embedded corpus. */
export const readingTopics = pgTable(
  "reading_topics",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blogId: uuid("blog_id").notNull(),
    label: text("label").notNull(),
    /** "search" | "source" | "derived" */
    kind: text("kind").notNull(),
    /** The saved search id or folder path this stands for; null for derived. */
    ref: text("ref"),
    centroid: real("centroid").array(),
    memberCount: integer("member_count").notNull().default(0),
    position: integer("position").notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [index("reading_topics_blog_idx").on(t.blogId)],
);

/** Per person: the coverage revision they have seen, and whether they hid the Summary. */
export const readingSummaryState = pgTable(
  "reading_summary_state",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    summaryId: uuid("summary_id")
      .notNull()
      .references(() => readingSummaries.id, { onDelete: "cascade" }),
    seenRevision: integer("seen_revision").notNull().default(0),
    hiddenAt: timestamp("hidden_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.summaryId] })],
);

/** The whole taste profile: explicit, listed in Settings, deleted by undo. */
export const readingPreferences = pgTable(
  "reading_preferences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blogId: uuid("blog_id")
      .notNull()
      .references(() => blogs.id, { onDelete: "cascade" }),
    /** "topic_more" | "topic_less" | "source_less" | "source_hidden" | "article_hidden" */
    kind: text("kind").notNull(),
    /** A topic id or a source folder path. */
    target: text("target").notNull(),
    label: text("label").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("reading_preferences_unique_idx").on(t.userId, t.blogId, t.kind, t.target), index("reading_preferences_user_blog_idx").on(t.userId, t.blogId)],
);

/**
 * Every version a write replaced.
 *
 * A row here is the document as it stood BEFORE some write superseded it, with
 * the identity of the write that did so. Storing the superseded version rather
 * than the new one is what makes a truncation recoverable: the moment anything
 * shortens a document, the longer text is written here first, in the same
 * statement, so a write can never destroy the text it replaced.
 *
 * It also records events that are not ordinary saves. When the collaborative
 * baseline rotates and a retired editing session's text is about to be
 * discarded, that text lands here as `collab.rotate`, because an event that
 * decides what a document contains belongs in the document's history whether
 * or not it went through the editor.
 *
 * Bounded by design: an ordinary keystroke-by-keystroke autosave records at
 * most one version every two minutes per writer, while any shrink always
 * records, and the newest versions per item are kept.
 */
export const postRevisions = pgTable(
  "post_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    blogId: uuid("blog_id").notNull(),
    /** The revision of the version stored here, not of the write that replaced it. */
    revision: bigint("revision", { mode: "number" }),
    document: jsonb("document").$type<DocumentSnapshot>().notNull(),
    title: text("title"),
    bodyLength: integer("body_length").notNull().default(0),
    /** How many characters the replacing write removed; 0 when it grew. */
    shrankBy: integer("shrank_by").notNull().default(0),
    supersededByRevision: bigint("superseded_by_revision", { mode: "number" }),
    supersededByAction: text("superseded_by_action").notNull(),
    supersededByActorType: text("superseded_by_actor_type").notNull(),
    supersededByActorUserId: uuid("superseded_by_actor_user_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("post_revisions_post_idx").on(t.postId, t.createdAt), index("post_revisions_blog_idx").on(t.blogId, t.createdAt)],
);
