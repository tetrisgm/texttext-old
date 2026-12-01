import { and, eq, inArray } from "drizzle-orm";
import { auditValues } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { actionAudit, blogs, notebookInstructions, notebookMemoryPreferences, users } from "@/lib/db/schema";
import { vaultFolderSignature } from "./folder-identity";
import { notebookForFolder } from "./project-memory-path";
import { vaultProjectNotebookPath } from "@/sync/engine/store";

type Target = {
  workspaceId: string;
  ownerId: string;
  root: string;
  folderPath: string | null;
};

type Instruction<Text = string | null> = {
  scope: "workspace" | "notebook";
  folderPath: string | null;
  text: Text;
  revision: string;
};

type Transaction = Parameters<Parameters<NonNullable<typeof db>["transaction"]>[0]>[0];

type Instructions = {
  local: Instruction | null;
  inherited: Instruction<string> | null;
  effective: Instruction<string> | null;
};

export class NotebookInstructionsError extends Error {
  constructor(readonly status: 404 | 409 | 503, message: string) {
    super(message);
  }
}

const missingNotebook = () => new NotebookInstructionsError(404, "Notebook not found.");
const missingWorkspace = () => new NotebookInstructionsError(404, "Workspace not found.");
const unavailable = () => new NotebookInstructionsError(503, "Notebook instructions are unavailable.");
const conflict = () => new NotebookInstructionsError(409, "Instructions changed. Refresh before saving.");
const memoryConflict = () => new NotebookInstructionsError(409, "Project memory changed. Refresh before saving.");

function ownerFilter(target: Target) {
  return and(eq(blogs.id, target.workspaceId), eq(blogs.ownerId, target.ownerId));
}

function memoryFilter(target: Target, key: string) {
  return and(eq(notebookMemoryPreferences.workspaceId, target.workspaceId),
    eq(notebookMemoryPreferences.ownerId, target.ownerId), eq(notebookMemoryPreferences.folderKey, key));
}

export async function projectNotebookPath(target: Target) {
  if (!target.folderPath) return null;
  return await vaultProjectNotebookPath({ ...target, relativePath: target.folderPath }) ?? notebookForFolder(target.folderPath);
}

async function projectNotebookKey(target: Target) {
  const notebook = await projectNotebookPath(target);
  return notebook ? vaultFolderSignature(target.root, target.workspaceId, notebook) : null;
}

type MemoryPreference = { accountEnabled: boolean; paused: boolean; revision: string | null };
type MemoryReader = Pick<Transaction, "select">;

async function readMemoryPreference(store: MemoryReader, target: Target, key: string | null): Promise<MemoryPreference> {
  const [state] = await store.select({ accountEnabled: users.projectMemoryEnabled,
    paused: notebookMemoryPreferences.paused, revision: notebookMemoryPreferences.revision })
    .from(users).leftJoin(notebookMemoryPreferences, memoryFilter(target, key ?? ""))
    .where(eq(users.id, target.ownerId)).for("share", { of: users });
  return { accountEnabled: state?.accountEnabled === true, paused: state?.paused ?? false, revision: state?.revision ?? null };
}

/** Reads effective automatic consent. Nested paths share their notebook's preference. */
export async function readProjectMemoryPreference(target: Target): Promise<MemoryPreference> {
  if (!db) throw unavailable();
  return readMemoryPreference(db, target, await projectNotebookKey(target));
}

export async function saveProjectMemoryPreference(target: Target, input: { memoryPaused: boolean; expectedRevision: string | null }): Promise<MemoryPreference> {
  if (!db) throw unavailable();
  if (!target.folderPath || await projectNotebookPath(target) !== target.folderPath) throw missingNotebook();
  return db.transaction(async tx => {
    const [workspace] = await tx.select({ deletedAt: blogs.deletedAt }).from(blogs)
      .where(ownerFilter(target)).for("update");
    if (!workspace || workspace.deletedAt !== null) throw missingWorkspace();
    const key = await projectNotebookKey(target);
    if (!key) throw missingNotebook();
    const current = await readMemoryPreference(tx, target, key);
    if (current.revision !== input.expectedRevision || await projectNotebookKey(target) !== key) throw memoryConflict();
    if (current.paused === input.memoryPaused) return current;
    const revision = crypto.randomUUID();
    await tx.insert(notebookMemoryPreferences)
      .values({ workspaceId: target.workspaceId, ownerId: target.ownerId, folderKey: key, paused: input.memoryPaused, revision })
      .onConflictDoUpdate({
        target: [notebookMemoryPreferences.workspaceId, notebookMemoryPreferences.ownerId, notebookMemoryPreferences.folderKey],
        set: { paused: input.memoryPaused, revision },
      });
    await tx.insert(actionAudit).values(auditValues({
      actorUserId: target.ownerId, actorType: "human", actionName: "notebook.project_memory",
      targetType: "folder", targetId: `${target.workspaceId}:${target.folderPath}`,
      outputSummary: input.memoryPaused ? "paused" : "follows account",
    }));
    return { ...current, paused: input.memoryPaused, revision };
  });
}

async function folderKey({ root, workspaceId, folderPath }: Target) {
  if (folderPath === null) return "";
  if (folderPath.split("/").some(part => part.toLowerCase().endsWith(".textpack"))) throw missingNotebook();
  const signature = await vaultFolderSignature(root, workspaceId, folderPath);
  if (!signature) throw missingNotebook();
  return signature;
}

function active(entry: Instruction | null): Instruction<string> | null {
  return entry?.text != null ? { ...entry, text: entry.text } : null;
}

async function readForKey(tx: Transaction, target: Target, key: string): Promise<Instructions> {
  const rows = await tx.select({
    folderKey: notebookInstructions.folderKey, text: notebookInstructions.text, revision: notebookInstructions.revision,
  }).from(notebookInstructions).where(and(
    eq(notebookInstructions.workspaceId, target.workspaceId),
    eq(notebookInstructions.ownerId, target.ownerId),
    inArray(notebookInstructions.folderKey, key ? ["", key] : [""]),
  ));
  if (key && await folderKey(target) !== key) throw missingNotebook();

  const entry = (signature: string, folderPath: string | null): Instruction | null => {
    const row = rows.find(candidate => candidate.folderKey === signature);
    if (!row) return null;
    return { scope: folderPath === null ? "workspace" : "notebook", folderPath, text: row.text, revision: row.revision };
  };
  const local = entry(key, target.folderPath);
  const inherited = key ? active(entry("", null)) : null;
  return { local, inherited, effective: active(local) ?? inherited };
}

/** Null on an agent read when the owner has paused project memory. */
export async function readNotebookInstructions(target: Target, options?: { requireMemoryOptIn: true }): Promise<Instructions | null> {
  if (!db) throw unavailable();
  const store = db;
  return store.transaction(async tx => {
    const [workspace] = await tx.select({ deletedAt: blogs.deletedAt }).from(blogs)
      .where(ownerFilter(target)).for("share");
    if (!workspace || workspace.deletedAt !== null) throw missingWorkspace();
    if (options?.requireMemoryOptIn) {
      const memory = await readMemoryPreference(tx, target, await projectNotebookKey(target));
      if (!memory.accountEnabled || memory.paused) return null;
    }

    const key = await folderKey(target);
    return readForKey(tx, target, key);
  });
}

export async function saveNotebookInstructions(target: Target, input: { text: string | null; expectedRevision: string | null }) {
  if (!db) throw unavailable();
  return db.transaction(async tx => {
    // Serializes owner changes, first saves, and later revisions for this workspace.
    const [workspace] = await tx.select({ deletedAt: blogs.deletedAt }).from(blogs)
      .where(ownerFilter(target)).for("update");
    if (!workspace || workspace.deletedAt !== null) throw missingWorkspace();
    const key = await folderKey(target);
    const where = and(eq(notebookInstructions.workspaceId, target.workspaceId),
      eq(notebookInstructions.ownerId, target.ownerId), eq(notebookInstructions.folderKey, key));
    const [current] = await tx.select({ revision: notebookInstructions.revision, text: notebookInstructions.text })
      .from(notebookInstructions).where(where);
    if ((current?.revision ?? null) !== input.expectedRevision) throw conflict();
    if ((current?.text ?? null) === input.text) return readForKey(tx, target, key);
    if (key && await folderKey(target) !== key) throw conflict();

    const revision = crypto.randomUUID();
    await tx.insert(notebookInstructions).values({
      workspaceId: target.workspaceId, ownerId: target.ownerId, folderKey: key, text: input.text, revision,
    }).onConflictDoUpdate({
      target: [notebookInstructions.workspaceId, notebookInstructions.ownerId, notebookInstructions.folderKey],
      set: { text: input.text, revision },
    });
    await tx.insert(actionAudit).values(auditValues({
      actorUserId: target.ownerId, actorType: "human",
      actionName: input.text === null ? "notebook_instructions.disable" : "notebook_instructions.save",
      targetType: key ? "folder" : "workspace",
      targetId: key ? `${target.workspaceId}:${target.folderPath}` : target.workspaceId,
      outputSummary: `revision ${revision}`,
    }));
    return readForKey(tx, target, key);
  });
}
