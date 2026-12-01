import { folderAgentAllowsTool, ROOT_TEMPLATE_AGENT_TOOLS, insideAgentFolder, validFolderAgentPath } from "./folder-agent-boundary";
import { documentAssetSchema, type DocumentAsset } from "@/lib/documents/model";
// Server-only durable approval service for cloud-assistant workspace writes.

import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { auditCteFrom, auditInsertQuery } from "@/lib/audit";
import { db, executeAtomicBatch } from "@/lib/db/client";
import { aiWriteProposals } from "@/lib/db/schema";
import {
  DURABLE_PROPOSAL_TOOLS,
  MAX_WRITE_PROPOSAL_TTL_MS,
  WRITE_PROPOSAL_TTL_MS,
  validateWorkspaceWriteProposal,
  requiresFrozenPreview,
  workspaceWriteProposalSummary,
  type WriteProposalValidationError,
} from "@/lib/ai/write-proposal-policy";
import {
  describeFrozenPreview,
  driftedItems,
  type FrozenProposalPreview,
} from "@/lib/ai/write-proposal-preview";
import { WORKSPACE_TOOL_DEFINITIONS, type WorkspaceToolName } from "@/lib/ai/tools";
import { runWorkspaceToolForSession } from "@/lib/mcp/tools";
import { getBlogEditRecord } from "@/lib/store";
import { validateFolderMoveReview } from "@/lib/vault/folder-move-review";
import { executeApprovedFolderMove, previewFolderMoveCommand, type ApprovedFolderMove } from "@/lib/vault/folder-move-command.server";
import { executeApprovedFolderTrash, previewFolderTrashCommand, validFolderTrashReview } from "@/lib/vault/folder-trash-command.server";
import { VaultFolderTrashConflict } from "@/sync/engine/store";

export type WorkspaceWriteProposalActor = {
  folderAgentPath?: string;
  approvedFolderMove?: ApprovedFolderMove;
  receiptOnly?: boolean;
  sub: string;
  userId: string | null;
  handle: string;
  connectionId?: string;
  runId?: string;
  actorType?: "human" | "ai" | "external_agent";
};

type WorkspaceWriteProposalStatus =
  | "pending"
  | "executing"
  | "completed"
  | "denied"
  | "failed";

export class ClosedWorkspaceWriteProposalError extends Error {
  constructor() { super("This proposal has already been reviewed or expired."); }
}

export type WorkspaceWriteProposalPreview = {
  id: string;
  kind: "workspace";
  status: "pending";
  tool: WorkspaceToolName;
  title: string;
  summary: string;
  arguments: Record<string, unknown>;
  createdAt: string;
  expiresAt: string;
};

export type AssistantProposalReceipt = {
  proposalId: string;
  kind: "workspace" | "outbound_mcp";
  tool: string;
  status: "completed";
  text: string;
  output: Record<string, unknown>;
  completedAt: string;
  connection?: { id: string; name: string };
};

type WorkspaceWriteReceipt = AssistantProposalReceipt & {
  kind: "workspace";
  tool: WorkspaceToolName;
};

export type StoredWorkspaceWriteProposal = {
  id: string;
  blogId: string;
  actorUserId: string;
  proposalKind: "workspace" | "outbound_mcp";
  connectionId: string | null;
  toolName: string;
  arguments: Record<string, unknown>;
  metadata: Record<string, unknown> | null;
  status: WorkspaceWriteProposalStatus;
  receipt?: AssistantProposalReceipt | null;
  failureCode?: string | null;
  createdAt: Date;
  expiresAt: Date;
};

export type WorkspaceWriteProposalBinding = {
  blogId: string;
  actorUserId: string;
};
export type FolderMoveApproval = { reviewedPlanHash: string; accessAcknowledged: boolean };

export type WorkspaceWriteProposalRepository = {
  create(proposal: StoredWorkspaceWriteProposal): Promise<void>;
  get(
    id: string,
    binding: WorkspaceWriteProposalBinding,
  ): Promise<StoredWorkspaceWriteProposal | null>;
  claim(
    id: string,
    binding: WorkspaceWriteProposalBinding,
    now: Date,
    folderApproval?: FolderMoveApproval,
  ): Promise<StoredWorkspaceWriteProposal | null>;
  deny(id: string, binding: WorkspaceWriteProposalBinding, now: Date): Promise<boolean>;
  state(
    id: string,
    binding: WorkspaceWriteProposalBinding,
  ): Promise<Pick<
    StoredWorkspaceWriteProposal,
    "status" | "expiresAt" | "receipt" | "failureCode"
  > | null>;
  complete(
    id: string,
    binding: WorkspaceWriteProposalBinding,
    receipt: AssistantProposalReceipt,
    now: Date,
  ): Promise<void>;
  fail(
    id: string,
    binding: WorkspaceWriteProposalBinding,
    failureCode: string,
    now: Date,
  ): Promise<void>;
};

type WorkspaceRecord = {
  id: string;
  handle: string;
  ownerId: string | null;
};

export type WorkspaceWriteProposalDependencies = {
  resolveFolderMove?(actor: WorkspaceWriteProposalActor, requested: { source: string; destination: string }): Promise<import("@/lib/ai/write-proposal-preview").FrozenFolderMovePreview>;
  resolveFolderTrash?: typeof previewFolderTrashCommand;
  repository: WorkspaceWriteProposalRepository;
  resolveWorkspace(handle: string): Promise<WorkspaceRecord | null>;
  execute(
    name: WorkspaceToolName,
    args: Record<string, unknown>,
    actor: WorkspaceWriteProposalActor,
  ): Promise<{
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  }>;
  now(): Date;
  randomId(): string;
  /**
   * What the named items are, right now, for the frozen preview and for the
   * drift check at approval. Injected so the proposal layer does not have to
   * know how items are stored, and so a test can move the world underneath an
   * approval without a database.
   */
  resolveItems(
    handle: string,
    ids: readonly string[],
    actor?: WorkspaceWriteProposalActor,
  ): Promise<
    Map<string, { title: string; folderPath: string; visibility: "public" | "private"; revision: string | number | null; assets?: DocumentAsset[] }>
  >;
};

type WorkspaceWriteProposalDecision =
  | { status: "completed"; receipt: WorkspaceWriteReceipt }
  | { status: "denied"; proposalId: string }
  | { status: "ambiguous"; proposalId: string; message: string }
  | { status: "expired" | "already_used" | "not_found"; proposalId: string }
  | { status: "failed"; proposalId: string; message: string };

function proposalAudit(
  actorUserId: string,
  actionName: string,
  proposalId: string,
  summary: string,
  proposedActorType: "human" | "ai" | "external_agent" = "ai",
) {
  return {
    actorUserId,
    actorType: actionName === "ai.write_proposed" ? proposedActorType : "human" as const,
    actionName,
    targetType: "mode" as const,
    targetId: proposalId,
    inputSummary: summary,
  };
}

function requireDatabase() {
  if (!db) throw new Error("AI write proposals need a configured database.");
  return db;
}

async function selectStoredProposal(
  id: string,
  binding: WorkspaceWriteProposalBinding,
): Promise<StoredWorkspaceWriteProposal | null> {
  const database = requireDatabase();
  const [row] = await database
    .select()
    .from(aiWriteProposals)
    .where(
      and(
        eq(aiWriteProposals.id, id),
        eq(aiWriteProposals.blogId, binding.blogId),
        eq(aiWriteProposals.actorUserId, binding.actorUserId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    blogId: row.blogId,
    actorUserId: row.actorUserId,
    proposalKind: row.proposalKind as "workspace" | "outbound_mcp",
    connectionId: row.connectionId,
    toolName: row.toolName,
    arguments: row.arguments,
    metadata: row.metadata,
    status: row.status as WorkspaceWriteProposalStatus,
    receipt: row.receipt as AssistantProposalReceipt | null,
    failureCode: row.failureCode,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}

export const databaseWorkspaceWriteProposalRepository: WorkspaceWriteProposalRepository = {
  async create(proposal) {
    await executeAtomicBatch((database) => [
      database.insert(aiWriteProposals).values({
        id: proposal.id,
        blogId: proposal.blogId,
        actorUserId: proposal.actorUserId,
        proposalKind: proposal.proposalKind,
        connectionId: proposal.connectionId,
        toolName: proposal.toolName,
        arguments: proposal.arguments,
        metadata: proposal.metadata,
        status: "pending",
        createdAt: proposal.createdAt,
        expiresAt: proposal.expiresAt,
      }),
      auditInsertQuery(
        proposalAudit(
          proposal.actorUserId,
          "ai.write_proposed",
          proposal.id,
          proposal.toolName,
          proposal.metadata?.agentActorType === "human" ? "human" : proposal.metadata?.agentActorType === "external_agent" ? "external_agent" : "ai",
        ),
        database,
      ),
    ] as const);
  },

  get(id, binding) {
    return selectStoredProposal(id, binding);
  },

  async claim(id, binding, now, folderApproval) {
    const database = requireDatabase();
    const changed = database
      .update(aiWriteProposals)
      .set({ status: "executing", decidedAt: now,
        ...(folderApproval ? {metadata:sql`coalesce(${aiWriteProposals.metadata}, '{}'::jsonb) || ${JSON.stringify({folderMoveApproval:folderApproval})}::jsonb`} : {}) })
      .where(
        and(
          eq(aiWriteProposals.id, id),
          eq(aiWriteProposals.blogId, binding.blogId),
          eq(aiWriteProposals.actorUserId, binding.actorUserId),
          eq(aiWriteProposals.status, "pending"),
          gt(aiWriteProposals.expiresAt, now),
          ...(folderApproval ? [sql`${aiWriteProposals.metadata}->'preview'->>'reviewedPlanHash' = ${folderApproval.reviewedPlanHash}`] : []),
        ),
      )
      .returning({ id: aiWriteProposals.id });
    const audit = auditCteFrom(
      proposalAudit(binding.actorUserId, "ai.write_approved", id, "approved"),
      "changed",
      sql`changed.id::text`,
    );
    const result = await database.execute(sql`
      WITH changed AS ${changed}, audit AS (${audit})
      SELECT id FROM changed
    `);
    if (!(result.rows[0] as { id?: string } | undefined)?.id) return null;
    return selectStoredProposal(id, binding);
  },

  async deny(id, binding, now) {
    const database = requireDatabase();
    const changed = database
      .update(aiWriteProposals)
      .set({ status: "denied", decidedAt: now })
      .where(
        and(
          eq(aiWriteProposals.id, id),
          eq(aiWriteProposals.blogId, binding.blogId),
          eq(aiWriteProposals.actorUserId, binding.actorUserId),
          eq(aiWriteProposals.status, "pending"),
          gt(aiWriteProposals.expiresAt, now),
        ),
      )
      .returning({ id: aiWriteProposals.id });
    const audit = auditCteFrom(
      proposalAudit(binding.actorUserId, "ai.write_denied", id, "denied"),
      "changed",
      sql`changed.id::text`,
    );
    const result = await database.execute(sql`
      WITH changed AS ${changed}, audit AS (${audit})
      SELECT id FROM changed
    `);
    return Boolean((result.rows[0] as { id?: string } | undefined)?.id);
  },

  async state(id, binding) {
    const proposal = await this.get(id, binding);
    return proposal
      ? {
          status: proposal.status,
          expiresAt: proposal.expiresAt,
          receipt: proposal.receipt,
          failureCode: proposal.failureCode,
        }
      : null;
  },

  async complete(id, binding, receipt, now) {
    const database = requireDatabase();
    const changed = database
      .update(aiWriteProposals)
      .set({ status: "completed", receipt, completedAt: now })
      .where(
        and(
          eq(aiWriteProposals.id, id),
          eq(aiWriteProposals.blogId, binding.blogId),
          eq(aiWriteProposals.actorUserId, binding.actorUserId),
          eq(aiWriteProposals.status, "executing"),
        ),
      )
      .returning({ id: aiWriteProposals.id });
    const audit = auditCteFrom(
      proposalAudit(binding.actorUserId, "ai.write_completed", id, receipt.tool),
      "changed",
      sql`changed.id::text`,
    );
    const result = await database.execute(sql`
      WITH changed AS ${changed}, audit AS (${audit})
      SELECT id FROM changed
    `);
    if (!(result.rows[0] as { id?: string } | undefined)?.id) {
      throw new Error("The approved write could not record its receipt.");
    }
  },

  async fail(id, binding, failureCode, now) {
    const database = requireDatabase();
    const changed = database
      .update(aiWriteProposals)
      .set({ status: "failed", failureCode, completedAt: now })
      .where(
        and(
          eq(aiWriteProposals.id, id),
          eq(aiWriteProposals.blogId, binding.blogId),
          eq(aiWriteProposals.actorUserId, binding.actorUserId),
          eq(aiWriteProposals.status, "executing"),
        ),
      )
      .returning({ id: aiWriteProposals.id });
    const audit = auditCteFrom(
      proposalAudit(binding.actorUserId, "ai.write_failed", id, failureCode),
      "changed",
      sql`changed.id::text`,
    );
    await database.execute(sql`
      WITH changed AS ${changed}, audit AS (${audit})
      SELECT id FROM changed
    `);
  },
};

const defaultDependencies: WorkspaceWriteProposalDependencies = {
  repository: databaseWorkspaceWriteProposalRepository,
  resolveWorkspace: getBlogEditRecord,
  execute: async (name, args, actor) => {
    if (name === "trash_folder_tree") {
      const result = await executeApprovedFolderTrash(actor, args);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    }
    if (name !== "move_folder_tree") return runWorkspaceToolForSession(name, args, actor);
    const result = await executeApprovedFolderMove(actor, args, actor.approvedFolderMove);
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  },
  resolveFolderMove: previewFolderMoveCommand,
  resolveFolderTrash: previewFolderTrashCommand,
  now: () => new Date(),
  randomId: randomUUID,
  resolveItems: resolveProposalItems,
};

async function proposalBinding(
  actor: WorkspaceWriteProposalActor,
  dependencies: WorkspaceWriteProposalDependencies,
): Promise<{
  binding: WorkspaceWriteProposalBinding;
  workspace: WorkspaceRecord;
} | null> {
  if (!actor.userId) return null;
  const workspace = await dependencies.resolveWorkspace(actor.handle);
  if (!workspace || workspace.ownerId !== actor.userId) return null;
  return {
    binding: { blogId: workspace.id, actorUserId: actor.userId },
    workspace,
  };
}

function recoverable(proposal: StoredWorkspaceWriteProposal): boolean {
  return proposal.metadata?.durableCommandVersion === 1 && DURABLE_PROPOSAL_TOOLS.has(proposal.toolName) &&
    proposal.arguments.idempotency_key === `proposal:${proposal.id}`;
}

export async function createWorkspaceWriteProposal(
  input: {
    actor: WorkspaceWriteProposalActor;
    tool: string;
    arguments: unknown;
    ttlMs?: number;
    stagingKey?: string;
    expectedWorkspaceId?: string;
    origin?: { surface: "hosted_mcp" | "local_cli"; connectionName: string };
  },
  dependencies: WorkspaceWriteProposalDependencies = defaultDependencies,
): Promise<WorkspaceWriteProposalPreview> {
  const owner = await proposalBinding(input.actor, dependencies);
  if (!owner) throw new Error("Only the workspace owner can stage a write.");
  if (input.expectedWorkspaceId !== undefined && input.expectedWorkspaceId !== owner.workspace.id) throw new Error("The selected workspace does not match this connection.");
  const requested = validateWorkspaceWriteProposal(input.tool, input.arguments);
  const retryKey = requested.arguments.idempotency_key;
  const keyedNativeCommands = ["add_feed", "add_item_asset", "save_item_as_look", "update_item_type", "retire_document_template", "set_item_template", "delete_item"];
  if (input.stagingKey === undefined && (requested.name === "add_feed" || input.expectedWorkspaceId !== undefined) && keyedNativeCommands.includes(requested.name) && typeof retryKey === "string" && retryKey.trim()) {
    // Keep feed identities compatible with already-staged proposals. Other
    // canonical operations cannot share a review identity across tool names.
    const namespace = requested.name === "add_feed" ? "feed" : requested.name;
    input = { ...input, stagingKey: createHash("sha256").update(`${namespace}:${retryKey}`).digest("hex") };
  }
  if (input.actor.folderAgentPath !== undefined) {
    const boundary = input.actor.folderAgentPath;
    if (!folderAgentAllowsTool(boundary, requested.name)) throw new Error("This task can only work in its selected folder.");
    const args = requested.arguments as Record<string, unknown>;
    const rootTemplateCommand = boundary === "" && ROOT_TEMPLATE_AGENT_TOOLS.has(requested.name);
    if (requested.name === "create_item" || requested.name === "move_item") {
      if (typeof args.folder_path !== "string" || !insideAgentFolder(boundary, args.folder_path)) throw new Error("Choose a destination inside this task's folder.");
    }
    if (requested.name === "create_folder" || requested.name === "add_feed") {
      const parent = typeof args.parent_path === "string" ? args.parent_path : "";
      if (!insideAgentFolder(boundary, parent)) throw new Error("Choose a destination inside this task's folder.");
    } else if (requested.name !== "create_item" && !rootTemplateCommand) {
      if (typeof args.id !== "string") throw new Error("An item inside this task's folder is required.");
      const current = await dependencies.resolveItems(owner.workspace.handle, [args.id], input.actor);
      const item = current.get(args.id);
      if (!item || !insideAgentFolder(boundary, item.folderPath)) throw new Error("This task can only work in its selected folder.");
    }
  }
  const now = dependencies.now();
  const ttl = Math.min(
    Math.max(1_000, input.ttlMs ?? WRITE_PROPOSAL_TTL_MS),
    MAX_WRITE_PROPOSAL_TTL_MS,
  );
  const expiresAt = new Date(now.getTime() + ttl);
  if (input.stagingKey !== undefined && !/^[A-Za-z0-9_-]{16,128}$/.test(input.stagingKey)) throw new Error("Invalid proposal staging identifier.");
  const stagingDigest = input.stagingKey === undefined ? null : createHash("sha256").update(JSON.stringify([
    requested.name, requested.arguments, input.origin ?? null, input.actor.connectionId ?? null, input.actor.actorType ?? "ai",
    ...(input.actor.folderAgentPath !== undefined ? [{ folderAgentPath: input.actor.folderAgentPath }] : []),
  ])).digest("hex");
  const identity = input.stagingKey === undefined ? null : createHash("sha256").update(JSON.stringify([
    owner.binding.blogId, owner.binding.actorUserId, input.stagingKey,
  ])).digest("hex");
  const id = identity ? `${identity.slice(0,8)}-${identity.slice(8,12)}-4${identity.slice(13,16)}-8${identity.slice(17,20)}-${identity.slice(20,32)}` : dependencies.randomId();
  const resume = (stored: StoredWorkspaceWriteProposal): WorkspaceWriteProposalPreview => {
    if (stored.metadata?.stagingDigest !== stagingDigest) throw new Error("Proposal staging identifier was reused for a different change.");
    if (stored.status !== "pending" || stored.expiresAt.getTime() <= now.getTime()) throw new ClosedWorkspaceWriteProposalError();
    const frozen = stored.metadata?.preview as FrozenProposalPreview | undefined;
    return { id: stored.id, kind: "workspace", status: "pending", tool: stored.toolName as WorkspaceToolName,
      title: WORKSPACE_TOOL_DEFINITIONS[stored.toolName as WorkspaceToolName].title,
      summary: frozen ? describeFrozenPreview(frozen) : workspaceWriteProposalSummary(stored.toolName as WorkspaceToolName, stored.arguments),
      arguments: stored.arguments, createdAt: stored.createdAt.toISOString(), expiresAt: stored.expiresAt.toISOString() };
  };
  if (identity) {
    const existing = await dependencies.repository.get(id, owner.binding);
    if (existing) return resume(existing);
  }
  if (!DURABLE_PROPOSAL_TOOLS.has(requested.name)) throw new Error("This command has no durable approval receipt.");
  const validated = validateWorkspaceWriteProposal(requested.name, { ...requested.arguments, idempotency_key: `proposal:${id}` });
  // Freeze what this will do, while the person is looking at it. Ids are not
  // something anyone can approve; titles, folders and whether a thing is
  // public are. The revision travels with each one so approval can ask whether
  // the world still matches.
  let preview: FrozenProposalPreview | null = null;
  if (validated.name === "add_feed") {
    preview = { kind: "feed", tool: "add_feed", sourceUrl: validated.arguments.url as string, folderPath: validated.arguments.parent_path as string, name: typeof validated.arguments.name === "string" ? validated.arguments.name : null };
  } else if (validated.name === "move_folder_tree") {
    if (!dependencies.resolveFolderMove) throw new Error("Folder review storage is not configured.");
    preview = validateFolderMoveReview(await dependencies.resolveFolderMove(input.actor, {
      source: validated.arguments.source_path as string, destination: validated.arguments.destination_path as string,
    }), {source: validated.arguments.source_path as string, destination: validated.arguments.destination_path as string});
  } else if (validated.name === "trash_folder_tree") {
    if (!dependencies.resolveFolderTrash) throw new Error("Folder Trash review is unavailable.");
    const review = await dependencies.resolveFolderTrash(input.actor, validated.arguments);
    if (!validFolderTrashReview(review, validated.arguments)) throw new Error("Folder Trash review changed.");
    preview = review;
  } else if (requiresFrozenPreview(validated.name)) {
    const singleId = validated.name === "retire_document_template" ? validated.arguments.source_item_id : validated.arguments.id;
    const ids = typeof singleId === "string"
      ? [singleId]
      : Array.isArray((validated.arguments as { ids?: unknown }).ids)
      ? ((validated.arguments as { ids: string[] }).ids as string[])
      : [];
    const current = await dependencies.resolveItems(owner.workspace.handle, ids, input.actor);
    preview = {
      kind: "items",
      tool: validated.name,
      items: ids.map((itemId) => {
        const found = current.get(itemId);
        const asset = validated.name === "remove_item_asset" ? found?.assets?.find(candidate => candidate.id === validated.arguments.asset_id) : undefined;
        if (validated.name === "remove_item_asset" && !asset) throw new Error("The asset could not be found. Read the item again.");
        return found
          ? {
              id: itemId,
              title: found.title,
              folderPath: found.folderPath,
              visibility: found.visibility,
              revision: found.revision,
              ...(validated.name === "add_item_asset" ? { imageImport: { sourceUrl: validated.arguments.source_url as string, placement: validated.arguments.placement as string } } : {}),
              ...(asset ? { asset: { id: asset.id, label: asset.title || asset.alt || asset.src.split("/").at(-1)!, src: asset.src } } : {}),
              ...("status" in validated.arguments ? { desiredStatus: (validated.arguments as { status: "draft" | "published" }).status } : {}),
              ...(validated.name === "restore_item" ? { restore: true as const } : {}),
            }
          : {
              id: itemId,
              title: "",
              folderPath: "",
              visibility: "private" as const,
              revision: null,
              missing: true as const,
              ...("status" in validated.arguments ? { desiredStatus: (validated.arguments as { status: "draft" | "published" }).status } : {}),
              ...(validated.name === "restore_item" ? { restore: true as const } : {}),
            };
      }),
    };
  }
  try { await dependencies.repository.create({
    id,
    ...owner.binding,
    proposalKind: "workspace",
    connectionId: null,
    toolName: validated.name,
    arguments: validated.arguments,
    metadata: {
      ...(input.actor.folderAgentPath !== undefined ? { folderAgentPath: input.actor.folderAgentPath } : {}),
      ...(preview ? { preview } : {}),
      ...(input.origin ? { origin: input.origin } : {}),
      durableCommandVersion: 1,
      ...(stagingDigest ? { stagingDigest } : {}),
      agentConnectionId: input.actor.connectionId ?? `assistant:${input.actor.userId}`,
      agentActorType: input.actor.actorType ?? "ai",
    },
    status: "pending",
    createdAt: now,
    expiresAt,
  }); } catch (error) {
    // A concurrent retry may win the primary-key insert. Its audit and frozen
    // preview are authoritative; never overwrite them or execute a second plan.
    if (identity) {
      const existing = await dependencies.repository.get(id, owner.binding);
      if (existing) return resume(existing);
    }
    throw error;
  }
  return {
    id,
    kind: "workspace",
    status: "pending",
    tool: validated.name,
    title: WORKSPACE_TOOL_DEFINITIONS[validated.name].title,
    summary: preview
      ? describeFrozenPreview(preview)
      : workspaceWriteProposalSummary(validated.name, validated.arguments),
    arguments: validated.arguments,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

function resultText(result: {
  content?: Array<{ type: string; text?: string }>;
}): string {
  return (result.content ?? [])
    .flatMap((part) => part.type === "text" && typeof part.text === "string"
      ? [part.text]
      : [])
    .join("\n")
    .slice(0, 12_000);
}

async function unavailableDecision(
  id: string,
  binding: WorkspaceWriteProposalBinding,
  now: Date,
  repository: WorkspaceWriteProposalRepository,
): Promise<WorkspaceWriteProposalDecision> {
  const state = await repository.state(id, binding);
  if (!state) return { status: "not_found", proposalId: id };
  if (state.status === "pending" && state.expiresAt.getTime() <= now.getTime()) {
    return { status: "expired", proposalId: id };
  }
  if (state.status === "completed" && state.receipt?.kind === "workspace") {
    return {
      status: "completed",
      receipt: state.receipt as WorkspaceWriteReceipt,
    };
  }
  if (state.status === "denied") {
    return { status: "denied", proposalId: id };
  }
  if (
    state.status === "completed" ||
    state.failureCode === "receipt_recording_failed_after_success"
  ) {
    return {
      status: "ambiguous",
      proposalId: id,
      message:
        "The workspace change may have completed, but TextText could not recover its receipt. Verify the workspace before retrying.",
    };
  }
  return { status: "already_used", proposalId: id };
}

export async function decideWorkspaceWriteProposal(
  input: {
    actor: WorkspaceWriteProposalActor;
    proposalId: string;
    decision: "approve" | "deny";
    acknowledgeAccessExpansion?: boolean;
  },
  dependencies: WorkspaceWriteProposalDependencies = defaultDependencies,
): Promise<WorkspaceWriteProposalDecision> {
  const owner = await proposalBinding(input.actor, dependencies);
  if (!owner) return { status: "not_found", proposalId: input.proposalId };
  const now = dependencies.now();
  const known = await dependencies.repository.get(
    input.proposalId,
    owner.binding,
  );
  if (!known || known.proposalKind !== "workspace") {
    return { status: "not_found", proposalId: input.proposalId };
  }
  if (input.decision === "deny") {
    const denied = await dependencies.repository.deny(
      input.proposalId,
      owner.binding,
      now,
    );
    return denied
      ? { status: "denied", proposalId: input.proposalId }
      : unavailableDecision(
          input.proposalId,
          owner.binding,
          now,
          dependencies.repository,
        );
  }

  const knownPreview = known.metadata?.preview as FrozenProposalPreview | undefined;
  let knownFolderReview;
  if (knownPreview?.kind === "folder_move") {
    try { knownFolderReview = validateFolderMoveReview(knownPreview,{source:typeof known.arguments.source_path === "string" ? known.arguments.source_path : "",destination:typeof known.arguments.destination_path === "string" ? known.arguments.destination_path : ""}); }
    catch { return {status:"failed",proposalId:input.proposalId,message:"The stored folder review is invalid. Ask for a new proposal."}; }
  }
  if (known.status === "pending" && knownFolderReview?.plan.addedAccess.length && input.acknowledgeAccessExpansion !== true) {
    return {status:"failed",proposalId:input.proposalId,message:"Review and acknowledge the additional folder access before approving."};
  }

  let claimed = await dependencies.repository.claim(
    input.proposalId,
    owner.binding,
    now,
    knownFolderReview ? {reviewedPlanHash:knownFolderReview.reviewedPlanHash,accessAcknowledged:input.acknowledgeAccessExpansion === true} : undefined,
  );
  let recovering = false;
  let receiptOnly = false;
  if (!claimed) {
    const current = await dependencies.repository.get(input.proposalId, owner.binding);
    if (current?.status === "executing" && recoverable(current)) {
      if (current.expiresAt <= now) {
        receiptOnly = true;
      }
      claimed = current; recovering = true;
    }
  }
  if (!claimed) {
    return unavailableDecision(
      input.proposalId,
      owner.binding,
      now,
      dependencies.repository,
    );
  }

  let validated: ReturnType<typeof validateWorkspaceWriteProposal>;
  try {
    // Re-validate the DB copy after the one-time claim. Approval never accepts
    // replacement arguments from the browser, so this is the only payload that
    // can execute and corruption fails closed.
    validated = validateWorkspaceWriteProposal(
      claimed.toolName,
      claimed.arguments,
    );
  } catch (error) {
    const code = (error as WriteProposalValidationError).code ?? "invalid_proposal";
    await dependencies.repository.fail(
      input.proposalId,
      owner.binding,
      code,
      dependencies.now(),
    );
    return {
      status: "failed",
      proposalId: input.proposalId,
      message: "That proposed change is no longer valid.",
    };
  }

  // Approving a preview of five drafts must not delete five things that are
  // now published, or five that someone has edited since. Ask whether the
  // world still matches what the person was shown, and drop what moved: the
  // rest is still exactly what they agreed to.
  let approvedArguments = validated.arguments;
  let droppedFromApproval: string[] = [];
  const frozen = (claimed.metadata as { preview?: FrozenProposalPreview } | null)
    ?.preview;
  // Fails closed. A command that must be shown before it runs, arriving with
  // no preview or an unreadable one, was simply skipping the check: the drift
  // block only ran when the metadata happened to parse.
  let approvedFolderMove: ApprovedFolderMove | undefined;
  if (validated.name === "move_folder_tree") {
    try {
      const review = validateFolderMoveReview(frozen, {source:validated.arguments.source_path as string,destination:validated.arguments.destination_path as string});
      if (!knownFolderReview || review.reviewedPlanHash !== knownFolderReview.reviewedPlanHash) throw new Error("Folder review changed during approval.");
      const approval = claimed.metadata?.folderMoveApproval as FolderMoveApproval | undefined;
      if (approval?.reviewedPlanHash !== review.reviewedPlanHash || (review.plan.addedAccess.length && approval.accessAcknowledged !== true)) throw new Error("Folder approval is missing.");
      approvedFolderMove = { review, accessAcknowledged: approval.accessAcknowledged === true };
    } catch {
      await dependencies.repository.fail(input.proposalId,owner.binding,"preview_missing",dependencies.now());
      return {status:"failed",proposalId:input.proposalId,message:"The stored folder review is invalid. Ask for a new proposal."};
    }
  } else if (validated.name === "trash_folder_tree") {
    if (!validFolderTrashReview(frozen, validated.arguments)) {
      await dependencies.repository.fail(input.proposalId, owner.binding, "preview_missing", dependencies.now());
      return { status: "failed", proposalId: input.proposalId, message: "The stored Trash review is invalid. Ask for a new proposal." };
    }
  } else if (validated.name === "add_feed") {
    if (frozen?.kind !== "feed" || frozen.sourceUrl !== validated.arguments.url || frozen.folderPath !== validated.arguments.parent_path || frozen.name !== (validated.arguments.name ?? null)) {
      await dependencies.repository.fail(input.proposalId, owner.binding, "preview_missing", dependencies.now());
      return { status: "failed", proposalId: input.proposalId, message: "The approved feed request does not match this command. Ask for a new proposal." };
    }
  } else if (requiresFrozenPreview(validated.name) && (frozen?.kind !== "items" || frozen.tool !== validated.name || !Array.isArray(frozen.items) || frozen.items.length !== 1 || frozen.items[0].id !== (validated.name === "retire_document_template" ? validated.arguments.source_item_id : validated.arguments.id))) {
    await dependencies.repository.fail(
      input.proposalId,
      owner.binding,
      "preview_missing",
      dependencies.now(),
    );
    return {
      status: "failed",
      proposalId: input.proposalId,
      message:
        "That change cannot be approved because what it would do was not recorded when it was offered. Ask again.",
    };
  }
  if (validated.name === "add_item_asset" && (frozen?.kind !== "items" || frozen.items[0]?.imageImport?.sourceUrl !== validated.arguments.source_url || frozen.items[0]?.imageImport?.placement !== validated.arguments.placement)) throw new Error("The approved image request does not match this command.");
  if (validated.name === "remove_item_asset" && (frozen?.kind !== "items" || frozen.items[0]?.asset?.id !== validated.arguments.asset_id)) throw new Error("The approved asset does not match this command.");
  if (!recovering && frozen?.kind === "items") {
    let current: Awaited<ReturnType<WorkspaceWriteProposalDependencies["resolveItems"]>>;
    try {
      current = await dependencies.resolveItems(owner.workspace.handle, frozen.items.map((item) => item.id), input.actor);
    } catch {
      await dependencies.repository.fail(input.proposalId, owner.binding, "preview_unavailable", dependencies.now());
      return { status: "failed", proposalId: input.proposalId, message: "The file could not be checked. Nothing was changed. Ask again to review it." };
    }
    const drifted = new Set(driftedItems(frozen, current));
    const stillAgreed = frozen.items
      .filter(
        (item) =>
          !item.missing &&
          !drifted.has(item.id) &&
          // Still there. One that has gone since it was shown is not drift to
          // refuse over, but there is nothing left to do to it either, and
          // sending it would put a "not found" in the receipt for something
          // that ended up exactly as the person wanted.
          current.has(item.id),
      )
      .map((item) => item.id);
    if (!stillAgreed.length) {
      await dependencies.repository.fail(
        input.proposalId,
        owner.binding,
        "state_drifted",
        dependencies.now(),
      );
      return {
        status: "failed",
        proposalId: input.proposalId,
        message:
          "Nothing in that change is still as it was when you saw it, so nothing was done. Ask again to see where things stand now.",
      };
    }
    // Preserve the originally approved hash/path for the executor's atomic check.
    droppedFromApproval = frozen.items
      .filter((item) => !item.missing && !stillAgreed.includes(item.id))
      .map((item) => item.title || item.id);
    approvedArguments = validateWorkspaceWriteProposal(validated.name, {
      ...validated.arguments,
      ...(validated.name === "retire_document_template" ? { source_item_id: stillAgreed[0] } : { id: stillAgreed[0] }),
    }).arguments;
  }

  try {
    const storedFolder = claimed.metadata?.folderAgentPath;
    if (storedFolder !== undefined && !validFolderAgentPath(storedFolder)) throw new Error("The stored task folder is invalid.");
    const executionActor = { ...input.actor, folderAgentPath: storedFolder as string | undefined, approvedFolderMove, receiptOnly, runId: claimed.id,
      actorType: claimed.metadata?.agentActorType === "human" ? "human" as const : claimed.metadata?.agentActorType === "external_agent" ? "external_agent" as const : "ai" as const,
      connectionId: typeof claimed.metadata?.agentConnectionId === "string"
        ? claimed.metadata.agentConnectionId : `assistant:${claimed.actorUserId}` };
    const result = await dependencies.execute(
      validated.name,
      approvedArguments,
      executionActor,
    );
    const text = resultText(result);
    if (result.isError) {
      if (receiptOnly) return { status: "expired", proposalId: input.proposalId };
      const stored = await dependencies.repository.state(input.proposalId, owner.binding);
      if (stored?.status === "completed" && stored.receipt) return { status: "completed", receipt: stored.receipt as WorkspaceWriteReceipt };
      // An adapter error may follow the durable file commit. Keep the approved
      // operation replayable rather than falsely asserting that nothing changed.
      return { status: "ambiguous", proposalId: input.proposalId, message: text || "The approved change could not be confirmed. Retry this same proposal." };
    }
    const completedAt = dependencies.now();
    const receipt: WorkspaceWriteReceipt = {
      proposalId: input.proposalId,
      kind: "workspace",
      tool: validated.name,
      status: "completed",
      // Account for everything the person approved, including what approval
      // dropped. Approving five and reading about three is a silence of the
      // same kind as a half-restyled folder reported as finished.
      text: droppedFromApproval.length
        ? `${text || "Done."} Left alone because ${droppedFromApproval.length === 1 ? "it had" : "they had"} changed since you saw ${droppedFromApproval.length === 1 ? "it" : "them"}: ${droppedFromApproval.join(", ")}.`
        : text || "Done.",
      output: {
        ...(result.structuredContent ?? {}),
        ...(droppedFromApproval.length
          ? { skippedBecauseChanged: droppedFromApproval }
          : {}),
      },
      completedAt: completedAt.toISOString(),
    };
    try {
      await dependencies.repository.complete(
        input.proposalId,
        owner.binding,
        receipt,
        completedAt,
      );
    } catch {
      const stored = await dependencies.repository.state(input.proposalId, owner.binding).catch(() => null);
      if (stored?.status === "completed" && stored.receipt) return { status: "completed", receipt: stored.receipt as WorkspaceWriteReceipt };
      return {
        status: "ambiguous",
        proposalId: input.proposalId,
        message:
          "The workspace change completed, but TextText could not save its receipt. Verify the result before retrying.",
      };
    }
    return { status: "completed", receipt };
  } catch (error) {
    const stored = await dependencies.repository.state(input.proposalId, owner.binding).catch(() => null);
    if (stored?.status === "completed" && stored.receipt) return { status: "completed", receipt: stored.receipt as WorkspaceWriteReceipt };
    if (validated.name === "trash_folder_tree" && error instanceof VaultFolderTrashConflict) {
      await dependencies.repository.fail(input.proposalId, owner.binding, "state_drifted", dependencies.now());
      return { status: "failed", proposalId: input.proposalId, message: error.message };
    }
    return { status: "ambiguous", proposalId: input.proposalId, message: "The approved change could not be confirmed. Retry this same proposal." };
  }
}

/**
 * The items a proposal names, as they are now.
 *
 * Used twice: to freeze what the owner is shown, and to ask at approval
 * whether the world still matches it. One function so the two answers cannot
 * be computed differently.
 */
export async function resolveProposalItems(
  handle: string,
  ids: readonly string[],
  actor?: WorkspaceWriteProposalActor,
): Promise<Map<string, { title: string; folderPath: string; visibility: "public" | "private"; revision: string | number | null; assets?: DocumentAsset[] }>> {
  const resolved = new Map<string, { title: string; folderPath: string; visibility: "public" | "private"; revision: string | number | null; assets?: DocumentAsset[] }>();
  if (!actor?.userId || actor.handle !== handle || !ids.length) return resolved;
  let trash: Array<Record<string, unknown>> | undefined;
  for (const id of ids) {
    const result = await runWorkspaceToolForSession("read_item", { id }, actor);
    let item = !result.isError ? result.structuredContent?.item as Record<string, unknown> | undefined : undefined;
    if (!item) {
      if (!trash) {
        const result = await runWorkspaceToolForSession("list_trash", {}, actor);
        trash = !result.isError && Array.isArray(result.structuredContent?.items) ? result.structuredContent.items : [];
      }
      item = trash.find((entry) => entry.id === id);
    }
    if (!item || typeof item.path !== "string" || typeof item.hash !== "string" || !/^[a-f0-9]{64}$/.test(item.hash)) continue;
    const document = item.document as { content?: { assets?: unknown } } | undefined;
    const assets = documentAssetSchema.array().safeParse(document?.content?.assets);
    resolved.set(id, {
      title: typeof item.title === "string" ? item.title : item.path.split("/").at(-1)!.replace(/\.textpack$/, ""),
      folderPath: item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "",
      visibility: item.status === "published" ? "public" : "private",
      revision: item.hash,
      ...(assets.success ? { assets: assets.data } : {}),
    });
  }
  return resolved;
}

/** Read stored review data without leaking another owner's proposal. */
export async function getWorkspaceWriteProposalForReview(
  actor: WorkspaceWriteProposalActor,
  id: string,
  dependencies: WorkspaceWriteProposalDependencies = defaultDependencies,
) {
  const owner = await proposalBinding(actor, dependencies);
  if (!owner) return null;
  const stored = await dependencies.repository.get(id, owner.binding);
  if (!stored || stored.proposalKind !== "workspace") return null;
  const validated = validateWorkspaceWriteProposal(stored.toolName, stored.arguments);
  const preview = stored.metadata?.preview as FrozenProposalPreview | undefined;
  if (preview?.kind === "folder_move") {
    try { validateFolderMoveReview(preview,{source:validated.arguments.source_path as string,destination:validated.arguments.destination_path as string}); }
    catch { return null; }
  }
  if (validated.name === "trash_folder_tree" && !validFolderTrashReview(preview, validated.arguments)) return null;
  return {
    id: stored.id,
    workspaceUrl: `/vault/${encodeURIComponent(owner.binding.blogId)}`,
    tool: validated.name,
    title: WORKSPACE_TOOL_DEFINITIONS[validated.name].title,
    summary: preview ? describeFrozenPreview(preview) : workspaceWriteProposalSummary(validated.name, validated.arguments),
    arguments: validated.arguments,
    status: stored.status === "pending" && stored.expiresAt <= dependencies.now() ? "expired" : stored.status,
    canResume: stored.status === "executing" && recoverable(stored),
    origin: stored.metadata?.origin as { surface: string; connectionName: string } | undefined,
    receipt: stored.receipt ?? null,
    additionalAccess: preview?.kind === "folder_move" ? preview.plan.addedAccess : [],
  };
}
