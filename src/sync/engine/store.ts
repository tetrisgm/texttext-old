import { hasSourceRole } from "@/lib/presentation/template-source-role";
import { hasLegacyTemplateDefinition, isLegacyTemplateLibraryPath } from "./legacy-template-sources";
import { KEPT_FEED_ENTRY_FIELD, POLLED_FEED_ENTRY_FIELD } from "@/lib/vault/rss";
import { isDecisionTemplate, type DecisionHistory, type DecisionReference } from "@/lib/documents/decision-supersession";
import { readVaultPublicationFromPack } from "@/lib/vault/publication";
import { folderPagePath, isFolderPage } from "@/local-vault/folder-page";
import { renameDirectoryExclusively } from "./exclusive-directory-rename";
import { validVaultFolderPath } from "@/lib/vault/folder-identity";
import { validatePortableFolderPath } from "@/lib/vault/portable-folder-path";
import { isReservedProjectMemoryFolder, PROJECT_MEMORY_INBOX, projectMemoryFolderName, projectMemoryFolderOperationId } from "@/lib/vault/project-memory-folder";
import { projectIdentity, projectUUID, readProjectBindings, saveProjectBinding, type ProjectBinding } from "./project-bindings";
import { applyFolderMoveIntent, type FolderMoveIntent } from "./folder-move-operation";
import { assertFolderDestinationAvailable, folderDirectoryIdentity, snapshotFolderTree, verifyFolderParents } from "./folder-move-filesystem";
import { initializeFolderMarker, readFolderMarker, reconcileFolderIdentities, type FolderIdentity } from "./folder-identities";
import { folderMovePlanHash, reviewedFolderMoveManifest, type planFolderMove } from "./folder-move-plan";
import { detachDocumentAsset } from "@/lib/vault/asset-detachment";
import { assetCommandPayload, type VaultAssetAttachment } from "@/lib/vault/asset-command";
import { extractFolderViewMetadata, FolderViewMetadataCache } from "@/local-vault/folder-view-metadata";
import { buildTemplateRetirement, templateRetirementIdentity } from "@/lib/presentation/vault-template-retirement";
import { isTemplateRetirementPath, parseTemplateRetirement, type TemplateRetirement } from "@/lib/presentation/template-retirement";
import { boardItemDefault, createFolderViewPack, folderCollectionTemplate, readFolderView, readFolderItemDefault, folderViewPath, parseFolderCollectionDesign, FOLDER_VIEW_FIELD, FOLDER_DEFAULT_FIELD, FOLDER_STANDARD_LAYOUT_FIELD } from "@/local-vault/folder-view";
import { readDrainSignal } from "./read-drain";
import { matchesClaimedFolderMarker } from "./folder-identities";
import { buildVaultTemplateArtifact, type VaultTemplateCreation } from "@/lib/presentation/vault-template-authoring";
import * as Y from "yjs";
import { applyDocumentMutation, applyDocumentSnapshot, type DocumentMutation } from "@/lib/collab/document";
import { anchorPassage, currentPassage, passageCaret, passageChunkEnd, type PassageAnchors } from "@/lib/collab/passage";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { watch, constants } from "node:fs";
import path from "node:path";
import { hostname } from "node:os";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { validateDocumentFieldMutation } from "@/lib/presentation/document-field-mutation";
import { statusWorkflowOptions } from "@/lib/presentation/workflow";
import { readDocument, readTemplate, writePayload } from "@/local-vault/model";
import { openPack, encodePack, packIdentity, replacePackIdentity } from "@/local-vault/pack";
import { validateDocumentSnapshot } from "@/lib/documents/model";
import { reconcileTextpacks } from "./pack-reconcile";
import { seedVaultCollaboration, applyVaultCollaboration, prepareVaultMarkdownReplacement, replaceVaultCollaborationBody, projectVaultFileEdit, reconcileVaultCollaborationEpoch, type RetainedCollaborationEpoch, type VaultCollaborationState } from "./collaboration";
import { validateTemplateDefinition, type TemplateDefinition } from "@/lib/presentation/schema";
import { adoptStandardBoardNote, agentRecordBoard, defaultAgentFolderView, isStandardAgentBoard, STANDARD_BOARD_STATUSES, type AgentFolderLayout } from "@/lib/presentation/agent-folder-view";
import { FOLDER_RECORD_QUERY_FIELD, encodeFolderRecordQuery, readFolderRecordQuery, type FolderRecordQuery } from "@/lib/documents/folder-record-query";
import { matchesFolderRecordQuery } from "@/lib/vault/folder-record-match";
import { projectVaultItem } from "@/lib/vault/item-index";
import { validatedLookSource } from "@/lib/presentation/template-library";
import { mutateVaultItemCommentsInPack, type VaultCommentActor, type VaultCommentMutation } from "@/lib/vault/item-comments";
import { changeVaultPublicationInPack, samePublicationEntries } from "@/lib/vault/publication";

/** The caller supplies a trusted, dedicated server directory and authorizes the
 * workspace before calling this store. Pack bytes, including assets, are saved
 * unchanged. No database content is read or written here. */
export interface VaultLocation {
  /** Internal approval reconciliation: validate fingerprint and authority, never start a mutation. */
  receiptOnly?: boolean;
  activityActor?: { name: string };
  root: string;
  workspaceId: string;
  /** Required when replaying a mutation containing an audit actor. The durable
   * receipt stays pending until this idempotent metadata sink succeeds. */
  onReceipt?: (receipt: VaultMutationReceipt, readAcceptedBytes?: () => Promise<Uint8Array | null>) => Promise<void>;
  onFolderMove?: (intent: FolderMoveIntent, phase: "reserve" | "complete" | "abort") => Promise<void>;
}
/** The publisher snapshot is create-only, even when the previous item was trashed. */
export class VaultFeedSnapshotSkipped extends Error {}
export interface VaultWrite extends VaultLocation {
  sharedMemoryProjectId?: string;
  finderParentId?: string | null;
  folderIntroductionId?: string;
  feedSnapshot?: { sourceId: string; sourcePath: string; sourceRevision: string };
  beforeCommit?: (relativePath: string) => Promise<void>;
  projectMemoryCreation?: boolean;
  /** Server-generated creation. Raw file uploads keep their exact supplied bytes. */
  initialLifecycle?: true;
  folderDefaultCreation?: { titleDefault: boolean; bodyDefault: boolean; fieldsDefault: boolean };
  /** Former implicit filing destination, accepted only when replaying a saved creation. */
  historicalCreationPath?: string;
  // folderDefault remains part of the historical retry fingerprint.
  templateCreation?: { id: string; version?: number; titleDefault: boolean; bodyDefault: boolean; fieldsDefault: boolean; folderDefault: boolean };
  beforeTemplateRead?: (itemId: string, relativePath: string) => Promise<void>;
  templateSnapshot?: { itemId: string; revision: string };
  signal?: AbortSignal;
  itemId: string;
  operationId: string;
  relativePath: string;
  baseRevision: string | null;
  bytes: Uint8Array;
  audit?: { actorUserId: string; actorType: "human" | "external_agent" | "ai" };
  /** A verified local folder sync with an exact base revision. */
  liveReconcile?: boolean;
}
export type VaultWriteResult =
  | { status: "written"; itemId: string; relativePath: string; revision: string }
  | { status: "conflict"; itemId: string; relativePath: string; revision: string | null; conflictPath: string; deleted?: true };
export class VaultBinaryEntryConflictError extends Error {
  constructor() { super("This binary entry changed on another client."); }
}
export type VaultEntryResult =
  | { status: "moved" | "deleted" | "restored"; itemId: string; relativePath: string; revision: string }
  | { status: "conflict"; itemId: string; relativePath: string; revision: string | null; deleted?: true };
export interface VaultEntryMutation extends VaultLocation {
  finderParentId?: string | null;
  beforeCommit?: (relativePath: string) => Promise<void>;
  signal?: AbortSignal;
  itemId: string; operationId: string; basePath: string; baseRevision: string;
  audit?: VaultWrite["audit"];
}
interface EntryIntent {
  kind: "move" | "delete"; workspaceId: string; itemId: string; operationId: string;
  finderParentId?: string | null;
  promotionFolder?: string;
  basePath: string; baseRevision: string; relativePath: string; requestHash: string;
  audit?: VaultWrite["audit"];
}

interface RestoreIntent {
  kind: "restore"; workspaceId: string; itemId: string; operationId: string; basePath: string; baseRevision: string; relativePath: string; revision: string; requestHash: string; epoch: number; audit?: VaultWrite["audit"];
}

interface Intent {
  templateSource?: { itemId: string };
  finderParentId?: string | null;
  folderIntroductionId?: string;
  itemId: string; operationId: string; relativePath: string;
  baseRevision: string | null; revision: string; requestHash: string;
  workspaceId: string;
  audit?: VaultWrite["audit"];
  deletedRevision?: string;
  lifecycleMismatch?: boolean;
  initialLifecycle?: { lifecycle: string; marker: string };
  collaboration?: VaultCollaborationState;
  boardMoves?: string[];
  sharedMemoryProjectId?: string;
  activityActor?: VaultLocation["activityActor"];
  undoActivityId?: string;
  decisionCorrection?: true;
  commentAction?: "vault.comment.create" | "vault.comment.reply" | "vault.comment.resolve" | "vault.comment.reopen";
  publicationAction?: "vault.publish" | "vault.unpublish";
}
export type VaultFolderCaseRequest = { operationId: string; source: string; destination: string; baseManifestRevision: string; folders: string[]; items: {itemId: string; relativePath: string; revision: string}[] };
export type VaultFolderCaseResult = {operationId: string; status: "moved"; source: string; destination: string; folders: string[]; items: {itemId: string; relativePath: string; revision: string}[]; manifestRevision: string};
export type VaultFolderResult = { status: "folder_created"; relativePath: string; folderId?: string } | { status: "folder_moved"; relativePath: string; caseMove?: VaultFolderCaseResult };
export type VaultFolderTrashEntry = { folderId: string; relativePath: string; trashId: string; deletedAt: string; itemCount: number };
export type VaultFolderTrashResult = VaultFolderTrashEntry & { status: "folder_trashed" | "folder_restored"; operationId: string };
type FolderTrashRecord = VaultFolderTrashEntry & {
  treeIdentity: string; treeHash: string; parentIdentity: string;
  items: { itemId: string; relativePath: string; revision: string }[];
};
type FolderTrashIntent = ({ kind: "trash_folder_tree" } | { kind: "restore_folder_tree" }) & {
  workspaceId: string; operationId: string; requestHash: string;
  audit: NonNullable<VaultWrite["audit"]>; record: FolderTrashRecord;
};
interface FolderIntent { kind: "create_folder"; workspaceId: string; operationId: string; relativePath: string; requestHash: string; audit: NonNullable<VaultWrite["audit"]>; project?: true; finderParentId?: string | null; binding?: Omit<ProjectBinding, "folderId">; adoptFolderId?: string }
export interface VaultMutationReceipt {
  workspaceId: string; operationId: string;
  actorUserId: string; actorType: "human" | "external_agent" | "ai";
  actionName?: Intent["commentAction"] | Intent["publicationAction"] | "vault.board.move" | "vault.project.bind";
  boardMoves?: string[];
  activity?: { name: string; beforeRevision: string | null; sharedProjectId?: string };
  undoActivityId?: string;
  decisionCorrection?: true;
  trashedItemIds?: string[];
  result: VaultWriteResult | VaultEntryResult | VaultFolderResult | VaultFolderTrashResult;
}
interface Receipt<T = VaultWriteResult | VaultEntryResult> { templateSource?: { itemId: string }; requestHash: string; result: T; mutation?: VaultMutationReceipt }

export class VaultBusyError extends Error {
  constructor() { super("Workspace vault is locked. Retry after its writer finishes."); }
}

const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => JSON.stringify(value);
export const boardMoveStatusDigest = (field: string, value: string) => hash(json([field, value]));
function segment(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) throw new Error("Invalid vault identifier");
  return value;
}

function archivedFolderEntry(record: FolderTrashRecord): VaultFolderTrashEntry {
  const { folderId, relativePath, trashId, deletedAt, itemCount } = record;
  return { folderId, relativePath, trashId, deletedAt, itemCount };
}
function packPath(value: string): string {
  const components = value.split("/");
  if (value.length > 1000 || !value.endsWith(".textpack") || components.some(
    (part) => !part || part === "." || part === ".." || part.startsWith(".") || /[\\\x00-\x1f:]/.test(part),
  )) throw new Error("Invalid TextPack relative path");
  return value;
}

function validatePack(bytes: Uint8Array, itemId?: string): string {
  if (!bytes.length || bytes.length > 64 * 1024 * 1024) throw new Error("TextPack size exceeds 64 MiB");
  let totalSize = 0;
  let count = 0;
  const entries: string[] = [];
  const files = unzipSync(bytes, { filter(entry) {
    if (++count > 10000 || (totalSize += entry.originalSize) > 256 * 1024 * 1024) {
      throw new Error("Expanded TextPack exceeds limits");
    }
    if (entry.name.startsWith("/") || entry.name.includes("\\") ||
        entry.name.split("/").some((part) => part === "..")) throw new Error("Invalid TextPack entry path");
    if (entry.name === "document.json" || entry.name.endsWith("/document.json")) entries.push(entry.name);
    return entry.name === "document.json" || entry.name.endsWith("/document.json") ||
      entry.name === "text.md" || entry.name.endsWith("/text.md");
  } });
  if (entries.length !== 1) throw new Error("TextPack must contain one document.json");
  const documentPath = entries[0];
  const markdownPath = documentPath.replace(/document\.json$/, "text.md");
  if (!files[markdownPath]) throw new Error("TextPack is missing text.md");
  const markdown = strFromU8(files[markdownPath]).replace(/^\uFEFF/, "");
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1] ?? "";
  const identities = [...header.matchAll(/^textTextId:\s*(.*?)\s*$/gm)];
  if (identities.length !== 1) throw new Error("TextPack must contain exactly one textTextId");
  let identity: unknown = identities[0][1];
  try { identity = JSON.parse(identity as string); } catch { /* Bare IDs are also supported. */ }
  if (typeof identity !== "string") throw new Error("Invalid TextPack identity");
  segment(identity);
  if (itemId !== undefined && identity !== itemId) throw new Error("TextPack identity does not match its item identifier");
  validateDocumentSnapshot(JSON.parse(strFromU8(files[documentPath])));
  return identity;
}

async function maybeRead(file: string): Promise<Buffer | null> {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Vault path is not a regular file");
    if (info.size > 64 * 1024 * 1024) throw new Error("Vault file exceeds 64 MiB");
    return await fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Restores supersede the initial generation. Keep creation-only records in a
 * separate namespace so older servers can still read the restore records. */
async function readVaultLifecycle(layout: Layout, itemId: string, includeInitial = true) {
  const name = `${segment(itemId)}.json`;
  const restored = await maybeRead(path.join(layout.control, "lifecycles", name));
  if (restored) {
    const saved = JSON.parse(restored.toString()) as { lifecycle: string; marker: string; restoreFromRevision: string };
    segment(saved.lifecycle);
    if (!/^[a-f0-9]{64}$/.test(saved.restoreFromRevision) || typeof saved.marker !== "string") throw new Error("Invalid restore lifecycle");
    return saved;
  }
  const initial = includeInitial && await maybeRead(path.join(layout.control, "initial-lifecycles", name));
  if (!initial) return null;
  const saved = JSON.parse(initial.toString()) as { lifecycle: string; marker: string };
  segment(saved.lifecycle);
  if (saved.marker !== json({ version: 1, generation: saved.lifecycle })) throw new Error("Invalid initial lifecycle");
  return { lifecycle: saved.lifecycle, marker: saved.marker, restoreFromRevision: undefined };
}

/** Server root is trusted; reject symlinks in every managed descendant. */
async function directory(parent: string, name: string): Promise<string> {
  const result = path.join(parent, name);
  await fs.mkdir(result).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await fs.lstat(result);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Vault directory cannot be a symlink");
  return result;
}

async function syncDirectory(dir: string): Promise<void> {
  const handle = await fs.open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

async function atomicWrite(target: string, bytes: Uint8Array | string): Promise<void> {
  const temp = path.join(path.dirname(target), `.write-${randomUUID()}`);
  const handle = await fs.open(temp, "wx", 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  try { await fs.rename(temp, target); await syncDirectory(path.dirname(target)); }
  finally { await fs.rm(temp, { force: true }); }
}

async function fileFingerprint(file: string): Promise<{ signature: string; byteSize: number; createdAt: Date; updatedAt: Date } | null> {
  try {
    const info = await fs.lstat(file, { bigint: true });
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Vault path is not a regular file");
    return { signature: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":"), byteSize: Number(info.size), createdAt: info.birthtime, updatedAt: info.mtime };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function fingerprint(file: string): Promise<string | null> {
  return (await fileFingerprint(file))?.signature ?? null;
}

async function setup(location: VaultLocation) {
  if (!path.isAbsolute(location.root)) throw new Error("Vault root must be absolute");
  await fs.mkdir(location.root, { recursive: true });
  const root = await fs.realpath(location.root);
  const workspace = await directory(root, segment(location.workspaceId));
  const control = await directory(workspace, ".texttext");
  await requireOpenWorkspace(control);
  const pending = await directory(control, "pending");
  const receipts = await directory(control, "receipts");
  const items = await directory(control, "items");
  const conflicts = await directory(control, "conflicts");
  const locks = await directory(control, "locks");
  const history = await directory(control, "history");
  const removed = await directory(control, "removed");
  const collaboration = await directory(control, "collaboration");
  const presence = await directory(control, "presence");
  return { workspace, control, pending, receipts, items, conflicts, locks, history, removed, collaboration, presence, onReceipt: location.onReceipt, onFolderMove: location.onFolderMove };
}
type Layout = Awaited<ReturnType<typeof setup>>;

const accountClosureMarker = "account-closed";

async function requireOpenWorkspace(control: string): Promise<void> {
  try { await fs.lstat(path.join(control, accountClosureMarker)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error("Workspace is closed");
}

type IndexedItem = {
  itemId?: string;
  relativePath: string;
  revision?: string;
  fingerprint?: string;
  deleted?: boolean;
};

async function hasPendingWork(layout: Layout): Promise<boolean> {
  return (await fs.readdir(layout.pending)).length > 0;
}

type StableIndexedItem =
  | { status: "retry" }
  | { status: "missing" }
  | {
      status: "present";
      item: IndexedItem;
      metadataPath: string;
      metadataFingerprint: string;
      target: string;
      targetFingerprint: string;
      createdAt: Date;
      updatedAt: Date;
      bytes?: Buffer;
    };

/** Read immutable-index and file snapshots without publishing any state. A
 * writer may begin immediately after this returns; that simply linearizes the
 * read before the writer. Changed fingerprints and durable pending intents
 * fall back to the writer lock, where recovery and checkpoint fencing run. */
async function stableIndexedItem(
  layout: Layout,
  itemId: string,
  includeBytes = false,
): Promise<StableIndexedItem> {
  if (await hasPendingWork(layout)) return { status: "retry" };
  const metadataPath = path.join(layout.items, `${itemId}.json`);
  const metadataBefore = await fingerprint(metadataPath);
  const raw = await maybeRead(metadataPath);
  if (!metadataBefore || !raw) {
    const metadataAfter = await fingerprint(metadataPath);
    return metadataBefore === metadataAfter && !(await hasPendingWork(layout))
      ? { status: "missing" }
      : { status: "retry" };
  }
  const item = JSON.parse(raw.toString()) as IndexedItem;
  if (item.itemId !== undefined && item.itemId !== itemId) throw new Error("Invalid vault item metadata");
  if (item.deleted) {
    const metadataAfter = await fingerprint(metadataPath);
    return metadataBefore === metadataAfter && !(await hasPendingWork(layout))
      ? { status: "missing" }
      : { status: "retry" };
  }
  const target = await targetPath(layout, item.relativePath);
  const fileState = await fileFingerprint(target);
  const targetBefore = fileState?.signature ?? null;
  const bytes = includeBytes && targetBefore ? await maybeRead(target) : undefined;
  const [metadataAfter, targetAfter, pending] = await Promise.all([
    fingerprint(metadataPath),
    fingerprint(target),
    hasPendingWork(layout),
  ]);
  if (pending || metadataBefore !== metadataAfter || targetBefore !== targetAfter) return { status: "retry" };
  if (!fileState || !targetBefore || (includeBytes && !bytes)) return { status: "retry" };
  return {
    status: "present",
    item,
    metadataPath,
    metadataFingerprint: metadataBefore,
    target,
    targetFingerprint: targetBefore,
    createdAt: fileState.createdAt,
    updatedAt: fileState.updatedAt,
    ...(bytes ? { bytes } : {}),
  };
}

/** Creation must not introduce a spelling that aliases an existing portable parent.
 * Run under the vault lock, before any helper can create directories. */
async function requirePortableCreationParents(layout: Layout, relativePath: string): Promise<void> {
  validatePortableFolderPath(relativePath.split("/").slice(0, -1).join("/"));
  let parent = layout.workspace;
  for (const component of packPath(relativePath).split("/").slice(0, -1)) {
    const names = await fs.readdir(parent);
    const folded = component.normalize("NFC").toLowerCase();
    const matches = names.filter(name => name.normalize("NFC").toLowerCase() === folded);
    if (matches.some(name => name !== component) || matches.length > 1) {
      throw new Error("Portable folder spelling conflicts with an existing folder");
    }
    const actual = matches[0];
    if (actual === undefined) return;
    const next = path.join(parent, actual);
    const info = await fs.lstat(next);
    if (info.isSymbolicLink()) throw new Error("Vault parent cannot be a symlink");
    if (!info.isDirectory()) throw new Error("Vault parent is not a regular directory");
    parent = next;
  }
}

async function targetPath(layout: Layout, relativePath: string): Promise<string> {
  const parts = packPath(relativePath).split("/");
  let parent = layout.workspace;
  for (const part of parts.slice(0, -1)) parent = await directory(parent, part);
  const target = path.join(parent, parts.at(-1)!);
  try {
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Vault path is not a regular file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return target;
}

/** Resolve a read without provisioning missing parents; retain every path guard. */
async function existingTargetPath(layout: Layout, relativePath: string): Promise<string> {
  const parts = packPath(relativePath).split("/");
  const parent = await existingFolder(layout, parts.slice(0, -1).join("/"));
  const target = path.join(parent, parts.at(-1)!);
  try {
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Vault path is not a regular file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return target;
}

interface Contender { pid: number; host: string; choosing: boolean; ticket: string }

/** Lamport bakery mutex over atomic per-contender files on one server host.
 * Unique contender names make dead PID cleanup safe: deleting a dead writer's
 * record cannot delete a new writer's record. No clock expiry or lease stealing.
 * A shared network volume spanning multiple server hosts is unsupported.
 */
async function locked<T>(layout: Pick<Layout, "locks" | "control">, action: () => Promise<T>, closingAccount = false): Promise<T> {
  const id = randomUUID();
  const lock = path.join(layout.locks, `${id}.json`);
  const own: Contender = { pid: process.pid, host: hostname(), choosing: true, ticket: "0" };
  const deadline = Date.now() + 10_000;
  async function contenders(): Promise<[string, Contender][]> {
    const result: [string, Contender][] = [];
    for (const name of await fs.readdir(layout.locks)) {
      if (!name.endsWith(".json")) continue; // Atomic write temporary files.
      const file = path.join(layout.locks, name);
      const bytes = await maybeRead(file);
      if (!bytes) continue;
      const peer = JSON.parse(bytes.toString()) as Contender;
      if (!Number.isInteger(peer.pid) || peer.pid <= 0 || !/^\d+$/.test(peer.ticket)) throw new Error("Invalid vault lock");
      if (peer.host !== hostname()) throw new Error("Vault locking requires one server host");
      try { process.kill(peer.pid, 0); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          await fs.rm(file, { force: true });
          continue;
        }
        if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      }
      result.push([name.slice(0, -5), peer]);
    }
    return result;
  }
  try {
    await atomicWrite(lock, json(own));
    const peers = await contenders();
    own.ticket = (peers.reduce((max, [, peer]) => BigInt(peer.ticket) > max ? BigInt(peer.ticket) : max, 0n) + 1n).toString();
    own.choosing = false;
    await atomicWrite(lock, json(own));
    for (;;) {
      const waiting = (await contenders()).some(([peerId, peer]) => peerId !== id && (
        peer.choosing || BigInt(peer.ticket) < BigInt(own.ticket) ||
        (peer.ticket === own.ticket && peerId < id)
      ));
      if (!waiting) break;
      if (Date.now() >= deadline) throw new VaultBusyError();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!closingAccount) await requireOpenWorkspace(layout.control);
    return await action();
  } finally { await fs.rm(lock, { force: true }); }
}

/** Only the account deletion coordinator calls this, after committing the SQL fence.
 * Keep the marker and writer lock at the old UUID so a queued or stale writer
 * cannot recreate the vault. No operation recovery is run on a closed vault. */
export async function purgeClosedVaultWorkspace(root: string, workspaceId: string): Promise<void> {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(workspaceId) ||
      !path.isAbsolute(root) || await fs.realpath(root) !== root) {
    throw new Error("Invalid closed vault location");
  }
  const device = (await fs.lstat(root)).dev;
  async function onRootFilesystem(parent: string, name: string) {
    const target = await directory(parent, name);
    if ((await fs.lstat(target)).dev !== device) throw new Error("Closed vault crosses a filesystem boundary");
    return target;
  }
  const workspace = await onRootFilesystem(root, workspaceId);
  const control = await onRootFilesystem(workspace, ".texttext");
  const locks = await onRootFilesystem(control, "locks");

  async function erase(target: string): Promise<void> {
    try {
      const info = await fs.lstat(target);
      if (info.dev !== device) throw new Error("Closed vault crosses a filesystem boundary");
      if (info.isDirectory()) {
        for (const name of await fs.readdir(target)) await erase(path.join(target, name));
        await fs.rmdir(target);
      } else {
        await fs.unlink(target); // lstat above ensures links are unlinked, never followed.
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  await locked({ control, locks }, async () => {
    await atomicWrite(path.join(control, accountClosureMarker), "closed\n");
    for (const name of await fs.readdir(workspace)) {
      if (name !== ".texttext") await erase(path.join(workspace, name));
    }
    for (const name of await fs.readdir(control)) {
      if (name !== accountClosureMarker && name !== "locks") await erase(path.join(control, name));
    }
    await syncDirectory(workspace);
    await syncDirectory(control);
  }, true);
}

async function apply(layout: Layout, intent: Intent, pendingDir: string): Promise<VaultWriteResult> {
  const receiptPath = path.join(layout.receipts, `${segment(intent.operationId)}.json`);
  const existingReceipt = await maybeRead(receiptPath);
  if (existingReceipt) {
    const receipt = JSON.parse(existingReceipt.toString()) as Receipt<VaultWriteResult>;
    if (receipt.requestHash !== intent.requestHash) throw new Error("Operation id was reused");
    await deliverReceipt(layout, receipt);
    await fs.rm(pendingDir, { recursive: true });
    return receipt.result;
  }
  const bytes = await maybeRead(path.join(pendingDir, "payload.textpack"));
  if (!bytes || hash(bytes) !== intent.revision) throw new Error("Pending TextPack is missing or corrupt");
  let target: string | null = null;
  const parentId = intent.folderIntroductionId ?? intent.finderParentId;
  if (!intent.deletedRevision && await finderParentMatches(layout, intent.relativePath, parentId)) {
    const resolve = parentId === undefined ? targetPath : existingTargetPath;
    target = await resolve(layout, intent.relativePath);
  }
  const current = target ? await maybeRead(target) : null;
  const revision = current ? hash(current) : null;
  let result: VaultWriteResult;
  if (!target || intent.lifecycleMismatch || (revision !== intent.baseRevision && revision !== intent.revision)) {
    const conflictPath = `.texttext/conflicts/${intent.operationId}.textpack`;
    await atomicWrite(path.join(layout.workspace, conflictPath), bytes);
    result = { status: "conflict", itemId: intent.itemId, relativePath: intent.relativePath,
      revision: intent.deletedRevision ?? revision, conflictPath, ...(intent.deletedRevision ? { deleted: true as const } : {}) };
  } else {
    const history = await directory(layout.history, segment(intent.itemId));
    if (current && revision) await atomicWrite(path.join(history, `${revision}.textpack`), current);
    await atomicWrite(path.join(history, `${intent.revision}.textpack`), bytes);
    if (revision !== intent.revision) await atomicWrite(target, bytes);
    await rememberTemplateRetirement(layout, intent.relativePath, intent.itemId, bytes);
    if (intent.initialLifecycle) {
      const lifecycles = await directory(layout.control, "initial-lifecycles");
      await atomicWrite(path.join(lifecycles, `${intent.itemId}.json`), json(intent.initialLifecycle));
    }
    await atomicWrite(path.join(layout.items, `${segment(intent.itemId)}.json`), json({
      itemId: intent.itemId, relativePath: intent.relativePath,
      revision: intent.revision,
    }));
    // The checkpoint and materialized pack are one replayable intent. A receipt
    // is never published before both are durable.
    const checkpointPath = path.join(layout.collaboration, `${segment(intent.itemId)}.json`);
    if (intent.collaboration) {
      if (intent.collaboration.revision !== intent.revision) throw new Error("Collaboration checkpoint revision mismatch");
      await atomicWrite(checkpointPath, json(intent.collaboration));
    } else {
      await observeCollaborationRevision(layout, intent.itemId, intent.revision);
    }
    result = { status: "written", itemId: intent.itemId, relativePath: intent.relativePath, revision: intent.revision };
  }
  const receipt: Receipt = { requestHash: intent.requestHash, result, ...(intent.templateSource ? { templateSource: intent.templateSource } : {}), ...(intent.audit ? {
    mutation: { workspaceId: intent.workspaceId, operationId: intent.operationId, ...intent.audit,
      ...(result.status === "written" && intent.activityActor && intent.revision !== intent.baseRevision &&
        { activity: { name: intent.activityActor.name, beforeRevision: intent.baseRevision,
          ...(intent.sharedMemoryProjectId && { sharedProjectId: intent.sharedMemoryProjectId }) } }),
      ...(result.status === "written" && intent.undoActivityId && { undoActivityId: intent.undoActivityId }),
      ...(result.status === "written" && intent.decisionCorrection && { decisionCorrection: true }),
      ...(result.status === "written" && (intent.commentAction || intent.publicationAction)
        ? { actionName: intent.commentAction ?? intent.publicationAction } : {}),
      ...(result.status === "written" && intent.boardMoves?.length
        ? { actionName: "vault.board.move" as const, boardMoves: intent.boardMoves } : {}), result },
  } : {}) };
  await atomicWrite(receiptPath, json(receipt));
  await deliverReceipt(layout, receipt, bytes);
  await fs.rm(pendingDir, { recursive: true });
  await syncDirectory(layout.pending);
  return result;
}

async function deliverReceipt(layout: Layout, receipt: Receipt<unknown>, publishedBytes?: Uint8Array): Promise<void> {
  if (!receipt.mutation) return;
  if (!layout.onReceipt) throw new Error("Vault mutation requires its audit sink");
  const result = receipt.mutation.result;
  if ((result.status !== "written" && result.status !== "restored") || !result.revision) {
    await layout.onReceipt(receipt.mutation);
    return;
  }
  const accepted = result.revision;
  // Defer opening history until the audit sink determines that this is the
  // first delivery. A later retry must not replay a superseded projection.
  await layout.onReceipt(receipt.mutation, async () => {
    if (publishedBytes) return publishedBytes;
    const bytes = await maybeRead(path.join(layout.history, segment(result.itemId), `${segment(accepted)}.textpack`));
    return bytes && hash(bytes) === accepted ? bytes : null;
  });
}

async function createExclusive(target: string, bytes: Uint8Array): Promise<boolean> {
  const temp = path.join(path.dirname(target), `.write-${randomUUID()}`);
  await atomicWrite(temp, bytes);
  try {
    // An atomic no-replace publication. The temporary inode is independent of
    // retained history, so later in-place edits cannot change the archived pack.
    await fs.link(temp, target);
    await syncDirectory(path.dirname(target));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally { await fs.rm(temp, { force: true }); }
}

/** A private staged directory and its durable identity prove that a destination
 * found during recovery was published by this operation. */
async function preparePromotion(layout: Layout, folder: string, pendingDir: string) {
  const slash = folder.lastIndexOf("/");
  const parent = await existingFolder(layout, slash < 0 ? "" : folder.slice(0, slash));
  const leaf = folder.slice(slash + 1);
  const target = path.join(parent, leaf);
  const stage = path.join(pendingDir, "promotion");
  const claimPath = path.join(pendingDir, "promotion-claim");
  const identity = async (directory: string) => {
    try {
      const info = await fs.lstat(directory, { bigint: true });
      return info.isDirectory() ? [info.dev, info.ino, info.birthtimeNs].join(":") : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const saved = (await maybeRead(claimPath))?.toString();
  if (saved && await identity(target) === saved) return { directory: target, publish: async () => true };
  if ((await fs.readdir(parent)).some(name => name.normalize("NFC").toLowerCase() === leaf.normalize("NFC").toLowerCase())) return null;
  await directory(pendingDir, "promotion");
  const staged = await identity(stage);
  if (!staged || saved && staged !== saved) throw new Error("Staged folder identity changed.");
  if (!saved) await atomicWrite(claimPath, staged);
  return {
    directory: stage,
    publish: async () => {
      // A timeout after the kernel committed the move is an ambiguous reply.
      // The only acceptable destination is still the staged directory itself.
      try {
        if (!await renameDirectoryExclusively(stage, target)) return false;
      } catch {
        if (await identity(target) !== staged) return false;
      }
      await syncDirectory(parent);
      await syncDirectory(pendingDir);
      return true;
    },
  };
}

async function applyEntry(layout: Layout, intent: EntryIntent, pendingDir: string): Promise<VaultEntryResult> {
  const receiptPath = path.join(layout.receipts, `${segment(intent.operationId)}.json`);
  const oldReceipt = await maybeRead(receiptPath);
  if (oldReceipt) {
    const receipt = JSON.parse(oldReceipt.toString()) as Receipt<VaultEntryResult>;
    if (receipt.requestHash !== intent.requestHash) throw new Error("Operation id was reused");
    await deliverReceipt(layout, receipt);
    await fs.rm(pendingDir, { recursive: true });
    return receipt.result;
  }
  const metadataPath = path.join(layout.items, `${segment(intent.itemId)}.json`);
  const metadata = await maybeRead(metadataPath);
  const item = metadata ? JSON.parse(metadata.toString()) as {
    itemId: string; relativePath: string; revision?: string; deleted?: boolean; trashFolder?: string;
  } : null;
  let result: VaultEntryResult;
  const resolve = intent.finderParentId === undefined ? targetPath : existingTargetPath;
  const source = item?.deleted ? path.join(layout.workspace, packPath(intent.basePath)) : await resolve(layout, intent.basePath);
  const removedPath = path.join(layout.removed, `${intent.operationId}.textpack`);
  let removed = await maybeRead(removedPath);
  let current = item?.deleted ? null : await maybeRead(source);
  const movedCurrent = item && !item.deleted && item.relativePath !== intent.basePath
    ? await maybeRead(await targetPath(layout, item.relativePath)) : null;
  const conflict = (): VaultEntryResult => ({
    status: "conflict", itemId: intent.itemId, relativePath: item?.relativePath ?? intent.basePath,
    revision: item?.deleted ? item.revision ?? null : movedCurrent ? hash(movedCurrent) : current ? hash(current) : null,
    ...(item?.deleted ? { deleted: true as const } : {}),
  });
  if (item?.deleted && !item.trashFolder && intent.kind === "delete" && item.relativePath === intent.basePath && item.revision === intent.baseRevision) {
    result = { status: "deleted", itemId: intent.itemId, relativePath: intent.basePath, revision: intent.baseRevision };
  } else if (!await finderParentMatches(layout, intent.relativePath, intent.finderParentId)) {
    if (removed && !current && !item?.deleted) await createExclusive(source, removed);
    result = conflict();
  } else if (!removed && (!item || item.deleted || item.relativePath !== intent.basePath || !current || hash(current) !== intent.baseRevision)) {
    result = conflict();
  } else if (intent.kind === "move" && intent.relativePath === intent.basePath) {
    result = { status: "moved", itemId: intent.itemId, relativePath: intent.relativePath, revision: intent.baseRevision };
  } else {
    const promotion = intent.promotionFolder ? await preparePromotion(layout, intent.promotionFolder, pendingDir) : undefined;
    if (promotion === null) {
      if (removed && !current) {
        await createExclusive(source, removed);
        current = await maybeRead(source);
      }
      result = conflict();
    } else {
      if (promotion) {
        await initializeFolderMarker(promotion.directory, intent.itemId,
          (target, value) => createExclusive(target, Buffer.from(value)));
      }
      const destination = promotion ? path.join(promotion.directory, path.basename(intent.relativePath))
        : intent.kind === "move" ? await resolve(layout, intent.relativePath) : null;
      const destinationBytes = destination ? await maybeRead(destination) : null;
      let destinationAliasesSource = false;
      if (!removed && destinationBytes && destination &&
          intent.relativePath.normalize("NFC").toLowerCase() === intent.basePath.normalize("NFC").toLowerCase()) {
        try {
          const [sourceInfo, destinationInfo] = await Promise.all([fs.lstat(source), fs.lstat(destination)]);
          destinationAliasesSource = sourceInfo.isFile() && destinationInfo.isFile() &&
            sourceInfo.dev === destinationInfo.dev && sourceInfo.ino === destinationInfo.ino;
        } catch (error) {
          // A disappearing path cannot establish that an occupied target aliases
          // the source. Keep the source and report the collision conservatively.
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      if (!removed && destinationBytes && !destinationAliasesSource) {
        result = conflict();
      } else {
        if (!removed) {
          // Move to retained storage first. A concurrent external replacement is
          // captured here and checked before any deletion is committed.
          await fs.rename(source, removedPath);
          await syncDirectory(path.dirname(source));
          await syncDirectory(layout.removed);
          removed = await maybeRead(removedPath);
        }
        current = await maybeRead(source);
        if (!removed || hash(removed) !== intent.baseRevision || current) {
          if (removed && !current) {
            await createExclusive(source, removed);
            current = await maybeRead(source);
          }
          result = conflict();
        } else if (destination && !(await createExclusive(destination, removed)) &&
            hash((await maybeRead(destination)) ?? new Uint8Array()) !== intent.baseRevision) {
          await createExclusive(source, removed);
          current = await maybeRead(source);
          result = conflict();
        } else if (promotion && !await promotion.publish()) {
          await createExclusive(source, removed);
          current = await maybeRead(source);
          result = conflict();
        } else {
          await rememberLegacyTemplateSource(layout, intent.basePath, intent.itemId, removed);
          await rememberTemplateRetirement(layout, intent.basePath, intent.itemId, removed);
          const history = await directory(layout.history, intent.itemId);
          await atomicWrite(path.join(history, `${intent.baseRevision}.textpack`), removed);
          await atomicWrite(metadataPath, json({ itemId: intent.itemId, relativePath: intent.relativePath,
            revision: intent.baseRevision, ...(intent.kind === "delete" ? { deleted: true } : {}),
          }));
          result = { status: intent.kind === "delete" ? "deleted" : "moved",
            itemId: intent.itemId, relativePath: intent.relativePath, revision: intent.baseRevision,
          };
        }
      }
    }
  }
  if (result.status === "deleted") await observeCollaborationRevision(layout, intent.itemId, null);
  const receipt: Receipt<VaultEntryResult> = { requestHash: intent.requestHash, result, ...(intent.audit ? {
    mutation: { workspaceId: intent.workspaceId, operationId: intent.operationId, ...intent.audit, result },
  } : {}) };
  await atomicWrite(receiptPath, json(receipt));
  await deliverReceipt(layout, receipt);
  await fs.rm(pendingDir, { recursive: true });
  await syncDirectory(layout.pending);
  return result;
}

async function mutateVaultEntry(input: VaultEntryMutation, kind: "move" | "delete", relativePath: string, promotionFolder?: string): Promise<VaultEntryResult> {
  segment(input.itemId); segment(input.operationId); packPath(input.basePath); packPath(relativePath);
  if (kind === "move" && !promotionFolder && input.basePath !== relativePath && isFolderPage({ path: relativePath, itemId: input.itemId })) {
    throw new Error("Choose an ordinary filename. This name is reserved for the folder introduction.");
  }
  if (!/^[a-f0-9]{64}$/.test(input.baseRevision)) throw new Error("Invalid base revision");
  if (input.audit && !input.onReceipt) throw new Error("Vault mutation requires its audit sink");
  const requestHash = hash(json([kind, input.itemId, input.basePath, relativePath, input.baseRevision, input.audit ?? null,
    ...(promotionFolder ? [promotionFolder] : []), ...(input.finderParentId === undefined ? [] : [{ finderParentId: input.finderParentId }])]));
  const layout = await setup(input);
  return locked(layout, async () => {
    if (promotionFolder) await input.beforeCommit?.(input.basePath);
    if (!input.receiptOnly) await recover(layout);
    input.signal?.throwIfAborted();
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultEntryResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      await input.beforeCommit?.(receipt.result.relativePath);
      input.signal?.throwIfAborted();
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    if (promotionFolder || input.finderParentId !== undefined) {
      const source = await existingTargetPath(layout, input.basePath).catch(() => null);
      const bytes = source ? await maybeRead(source) : null;
      if (bytes) assertOrdinaryDocument(input.basePath, input.itemId, bytes);
    }
    if (input.finderParentId !== undefined) {
      await requireFinderParent(layout, relativePath, input.finderParentId);
      const metadata = await maybeRead(path.join(layout.items, `${input.itemId}.json`));
      const current = metadata ? JSON.parse(metadata.toString()) : null;
      if (!current || current.deleted || current.relativePath !== input.basePath || current.revision !== input.baseRevision) {
        throw new Error("Finder source changed");
      }
    }
    if (kind === "move") {
      for (const name of await fs.readdir(layout.items)) {
        const raw = await maybeRead(path.join(layout.items, name));
        if (!raw) continue;
        const item = JSON.parse(raw.toString()) as { itemId: string; relativePath: string; deleted?: boolean };
        if (!item.deleted && item.itemId !== input.itemId && item.relativePath.normalize("NFC").toLowerCase() === relativePath.normalize("NFC").toLowerCase()) {
          throw new Error("TextPack path belongs to another item");
        }
      }
    }
    await input.beforeCommit?.(input.basePath);
    input.signal?.throwIfAborted();
    const pendingDir = await directory(layout.pending, input.operationId);
    const intent: EntryIntent = { kind, workspaceId: input.workspaceId, itemId: input.itemId,
      operationId: input.operationId, basePath: input.basePath, baseRevision: input.baseRevision,
      relativePath, requestHash, ...(input.audit ? { audit: input.audit } : {}), ...(promotionFolder ? { promotionFolder } : {}),
      ...(input.finderParentId !== undefined && { finderParentId: input.finderParentId }),
    };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return applyEntry(layout, intent, pendingDir);
  });
}

/** Convert a page into the landing document of a new sibling folder. */
export function promoteVaultPage(input: VaultEntryMutation & { folder: string }) {
  const parent = (value: string) => value.split("/").slice(0, -1).join("/");
  validatePortableFolderPath(input.folder);
  if (!input.folder || parent(input.folder) !== parent(input.basePath) ||
      isFolderPage({ path: input.basePath, itemId: input.itemId })) {
    throw new Error("Choose a new sibling folder for this document.");
  }
  return mutateVaultEntry(input, "move", folderPagePath(input.folder, input.itemId), input.folder);
}

export function moveVaultTextpack(input: VaultEntryMutation & { relativePath: string }) {
  return mutateVaultEntry(input, "move", input.relativePath);
}

export function deleteVaultTextpack(input: VaultEntryMutation) {
  return mutateVaultEntry(input, "delete", input.basePath);
}

/** Current tombstones only, unlike recovery history which also includes prior revisions. */
export async function listVaultTrash(input: VaultLocation) {
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    const names = await recoveryNames(layout.items, 5000);
    const items: { itemId: string; relativePath: string; revision: string }[] = [];
    for (const name of names.names) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.json$/.test(name)) continue;
      const raw = await maybeRead(path.join(layout.items, name));
      if (!raw || raw.length > 1024 * 1024) throw new Error("Invalid item metadata");
      const item = JSON.parse(raw.toString());
      if (!item.deleted || item.trashFolder) continue;
      segment(item.itemId); packPath(item.relativePath);
      if (!/^[a-f0-9]{64}$/.test(item.revision)) throw new Error("Invalid deleted revision");
      items.push({ itemId: item.itemId, relativePath: item.relativePath, revision: item.revision });
    }
    return { items, truncated: names.truncated };
  });
}

async function applyRestore(layout: Layout, intent: RestoreIntent, pendingDir: string): Promise<VaultEntryResult> {
  const saved = await maybeRead(path.join(layout.receipts, `${intent.operationId}.json`));
  if (saved) {
    const receipt = JSON.parse(saved.toString()) as Receipt<VaultEntryResult>;
    if (receipt.requestHash !== intent.requestHash) throw new Error("Operation id was reused");
    await deliverReceipt(layout, receipt);
    await fs.rm(pendingDir, { recursive: true });
    await syncDirectory(layout.pending);
    return receipt.result;
  }
  const payload = await maybeRead(path.join(pendingDir, "payload.textpack"));
  if (!payload || hash(payload) !== intent.revision) throw new Error("Invalid restore payload");
  validatePack(payload, intent.itemId);
  const target = await targetPath(layout, intent.relativePath);
  const current = await maybeRead(target);
  const metadataPath = path.join(layout.items, `${intent.itemId}.json`);
  const raw = await maybeRead(metadataPath);
  const item = raw ? JSON.parse(raw.toString()) : null;
  const alreadyRestored = item && !item.deleted && item.relativePath === intent.relativePath && item.revision === intent.revision;
  const tombstone = item?.deleted && item.relativePath === intent.basePath && item.revision === intent.baseRevision;
  let result: VaultEntryResult;
  if ((!tombstone && !alreadyRestored) || (current && hash(current) !== intent.revision)) {
    result = { status: "conflict", itemId: intent.itemId, relativePath: item?.relativePath ?? intent.basePath, revision: item?.revision ?? null };
  } else {
    const marker = unzipSync(payload, { filter: entry => entry.name === "texttext-lifecycle.json" })["texttext-lifecycle.json"];
    if (!marker) throw new Error("Missing restore lifecycle");
    // Fence old archive uploads before exposing the restored file. The intent
    // persists until every step and its audit receipt are durable.
    await atomicWrite(path.join(await directory(layout.control, "lifecycles"), `${intent.itemId}.json`), json({ marker: strFromU8(marker), lifecycle: intent.operationId, restoreFromRevision: intent.baseRevision }));
    const state = seedVaultCollaboration(payload, intent.itemId, intent.epoch);
    const prior = await maybeRead(path.join(layout.collaboration, `${intent.itemId}.json`));
    if (prior) {
      const previous = JSON.parse(prior.toString()) as VaultCollaborationState;
      if (previous.epoch < intent.epoch) await retainCollaborationEpoch(layout, intent.itemId, previous, true);
    }
    await atomicWrite(path.join(layout.collaboration, `${intent.itemId}.json`), json(state));
    await atomicWrite(path.join(await directory(layout.history, intent.itemId), `${intent.revision}.textpack`), payload);
    if (!current && !await createExclusive(target, payload)) throw new VaultBusyError();
    await atomicWrite(metadataPath, json({ itemId: intent.itemId, relativePath: intent.relativePath, revision: intent.revision }));
    result = { status: "restored", itemId: intent.itemId, relativePath: intent.relativePath, revision: intent.revision };
  }
  const receipt: Receipt<VaultEntryResult> = { requestHash: intent.requestHash, result, ...(intent.audit ? { mutation: { workspaceId: intent.workspaceId, operationId: intent.operationId, ...intent.audit, result } } : {}) };
  await atomicWrite(path.join(layout.receipts, `${intent.operationId}.json`), json(receipt));
  await deliverReceipt(layout, receipt);
  await fs.rm(pendingDir, { recursive: true });
  await syncDirectory(layout.pending);
  return result;
}

/** Same identity restore with a new archive lifecycle and collaboration epoch. */
export async function restoreVaultTextpack(input: VaultEntryMutation & { relativePath: string }): Promise<VaultEntryResult> {
  segment(input.itemId); segment(input.operationId); packPath(input.basePath); packPath(input.relativePath);
  if (!/^[a-f0-9]{64}$/.test(input.baseRevision)) throw new Error("Invalid deleted revision");
  if (input.audit && !input.onReceipt) throw new Error("Vault mutation requires its audit sink");
  const layout = await setup(input);
  const requestHash = hash(json(["restore", input.itemId, input.basePath, input.relativePath, input.baseRevision, input.audit ?? null]));
  return locked(layout, async () => {
    if (!input.receiptOnly) await recover(layout);
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultEntryResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      await input.beforeCommit?.(receipt.result.relativePath);
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    await input.beforeCommit?.(input.basePath);
    input.signal?.throwIfAborted();
    const raw = await maybeRead(path.join(layout.items, `${input.itemId}.json`));
    const item = raw ? JSON.parse(raw.toString()) : null;
    if (!item?.deleted || item.trashFolder || item.relativePath !== input.basePath || item.revision !== input.baseRevision) throw new Error("The deleted file changed. Refresh Trash before restoring it.");
    await verifyFolderParents(layout.workspace, input.relativePath);
    if (isFolderPage({ path: input.relativePath, itemId: input.itemId })) {
      if (input.relativePath !== input.basePath) throw new Error("Restore this folder introduction to its original location.");
      await requireNoFolderIntroduction(layout, input.relativePath);
    }
    for (const name of await fs.readdir(layout.items)) {
      const indexed = JSON.parse((await fs.readFile(path.join(layout.items, name))).toString());
      if (!indexed.deleted && indexed.relativePath.normalize("NFC").toLowerCase() === input.relativePath.normalize("NFC").toLowerCase()) throw new Error("Restore destination is occupied");
    }
    if (await maybeRead(await targetPath(layout, input.relativePath))) throw new Error("Restore destination is occupied");
    const retained = await maybeRead(path.join(layout.history, input.itemId, `${input.baseRevision}.textpack`));
    if (!retained || hash(retained) !== input.baseRevision) throw new Error("Deleted file recovery is unavailable");
    validatePack(retained, input.itemId);
    await rememberLegacyTemplateSource(layout, item.relativePath, input.itemId, retained);
    const files = unzipSync(retained);
    files["texttext-lifecycle.json"] = strToU8(json({ version: 1, generation: input.operationId }));
    // Restoring content must never silently restore public audience access.
    for (const name of Object.keys(files)) if (name === "publication.json" || name.endsWith("/publication.json")) delete files[name];
    const payload = zipSync(files);
    const checkpoint = await maybeRead(path.join(layout.collaboration, `${input.itemId}.json`));
    const previousEpoch = checkpoint ? (JSON.parse(checkpoint.toString()) as VaultCollaborationState).epoch : 0;
    if (!Number.isSafeInteger(previousEpoch) || previousEpoch < 0 || previousEpoch >= Number.MAX_SAFE_INTEGER - 1) throw new Error("Invalid collaboration epoch");
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), payload);
    const intent: RestoreIntent = { kind: "restore", workspaceId: input.workspaceId, itemId: input.itemId, operationId: input.operationId, basePath: input.basePath, baseRevision: input.baseRevision, relativePath: input.relativePath, revision: hash(payload), requestHash, epoch: previousEpoch + 1, ...(input.audit ? { audit: input.audit } : {}) };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return applyRestore(layout, intent, pendingDir);
  });
}

async function recover(layout: Layout): Promise<void> {
  for (const name of await fs.readdir(layout.pending)) {
    segment(name);
    const pendingDir = path.join(layout.pending, name);
    const info = await fs.lstat(pendingDir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid pending operation");
    const saved = await maybeRead(path.join(pendingDir, "intent.json"));
    // A payload without a committed intent never changed a visible document.
    if (!saved) { await fs.rm(pendingDir, { recursive: true }); continue; }
    const intent = JSON.parse(saved.toString()) as Intent | EntryIntent | RestoreIntent | FolderIntent | FolderMoveIntent | FolderTrashIntent;
    if ("kind" in intent && intent.kind === "move_folder") await applySubtreeMove(layout, intent, pendingDir);
    else if ("kind" in intent && (intent.kind === "trash_folder_tree" || intent.kind === "restore_folder_tree")) await applyFolderTrash(layout, intent, pendingDir);
    else if ("kind" in intent && intent.kind === "create_folder") await applyFolder(layout, intent, pendingDir);
    else if ("kind" in intent && intent.kind === "restore") await applyRestore(layout, intent, pendingDir);
    else if ("kind" in intent) await applyEntry(layout, intent, pendingDir);
    else await apply(layout, intent, pendingDir);
  }
}

export async function writeVaultTextpack(input: VaultWrite): Promise<VaultWriteResult> {
  input = { ...input }; // Resolution below must not change the caller's retry fingerprint.
  if (input.audit && !input.onReceipt) throw new Error("Vault mutation requires its audit sink");
  segment(input.itemId); segment(input.operationId); packPath(input.relativePath);
  if (input.baseRevision !== null && !/^[a-f0-9]{64}$/.test(input.baseRevision)) throw new Error("Invalid base revision");
  if (input.templateSnapshot) {
    segment(input.templateSnapshot.itemId);
    if (input.baseRevision !== null || input.templateSnapshot.itemId === input.itemId ||
        !/^[a-f0-9]{64}$/.test(input.templateSnapshot.revision) || !input.beforeTemplateRead) {
      throw new Error("Invalid template snapshot");
    }
  }
  validatePack(input.bytes, input.itemId);
  const revision = hash(input.bytes);
  const requestFingerprint = (relativePath: string) => hash(json([input.itemId, relativePath, input.baseRevision, revision,
    ...(input.liveReconcile ? ["local-file"] : []), ...(input.audit ? [input.audit] : []), ...(input.templateCreation ? [input.templateCreation] : []), ...(input.folderDefaultCreation ? [input.folderDefaultCreation] : []),
    ...(input.templateSnapshot ? [input.templateSnapshot] : []),
    ...(input.finderParentId === undefined ? [] : [{ finderParentId: input.finderParentId }]),
    ...(input.folderIntroductionId === undefined ? [] : [{ folderIntroductionId: input.folderIntroductionId }])]));
  const requestHash = requestFingerprint(input.relativePath);
  const layout = await setup(input);
  return locked(layout, async () => {
    if (!input.receiptOnly) await recover(layout);
    input.signal?.throwIfAborted();
    if (input.feedSnapshot) {
      if (input.baseRevision !== null || await maybeRead(path.join(layout.items, `${input.itemId}.json`))) {
        throw new VaultFeedSnapshotSkipped();
      }
      const source = input.feedSnapshot;
      const raw = await maybeRead(path.join(layout.items, `${segment(source.sourceId)}.json`));
      const current = raw ? JSON.parse(raw.toString()) : null;
      if (!current || current.deleted || current.relativePath !== source.sourcePath || current.revision !== source.sourceRevision) {
        throw new VaultFeedSnapshotSkipped();
      }
      if (path.posix.dirname(input.relativePath) !== path.posix.dirname(current.relativePath)) {
        throw new Error("Feed entries must be created beside their source");
      }
    }
    const receipt = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (receipt) {
      const saved = JSON.parse(receipt.toString()) as Receipt<VaultWriteResult>;
      if (saved.requestHash !== requestHash &&
          !(input.baseRevision === null && input.historicalCreationPath &&
            saved.requestHash === requestFingerprint(input.historicalCreationPath))) {
        throw new Error("Operation id was reused with different content");
      }
      if (saved.templateSource) {
        const source = await collaborationItem(layout, saved.templateSource.itemId);
        if (!source || !input.beforeTemplateRead ||
            input.templateSnapshot && source.revision !== input.templateSnapshot.revision) throw new Error("Template source changed. Try again.");
        await input.beforeTemplateRead(saved.templateSource.itemId, source.relativePath);
      }
      await input.beforeCommit?.(saved.result.relativePath);
      input.signal?.throwIfAborted();
      if (!input.receiptOnly) await deliverReceipt(layout, saved);
      return saved.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    if (input.folderIntroductionId !== undefined) {
      segment(input.folderIntroductionId);
      if (input.baseRevision !== null || !isFolderPage({ path: input.relativePath, itemId: input.itemId }) ||
          !await finderParentMatches(layout, input.relativePath, input.folderIntroductionId)) {
        throw new Error("The folder changed. Reopen it before adding an introduction.");
      }
    }
    if (input.finderParentId !== undefined) {
      if (input.baseRevision !== null) throw new Error("Invalid Finder creation");
      assertOrdinaryDocument(input.relativePath, input.itemId, input.bytes);
      await requireFinderParent(layout, input.relativePath, input.finderParentId);
    }
    if (input.baseRevision === null && isFolderPage({ path: input.relativePath, itemId: input.itemId })) {
      await requireNoFolderIntroduction(layout, input.relativePath);
    }
    if (input.baseRevision === null) await requirePortableCreationParents(layout, input.relativePath);
    let templateSource: { itemId: string; revision: string; relativePath: string } | undefined;
    if (input.templateSnapshot) {
      const source = await collaborationItem(layout, input.templateSnapshot.itemId);
      if (!source || source.revision !== input.templateSnapshot.revision) throw new Error("Template source changed. Try again.");
      templateSource = { ...input.templateSnapshot, relativePath: source.relativePath };
    }
    if (input.folderDefaultCreation && !input.templateCreation) {
      if (input.baseRevision !== null) throw new Error("Folder defaults are creation only");
      const folder = path.posix.dirname(input.relativePath).replace(/^\.$/, "");
      await input.beforeCommit?.(input.relativePath);
      const view = await folderViewLocked(layout, folder);
      const boardStarter = view ? boardItemDefault(folderCollectionTemplate(view.view)) : null;
      const chosen = (view && readFolderItemDefault(view.view)) ?? (boardStarter ? { template: boardStarter } : null);
      if (chosen) {
        if ((await retiredTemplateIds(layout)).has(chosen.template.id)) throw new Error("The folder default template is retired. Choose another template.");
        if (!input.beforeTemplateRead) throw new Error("Folder default authorization is required");
        await input.beforeTemplateRead(view!.itemId, view!.relativePath);
        const pack = openPack(input.bytes, input.relativePath, revision, input.itemId);
        const document = readDocument(pack.file), options = input.folderDefaultCreation;
        document.presentation.template = { id: chosen.template.id, version: chosen.template.version };
        if (options.titleDefault) document.content.title = chosen.template.starter?.title || "Untitled";
        if (options.bodyDefault) document.content.body = chosen.template.starter?.body ?? "";
        document.content.fields = { ...chosen.template.starter?.fields, ...(options.fieldsDefault ? {} : document.content.fields) };
        input.bytes = encodePack(pack, writePayload(pack.file, document, { template: chosen.template, sourceJSON: "authoringSource" in chosen && chosen.authoringSource ? json(chosen.authoringSource) : null }));
        templateSource = { itemId: view!.itemId, revision: view!.revision, relativePath: view!.relativePath };
        validatePack(input.bytes, input.itemId);
      }
    }
    if (input.templateCreation) {
      if (input.baseRevision !== null) throw new Error("Template starters are creation only");
      const selection = input.templateCreation;
      if ((await retiredTemplateIds(layout)).has(selection.id)) throw new Error("This template is retired. Choose another template.");
      let template;
      let sourceJSON: string | null = null;
      if (selection.id.startsWith("texttext.")) {
        template = requireBuiltinTemplate(selection.id, selection.version);
        if (selection.version !== undefined && template.version !== selection.version) throw new Error("Template version is unavailable");
      } else {
        if (!input.beforeTemplateRead) throw new Error("Template source authorization is required");
        const candidates = [];
        const names = await fs.readdir(layout.items);
        if (names.length > 10000) throw new Error("Template inventory exceeds limits");
        for (const name of names) {
          const raw = await maybeRead(path.join(layout.items, name));
          if (!raw) continue;
          const index = JSON.parse(raw.toString()) as { itemId: string; relativePath: string; revision?: string; deleted?: boolean };
          if (index.deleted || isTemplateRetirementPath(index.relativePath)) continue;
          // Never open a template artifact before the caller's current read grant.
          try { await input.beforeTemplateRead(index.itemId, index.relativePath); } catch { continue; }
          if (!await templateSourceRole(layout, index)) continue;
          let source, file, definition;
          try {
            source = await collaborationItem(layout, index.itemId);
            if (!source) continue;
            file = openPack(source.bytes, source.relativePath, source.revision, index.itemId).file;
            if (!file.templateJSON) continue;
            definition = validateTemplateDefinition(JSON.parse(file.templateJSON));
          } catch { continue; } // An invalid unrelated artifact cannot disable creation.

          if (definition.id !== selection.id || selection.version !== undefined && definition.version !== selection.version) continue;
          const authoring = file.templateAuthoringSourceJSON ? validatedLookSource(definition, JSON.parse(file.templateAuthoringSourceJSON)) : null;
          if (file.templateAuthoringSourceJSON && !authoring) throw new Error("Invalid template authoring source");
          candidates.push({ template: definition, sourceJSON: authoring ? json(authoring) : null, itemId: index.itemId, revision: source.revision, relativePath: source.relativePath });
        }
        candidates.sort((a, b) => b.template.version - a.template.version);
        const chosen = candidates[0];
        if (!chosen) throw new Error("Template source is unavailable");
        if (candidates[1]?.template.version === chosen.template.version) throw new Error("Template version is ambiguous");
        template = chosen.template; sourceJSON = chosen.sourceJSON;
        templateSource = { itemId: chosen.itemId, revision: chosen.revision, relativePath: chosen.relativePath };
      }
      const pack = openPack(input.bytes, input.relativePath, revision, input.itemId);
      const document = readDocument(pack.file);
      document.presentation.template = { id: template.id, version: template.version };
      if (selection.titleDefault) document.content.title = template.starter?.title || "Untitled";
      if (selection.bodyDefault) document.content.body = template.starter?.body ?? "";
      document.content.fields = { ...template.starter?.fields, ...(selection.fieldsDefault ? {} : document.content.fields) };
      const slash = input.relativePath.lastIndexOf("/");
      const parent = slash < 0 ? "" : input.relativePath.slice(0, slash);
      const title = document.content.title.replace(/[\/\\:*?"<>|\x00-\x1f]/g, " ").trim().slice(0, 80) || "Untitled";
      input.relativePath = `${parent ? `${parent}/` : ""}${title}-${input.itemId.slice(0, 8)}.textpack`;
      packPath(input.relativePath);
      input.bytes = encodePack(pack, { ...pack.file, ...writePayload(pack.file, document, { template, sourceJSON }) });
      validatePack(input.bytes, input.itemId);
    }
    if (input.baseRevision === null) await requirePortableCreationParents(layout, input.relativePath);
    // Identity is stable independently of title. Moves require a separate operation.
    let deletedRevision: string | undefined;
    for (const item of await fs.readdir(layout.items)) {
      const raw = await maybeRead(path.join(layout.items, item));
      if (!raw) continue;
      const saved = JSON.parse(raw.toString()) as { itemId: string; relativePath: string; deleted?: boolean; revision?: string };
      if (input.finderParentId !== undefined && saved.itemId === input.itemId) throw new Error("Finder item identity already exists");
      if (saved.deleted) {
        if (saved.itemId === input.itemId) deletedRevision = saved.revision;
        continue;
      }
      if (saved.itemId === input.itemId && saved.relativePath !== input.relativePath) throw new Error("Use a move operation to change a TextPack path");
      if (saved.itemId !== input.itemId && saved.relativePath.normalize("NFC").toLowerCase() === input.relativePath.normalize("NFC").toLowerCase()) throw new Error("TextPack path belongs to another item");
    }
    // A restored file is a new lifecycle. Never merge a pre-delete archive into it.
    const lifecycle = await readVaultLifecycle(layout, input.itemId);
    let lifecycleMismatch = false;
    let lifecycleMarker: string | undefined;
    if (lifecycle) {
      const marker = unzipSync(input.bytes, { filter: entry => entry.name === "texttext-lifecycle.json" })["texttext-lifecycle.json"];
      lifecycleMarker = lifecycle.marker;
      lifecycleMismatch = !marker || strFromU8(marker) !== lifecycle.marker;
    }
    // Compare against the exact last shared archive, including assets. Resolve
    // the merge before committing the intent so restart replay is deterministic.
    let committedBytes = input.bytes;
    const initialLifecycle = input.initialLifecycle && input.baseRevision === null && !deletedRevision && !lifecycle
      ? { lifecycle: input.operationId, marker: json({ version: 1, generation: input.operationId }) }
      : undefined;
    if (initialLifecycle) {
      // This is materialized output. Keep the incoming request fingerprint so
      // a retry can still recover a pre-marker creation receipt unchanged.
      const entries = unzipSync(committedBytes);
      entries["texttext-lifecycle.json"] = strToU8(initialLifecycle.marker);
      committedBytes = zipSync(entries, { level: 0, mtime: new Date(1980, 0, 1) });
      validatePack(committedBytes, input.itemId);
    }
    let committedBase = input.baseRevision;
    if (input.baseRevision !== null && !deletedRevision && !lifecycleMismatch) {
      const target = await targetPath(layout, input.relativePath);
      const current = await maybeRead(target);
      if (current && hash(current) !== input.baseRevision && hash(current) !== revision) {
        const history = await directory(layout.history, input.itemId);
        const base = await maybeRead(path.join(history, `${input.baseRevision}.textpack`));
        if (base && hash(base) === input.baseRevision) {
          // A current marker on incoming bytes does not make an older baseline
          // part of this lifecycle. Never reconcile across the restore boundary.
          if (lifecycleMarker !== undefined) {
            const baseMarker = unzipSync(base, { filter: entry => entry.name === "texttext-lifecycle.json" })["texttext-lifecycle.json"];
            lifecycleMismatch = !baseMarker || strFromU8(baseMarker) !== lifecycleMarker;
          }
          if (!lifecycleMismatch) {
            const merged = reconcileTextpacks(base, input.bytes, current);
            if (merged.status === "merged") {
              committedBytes = merged.bytes;
              committedBase = hash(current);
            }
          }
        }
      }
    }
    // Check the marker inside the existing lock before targetPath can make a folder.
    if (input.projectMemoryCreation) await requireProvisionedProjectMemoryFolder(layout, input);
    // Public visibility is changed only by the explicit publication writer.
    // Compare the resolved merge, so an offline edit may safely preserve a
    // marker published since its baseline without being allowed to forge one.
    const resolveCurrent = input.finderParentId === undefined && input.folderIntroductionId === undefined ? targetPath : existingTargetPath;
    const current = deletedRevision ? null : await maybeRead(await resolveCurrent(layout, input.relativePath));
    if (input.finderParentId !== undefined && current) throw new Error("Finder destination is occupied");
    if (!deletedRevision && !lifecycleMismatch && !samePublicationEntries(current, committedBytes)) throw new Error("Use Publish or Unpublish to change public visibility");
    await input.beforeCommit?.(input.relativePath);
    if (templateSource) {
      await input.beforeTemplateRead!(templateSource.itemId, templateSource.relativePath);
      const source = await collaborationItem(layout, templateSource.itemId);
      if (!source || source.revision !== templateSource.revision || source.relativePath !== templateSource.relativePath) throw new Error("Template source changed. Try again.");
    }
    input.signal?.throwIfAborted();
    if (input.projectMemoryCreation) await requireProvisionedProjectMemoryFolder(layout, input);
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), committedBytes);
    const intent: Intent = { itemId: input.itemId, operationId: input.operationId,
      relativePath: input.relativePath, baseRevision: committedBase, revision: hash(committedBytes), requestHash,
      ...(initialLifecycle && { initialLifecycle }),
      ...(input.folderIntroductionId !== undefined && { folderIntroductionId: input.folderIntroductionId }),
      ...(input.finderParentId !== undefined && { finderParentId: input.finderParentId }),
      ...(input.sharedMemoryProjectId && { sharedMemoryProjectId: input.sharedMemoryProjectId }),
      ...(input.activityActor && { activityActor: input.activityActor }),
      workspaceId: input.workspaceId, ...(templateSource ? { templateSource: { itemId: templateSource.itemId } } : {}), ...(input.audit ? { audit: input.audit } : {}) };
    if (lifecycleMismatch) intent.lifecycleMismatch = true;
    if (!lifecycleMismatch && input.liveReconcile && input.baseRevision !== null && current && committedBase === hash(current) &&
        intent.revision !== committedBase) {
      const checkpoint = await maybeRead(path.join(layout.collaboration, `${input.itemId}.json`));
      if (checkpoint) {
        try {
          intent.collaboration = projectVaultFileEdit(JSON.parse(checkpoint.toString()) as VaultCollaborationState,
            current, committedBytes, input.itemId) ?? undefined;
        } catch { /* Unsupported or ambiguous file edits keep the epoch fence. */ }
      }
    }
    if (deletedRevision) intent.deletedRevision = deletedRevision;
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
}

/** Patch one binary entry without replacing the live Yjs document. The entry
 * hash is the CAS base; unrelated text and other entries may advance freely. */
export async function writeVaultBinaryEntry(input: VaultLocation & {
  itemId: string; operationId: string; entryPath: string; expectedHash: string | null; expectedLifecycle: string | null;
  bytes: Uint8Array | null; audit: NonNullable<VaultWrite["audit"]>;
  beforeCommit?: (relativePath: string) => Promise<void>; signal?: AbortSignal;
}): Promise<VaultWriteResult> {
  segment(input.itemId); segment(input.operationId);
  if (!input.audit || !input.onReceipt) throw new Error("Binary entry mutation requires its audit sink");
  const parts = input.entryPath.split("/");
  if (parts[0] !== "assets" || parts.length < 2 || input.entryPath.length > 512 ||
      parts.some(part => !part || part === "." || part === "..") ||
      /[\\\x00-\x1f]/.test(input.entryPath)) throw new Error("Invalid binary entry path");
  if (input.expectedHash !== null && !/^[a-f0-9]{64}$/.test(input.expectedHash)) throw new Error("Invalid binary entry hash");
  if (input.expectedLifecycle !== null) segment(input.expectedLifecycle);
  if (input.bytes !== null && (!input.bytes.length || input.bytes.length > 16 * 1024 * 1024)) throw new Error("Binary entry exceeds limits");
  if (input.bytes === null && input.expectedHash === null) throw new Error("Binary entry deletion needs a base hash");
  const incomingHash = input.bytes === null ? null : hash(input.bytes);
  const requestHash = hash(json(["binary-entry-v1", input.itemId, input.entryPath, input.expectedHash, input.expectedLifecycle, incomingHash, input.audit]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    input.signal?.throwIfAborted();
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      await input.beforeCommit?.(receipt.result.relativePath);
      input.signal?.throwIfAborted();
      await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    const item = await collaborationItem(layout, input.itemId);
    if (!item) throw new Error("Binary entry file is missing or deleted");
    const lifecycle = (await readVaultLifecycle(layout, input.itemId))?.lifecycle ?? null;
    if (lifecycle !== input.expectedLifecycle) throw new VaultBinaryEntryConflictError();
    const pack = openPack(item.bytes, item.relativePath, item.revision, input.itemId);
    const name = pack.prefix + input.entryPath;
    const collision = Object.keys(pack.entries).find(existing => existing !== name &&
      existing.normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase());
    if (collision) throw new Error("Invalid binary entry path collision");
    const current = pack.entries[name];
    if ((current ? hash(current) : null) !== input.expectedHash) throw new VaultBinaryEntryConflictError();
    const entries = { ...pack.entries };
    if (input.bytes === null) delete entries[name];
    else entries[name] = new Uint8Array(input.bytes);
    const bytes = zipSync(Object.fromEntries(Object.keys(entries).sort().map(key =>
      [key, [entries[key], { level: 0, mtime: new Date(1980, 0, 1) }]])), { level: 0, mtime: new Date(1980, 0, 1) });
    validatePack(bytes, input.itemId);
    const baseline = await collaborationCheckpoint(layout, input.itemId, item);
    const collaboration = projectVaultFileEdit(baseline, item.bytes, bytes, input.itemId);
    if (!collaboration) throw new Error("Binary entry could not join the live document");
    await input.beforeCommit?.(item.relativePath);
    input.signal?.throwIfAborted();
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), bytes);
    const intent: Intent = { itemId: input.itemId, operationId: input.operationId,
      relativePath: item.relativePath, baseRevision: item.revision, revision: hash(bytes),
      requestHash, workspaceId: input.workspaceId, audit: input.audit, collaboration };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
}

/** File collaboration remains behind the store boundary. HTTP callers must
 * authorize each request; this layer never infers access from a file identity. */
export class VaultCollaborationEpochError extends Error {
  constructor(readonly epoch: number) { super("The file changed outside this collaboration session. Reopen and recover pending edits."); }
}
export class VaultCollaborationRecoveryError extends Error {
  constructor(readonly code: "recovery_unavailable" | "recovery_conflict" | "recovery_lifecycle") {
    super("Saved edits need review before they can be applied.");
  }
}
async function projectObservedMarkdown(layout: Layout, itemId: string, state: VaultCollaborationState,
  currentBytes: Uint8Array): Promise<VaultCollaborationState | null> {
  if (!/^[a-f0-9]{64}$/.test(state.revision)) return null;
  const previous = await maybeRead(path.join(layout.history, segment(itemId), `${state.revision}.textpack`));
  if (!previous || hash(previous) !== state.revision) return null;
  try {
    const before = openPack(previous, "Document.textpack", state.revision, itemId);
    const after = openPack(currentBytes, "Document.textpack", hash(currentBytes), itemId);
    // document.json is the file edit's base witness. If it changed, a raw
    // replacement might have come from an older copy and must start a new epoch.
    if (before.file.documentJSON !== after.file.documentJSON) return null;
    return projectVaultFileEdit(state, previous, currentBytes, itemId);
  } catch { return null; }
}

async function retainCollaborationEpoch(layout: Layout, itemId: string, state: VaultCollaborationState, deleted = false) {
  if (!Number.isSafeInteger(state.epoch) || state.epoch < 1) throw new Error("Invalid collaboration epoch");
  const folder = await directory(layout.collaboration, `${segment(itemId)}.epochs`);
  const target = path.join(folder, `${state.epoch}.json`);
  const existing = await maybeRead(target);
  if (existing) {
    // A later deletion is a lifecycle barrier, even if a file replacement
    // already invalidated this epoch. Never downgrade that barrier on reopen.
    const retained = JSON.parse(existing.toString());
    if (retained.version !== 1 || retained.state?.epoch !== state.epoch) throw new Error("Invalid retained collaboration epoch");
    // A crash can leave the archive durable before invalidation becomes
    // durable. If that epoch is still live, capture its latest accepted state
    // at the next boundary rather than keeping the abandoned earlier attempt.
    const next = { ...retained, state: /^[a-f0-9]{64}$/.test(state.revision) ? state : retained.state,
      deleted: retained.deleted || deleted };
    if (json(next) !== json(retained)) await atomicWrite(target, json(next));
    return;
  }
  // Older installations may already have discarded the revision. Do not
  // fabricate a recoverable causal baseline for those records.
  if (!/^[a-f0-9]{64}$/.test(state.revision)) return;
  await atomicWrite(target, json({ version: 1, state, deleted }));
  await syncDirectory(layout.collaboration);
}

async function observeCollaborationRevision(layout: Layout, itemId: string, revision: string | null,
  rawFileObservation = false) {
  const file = path.join(layout.collaboration, `${segment(itemId)}.json`);
  const raw = await maybeRead(file);
  if (!raw) return;
  const state = JSON.parse(raw.toString()) as VaultCollaborationState;
  if (!state.revision) {
    if (revision === null) await retainCollaborationEpoch(layout, itemId, state, true);
    return;
  }
  if (state.revision === revision) return;
  if (rawFileObservation && revision) {
    const item = await collaborationItem(layout, itemId);
    if (item && item.revision === revision) {
      const projected = await projectObservedMarkdown(layout, itemId, state, item.bytes);
      if (projected) {
        await atomicWrite(path.join(await directory(layout.history, itemId), `${revision}.textpack`), item.bytes);
        await atomicWrite(file, json(projected));
        return;
      }
    }
  }
  await retainCollaborationEpoch(layout, itemId, state, revision === null);
  await atomicWrite(file, json({ ...state, revision: "" }));
}
async function collaborationPath(layout: Layout, itemId: string) {
  const metadataPath = path.join(layout.items, `${segment(itemId)}.json`);
  const raw = await maybeRead(metadataPath);
  if (!raw) return null;
  const item = JSON.parse(raw.toString()) as { relativePath: string; deleted?: boolean };
  return item.deleted ? null : item.relativePath;
}
async function collaborationItem(layout: Layout, itemId: string) {
  const metadataPath = path.join(layout.items, `${segment(itemId)}.json`);
  const relativePath = await collaborationPath(layout, itemId);
  if (!relativePath) return null;
  const target = await targetPath(layout, relativePath);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const before = await fingerprint(target);
    const bytes = before ? await maybeRead(target) : null;
    const after = await fingerprint(target);
    if (before !== after) continue;
    if (!bytes || !after) return null;
    validatePack(bytes, itemId);
    return { relativePath, bytes, revision: hash(bytes),
      metadataPath, target, targetFingerprint: after };
  }
  throw new VaultBusyError();
}
async function collaborationCheckpoint(layout: Layout, itemId: string, item: NonNullable<Awaited<ReturnType<typeof collaborationItem>>>) {
  const file = path.join(layout.collaboration, `${itemId}.json`);
  const raw = await maybeRead(file);
  const saved = raw ? JSON.parse(raw.toString()) as VaultCollaborationState : null;
  if (saved && (!Number.isSafeInteger(saved.epoch) || saved.epoch < 1 || saved.epoch >= Number.MAX_SAFE_INTEGER)) throw new Error("Invalid collaboration epoch");
  if (saved?.revision === item.revision) {
    // A valid JSON file is not necessarily a valid Yjs baseline. Validate the
    // complete persisted state with a canonical empty update before serving it.
    const checked = applyVaultCollaboration(saved, item.bytes, ["AAA="], item.relativePath);
    if (checked.repairedBaseline) {
      await atomicWrite(file, json(checked.state));
      return checked.state;
    }
    return saved;
  }
  if (saved) {
    const projected = await projectObservedMarkdown(layout, itemId, saved, item.bytes);
    if (projected) {
      await atomicWrite(path.join(await directory(layout.history, itemId), `${item.revision}.textpack`), item.bytes);
      await atomicWrite(file, json(projected));
      return projected;
    }
  }
  const state = seedVaultCollaboration(item.bytes, itemId, saved ? saved.epoch + 1 : 1);
  if (saved) await retainCollaborationEpoch(layout, itemId, saved);
  const historyPath = path.join(await directory(layout.history, itemId), `${item.revision}.textpack`);
  const history = await maybeRead(historyPath);
  if (history && hash(history) !== item.revision) throw new Error("Collaboration history is corrupt");
  if (!history) await atomicWrite(historyPath, item.bytes);
  await atomicWrite(file, json(state));
  return state;
}

type CachedCollaboration = {
  metadataPath: string;
  metadataFingerprint: string;
  target: string;
  targetFingerprint: string;
  checkpointPath: string;
  checkpointFingerprint: string;
  state: VaultCollaborationState & { relativePath: string; presentation: { templateJSON: string | null; templateAuthoringSourceJSON: string | null } };
  weight: number;
};
const collaborationReadCache = new Map<string, CachedCollaboration>();
const MAX_COLLABORATION_CACHE_ENTRIES = 32;
const MAX_COLLABORATION_CACHE_WEIGHT = 16 * 1024 * 1024;
let collaborationReadCacheWeight = 0;

function collaborationCacheKey(layout: Layout, itemId: string) {
  return `${layout.workspace}\0${itemId}`;
}

function dropCachedCollaboration(key: string) {
  const previous = collaborationReadCache.get(key);
  if (!previous) return;
  collaborationReadCache.delete(key);
  collaborationReadCacheWeight -= previous.weight;
}

function cacheCollaboration(key: string, value: CachedCollaboration) {
  dropCachedCollaboration(key);
  if (value.weight > MAX_COLLABORATION_CACHE_WEIGHT) return;
  collaborationReadCache.set(key, value);
  collaborationReadCacheWeight += value.weight;
  while (collaborationReadCache.size > MAX_COLLABORATION_CACHE_ENTRIES ||
      collaborationReadCacheWeight > MAX_COLLABORATION_CACHE_WEIGHT) {
    const oldest = collaborationReadCache.keys().next().value as string | undefined;
    if (!oldest) break;
    dropCachedCollaboration(oldest);
  }
}

async function readCachedCollaboration(layout: Layout, itemId: string) {
  const key = collaborationCacheKey(layout, itemId);
  const cached = collaborationReadCache.get(key);
  if (!cached || await hasPendingWork(layout)) return null;
  const [metadataFingerprint, targetFingerprint, checkpointFingerprint] = await Promise.all([
    fingerprint(cached.metadataPath),
    fingerprint(cached.target),
    fingerprint(cached.checkpointPath),
  ]);
  if (await hasPendingWork(layout) || metadataFingerprint !== cached.metadataFingerprint ||
      targetFingerprint !== cached.targetFingerprint || checkpointFingerprint !== cached.checkpointFingerprint) {
    dropCachedCollaboration(key);
    return null;
  }
  collaborationReadCache.delete(key);
  collaborationReadCache.set(key, cached);
  return { ...cached.state };
}

export async function readVaultCollaboration(input: VaultLocation & { itemId: string }) {
  segment(input.itemId);
  const layout = await setup(input);
  const cached = await readCachedCollaboration(layout, input.itemId);
  if (cached) return cached;
  const key = collaborationCacheKey(layout, input.itemId);
  const result = await locked(layout, async () => {
    await recover(layout);
    const item = await collaborationItem(layout, input.itemId);
    if (!item) return null;
    const pack = openPack(item.bytes, item.relativePath, item.revision, input.itemId).file;
    const state = { ...await collaborationCheckpoint(layout, input.itemId, item), relativePath: item.relativePath,
      presentation: { templateJSON: pack.templateJSON ?? null, templateAuthoringSourceJSON: pack.templateAuthoringSourceJSON ?? null } };
    const checkpointPath = path.join(layout.collaboration, `${input.itemId}.json`);
    const [metadataFingerprint, targetFingerprint, checkpointFingerprint] = await Promise.all([
      fingerprint(item.metadataPath),
      fingerprint(item.target),
      fingerprint(checkpointPath),
    ]);
    const cache = metadataFingerprint && targetFingerprint === item.targetFingerprint && checkpointFingerprint
      ? { metadataPath: item.metadataPath, metadataFingerprint, target: item.target, targetFingerprint,
          checkpointPath, checkpointFingerprint, state, weight: (state.update.length + JSON.stringify(state.presentation).length) * 2 + 512 }
      : null;
    return { state, cache };
  });
  if (!result) {
    dropCachedCollaboration(key);
    return null;
  }
  if (result.cache) cacheCollaboration(key, result.cache);
  return result.state;
}

/** Ephemeral human presence for file-backed items. Sessions live in separate
 * bounded files and share the vault writer lock with collaboration checkpoints,
 * so a changed or deleted TextPack fences every old heartbeat and reader. */
export const VAULT_PRESENCE_STALE_MS = 30_000;
const MAX_VAULT_PRESENCE_PEERS = 32;
const presenceClientId = /^p-[0-9a-f-]{36}$/;
export type VaultPresencePeer = {
  clientId: string; userName: string; color: string;
  role: "editor" | "viewer"; awareness: string | null;
  recentRead?: true;
  recentEdit?: true;
  passageStreamId?: string;
};
type VaultPresenceRow = VaultPresencePeer & {
  principal: string; epoch: number; awarenessClientId: number;
  expiresAt: number; sessionExpiresAt: number;
};
type VaultPresenceLocation = VaultLocation & { itemId: string };
type VaultPresenceIdentity = {
  clientId: string; principal: string; epoch: number; awarenessClientId: number;
  sessionExpiresAt: number; userName: string; color: string;
  role: "editor" | "viewer";
};
export class VaultPresenceSessionError extends Error {
  constructor() { super("Join item presence again."); }
}
function validPresencePrincipal(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 1024) return false;
  if (value.startsWith("account:")) return value.length > "account:".length;
  if (!value.startsWith("native-agent:")) return false;
  try {
    const identity = JSON.parse(value.slice("native-agent:".length));
    return Array.isArray(identity) && identity.length === 3 &&
      typeof identity[0] === "string" && identity[0].length > 0 && identity[0].length <= 256 && !/[\u0000-\u001f\u007f]/.test(identity[0]) &&
      typeof identity[1] === "string" && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(identity[1]) &&
      typeof identity[2] === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(identity[2]) &&
      value === `native-agent:${JSON.stringify(identity)}`;
  } catch { return false; }
}
function validPresenceIdentity(value: VaultPresenceIdentity) {
  if (!presenceClientId.test(value.clientId) || !validPresencePrincipal(value.principal) ||
      !Number.isSafeInteger(value.epoch) || value.epoch < 1 ||
      !Number.isSafeInteger(value.awarenessClientId) || value.awarenessClientId < 0 || value.awarenessClientId > 0xffffffff ||
      !Number.isSafeInteger(value.sessionExpiresAt) || value.sessionExpiresAt <= Date.now() ||
      !value.userName.trim() || value.userName.length > 200 ||
      !/^#[0-9a-f]{6}$/i.test(value.color) || !["editor", "viewer"].includes(value.role)) {
    throw new Error("Invalid vault presence identity");
  }
}
async function presenceRows(layout: Layout, itemId: string, epoch: number) {
  const dir = await directory(layout.presence, segment(itemId));
  const rows: VaultPresenceRow[] = [];
  let scanned = 0;
  for await (const entry of await fs.opendir(dir)) {
    if (++scanned > MAX_VAULT_PRESENCE_PEERS * 4) throw new Error("Vault presence capacity exceeded");
    if (!presenceClientId.test(entry.name.replace(/\.json$/, "")) || !entry.name.endsWith(".json")) continue;
    const file = path.join(dir, entry.name);
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 24 * 1024) throw new Error("Invalid vault presence row");
    const row = JSON.parse(await fs.readFile(file, "utf8")) as VaultPresenceRow;
    if (row.clientId !== entry.name.slice(0, -5) || !Number.isSafeInteger(row.epoch) ||
        !Number.isSafeInteger(row.expiresAt) || !Number.isSafeInteger(row.sessionExpiresAt) ||
        !Number.isSafeInteger(row.awarenessClientId) || !validPresencePrincipal(row.principal) ||
        typeof row.userName !== "string" || typeof row.color !== "string" ||
        (row.role !== "editor" && row.role !== "viewer") ||
        (row.passageStreamId !== undefined && !/^[a-f0-9]{64}$/.test(row.passageStreamId)) ||
        (row.awareness !== null && (typeof row.awareness !== "string" || row.awareness.length > 20 * 1024))) {
      throw new Error("Invalid vault presence row");
    }
    if (row.epoch !== epoch || row.expiresAt <= Date.now() || row.sessionExpiresAt <= Date.now()) {
      await fs.rm(file);
      continue;
    }
    rows.push(row);
  }
  if (rows.length > MAX_VAULT_PRESENCE_PEERS) throw new Error("Vault presence capacity exceeded");
  return { dir, rows };
}
function disclosedPresence(rows: VaultPresenceRow[]): VaultPresencePeer[] {
  // Older editors hide recentEdit peers from their active roster. Read rows have no caret.
  return rows.map(({ clientId, userName, color, role, awareness, recentRead, recentEdit, passageStreamId }) =>
    ({ clientId, userName, color, role, awareness, ...(recentRead && { recentRead }),
      ...((recentRead || recentEdit) && { recentEdit: true as const }), ...(passageStreamId && { passageStreamId }) }));
}
async function currentPresence(layout: Layout, itemId: string) {
  await recover(layout);
  const item = await collaborationItem(layout, itemId);
  if (!item) {
    const dir = path.join(layout.presence, segment(itemId));
    try {
      const info = await fs.lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid vault presence directory");
      await fs.rm(dir, { recursive: true }); // Ephemeral sessions cannot survive item deletion.
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return null;
  }
  const state = await collaborationCheckpoint(layout, itemId, item);
  return { state, relativePath: item.relativePath, ...await presenceRows(layout, itemId, state.epoch) };
}
export async function readVaultPresence(input: VaultPresenceLocation) {
  segment(input.itemId);
  const layout = await setup(input);
  return locked(layout, async () => {
    const current = await currentPresence(layout, input.itemId);
    return current ? { epoch: current.state.epoch, presence: disclosedPresence(current.rows) } : null;
  });
}
export async function joinVaultPresence(input: VaultPresenceLocation & VaultPresenceIdentity & {
  beforeCommit?: (relativePath: string) => Promise<void>;
  recentActivity?: { kind: "read" | "edit"; revision: string; awareness: string | null };
  passageStreamId?: string;
}) {
  segment(input.itemId); validPresenceIdentity(input);
  if (input.passageStreamId && (!/^[a-f0-9]{64}$/.test(input.passageStreamId) ||
      !input.principal.startsWith("native-agent:") || input.role !== "editor" || input.recentActivity)) throw new VaultPresenceSessionError();
  const layout = await setup(input);
  return locked(layout, async () => {
    const current = await currentPresence(layout, input.itemId);
    if (!current) return null;
    if (input.epoch !== current.state.epoch) throw new VaultCollaborationEpochError(current.state.epoch);
    if (input.recentActivity && current.state.revision !== input.recentActivity.revision) return null;
    const previous = current.rows.find(row => row.clientId === input.clientId);
    if (previous && (!input.recentActivity || previous.principal !== input.principal || !previous.recentRead && !previous.recentEdit)) throw new VaultPresenceSessionError();
    if (!previous && current.rows.length >= MAX_VAULT_PRESENCE_PEERS) throw new Error("Vault presence capacity exceeded");
    await input.beforeCommit?.(current.relativePath);
    if (input.sessionExpiresAt <= Date.now()) throw new VaultPresenceSessionError();
    const row: VaultPresenceRow = {
      clientId: input.clientId, principal: input.principal, epoch: input.epoch,
      awarenessClientId: input.awarenessClientId, sessionExpiresAt: input.sessionExpiresAt,
      userName: input.userName, color: input.color, role: input.role, awareness: input.recentActivity?.awareness ?? null,
      ...(input.recentActivity?.kind === "read" && { recentRead: true }),
      ...(input.recentActivity?.kind === "edit" && { recentEdit: true }),
      ...(input.passageStreamId && { passageStreamId: input.passageStreamId }),
      expiresAt: Date.now() + VAULT_PRESENCE_STALE_MS,
    };
    await atomicWrite(path.join(current.dir, `${input.clientId}.json`), json(row));
    return { epoch: current.state.epoch, presence: disclosedPresence([...current.rows.filter(peer => peer !== previous), row]) };
  });
}
export async function updateVaultPresence(input: VaultPresenceLocation & VaultPresenceIdentity & {
  awareness: string | null; beforeCommit?: (relativePath: string) => Promise<void>;
}) {
  segment(input.itemId); validPresenceIdentity(input);
  if (input.awareness !== null && (typeof input.awareness !== "string" || input.awareness.length > 20 * 1024)) throw new Error("Invalid vault presence awareness");
  const layout = await setup(input);
  return locked(layout, async () => {
    const current = await currentPresence(layout, input.itemId);
    if (!current) return null;
    if (input.epoch !== current.state.epoch) throw new VaultCollaborationEpochError(current.state.epoch);
    const existing = current.rows.find(row => row.clientId === input.clientId);
    if (!existing || existing.principal !== input.principal ||
        existing.awarenessClientId !== input.awarenessClientId || existing.sessionExpiresAt !== input.sessionExpiresAt) {
      throw new VaultPresenceSessionError();
    }
    await input.beforeCommit?.(current.relativePath);
    if (input.sessionExpiresAt <= Date.now()) throw new VaultPresenceSessionError();
    const row: VaultPresenceRow = { ...existing, userName: input.userName, color: input.color,
      role: input.role, awareness: input.awareness, expiresAt: Date.now() + VAULT_PRESENCE_STALE_MS };
    await atomicWrite(path.join(current.dir, `${input.clientId}.json`), json(row));
    return { epoch: current.state.epoch, presence: disclosedPresence(current.rows.map(peer => peer.clientId === input.clientId ? row : peer)) };
  });
}
export async function leaveVaultPresence(input: VaultPresenceLocation & Pick<VaultPresenceIdentity, "clientId" | "principal" | "epoch"> & {
  beforeCommit?: (relativePath: string) => Promise<void>;
}) {
  segment(input.itemId);
  if (!presenceClientId.test(input.clientId) || !validPresencePrincipal(input.principal)) throw new VaultPresenceSessionError();
  const layout = await setup(input);
  return locked(layout, async () => {
    const current = await currentPresence(layout, input.itemId);
    if (!current) return null;
    if (input.epoch !== current.state.epoch) throw new VaultCollaborationEpochError(current.state.epoch);
    const existing = current.rows.find(row => row.clientId === input.clientId);
    if (!existing || existing.principal !== input.principal) throw new VaultPresenceSessionError();
    await input.beforeCommit?.(current.relativePath);
    await fs.rm(path.join(current.dir, `${input.clientId}.json`));
    return { epoch: current.state.epoch, presence: disclosedPresence(current.rows.filter(row => row.clientId !== input.clientId)) };
  });
}
async function prepareEpochRecovery(layout: Layout, itemId: string, epoch: number, pending: string,
  current: VaultCollaborationState, bytes: Uint8Array, relativePath: string, signal?: AbortSignal) {
  if (epoch >= current.epoch || current.epoch - epoch > 64) throw new VaultCollaborationRecoveryError("recovery_unavailable");
  const folder = await directory(layout.collaboration, `${segment(itemId)}.epochs`);
  const readEpoch = async (number: number): Promise<RetainedCollaborationEpoch> => {
    const raw = await maybeRead(path.join(folder, `${number}.json`));
    if (!raw) throw new VaultCollaborationRecoveryError("recovery_unavailable");
    const record = JSON.parse(raw.toString()) as RetainedCollaborationEpoch;
    if (record.version !== 1 || record.state?.epoch !== number || typeof record.deleted !== "boolean") throw new Error("Invalid retained collaboration epoch");
    return record;
  };
  let result: ReturnType<typeof applyVaultCollaboration> | undefined;
  const boardMoves: ReturnType<typeof applyVaultCollaboration>["boardMoves"] = [];
  for (let number = epoch; number < current.epoch; number++) {
    signal?.throwIfAborted();
    const retained = await readEpoch(number);
    if (retained.deleted) throw new VaultCollaborationRecoveryError("recovery_lifecycle");
    const target = number + 1 === current.epoch ? current : (await readEpoch(number + 1)).state;
    if (!/^[a-f0-9]{64}$/.test(target.revision)) throw new Error("Invalid retained collaboration revision");
    const targetBytes = number + 1 === current.epoch ? bytes
      : await maybeRead(path.join(layout.history, itemId, `${target.revision}.textpack`));
    if (!targetBytes) throw new VaultCollaborationRecoveryError("recovery_unavailable");
    validatePack(targetBytes, itemId);
    const merged = reconcileVaultCollaborationEpoch(retained, pending, target, targetBytes, relativePath);
    if (merged.status !== "merged") throw new VaultCollaborationRecoveryError("recovery_conflict");
    boardMoves.push(...merged.boardMoves);
    result = merged;
    pending = merged.state.update;
  }
  if (!result) throw new VaultCollaborationRecoveryError("recovery_unavailable");
  return { ...result, boardMoves };
}

export async function pushVaultCollaboration(input: VaultLocation & {
  itemId: string; operationId: string; epoch: number; updates?: string[]; recoveryUpdate?: string; externalBody?: string; externalPath?: string;
  audit: NonNullable<VaultWrite["audit"]>;
  beforeCommit?: (relativePath: string) => Promise<void>;
  signal?: AbortSignal;
}): Promise<VaultWriteResult> {
  segment(input.itemId); segment(input.operationId);
  if (!input.audit || !input.onReceipt) throw new Error("Vault collaboration requires its audit sink");
  if (!Number.isSafeInteger(input.epoch) || input.epoch < 1) throw new Error("Invalid collaboration epoch");
  const recovering = input.recoveryUpdate !== undefined;
  const replacing = input.externalBody !== undefined;
  if (replacing ? (recovering || input.updates !== undefined || typeof input.externalBody !== "string" ||
      Buffer.byteLength(input.externalBody) > 256 * 1024 || typeof input.externalPath !== "string") : recovering ? (input.updates !== undefined || typeof input.recoveryUpdate !== "string" ||
      !input.recoveryUpdate.length || input.recoveryUpdate.length > 6 * 1024 * 1024) :
      (!Array.isArray(input.updates) || !input.updates.length || input.updates.length > 64 ||
      input.updates.some(update => typeof update !== "string" || update.length > 512 * 1024) ||
      input.updates.reduce((sum, update) => sum + update.length, 0) > 6 * 1024 * 1024)) throw new Error("Collaboration update exceeds limits");
  if (replacing) packPath(input.externalPath!);
  const requestHash = hash(json(replacing
    ? ["collaboration-external-body", input.itemId, input.epoch, input.externalPath, input.externalBody, input.audit]
    : recovering
    ? ["collaboration-recovery", input.itemId, input.epoch, input.recoveryUpdate, input.audit]
    : ["collaboration", input.itemId, input.epoch, input.updates, input.audit]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    input.signal?.throwIfAborted();
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      await input.beforeCommit?.(receipt.result.relativePath);
      input.signal?.throwIfAborted();
      await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    const item = await collaborationItem(layout, input.itemId);
    if (!item) throw new Error("Collaboration file is missing or deleted");
    if (replacing && item.relativePath !== input.externalPath) throw new VaultCollaborationRecoveryError("recovery_conflict");
    const baseline = await collaborationCheckpoint(layout, input.itemId, item);
    if (!recovering && baseline.epoch !== input.epoch) throw new VaultCollaborationEpochError(baseline.epoch);
    const next = replacing ? replaceVaultCollaborationBody(baseline, item.bytes, input.externalBody!, item.relativePath)
      : recovering ? await prepareEpochRecovery(layout, input.itemId, input.epoch, input.recoveryUpdate!, baseline, item.bytes, item.relativePath, input.signal)
      : applyVaultCollaboration(baseline, item.bytes, input.updates!, item.relativePath);
    validatePack(next.bytes, input.itemId);
    const boardMoves = [];
    if (input.audit.actorType === "human" && next.state.revision !== item.revision && next.boardMoves.length) {
      const { file } = openPack(next.bytes, item.relativePath, next.state.revision);
      const document = readDocument(file);
      const template = readTemplate(file, document);
      for (const move of next.boardMoves) {
        const field = template.fields.find(field => field.id === move.field);
        if (field?.type !== "enum" || field.multiple || document.content.fields[move.field] !== move.to) continue;
        const options = statusWorkflowOptions(field, move.from)?.next ?? field.options;
        if (options.some(option => option.value === move.to)) boardMoves.push(boardMoveStatusDigest(move.field, move.to));
      }
    }
    await input.beforeCommit?.(item.relativePath);
    input.signal?.throwIfAborted();
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), next.bytes);
    if (replacing) {
      try {
        await input.beforeCommit?.(item.relativePath);
        input.signal?.throwIfAborted();
      } catch (error) {
        await fs.rm(pendingDir, { recursive: true });
        throw error;
      }
    }
    const intent: Intent = { itemId: input.itemId, operationId: input.operationId,
      relativePath: item.relativePath, baseRevision: item.revision, revision: next.state.revision,
      requestHash, workspaceId: input.workspaceId, audit: input.audit, collaboration: next.state,
      ...(boardMoves.length ? { boardMoves } : {}) };
    input.signal?.throwIfAborted();
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
}

const retirementDirectory = (layout: Layout) => path.join(layout.control, "template-retirements");
const retirementFile = (layout: Layout, itemId: string) => path.join(retirementDirectory(layout), `${segment(itemId)}.role`);

function packRetirement(bytes: Uint8Array, relativePath: string): TemplateRetirement {
  if (bytes.byteLength > 64 * 1024) throw new Error("Template retirement record exceeds limits");
  const document = readDocument(openPack(bytes, relativePath, hash(bytes)).file);
  if (document.content.fields.texttextRecordType !== "template-retirement") throw new Error("Invalid template retirement record");
  return parseTemplateRetirement(document.content.body);
}

async function rememberTemplateRetirement(layout: Layout, relativePath: string, itemId: string, bytes: Uint8Array) {
  if (!isTemplateRetirementPath(relativePath)) return;
  try { packRetirement(bytes, relativePath); } catch { return; }
  await directory(layout.control, "template-retirements");
  if (!await maybeRead(retirementFile(layout, itemId))) {
    await createExclusive(retirementFile(layout, itemId), Buffer.from(itemId + "\n"));
  }
}

/** Resolve retirement internally before returning any authorized source. */
async function retiredTemplateIds(layout: Layout): Promise<Set<string>> {
  const retired = new Set<string>();
  const archive = retirementDirectory(layout);
  const archiveInfo = await fs.lstat(archive).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (archiveInfo) {
    if (!archiveInfo.isDirectory()) throw new Error("Invalid template retirement record directory");
    const names = (await fs.readdir(archive)).filter(name => /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.role$/.test(name));
    if (names.length > 10_000) throw new Error("Template retirement history exceeds limits");
    let scannedForRawMove = false;
    for (const name of names) {
      const itemId = name.slice(0, -".role".length);
      const claim = await maybeRead(path.join(archive, name));
      if (!claim) continue;
      if (claim.toString() !== itemId + "\n") throw new Error("Invalid template retirement role");
      const metadataFile = path.join(layout.items, `${itemId}.json`);
      let indexed = await maybeRead(metadataFile);
      if (!indexed) continue;
      let item = JSON.parse(indexed.toString()) as IndexedItem;
      if (item.deleted) continue;
      let bytes = await boundedRetirementPack(layout, item.relativePath, itemId);
      if (!bytes && !scannedForRawMove) {
        // A raw rename may have just removed the old indexed path.
        await manifestSnapshot(layout);
        scannedForRawMove = true;
        indexed = await maybeRead(metadataFile);
        if (!indexed) continue;
        item = JSON.parse(indexed.toString()) as IndexedItem;
        if (item.deleted) continue;
        bytes = await boundedRetirementPack(layout, item.relativePath, itemId);
      }
      if (bytes) retired.add(packRetirement(bytes, item.relativePath).templateId);
      if (retired.size > 1000) throw new Error("Template retirement inventory exceeds limits");
    }
  }
  let folder = layout.workspace;
  for (const name of ["Templates", "Retired"]) {
    // Match client path recognition even on case-insensitive filesystems.
    if (!(await fs.readdir(/* turbopackIgnore: true */ folder)).includes(name)) return retired;
    folder = path.join(/* turbopackIgnore: true */ folder, name);
    try { const info = await fs.lstat(folder); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid retirement directory"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return retired; throw error; }
  }
  const candidates = (await fs.readdir(/* turbopackIgnore: true */ folder)).filter(name => name.endsWith(".textpack"));
  if (candidates.length > 1000) throw new Error("Template retirement inventory exceeds limits");
  for (const name of candidates) {
    const bytes = await boundedRetirementPack(layout, `Templates/Retired/${name}`); if (!bytes) continue;
    retired.add(packRetirement(bytes, `Templates/Retired/${name}`).templateId);
  }
  return retired;
}

async function boundedRetirementPack(layout: Layout, relativePath: string, itemId?: string) {
  const target = await verifyFolderParents(layout.workspace, relativePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!target) return null;
  const info = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return null;
  if (info.size > 64 * 1024) throw new Error("Template retirement record exceeds limits");
  const bytes = await maybeRead(target);
  if (itemId && bytes) {
    try { validatePack(bytes, itemId); } catch { return null; }
  }
  return bytes;
}

export async function retireVaultTemplate(input: VaultLocation & {
  templateId: string; sourceItemId: string; sourceHash: string; operationId: string;
  audit: NonNullable<VaultWrite["audit"]>;
  beforeCommit: (relativePath: string) => Promise<void>;
  beforeSourceRead: (itemId: string, relativePath: string) => Promise<void>;
}): Promise<VaultWriteResult> {
  segment(input.operationId); segment(input.sourceItemId);
  if (!input.onReceipt || !/^[a-f0-9]{64}$/.test(input.sourceHash) || input.templateId.startsWith("texttext.")) throw new Error("Read a custom template and provide its source hash");
  const itemId = templateRetirementIdentity(input.operationId);
  const relativePath = `Templates/Retired/${itemId}.textpack`;
  const requestHash = hash(json(["retire-template", input.templateId, input.sourceItemId, input.sourceHash, input.audit]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.beforeCommit(relativePath);
    if (!input.receiptOnly) await recover(layout);
    const source = await collaborationItem(layout, input.sourceItemId);
    if (!source) throw new Error("Template source is unavailable");
    await input.beforeSourceRead(input.sourceItemId, source.relativePath);
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    if (source.revision !== input.sourceHash || !await templateSourceRole(layout, { ...source, itemId: input.sourceItemId }, source.bytes)) throw new Error("Template source changed. Read it again.");
    const file = openPack(source.bytes, source.relativePath, source.revision, input.sourceItemId).file;
    const template = validateTemplateDefinition(JSON.parse(file.templateJSON ?? "null"));
    if (template.id !== input.templateId) throw new Error("Template identity does not match its source");
    if ((await retiredTemplateIds(layout)).has(template.id)) throw new Error("This template is already retired");
    const built = buildTemplateRetirement({ format: "texttext-template-retirement", version: 1, templateId: template.id, sourceItemId: input.sourceItemId, sourceHash: input.sourceHash, sourceVersion: template.version }, template.name, input.operationId);
    validatePack(built.bytes, itemId);
    if (await maybeRead(path.join(layout.items, `${itemId}.json`)) || await maybeRead(await targetPath(layout, relativePath))) throw new Error("Retirement record identity is occupied");
    await input.beforeCommit(relativePath); await input.beforeSourceRead(input.sourceItemId, source.relativePath);
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), built.bytes);
    const intent: Intent = { itemId, operationId: input.operationId, relativePath, baseRevision: null, revision: hash(built.bytes), requestHash, workspaceId: input.workspaceId, audit: input.audit };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent)); await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
}

/** Create immutable library artifacts through the same durable file intent as ordinary documents. */
const folderMetadataCache = new FolderViewMetadataCache();
/** Scan all siblings, retaining only bounded metadata and negative results, never archive bytes. */
async function scanFolderViews(layout: Layout, folder: string) {
  let canonical: string;
  try { canonical = await existingTargetPath(layout, folderViewPath(folder)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const directoryPath = path.dirname(canonical);
  const names = await fs.readdir(directoryPath).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
  const files: NonNullable<ReturnType<typeof extractFolderViewMetadata>>[] = [];
  let returnedBytes = 0;
  for (const name of names.filter(name => name.toLowerCase().endsWith(".textpack"))) {
    const relativePath = folder ? `${folder}/${name}` : name;
    const target = await existingTargetPath(layout, relativePath);
    const signature = await fingerprint(target);
    if (!signature) continue;
    let metadata = folderMetadataCache.get(target, signature);
    if (metadata === undefined) {
      const stat = await fs.stat(target);
      if (stat.size > 64 * 1024 * 1024) throw new Error("Folder view file exceeds limits");
      const bytes = await maybeRead(target);
      if (!bytes) continue;
      metadata = extractFolderViewMetadata(bytes, relativePath, hash(bytes));
      if (await fingerprint(target) !== signature) throw new Error("The folder changed while reading its settings. Try again.");
      folderMetadataCache.put(target, signature, metadata);
    }
    if (!metadata) continue;
    returnedBytes += Buffer.byteLength(metadata.documentJSON ?? "") + Buffer.byteLength(metadata.templateJSON ?? "");
    if (files.length >= 16 || returnedBytes > 4 * 1024 * 1024) throw new Error("Folder view response exceeds limits");
    files.push(metadata);
  }
  return files;
}
async function folderViewLocked(layout: Layout, folder: string) {
  const files = await scanFolderViews(layout, folder);
  const views = files.map(file => ({ file, view: readFolderView(file) })).filter(value => value.view !== null);
  if (views.length > 1) throw new Error("This folder contains multiple folder views");
  const selected = views[0];
  if (!selected) return null;
  const bytes = await maybeRead(await existingTargetPath(layout, selected.file.path));
  if (!bytes || hash(bytes) !== selected.file.hash) throw new Error("The folder view changed. Try again.");
  const pack = openPack(bytes, selected.file.path, selected.file.hash);
  return { itemId: packIdentity(pack.file.markdown), relativePath: selected.file.path, revision: selected.file.hash, bytes, view: selected.view! };
}

type FolderViewSource = { itemId: string; relativePath: string; revision: string };
type MakeFolderView = { folderId: string | null; query?: FolderRecordQuery } & (
  { layout: AgentFolderLayout; sourceRecordId?: string; definition?: never } |
  { definition: TemplateDefinition; layout?: never; sourceRecordId?: never }
);
type FolderTemplateTarget = { templateId: string; templateVersion: number; source?: { itemId: string; revision: string }; target?: "collection"; makeView?: never }
  | { makeView: MakeFolderView; target: "collection"; templateId?: never; templateVersion?: never; source?: never };

async function resolveAgentBoard(layout: Layout, folder: string, request: MakeFolderView,
  authorize: (id: string, path: string) => Promise<void>) {
  const explicitId = request.sourceRecordId;
  const manifest = await manifestSnapshot(layout);
  const sourceFolder = request.query?.source_folder_id && manifest.folderIdentities.find(entry => entry.itemId === request.query?.source_folder_id);
  const candidates = manifest.items.filter(item => {
    if (explicitId && item.itemId !== explicitId) return false;
    if (request.query && explicitId) return !request.query.source_folder_id ||
      Boolean(sourceFolder && item.relativePath.startsWith(sourceFolder.relativePath + "/"));
    return path.posix.dirname(item.relativePath) === (folder || ".");
  });
  if (candidates.length > 100) throw new Error("Choose a source record to identify this folder's board workflow.");
  let chosen: { template: TemplateDefinition; source: FolderViewSource } | undefined;
  let remaining = 64 * 1024 * 1024;
  for (const candidate of candidates) {
    if (explicitId) await authorize(candidate.itemId, candidate.relativePath);
    else {
      try { await authorize(candidate.itemId, candidate.relativePath); }
      catch { continue; }
    }
    remaining -= manifest.byteSizes[candidate.itemId] ?? 0;
    if (remaining < 0) throw new Error("Choose a smaller source record to identify this folder's board workflow.");
    const item = await collaborationItem(layout, candidate.itemId);
    if (!item || item.relativePath !== candidate.relativePath || item.revision !== candidate.revision) {
      throw new Error("A board source changed. Try again.");
    }
    const { file } = openPack(item.bytes, item.relativePath, item.revision, candidate.itemId);
    if (readFolderView(file)) continue;
    let template;
    try { template = agentRecordBoard(readTemplate(file, readDocument(file))); }
    catch { continue; }
    if (!template) continue;
    if (chosen && json(chosen.template) !== json(template)) {
      throw new Error("This folder contains different board workflows. Choose a source record.");
    }
    chosen ??= { template, source: { itemId: candidate.itemId, relativePath: item.relativePath, revision: item.revision } };
  }
  if (!chosen && explicitId) throw new Error("Choose a readable record in the view’s source with a declared board workflow.");
  return chosen;
}

export async function setVaultFolderTemplate(input: VaultLocation & FolderTemplateTarget & {
  folder: string; operationId: string; expectedRevision: string | null;
  audit: NonNullable<VaultWrite["audit"]>; beforeCommit: (folder: string) => Promise<void>;
  beforeTemplateRead: (itemId: string, relativePath: string) => Promise<void>;
}): Promise<VaultWriteResult> {
  folderViewPath(input.folder); segment(input.operationId);
  if (!input.onReceipt || input.expectedRevision !== null && !/^[a-f0-9]{64}$/.test(input.expectedRevision)) throw new Error("Provide the current folder view hash or null for a new view");
  const requestHash = hash(json(input.makeView
    ? ["make-view", input.folder, input.expectedRevision, input.makeView, input.audit]
    : [input.target === "collection" ? "folder-collection" : "folder-default", input.folder, input.expectedRevision, input.templateId, input.templateVersion, input.source ?? null, input.audit]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.beforeCommit(input.folder);
    if (!input.receiptOnly) await recover(layout);
    let source: Awaited<ReturnType<typeof collaborationItem>> = null;
    if (input.source) {
      segment(input.source.itemId);
      source = await collaborationItem(layout, input.source.itemId);
      if (!source) throw new Error("Template source is unavailable");
      await input.beforeTemplateRead(input.source.itemId, source.relativePath);
    }
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    if (input.target === "collection") {
      try { await existingFolder(layout, input.folder); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Folder not found.");
        throw error;
      }
    }
    const makeView = input.makeView;
    if (makeView) await requireFinderParent(layout, folderViewPath(input.folder), makeView.folderId);
    let exemplar: Awaited<ReturnType<typeof resolveAgentBoard>>;
    let template, authoring;
    if (makeView?.definition) {
      template = validateTemplateDefinition(makeView.definition);
    } else if (makeView) {
      exemplar = makeView.layout === "board" ? await resolveAgentBoard(layout, input.folder, makeView, input.beforeTemplateRead) : undefined;
      template = exemplar?.template ?? defaultAgentFolderView(makeView.layout);
    } else if (input.source) {
      if (!source || source.revision !== input.source.revision ||
          !await templateSourceRole(layout, { ...source, itemId: input.source.itemId }, source.bytes)) throw new Error("Template source changed. List templates again.");
      const file = openPack(source.bytes, source.relativePath, source.revision, input.source.itemId).file;
      if (!file.templateJSON) throw new Error("Template definition is missing");
      template = validateTemplateDefinition(JSON.parse(file.templateJSON));
      authoring = file.templateAuthoringSourceJSON ? validatedLookSource(template, JSON.parse(file.templateAuthoringSourceJSON)) : undefined;
      if (file.templateAuthoringSourceJSON && !authoring) throw new Error("Invalid template authoring source");
    } else template = requireBuiltinTemplate(input.templateId, input.templateVersion);
    if (!makeView && (template.id !== input.templateId || template.version !== input.templateVersion)) throw new Error("Choose the exact template version");
    if ((await retiredTemplateIds(layout)).has(template.id)) throw new Error("This template is retired");
    await discoverFiles(layout, []);
    const existing = await folderViewLocked(layout, input.folder);
    const query = makeView?.query ? encodeFolderRecordQuery(makeView.query) : undefined;
    if (makeView && input.expectedRevision === null && existing &&
        existing.view.document.content.fields[FOLDER_RECORD_QUERY_FIELD] === query &&
        existing.view.document.content.fields[FOLDER_STANDARD_LAYOUT_FIELD] !== "v1" &&
        json(existing.view.template) === json(parseFolderCollectionDesign(json(template)))) {
      return { status: "written", itemId: existing.itemId, relativePath: existing.relativePath, revision: existing.revision };
    }
    if ((existing?.revision ?? null) !== input.expectedRevision) throw new Error("The folder view changed. Read it again before applying a template.");
    const itemId = existing?.itemId ?? (() => { const value = hash(json([input.workspaceId, input.target === "collection" ? "folder-collection" : "folder-default", input.folder, input.operationId])); return `${value.slice(0,8)}-${value.slice(8,12)}-4${value.slice(13,16)}-8${value.slice(17,20)}-${value.slice(20,32)}`; })();
    const relativePath = existing?.relativePath ?? folderViewPath(input.folder);
    let pack;
    if (existing) pack = openPack(existing.bytes, relativePath, existing.revision, itemId);
    else {
      const target = await (input.target === "collection" ? existingTargetPath : targetPath)(layout, relativePath);
      const siblings = await fs.readdir(path.dirname(target));
      if (siblings.some(name => name.toLowerCase() === path.basename(target).toLowerCase())) throw new Error("A file already occupies the folder view path");
      const candidate = createFolderViewPack(input.folder, requireBuiltinTemplate("texttext.note"));
      pack = openPack(candidate.bytes, relativePath, "");
      pack.file.markdown = replacePackIdentity(pack.file.markdown, itemId);
    }
    const snapshot = readDocument(pack.file);
    let workingBytes: Uint8Array | undefined;
    if (input.target === "collection") {
      const design = parseFolderCollectionDesign(json(template));
      delete snapshot.content.fields[FOLDER_STANDARD_LAYOUT_FIELD];
      if (query) snapshot.content.fields[FOLDER_RECORD_QUERY_FIELD] = query;
      else if (makeView) delete snapshot.content.fields[FOLDER_RECORD_QUERY_FIELD];
      snapshot.presentation.template = { id: design.id, version: design.version };
      pack.file.templateJSON = json(design);
      pack.file.templateAuthoringSourceJSON = null;
      if (existing) workingBytes = encodePack(pack, pack.file);
    } else {
      if (!existing) snapshot.content.fields[FOLDER_STANDARD_LAYOUT_FIELD] = "v1";
      snapshot.content.fields[FOLDER_DEFAULT_FIELD] = json({ version: 1, template, ...(authoring ? { authoringSource: authoring } : {}) });
    }
    let bytes = encodePack(pack, writePayload(pack.file, snapshot));
    let collaboration: VaultCollaborationState | undefined;
    if (existing) {
      const current = await collaborationItem(layout, itemId);
      if (!current || current.revision !== existing.revision) throw new Error("The folder view changed. Read it again.");
      const baseline = await collaborationCheckpoint(layout, itemId, current);
      if (baseline.revision !== existing.revision) throw new Error("The folder view changed. Read it again.");
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, Buffer.from(baseline.update, "base64"));
        const vector = Y.encodeStateVector(doc);
        applyDocumentSnapshot(doc, snapshot, "agent-folder-template");
        const update = Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
        const source = workingBytes ?? existing.bytes;
        const next = applyVaultCollaboration({ ...baseline, revision: hash(source) }, source, [update], relativePath);
        bytes = next.bytes; collaboration = next.state;
      } finally { doc.destroy(); }
    }
    validatePack(bytes, itemId);
    await input.beforeCommit(input.folder);
    if (input.source && source) await input.beforeTemplateRead(input.source.itemId, source.relativePath);
    if (source && input.source) {
      const latest = await collaborationItem(layout, input.source.itemId);
      if (!latest || latest.relativePath !== source.relativePath || latest.revision !== input.source.revision) throw new Error("Template source changed. List templates again.");
    }
    if (makeView) await requireFinderParent(layout, folderViewPath(input.folder), makeView.folderId);
    if (exemplar) {
      const { itemId, relativePath, revision } = exemplar.source;
      await input.beforeTemplateRead(itemId, relativePath);
      const latest = await collaborationItem(layout, itemId);
      if (!latest || latest.relativePath !== relativePath || latest.revision !== revision) throw new Error("The board source changed. Try again.");
    }
    const latestView = await folderViewLocked(layout, input.folder);
    if ((latestView?.revision ?? null) !== input.expectedRevision || latestView?.relativePath !== existing?.relativePath) throw new Error("The folder view changed. Read it again.");
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), bytes);
    const intent: Intent = { itemId, operationId: input.operationId, relativePath, baseRevision: existing?.revision ?? null,
      revision: hash(bytes), requestHash, workspaceId: input.workspaceId, audit: input.audit, ...(collaboration ? { collaboration } : {}) };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent)); await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
}

export async function createVaultTemplate(input: VaultLocation & {
  itemId: string; operationId: string; creation: VaultTemplateCreation;
  audit: NonNullable<VaultWrite["audit"]>;
  beforeCommit: (relativePath: string) => Promise<void>;
  beforeSourceRead: (itemId: string, relativePath: string) => Promise<void>;
}): Promise<VaultWriteResult> {
  segment(input.itemId); segment(input.operationId);
  if (!input.onReceipt) throw new Error("Vault mutation requires its audit sink");
  if (json(input.creation).length > 1_000_000) throw new Error("Template exceeds limits");
  if ("sourceItemId" in input.creation) {
    segment(input.creation.sourceItemId);
    if (!/^[a-f0-9]{64}$/.test(input.creation.sourceHash) || ("name" in input.creation && (!input.creation.name.trim() || input.creation.name.length > 160))) throw new Error("Read the source and provide its hash and a look name");
  }
  const requestedName = "remix" in input.creation ? input.creation.remix.name : "name" in input.creation ? input.creation.name : undefined;
  if (requestedName !== undefined && (typeof requestedName !== "string" || !requestedName.trim() || requestedName.length > 160)) throw new Error("Choose a template name up to 160 characters");
  const relativePath = `Templates/${input.itemId}.textpack`;
  const requestHash = hash(json(["create-template", input.itemId, input.creation, input.audit]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.beforeCommit(relativePath);
    if (!input.receiptOnly) await recover(layout);
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    let source: Awaited<ReturnType<typeof collaborationItem>> = null;
    if ("sourceItemId" in input.creation) {
      source = await collaborationItem(layout, input.creation.sourceItemId);
      if (!source) throw new Error("Template source is unavailable");
      await input.beforeSourceRead(input.creation.sourceItemId, source.relativePath);
    }
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    if ("sourceHash" in input.creation && source?.revision !== input.creation.sourceHash) throw new Error("Template source changed. Read it again before saving its look.");
    if (await maybeRead(path.join(layout.items, `${input.itemId}.json`))) throw new Error("update" in input.creation ? "A newer template version already exists. Refresh the template list." : "Template identity is already in use");
    if ("update" in input.creation && (await retiredTemplateIds(layout)).has(input.creation.update.templateId)) throw new Error("This template is retired. Remix it into a new identity instead.");
    const legacySource = source && "sourceItemId" in input.creation &&
      ("remix" in input.creation || "update" in input.creation) &&
      (await rememberLegacyTemplateSource(layout, source.relativePath, input.creation.sourceItemId, source.bytes) ||
        await recordedLegacyTemplateSource(layout, input.creation.sourceItemId));
    const built = buildVaultTemplateArtifact(input.itemId, input.creation,
      source ? { ...source, ...(legacySource && { legacySource: true }) } : undefined);
    validatePack(built.bytes, input.itemId);
    if (await maybeRead(await targetPath(layout, relativePath))) throw new Error("Template destination is occupied");
    await input.beforeCommit(relativePath);
    if ("sourceItemId" in input.creation && source) await input.beforeSourceRead(input.creation.sourceItemId, source.relativePath);
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), built.bytes);
    const intent: Intent = { itemId: input.itemId, operationId: input.operationId, relativePath, baseRevision: null,
      revision: hash(built.bytes), requestHash, workspaceId: input.workspaceId, audit: input.audit };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
}

export class DecisionSupersessionError extends Error {}

type DecisionAccess = (itemId: string, relativePath: string) => Promise<boolean>;

async function eligibleDecision(itemId: string, item: NonNullable<Awaited<ReturnType<typeof collaborationItem>>>, allowed: DecisionAccess) {
  const file = openPack(item.bytes, item.relativePath, item.revision, itemId).file;
  const document = readDocument(file);
  const templateId = document.presentation.template.id;
  if (!isDecisionTemplate(templateId, file.templateJSON ? readTemplate(file, document) : undefined)) return null;
  // Check each decision's current audience before revealing graph metadata.
  if (!await allowed(itemId, item.relativePath) || readVaultPublicationFromPack(item.bytes)) return null;
  const builtin = templateId === "texttext.decision";
  const status = document.content.fields.status;
  const next = document.content.fields.supersededBy;
  const ref: DecisionReference = { id: itemId, path: item.relativePath, title: document.content.title, hash: item.revision };
  return { ref, builtin, accepted: status === (builtin ? "accepted" : "adopted") && !next,
    superseded: builtin ? status === "superseded" : status === "adopted" && Boolean(next), next };
}

async function requireDecisionReplacement(layout: Layout, itemId: string, replacementId: string, allowed: DecisionAccess) {
  const unavailable = () => new DecisionSupersessionError("Choose a different accepted decision in this private notebook.");
  const source = await collaborationItem(layout, itemId);
  const target = replacementId === itemId ? null : await collaborationItem(layout, replacementId);
  if (!source || !target || path.posix.dirname(source.relativePath) !== path.posix.dirname(target.relativePath)) throw unavailable();
  const [old, replacement] = await Promise.all([eligibleDecision(itemId, source, allowed), eligibleDecision(replacementId, target, allowed)]);
  if (!old || !replacement || !replacement.accepted) throw unavailable();
  if (!old.accepted) throw new DecisionSupersessionError("This decision is already superseded or is not accepted.");
  return { builtin: old.builtin, replacementPath: replacement.ref.path };
}

export async function readVaultDecisionHistory(input: VaultLocation & { itemId: string; allowed: DecisionAccess; mayWrite: boolean }): Promise<DecisionHistory | null> {
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    const item = await collaborationItem(layout, input.itemId);
    const decision = item && await eligibleDecision(input.itemId, item, input.allowed);
    if (!decision) return null;
    const folder = path.posix.dirname(decision.ref.path);
    const manifest = await manifestSnapshot(layout);
    const candidates = manifest.items.filter(entry => path.posix.dirname(entry.relativePath) === folder);
    if (manifest.problems.some(problem => path.posix.dirname(problem.relativePath) === folder)) {
      throw new DecisionSupersessionError("Decision history is unavailable for this notebook.");
    }
    const records = new Map([[input.itemId, decision]]);
    for (const candidate of candidates) {
      if (candidate.itemId === input.itemId) continue;
      const current = await collaborationItem(layout, candidate.itemId);
      if (!current || current.relativePath !== candidate.relativePath) continue;
      const record = await eligibleDecision(candidate.itemId, current, input.allowed);
      if (record) records.set(candidate.itemId, record);
    }
    const successor = (record: typeof decision) => {
      if (!record.superseded || typeof record.next !== "string" || record.next === record.ref.id) return null;
      const next = records.get(record.next);
      return next?.accepted || next?.superseded ? next : null;
    };
    const current = (from: typeof decision): DecisionReference | null => {
      const visited = new Set<string>();
      let record: typeof decision | null = from;
      while (record) {
        if (visited.has(record.ref.id)) return null;
        visited.add(record.ref.id);
        if (record.accepted) return record.ref;
        record = successor(record);
      }
      return null;
    };
    const reigning = current(decision);
    const canSupersede = input.mayWrite && reigning?.id === input.itemId;
    return {
      previous: reigning ? Array.from(records.values()).filter(record => successor(record)?.ref.id === input.itemId && current(record)).map(record => record.ref) : [],
      next: reigning ? successor(decision)?.ref ?? null : null,
      current: reigning,
      candidates: canSupersede ? Array.from(records.values()).filter(record =>
        record.ref.id !== input.itemId && record.accepted).map(record => record.ref) : [],
      hash: decision.ref.hash,
      canSupersede,
    };
  });
}

export async function mutateVaultDocument(input: VaultLocation & {
  itemId: string; operationId: string; expectedRevision: string; mutation: DocumentMutation;
  audit: NonNullable<VaultWrite["audit"]>;
  feedKeep?: { subscriptionId: string; keptAt: string };
  markdown?: string;
  undoActivityId?: string;
  sharedMemoryProjectId?: string;
  decisionCorrection?: true;
  boardAdoption?: { viewRevision: string; status: typeof STANDARD_BOARD_STATUSES[number];
    queryBoard?: { folderPath: string; folderId: string | null };
    authorizeQueryBoard?: (folderPath: string, sourcePath?: string) => Promise<void> };
  decisionReplacement?: { itemId: string; allowed: DecisionAccess };
  detachAssetId?: string;
  attachment?: VaultAssetAttachment;
  presentation?: { definition?: unknown; authoringSource?: unknown; source?: { itemId: string; revision: string; templateId: string; templateVersion?: number } };
  beforeTemplateRead?: (itemId: string, relativePath: string) => Promise<void>;
  beforeCommit?: (relativePath: string) => Promise<void>;
  signal?: AbortSignal;
}): Promise<VaultWriteResult> {
  segment(input.itemId); segment(input.operationId);
  if (!input.audit || !input.onReceipt) throw new Error("Vault collaboration requires its audit sink");
  let template = input.presentation?.definition !== undefined ? validateTemplateDefinition(input.presentation.definition) : null;
  if (input.presentation && !template && !input.presentation.source) throw new Error("Template definition is required");
  let authoring = template && input.presentation?.authoringSource !== undefined ? validatedLookSource(template, input.presentation.authoringSource) : null;
  if (input.presentation?.authoringSource !== undefined && !authoring) throw new Error("Invalid template authoring source");
  if (input.presentation && Object.keys(input.mutation).length) throw new Error("Apply templates separately from content edits");
  if (input.attachment && (input.presentation || Object.keys(input.mutation).length)) throw new Error("Attach images separately from other changes");
  if (input.detachAssetId !== undefined && (!input.detachAssetId || input.attachment || input.presentation || Object.keys(input.mutation).length)) throw new Error("Detach one asset separately from other changes");
  if (input.markdown !== undefined && (input.markdown.length > 1_000_000 || input.presentation || input.attachment || input.detachAssetId || input.decisionReplacement || Object.keys(input.mutation).length)) {
    throw new Error("Replace Markdown separately from other document changes.");
  }
  if (input.decisionCorrection && (input.markdown !== undefined || input.presentation || input.attachment || input.detachAssetId || input.decisionReplacement || input.feedKeep || input.undoActivityId || Object.keys(input.mutation).length)) {
    throw new Error("Correct the decision separately from other changes");
  }
  const adoption = input.boardAdoption;
  if (adoption && (input.markdown !== undefined || input.presentation || input.attachment || input.detachAssetId ||
    input.decisionReplacement || input.decisionCorrection || input.feedKeep || input.undoActivityId || Object.keys(input.mutation).length ||
    !/^[a-f0-9]{64}$/.test(adoption.viewRevision) || !STANDARD_BOARD_STATUSES.includes(adoption.status) ||
    Boolean(adoption.queryBoard) !== Boolean(adoption.authorizeQueryBoard))) {
    throw new Error("Choose a current standard board and one status.");
  }
  const requestHash = hash(json(["document-command", input.itemId, input.expectedRevision, input.mutation, input.audit, ...(adoption ? ["board-adoption", adoption.viewRevision, adoption.status, ...(adoption.queryBoard ? [adoption.queryBoard] : [])] : []), ...(input.undoActivityId ? ["activity-undo", input.undoActivityId] : []), ...(input.decisionCorrection ? ["decision-correction"] : []), ...(input.feedKeep ? [input.feedKeep] : []), ...(input.markdown !== undefined ? [{ markdown: input.markdown }] : []), ...(input.decisionReplacement ? ["decision", input.decisionReplacement.itemId] : []), ...(input.presentation ? [input.presentation] : []), ...(input.attachment ? [input.attachment.request] : []), ...(input.detachAssetId !== undefined ? [{ detachAssetId: input.detachAssetId }] : [])]));
  if (json(input.mutation).length > 2 * 1024 * 1024) throw new Error("Document command exceeds limits");
  const layout = await setup(input);
  const preparation: { value?: Awaited<ReturnType<VaultAssetAttachment["prepare"]>> } = {};
  const run = () => locked(layout, async () => {
    if (!input.receiptOnly) await recover(layout);
    input.signal?.throwIfAborted();
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      if (input.presentation?.source) {
        const source = await collaborationItem(layout, input.presentation.source.itemId);
        if (!source) throw new Error("Template source is unavailable");
        await input.beforeTemplateRead?.(input.presentation.source.itemId, source.relativePath);
      }
      if (input.decisionReplacement) {
        const targetId = input.decisionReplacement.itemId;
        const source = await collaborationItem(layout, input.itemId);
        const target = await collaborationItem(layout, targetId);
        if (!source || !target || path.posix.dirname(source.relativePath) !== path.posix.dirname(target.relativePath) ||
            !await eligibleDecision(input.itemId, source, input.decisionReplacement.allowed) ||
            !await eligibleDecision(targetId, target, input.decisionReplacement.allowed)) {
          throw new DecisionSupersessionError("Decision history is unavailable.");
        }
      }
      await input.beforeCommit?.(receipt.result.relativePath);
      if (adoption?.queryBoard) {
        const board = adoption.queryBoard;
        await requireFinderParent(layout, folderViewPath(board.folderPath), board.folderId);
        await adoption.authorizeQueryBoard?.(board.folderPath);
      }
      input.signal?.throwIfAborted();
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    const item = await collaborationItem(layout, input.itemId);
    if (!item) throw new Error("Collaboration file is missing or deleted");
    if (input.presentation?.source) {
      const source = await collaborationItem(layout, input.presentation.source.itemId);
      if (!source || source.revision !== input.presentation.source.revision) throw new Error("Template source changed. List templates again.");
      await input.beforeTemplateRead?.(input.presentation.source.itemId, source.relativePath);
      if (!await templateSourceRole(layout, { ...source, itemId: input.presentation.source.itemId }, source.bytes)) {
        throw new Error("Template source changed. List templates again.");
      }
      const sourceFile = openPack(source.bytes, source.relativePath, source.revision, input.presentation.source.itemId).file;
      if (!sourceFile.templateJSON) throw new Error("Template definition is missing");
      template = validateTemplateDefinition(JSON.parse(sourceFile.templateJSON));
      if ((await retiredTemplateIds(layout)).has(template.id)) throw new Error("This template is retired. Choose another template.");
      if (template.id !== input.presentation.source.templateId || input.presentation.source.templateVersion !== undefined && template.version !== input.presentation.source.templateVersion) throw new Error("Template source does not match requested template");
      authoring = sourceFile.templateAuthoringSourceJSON ? validatedLookSource(template, JSON.parse(sourceFile.templateAuthoringSourceJSON)) : null;
      if (sourceFile.templateAuthoringSourceJSON && !authoring) throw new Error("Invalid template authoring source");
    }
    const baseline = await collaborationCheckpoint(layout, input.itemId, item);
    if (baseline.revision !== input.expectedRevision) throw new Error("The item changed. Read it again before editing.");
    const queryBoard = adoption?.queryBoard;
    const boardFolder = queryBoard?.folderPath ?? path.posix.dirname(item.relativePath).replace(/^\.$/, "");
    let querySource: string | undefined;
    if (adoption) {
      const view = await folderViewLocked(layout, boardFolder);
      if (!view || view.revision !== adoption.viewRevision ||
          Boolean(view.view.document.content.fields[FOLDER_RECORD_QUERY_FIELD]) !== Boolean(queryBoard) ||
          !isStandardAgentBoard(folderCollectionTemplate(view.view))) {
        throw new Error("The board changed. Reopen it before adding this note.");
      }
      if (queryBoard) {
        await requireFinderParent(layout, folderViewPath(boardFolder), queryBoard.folderId);
        const query = readFolderRecordQuery(view.view.document.content.fields[FOLDER_RECORD_QUERY_FIELD]);
        const projection = projectVaultItem(item.bytes, item.relativePath, item.revision);
        if (!query || !projection || !matchesFolderRecordQuery(query, projection)) throw new Error("This note no longer matches the board query.");
        if (query.source_folder_id) {
          let candidate = path.posix.dirname(item.relativePath);
          while (candidate && candidate !== ".") {
            if (await finderParentMatches(layout, folderViewPath(candidate), query.source_folder_id)) { querySource = candidate; break; }
            candidate = path.posix.dirname(candidate);
          }
          if (!querySource) throw new Error("This note is outside the board query source.");
        }
        await adoption.authorizeQueryBoard?.(boardFolder, querySource);
      }
      const file = openPack(item.bytes, item.relativePath, item.revision, input.itemId).file;
      const snapshot = readDocument(file);
      if (readVaultPublicationFromPack(item.bytes) || isFolderPage({ path: item.relativePath, itemId: input.itemId }) ||
          Object.hasOwn(snapshot.content.fields, "status") || Object.hasOwn(snapshot.content.fields, FOLDER_VIEW_FIELD) ||
          Object.hasOwn(snapshot.content.fields, "texttextRecordType")) {
        throw new Error("This note already has its own workflow or audience.");
      }
      template = adoptStandardBoardNote(readTemplate(file, snapshot), view.view.template);
    }
    const decision = input.decisionReplacement;
    const decisionTarget = decision
      ? await requireDecisionReplacement(layout, input.itemId, decision.itemId, decision.allowed)
      : undefined;
    await input.beforeCommit?.(item.relativePath);
    if (input.attachment && !preparation.value) return null;
    const doc = new Y.Doc();
    let next: ReturnType<typeof applyVaultCollaboration>;
    try {
      Y.applyUpdate(doc, Buffer.from(baseline.update, "base64"));
      const vector = Y.encodeStateVector(doc);
      let workingBytes: Uint8Array = item.bytes;
      let authoredMarkdown: string | undefined;
      if (input.feedKeep) {
        const pack = openPack(item.bytes, item.relativePath, item.revision, input.itemId);
        const fields = readDocument(pack.file).content.fields;
        if (fields[POLLED_FEED_ENTRY_FIELD] !== "v1" || fields.feedSubscriptionId !== input.feedKeep.subscriptionId) {
          throw new Error("This article does not belong to the feed subscription.");
        }
        if (!fields.keptAt) applyDocumentMutation(doc, { fields: { [KEPT_FEED_ENTRY_FIELD]: "v1", keptAt: input.feedKeep.keptAt } });
      } else if (input.decisionCorrection) {
        const file = openPack(item.bytes, item.relativePath, item.revision, input.itemId).file;
        const snapshot = readDocument(file);
        const template = readTemplate(file, snapshot);
        if (readVaultPublicationFromPack(item.bytes) || snapshot.content.fields.texttextDecisionCorrection === true ||
          (snapshot.content.fields.texttextRecordType !== "decision" && !isDecisionTemplate(template.id, template))) {
          throw new Error("This item is no longer an uncorrected private decision");
        }
        applyDocumentMutation(doc, { fields: { texttextDecisionCorrection: true } });
      } else if (input.markdown !== undefined) {
        const current = openPack(item.bytes, item.relativePath, item.revision, input.itemId).file;
        const replacement = prepareVaultMarkdownReplacement(current, input.markdown);
        authoredMarkdown = replacement.markdown;
        applyDocumentMutation(doc, replacement.mutation);
      } else if (input.detachAssetId) {
        const pack = openPack(item.bytes, item.relativePath, item.revision, input.itemId);
        applyDocumentMutation(doc, detachDocumentAsset(readDocument(pack.file), input.detachAssetId, readTemplate(pack.file, readDocument(pack.file))));
      } else if (input.attachment && preparation.value) {
        const pack = openPack(item.bytes, item.relativePath, item.revision, input.itemId);
        const snapshot = readDocument(pack.file);
        const payload = assetCommandPayload(snapshot, input.attachment.request, preparation.value, input.operationId);
        workingBytes = encodePack(pack, pack.file, payload.additions);
        applyDocumentMutation(doc, payload.mutation);
      } else if (template) {
        const pack = openPack(item.bytes, item.relativePath, item.revision, input.itemId);
        const snapshot = readDocument(pack.file);
        // An explicitly applied collection design replaces the standard-layout fallback,
        // while the pinned default for future items remains independent.
        if (snapshot.content.fields[FOLDER_VIEW_FIELD] === "v1") delete snapshot.content.fields[FOLDER_STANDARD_LAYOUT_FIELD];
        if (adoption) snapshot.content.fields.status = adoption.status;
        applyDocumentSnapshot(doc, { ...snapshot, presentation: { ...snapshot.presentation, template: { id: template.id, version: template.version } } },
          adoption ? "board-adoption" : "agent-template");
        workingBytes = encodePack(pack, { ...pack.file, templateJSON: json(template), templateAuthoringSourceJSON: authoring ? json(authoring) : null });
      } else {
        if (input.decisionReplacement) {
          applyDocumentMutation(doc, { fields: {
            ...(decisionTarget?.builtin && { status: "superseded" }), supersededBy: input.decisionReplacement.itemId,
          } });
        } else {
          if (input.mutation.fields !== undefined) {
            const current = openPack(item.bytes, item.relativePath, item.revision, input.itemId).file;
            validateDocumentFieldMutation(readTemplate(current, readDocument(current)), input.mutation.fields);
          }
          if (input.undoActivityId && input.mutation.revertChanges && input.mutation.fields) {
            // These changes occur in a disposable Y.Doc. Neither is visible
            // until their combined update passes validation and is published.
            applyDocumentMutation(doc, { revertChanges: input.mutation.revertChanges });
            applyDocumentMutation(doc, { fields: input.mutation.fields });
          } else applyDocumentMutation(doc, input.mutation);
        }
      }
      // File commands keep exactly-once state in durable receipts. The legacy
      // SQL mutator adds a document-root operation map outside the file schema.
      doc.getMap("document").delete("agentOperations");
      const update = Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
      next = applyVaultCollaboration({ ...baseline, revision: hash(workingBytes) }, workingBytes, [update], item.relativePath, authoredMarkdown);
    } finally { doc.destroy(); }
    validatePack(next.bytes, input.itemId);
    if (decision && decisionTarget && (!await decision.allowed(input.itemId, item.relativePath) ||
        !await decision.allowed(decision.itemId, decisionTarget.replacementPath))) {
      throw new DecisionSupersessionError("Decision history is unavailable.");
    }
    await input.beforeCommit?.(item.relativePath);
    if (adoption && adoption.viewRevision !== (await folderViewLocked(layout, boardFolder))?.revision) throw new Error("The board changed. Reopen it.");
    if (queryBoard && adoption) {
      await requireFinderParent(layout, folderViewPath(boardFolder), queryBoard.folderId);
      await adoption.authorizeQueryBoard?.(boardFolder, querySource);
    }
    input.signal?.throwIfAborted();
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), next.bytes);
    const intent: Intent = { itemId: input.itemId, operationId: input.operationId,
      relativePath: item.relativePath, baseRevision: item.revision, revision: next.state.revision,
      requestHash, workspaceId: input.workspaceId, audit: input.audit, collaboration: next.state,
      ...(input.sharedMemoryProjectId && { sharedMemoryProjectId: input.sharedMemoryProjectId }),
      ...(input.activityActor && { activityActor: input.activityActor }),
      ...(input.undoActivityId && { undoActivityId: input.undoActivityId }),
      ...(input.decisionCorrection && { decisionCorrection: true }) };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
  const existing = await run();
  if (existing) return existing;
  preparation.value = await input.attachment!.prepare();
  const result = await run();
  if (!result) throw new Error("Image preparation did not complete");
  return result;
}

export type ExternalPassageEdit = {
  start: number;
  end: number;
  expectedText: string;
  replacement: string;
  baseRevision: string;
  idempotencyKey: string;
};

type PassageDisposition = { state: "in_progress" | "completed" | "stopped" | "interrupted";
  reason?: "stopped_by_person" | "passage_changed" | "document_reset" };

type PassageStream = PassageDisposition & {
  version: 1;
  requestHash: string;
  itemId: string;
  connectionId: string;
  epoch: number;
  anchors: PassageAnchors;
  baseRevision: string;
  revision: string;
  offset: number;
  total: number;
  sequence: number;
  pending?: { operationId: string; requestHash: string; end: number };
};

type PassageStreamLocation = VaultLocation & {
  itemId: string;
  authorize: (relativePath: string) => Promise<void>;
  signal?: AbortSignal;
};

function passageProgress(streamId: string, stream: PassageStream, caret?: ReturnType<typeof passageCaret>) {
  return {
    streamId, state: stream.state, ...(stream.reason && { reason: stream.reason }),
    appliedChars: stream.offset, totalChars: stream.total, revision: stream.revision,
    originalRevision: stream.baseRevision, ...(caret && { caret }),
  };
}

async function readPassageStream(file: string): Promise<PassageStream | null> {
  const saved = await maybeRead(file);
  if (!saved) return null;
  const stream = JSON.parse(saved.toString()) as PassageStream;
  if (stream.version !== 1 || !["in_progress", "completed", "stopped", "interrupted"].includes(stream.state)) {
    throw new Error("Invalid saved passage operation.");
  }
  return stream;
}

/** A durable intent may have completed while the caller was disconnected.
 * Only its exact TextPack receipt advances the accepted cursor. */
async function recoverPassageChunk(layout: Layout, file: string, stream: PassageStream) {
  const pending = stream.pending;
  if (!pending) return stream;
  const bytes = await maybeRead(path.join(layout.receipts, `${segment(pending.operationId)}.json`));
  const next = { ...stream };
  delete next.pending;
  if (bytes) {
    const saved = JSON.parse(bytes.toString()) as Receipt<VaultWriteResult>;
    if (saved.requestHash !== pending.requestHash || saved.result.itemId !== stream.itemId) {
      throw new Error("Saved passage receipt does not match this stream.");
    }
    if (saved.result.status === "written") {
      next.offset = pending.end;
      next.revision = saved.result.revision;
      next.sequence++;
      if (next.offset === next.total) next.state = "completed";
    } else {
      next.state = "interrupted";
      next.reason = "passage_changed";
    }
  }
  await atomicWrite(file, json(next));
  return next;
}

function nativePassageKeyItem(key: string) {
  return /^native-passage:([A-Za-z0-9][A-Za-z0-9_-]{0,127}):[a-f0-9]{64}$/.exec(key)?.[1];
}

function passageStreamId(actorUserId: string, idempotencyKey: string) {
  return hash(json(["external-passage", actorUserId, idempotencyKey]));
}

async function authorizePassage(layout: Layout, input: PassageStreamLocation & { expectedPath?: string }) {
  input.signal?.throwIfAborted();
  const relativePath = await collaborationPath(layout, input.itemId);
  if (!relativePath) throw new Error("The passage is unavailable.");
  if (input.expectedPath !== undefined && relativePath !== input.expectedPath) {
    throw new Error("The passage file moved. Open it at its current location.");
  }
  await input.authorize(relativePath);
  input.signal?.throwIfAborted();
  return relativePath;
}

/** Advance one bounded edit under the same lock as the human editor. Paced
 * callers wait between these steps, outside the workspace lock. */
export async function advanceVaultPassage(input: PassageStreamLocation & ExternalPassageEdit & {
  actorUserId: string;
  connectionId: string;
  expectedPath?: string;
}) {
  const { itemId, actorUserId, connectionId, start, end, expectedText, replacement, baseRevision, idempotencyKey, expectedPath } = input;
  if (!input.onReceipt || input.receiptOnly || !actorUserId || !connectionId || !idempotencyKey ||
      idempotencyKey.length > 500 || expectedText.length > 12_000 || replacement.length > 12_000 ||
      !/^[a-f0-9]{64}$/.test(baseRevision) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end - start !== expectedText.length) throw new Error("Invalid passage edit.");
  const nativeItem = nativePassageKeyItem(idempotencyKey);
  if (nativeItem !== undefined && nativeItem !== itemId) throw new Error("The passage is unavailable.");
  const streamId = passageStreamId(actorUserId, idempotencyKey);
  const requestHash = hash(json([itemId, start, end, expectedText, replacement, baseRevision,
    ...(expectedPath === undefined ? [] : [expectedPath])]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await authorizePassage(layout, input);
    await recover(layout);
    const relativePath = await authorizePassage(layout, input);
    const streams = await directory(layout.control, "passage-streams");
    const file = path.join(streams, `${streamId}.json`);
    if (nativeItem && await maybeRead(path.join(streams, `${streamId}.stop`))) {
      return { streamId, state: "stopped" as const, reason: "stopped_by_person" as const,
        appliedChars: 0, totalChars: replacement.length, revision: baseRevision, originalRevision: baseRevision, caret: undefined };
    }
    let stream = await readPassageStream(file);
    if (stream) {
      if (stream.connectionId !== connectionId || stream.itemId !== itemId || stream.requestHash !== requestHash) {
        throw new Error("Passage idempotency key already belongs to another request.");
      }
      stream = await recoverPassageChunk(layout, file, stream);
      if (stream.state !== "in_progress") {
        await authorizePassage(layout, input);
        return passageProgress(streamId, stream);
      }
    }
    const item = await collaborationItem(layout, itemId);
    if (!item || item.relativePath !== relativePath) throw new Error("The passage is unavailable.");
    const baseline = await collaborationCheckpoint(layout, itemId, item);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, Buffer.from(baseline.update, "base64"));
      if (!stream) {
        if (baseline.revision !== baseRevision) throw new Error("The passage changed. Read it again.");
        const anchors = anchorPassage(doc, input, expectedText);
        if (!anchors) throw new Error("The passage changed. Read it again.");
        stream = { version: 1, state: "in_progress", requestHash, itemId, connectionId, epoch: baseline.epoch, anchors,
          baseRevision, revision: baseRevision, offset: 0, total: replacement.length, sequence: 0 };
        if (replacement === expectedText) {
          stream.state = "completed";
          stream.offset = replacement.length;
          await authorizePassage(layout, input);
          await atomicWrite(file, json(stream));
          return passageProgress(streamId, stream);
        }
      }
      const accepted = replacement.slice(0, stream.offset);
      const previous = stream.sequence ? accepted : expectedText;
      const range = stream.epoch === baseline.epoch ? currentPassage(doc, stream.anchors, previous) : null;
      if (!range) {
        stream.state = "interrupted";
        stream.reason = stream.epoch === baseline.epoch ? "passage_changed" : "document_reset";
        await authorizePassage(layout, input);
        await atomicWrite(file, json(stream));
        return passageProgress(streamId, stream);
      }
      const chunkEnd = passageChunkEnd(replacement, stream.offset);
      const text = replacement.slice(stream.offset, chunkEnd);
      const operationId = hash(json(["external-passage-chunk", streamId, stream.sequence]));
      const chunkHash = hash(json([requestHash, stream.sequence, baseline.revision, range, previous, text]));
      const vector = Y.encodeStateVector(doc);
      applyDocumentMutation(doc, { textRange: stream.sequence
        ? { field: "body", start: range.end, end: range.end, expectedText: "", replacementText: text }
        : { field: "body", ...range, expectedText: previous, replacementText: text } });
      doc.getMap("document").delete("agentOperations");
      const update = Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
      const next = applyVaultCollaboration(baseline, item.bytes, [update], relativePath);
      validatePack(next.bytes, itemId);
      await authorizePassage(layout, input);
      stream.pending = { operationId, requestHash: chunkHash, end: chunkEnd };
      await atomicWrite(file, json(stream));
      const pendingDir = await directory(layout.pending, operationId);
      await atomicWrite(path.join(pendingDir, "payload.textpack"), next.bytes);
      const intent: Intent = { itemId, operationId, relativePath, baseRevision: item.revision, revision: next.state.revision,
        requestHash: chunkHash, workspaceId: input.workspaceId, audit: { actorUserId, actorType: "external_agent" },
        collaboration: next.state, ...(input.activityActor && { activityActor: input.activityActor }) };
      await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
      await syncDirectory(layout.pending);
      await apply(layout, intent, pendingDir);
      stream = await recoverPassageChunk(layout, file, stream);
      await authorizePassage(layout, input);
      const caret = stream.state === "interrupted" ? null : passageCaret(doc, stream.anchors, replacement.slice(0, stream.offset));
      return passageProgress(streamId, stream, caret);
    } finally { doc.destroy(); }
  });
}

/** The human and the writer serialize on the document workspace lock. When
 * Stop wins, an already authorized durable chunk stays and nothing follows it. */
export async function stopVaultPassage(input: PassageStreamLocation & {
  streamId: string; native?: { actorUserId: string; key: string };
}) {
  if (!/^[a-f0-9]{64}$/.test(input.streamId) || !input.onReceipt || input.receiptOnly) throw new Error("The passage is unavailable.");
  const native = input.native;
  if (native && (!native.actorUserId || nativePassageKeyItem(native.key) !== input.itemId ||
      passageStreamId(native.actorUserId, native.key) !== input.streamId)) throw new Error("The passage is unavailable.");
  const layout = await setup(input);
  return locked(layout, async () => {
    await authorizePassage(layout, input);
    await recover(layout);
    await authorizePassage(layout, input);
    const streams = path.join(layout.control, "passage-streams");
    const file = path.join(streams, `${input.streamId}.json`);
    let stream = await readPassageStream(file);
    if (!stream && native) {
      const fence = path.join(await directory(layout.control, "passage-streams"), `${input.streamId}.stop`);
      await authorizePassage(layout, input);
      if (!await maybeRead(fence)) await atomicWrite(fence, "stopped");
      return { streamId: input.streamId, state: "stopped" as const, reason: "stopped_by_person" as const, appliedChars: 0 };
    }
    if (!stream || stream.itemId !== input.itemId) throw new Error("The passage is unavailable.");
    stream = await recoverPassageChunk(layout, file, stream);
    if (stream.state === "in_progress") {
      stream.state = "stopped";
      stream.reason = "stopped_by_person";
      await authorizePassage(layout, input);
      await atomicWrite(file, json(stream));
    }
    return passageProgress(input.streamId, stream);
  });
}

/** Comments are a validated TextPack entry. The durable intent also adopts the
 * new archive hash in the Yjs checkpoint, so a metadata-only comment does not
 * eject live editors from an unchanged document. */
export async function mutateVaultItemComments(input: VaultLocation & {
  itemId: string; operationId: string; mutation: VaultCommentMutation; actor: VaultCommentActor;
  beforeCommit?: (relativePath: string) => Promise<void>; signal?: AbortSignal;
}): Promise<(VaultWriteResult | { status: "unchanged"; itemId: string; relativePath: string; revision: string }) & { commentId: string }> {
  segment(input.itemId); segment(input.operationId);
  if (!input.onReceipt) throw new Error("Vault comments require an audit sink");
  const audit = { actorUserId: input.actor.userId, actorType: input.actor.type };
  const requestHash = hash(json(["vault-comment", input.itemId, input.mutation, input.actor.userId,
    input.actor.type, input.actor.authorType ?? input.actor.type]));
  const layout = await setup(input);
  return locked(layout, async () => {
    if (!input.receiptOnly) await recover(layout);
    input.signal?.throwIfAborted();
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      const current = await collaborationItem(layout, input.itemId);
      if (!current) throw new Error("Comment file is missing or deleted");
      await input.beforeCommit?.(current.relativePath);
      input.signal?.throwIfAborted();
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return { ...receipt.result, commentId: input.mutation.kind === "create" ? input.operationId : input.mutation.commentId };
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    const item = await collaborationItem(layout, input.itemId);
    if (!item) throw new Error("Comment file is missing or deleted");
    const baseline = await collaborationCheckpoint(layout, input.itemId, item);
    const next = mutateVaultItemCommentsInPack(item.bytes, input.itemId, input.operationId, input.mutation, input.actor);
    await input.beforeCommit?.(item.relativePath);
    input.signal?.throwIfAborted();
    if (!next.changed) {
      const result = { status: "unchanged" as const, itemId: input.itemId, relativePath: item.relativePath, revision: item.revision };
      await atomicWrite(path.join(layout.receipts, `${input.operationId}.json`), json({ requestHash, result }));
      return { ...result, commentId: next.commentId };
    }
    validatePack(next.bytes, input.itemId);
    const revision = hash(next.bytes);
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), next.bytes);
    const commentAction = input.mutation.kind === "create"
      ? input.mutation.parentId ? "vault.comment.reply" : "vault.comment.create"
      : input.mutation.resolved ? "vault.comment.resolve" : "vault.comment.reopen";
    const intent: Intent = { itemId: input.itemId, operationId: input.operationId,
      relativePath: item.relativePath, baseRevision: item.revision, revision, requestHash,
      workspaceId: input.workspaceId, audit, commentAction,
      collaboration: { ...baseline, revision } };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return { ...await apply(layout, intent, pendingDir), commentId: next.commentId };
  });
}

/** The only app write that may add or remove a TextPack's publication marker.
 * Revision matching makes the owner explicitly publish the saved content they
 * saw. The checkpoint remains at the same Yjs epoch for this metadata edit. */
export async function mutateVaultPublication(input: VaultLocation & {
  itemId: string; operationId: string; baseRevision: string; published: boolean;
  audit: NonNullable<VaultWrite["audit"]>;
  beforeCommit?: (relativePath: string) => Promise<void>; signal?: AbortSignal;
}): Promise<VaultWriteResult | { status: "unchanged" | "stale"; itemId: string; relativePath: string; revision: string }> {
  segment(input.itemId); segment(input.operationId);
  if (!/^[a-f0-9]{64}$/.test(input.baseRevision) || typeof input.published !== "boolean") throw new Error("Invalid publication request");
  if (!input.onReceipt) throw new Error("Vault publication requires an audit sink");
  const requestHash = hash(json(["vault-publication", input.itemId, input.baseRevision, input.published, input.audit]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    input.signal?.throwIfAborted();
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultWriteResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      const current = await collaborationItem(layout, input.itemId);
      if (!current) throw new Error("Publication item is missing or deleted");
      await input.beforeCommit?.(current.relativePath);
      input.signal?.throwIfAborted();
      await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    const item = await collaborationItem(layout, input.itemId);
    if (!item) throw new Error("Publication item is missing or deleted");
    if (item.revision !== input.baseRevision) return { status: "stale", itemId: input.itemId,
      relativePath: item.relativePath, revision: item.revision };
    const next = changeVaultPublicationInPack(item.bytes, input.published, input.operationId);
    await input.beforeCommit?.(item.relativePath);
    input.signal?.throwIfAborted();
    if (!next.changed) return { status: "unchanged", itemId: input.itemId, relativePath: item.relativePath, revision: item.revision };
    validatePack(next.bytes, input.itemId);
    const baseline = await collaborationCheckpoint(layout, input.itemId, item);
    const revision = hash(next.bytes);
    const pendingDir = await directory(layout.pending, input.operationId);
    await atomicWrite(path.join(pendingDir, "payload.textpack"), next.bytes);
    const intent: Intent = { itemId: input.itemId, operationId: input.operationId,
      relativePath: item.relativePath, baseRevision: item.revision, revision, requestHash,
      workspaceId: input.workspaceId, audit: input.audit,
      publicationAction: input.published ? "vault.publish" : "vault.unpublish",
      collaboration: { ...baseline, revision } };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return apply(layout, intent, pendingDir);
  });
}

export type VaultRecoveryEntry = { id: string; path: string; kind: "deleted" | "revision" | "conflict"; savedAt: string; hash: string };
type RecoveryToken = { kind: VaultRecoveryEntry["kind"]; key: string; hash: string; source?: "history" };
const recoveryId = (token: RecoveryToken) => Buffer.from(JSON.stringify(token)).toString("base64url");
function recoveryToken(id: string): RecoveryToken {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(id)) throw new Error("Invalid recovery identifier");
  const token = JSON.parse(Buffer.from(id, "base64url").toString()) as RecoveryToken;
  if (!["deleted", "revision", "conflict"].includes(token.kind) || !/^[a-f0-9]{64}$/.test(token.hash) || recoveryId(token) !== id) throw new Error("Invalid recovery identifier");
  if (token.source !== undefined && (token.source !== "history" || token.kind !== "deleted")) throw new Error("Invalid recovery source");
  if (Object.keys(token).some((key) => !["kind", "key", "hash", "source"].includes(key))) throw new Error("Invalid recovery identifier");
  segment(token.key);
  return token;
}
async function recoveryNames(directoryPath: string, limit: number, entryType: "file" | "directory" = "file") {
  const names: string[] = [];
  const directoryHandle = await fs.opendir(directoryPath);
  let truncated = false, scanned = 0;
  for await (const entry of directoryHandle) {
    if (scanned++ >= limit) { truncated = true; break; }
    if (entryType === "file" ? entry.isFile() : entry.isDirectory()) names.push(entry.name);
  }
  return { names: names.sort(), truncated };
}
async function recoveryFile(file: string, maximum: number) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maximum) throw new Error("Recovery file exceeds limits or is not a regular file");
    const bytes = await handle.readFile();
    if (bytes.length > maximum) throw new Error("Recovery file exceeds limits");
    return { bytes, savedAt: info.mtime.toISOString() };
  } finally { await handle.close(); }
}
/** Internal revision lookup. The caller must already hold item access. */
export async function readVaultRetainedTextpack(input: VaultLocation & { itemId: string; revision: string; maxBytes: number }) {
  if (!/^[a-f0-9]{64}$/.test(input.revision)) throw new Error("Invalid retained revision");
  const layout = await setup(input);
  const parent = path.join(layout.history, segment(input.itemId));
  try {
    const directoryStat = await fs.lstat(parent);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) return null;
    const { bytes } = await recoveryFile(path.join(parent, `${input.revision}.textpack`), input.maxBytes);
    return hash(bytes) === input.revision ? bytes : null;
  } catch {
    return null;
  }
}

async function recoveryJSON(file: string) {
  return JSON.parse((await recoveryFile(file, 1024 * 1024)).bytes.toString());
}
async function retainedLocation(layout: Layout, token: RecoveryToken, readMetadata = recoveryJSON): Promise<{ file: string; relativePath: string }> {
  if (token.kind === "revision" || token.source === "history") {
    const item = await readMetadata(path.join(layout.items, `${token.key}.json`));
    if (item.itemId !== token.key) throw new Error("Invalid recovery item");
    if (token.source === "history" && (!item.deleted || item.revision !== token.hash)) throw new Error("Deleted recovery metadata changed");
    const parent = path.join(layout.history, token.key), info = await fs.lstat(parent);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid recovery directory");
    return { file: path.join(parent, `${token.hash}.textpack`), relativePath: packPath(item.relativePath) };
  }
  const receipt = await readMetadata(path.join(layout.receipts, `${token.key}.json`));
  const result = receipt.result;
  if (token.kind === "deleted") {
    if (result?.status !== "deleted" || result.revision !== token.hash) throw new Error("Invalid deleted recovery entry");
    return { file: path.join(layout.removed, `${token.key}.textpack`), relativePath: packPath(result.relativePath) };
  }
  if (result?.status !== "conflict" || result.conflictPath !== `.texttext/conflicts/${token.key}.textpack`) throw new Error("Invalid conflict recovery entry");
  return { file: path.join(layout.conflicts, `${token.key}.textpack`), relativePath: packPath(result.relativePath) };
}
async function retainedBytes(file: string, maximum = 32 * 1024 * 1024) {
  return recoveryFile(file, maximum);
}

/** Read retained originals only. Recovery itself imports a new identity through the normal write API. */
export async function listVaultRecovery(input: VaultLocation & { path?: string }) {
  if (input.path !== undefined) packPath(input.path);
  const layout = await setup(input);
  const entries: VaultRecoveryEntry[] = [];
  let truncated = false, inspectedBytes = 0, metadataBudget = 8 * 1024 * 1024;
  const readMetadata = async (file: string) => {
    if (metadataBudget <= 0) throw new Error("Recovery metadata budget exhausted");
    const { bytes } = await recoveryFile(file, Math.min(1024 * 1024, metadataBudget));
    metadataBudget -= bytes.length;
    return JSON.parse(bytes.toString());
  };
  const candidates: RecoveryToken[] = [];
  if (input.path !== undefined) {
    const inventory = await recoveryNames(layout.items, 5000); truncated ||= inventory.truncated;
    for (const name of inventory.names) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.json$/.test(name)) continue;
      try {
        const item = await readMetadata(path.join(layout.items, name));
        if (item.relativePath !== input.path) continue;
        segment(item.itemId);
        const parent = path.join(layout.history, item.itemId), info = await fs.lstat(parent);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid recovery directory");
        const history = await recoveryNames(parent, 1000); truncated ||= history.truncated;
        for (const revision of history.names) if (/^[a-f0-9]{64}\.textpack$/.test(revision)) candidates.push({ kind: "revision", key: item.itemId, hash: revision.slice(0, -9) });
        if (candidates.length >= 1000) { truncated = true; break; }
      } catch { truncated = true; }
      if (metadataBudget <= 0) { truncated = true; break; }
    }
  } else {
    const inventory = await recoveryNames(layout.receipts, 5000); truncated ||= inventory.truncated;
    for (const name of inventory.names) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.json$/.test(name)) continue;
      try {
        const receipt = await readMetadata(path.join(layout.receipts, name)), result = receipt.result;
        const key = name.slice(0, -5);
        if (result?.status === "deleted" && /^[a-f0-9]{64}$/.test(result.revision)) candidates.push({ kind: "deleted", key, hash: result.revision });
        if (result?.status === "conflict" && result.conflictPath === `.texttext/conflicts/${key}.textpack`) candidates.push({ kind: "conflict", key, hash: "0".repeat(64) });
      } catch { truncated = true; }
      if (metadataBudget <= 0) { truncated = true; break; }
    }
    // Files removed outside TextText have tombstones and retained history, but no delete receipt.
    const tombstones = await recoveryNames(layout.items, 5000); truncated ||= tombstones.truncated;
    for (const name of tombstones.names) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.json$/.test(name)) continue;
      try {
        const item = await readMetadata(path.join(layout.items, name));
        if (item.deleted === true && !item.trashFolder && /^[a-f0-9]{64}$/.test(item.revision)) {
          segment(item.itemId); packPath(item.relativePath);
          candidates.push({ kind: "deleted", key: item.itemId, hash: item.revision, source: "history" });
        }
      } catch { truncated = true; }
      if (metadataBudget <= 0) { truncated = true; break; }
    }
  }
  const seenDeleted = new Set<string>();
  for (const candidate of candidates) {
    if (entries.length >= 200 || inspectedBytes >= 128 * 1024 * 1024) { truncated = true; break; }
    try {
      const retained = await retainedLocation(layout, candidate, readMetadata), { bytes, savedAt } = await retainedBytes(retained.file, Math.min(32 * 1024 * 1024, 128 * 1024 * 1024 - inspectedBytes));
      inspectedBytes += bytes.length;
      const revision = hash(bytes);
      if (candidate.kind !== "conflict" && revision !== candidate.hash) { truncated = true; continue; }
      validatePack(bytes);
      const token = { ...candidate, hash: revision };
      if (token.kind === "deleted") {
        const identity = `${retained.relativePath}:${revision}`;
        if (seenDeleted.has(identity)) continue;
        seenDeleted.add(identity);
      }
      entries.push({ id: recoveryId(token), path: retained.relativePath, kind: token.kind, savedAt, hash: revision });
    } catch { truncated = true; /* A corrupt or unavailable retained copy is not a valid recovery choice. */ }
  }
  entries.sort((left, right) => right.savedAt.localeCompare(left.savedAt) || left.id.localeCompare(right.id));
  return { entries, truncated };
}
export async function readVaultRecovery(input: VaultLocation & { id: string }) {
  const token = recoveryToken(input.id), layout = await setup(input);
  const retained = await retainedLocation(layout, token), { bytes } = await retainedBytes(retained.file);
  if (hash(bytes) !== token.hash) throw new Error("Recovery TextPack changed or is corrupt");
  validatePack(bytes);
  return { bytes, relativePath: retained.relativePath, revision: token.hash };
}

/** Called only under the writer lock on a read fallback. A missing indexed
 * path may be a raw move with ambiguous copies, not a deleted lifecycle. The
 * ordinary stable direct-ID read never needs workspace discovery. */
async function indexedItemForRead(layout: Layout, itemId: string): Promise<IndexedItem | null> {
  const metadataPath = path.join(layout.items, `${itemId}.json`);
  const raw = await maybeRead(metadataPath);
  if (!raw) return null;
  const item = JSON.parse(raw.toString()) as IndexedItem;
  if (item.deleted) return null;
  if (await fingerprint(await targetPath(layout, item.relativePath))) return item;
  const { ambiguousIds } = await discoverFiles(layout, []);
  if (ambiguousIds.has(itemId)) return null;
  const refreshed = await maybeRead(metadataPath);
  if (!refreshed) return null;
  const current = JSON.parse(refreshed.toString()) as IndexedItem;
  return current.deleted ? null : current;
}

export async function readVaultTextpack(input: VaultLocation & { itemId: string; includeDates?: boolean }): Promise<{
  itemId: string; relativePath: string; revision: string; bytes: Uint8Array; createdAt?: Date; updatedAt?: Date;
} | null> {
  segment(input.itemId);
  const layout = await setup(input);
  const stable = await stableIndexedItem(layout, input.itemId, true);
  if (stable.status === "missing") return null;
  if (stable.status === "present" && stable.bytes &&
      stable.item.fingerprint === stable.targetFingerprint &&
      stable.item.revision && /^[a-f0-9]{64}$/.test(stable.item.revision) &&
      hash(stable.bytes) === stable.item.revision) {
    return { itemId: input.itemId, relativePath: stable.item.relativePath,
      revision: stable.item.revision, bytes: stable.bytes, ...(input.includeDates && { createdAt: stable.createdAt, updatedAt: stable.updatedAt }) };
  }
  return locked(layout, async () => {
    await recover(layout);
    const item = await indexedItemForRead(layout, input.itemId);
    if (!item) return null;
    const target = await targetPath(layout, item.relativePath);
    const bytes = await maybeRead(target);
    const state = input.includeDates ? await fileFingerprint(target) : null;
    await observeCollaborationRevision(layout, input.itemId, bytes ? hash(bytes) : null, true);
    return bytes ? { ...(state && { createdAt: state.createdAt, updatedAt: state.updatedAt }), itemId: input.itemId, relativePath: item.relativePath, revision: hash(bytes), bytes } : null;
  });
}

/** Resolve an existing item's current path without loading its TextPack. Read
 * routes must still load the live pack and reauthorize this path afterward. */
export async function readVaultTextpackPath(input: VaultLocation & { itemId: string }): Promise<string | null> {
  segment(input.itemId);
  const layout = await setup(input);
  const stable = await stableIndexedItem(layout, input.itemId);
  if (stable.status === "missing") return null;
  if (stable.status === "present") return stable.item.relativePath;
  return locked(layout, async () => {
    await recover(layout);
    const item = await indexedItemForRead(layout, input.itemId);
    if (!item) return null;
    if (await fingerprint(await targetPath(layout, item.relativePath))) return item.relativePath;
    await observeCollaborationRevision(layout, input.itemId, null);
    return null;
  });
}

/** Resolve an item's live path and content revision without reopening a known
 * unchanged TextPack. The stat fingerprint is an index hint only: whenever it
 * differs, the complete pack is read, validated, hashed, and indexed again. */
export async function readVaultTextpackIdentity(input: VaultLocation & { itemId: string }): Promise<{
  itemId: string; relativePath: string; revision: string;
} | null> {
  segment(input.itemId);
  const layout = await setup(input);
  const stable = await stableIndexedItem(layout, input.itemId);
  if (stable.status === "missing") return null;
  if (stable.status === "present" && stable.item.fingerprint === stable.targetFingerprint &&
      stable.item.revision && /^[a-f0-9]{64}$/.test(stable.item.revision)) {
    return { itemId: input.itemId, relativePath: stable.item.relativePath, revision: stable.item.revision };
  }
  return locked(layout, async () => {
    await recover(layout);
    const metadataPath = path.join(layout.items, `${input.itemId}.json`);
    const item = await indexedItemForRead(layout, input.itemId);
    if (!item) return null;
    const target = await targetPath(layout, item.relativePath);
    const signature = await fingerprint(target);
    if (!signature) {
      await observeCollaborationRevision(layout, input.itemId, null);
      return null;
    }
    if (item.fingerprint === signature && item.revision && /^[a-f0-9]{64}$/.test(item.revision)) {
      return { itemId: input.itemId, relativePath: item.relativePath, revision: item.revision };
    }
    const bytes = await maybeRead(target);
    if (!bytes) return null;
    validatePack(bytes, input.itemId);
    const revision = hash(bytes);
    await observeCollaborationRevision(layout, input.itemId, revision, true);
    const history = await directory(layout.history, input.itemId);
    await atomicWrite(path.join(history, `${revision}.textpack`), bytes);
    await atomicWrite(metadataPath, json({ ...item, itemId: input.itemId, revision, fingerprint: signature }));
    return { itemId: input.itemId, relativePath: item.relativePath, revision };
  });
}

/** Metadata-only discovery; bound work and fail explicitly rather than hide a late definition. */
export async function listVaultFolderViews(input: VaultLocation & { folder: string }) {
  if (input.folder && (input.folder.startsWith("/") || input.folder.includes("\\") || input.folder.split("/").some((part) => !part || part.startsWith(".")))) throw new Error("Invalid folder path");
  const layout = await setup(input);
  return locked(layout, async () => { await recover(layout); return { files: await scanFolderViews(layout, input.folder) }; });
}

/** Scan only explicit feed snapshots. Ordinary Bookmarks and subscription
 * TextPacks never become reading records merely because they were loaded. */
async function listVaultFeedEntries(input: VaultLocation & { items: readonly { itemId: string; relativePath: string }[] }, kind: "kept" | "read") {
  const prefix = kind === "kept" ? "Bookmarks/" : "Feeds/History/";
  const marker = kind === "kept" ? "texttextFeedEntry" : "texttextFeedHistoryEntry";
  const dateField = kind === "kept" ? "keptAt" : "readAt";
  const candidates = input.items.filter(item => item.relativePath.startsWith(prefix) && item.relativePath.endsWith(".textpack"));
  if (candidates.length > 2048) throw new Error("Feed record discovery exceeds limits");
  const entries: { itemId: string; hash: string; path: string; revision: string; title: string; source: string; topic?: string; recordedAt: string; readAt?: string; bookmarkReadAt?: string; progress?: number }[] = [];
  let scanned = 0, expanded = 0;
  for (const candidate of candidates) {
    const pack = await readVaultTextpack({ ...input, itemId: candidate.itemId });
    if (!pack || pack.relativePath !== candidate.relativePath) continue;
    if ((scanned += pack.bytes.length) > 256 * 1024 * 1024) throw new Error("Feed record discovery exceeds limits");
    const files = unzipSync(pack.bytes, { filter(entry) {
      if (!/(?:^|\/)document\.json$/.test(entry.name)) return false;
      if (entry.originalSize > 4 * 1024 * 1024 || (expanded += entry.originalSize) > 64 * 1024 * 1024) throw new Error("Feed record metadata exceeds limits");
      return true;
    } });
    const documents = Object.keys(files).filter(name => /(?:^|\/)document\.json$/.test(name));
    if (documents.length !== 1) continue;
    let document: { content?: { title?: unknown; fields?: Record<string, unknown> } };
    try { document = JSON.parse(strFromU8(files[documents[0]])); } catch { continue; }
    const fields = document.content?.fields;
    if (fields?.[marker] !== "v1" || typeof fields.feedEntryHash !== "string" || !/^[0-9a-f]{64}$/.test(fields.feedEntryHash)) continue;
    const recordedAt = kind === "read" && typeof fields.viewedAt === "string" ? fields.viewedAt : fields[dateField];
    if (typeof recordedAt !== "string" || !Number.isFinite(Date.parse(recordedAt))) continue;
    const entry = {
      itemId: candidate.itemId, hash: fields.feedEntryHash, path: candidate.relativePath, revision: pack.revision,
      title: String(document.content?.title ?? "Saved story").slice(0, 300),
      source: String(fields.feedTitle ?? "").slice(0, 160),
      ...(typeof fields.feedTopic === "string" && fields.feedTopic.trim() ? { topic: fields.feedTopic.trim().slice(0, 100) } : {}),
      recordedAt: recordedAt.slice(0, 32),
      ...(kind === "read" && typeof fields.readAt === "string" && Number.isFinite(Date.parse(fields.readAt)) ? { readAt: fields.readAt.slice(0, 32) } : {}),
      ...(kind === "kept" && typeof fields.texttextBookmarkReadAt === "string" && fields.texttextBookmarkReadAt ? { bookmarkReadAt: fields.texttextBookmarkReadAt.slice(0, 32) } : {}),
      ...(typeof fields.texttextFeedReadingProgress === "number" && Number.isInteger(fields.texttextFeedReadingProgress) && fields.texttextFeedReadingProgress >= 0 && fields.texttextFeedReadingProgress <= 100 ? { progress: fields.texttextFeedReadingProgress } : {}),
    };
    entries.push(entry);
  }
  const byHash = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    const previous = byHash.get(entry.hash);
    if (!previous || entry.recordedAt > previous.recordedAt) byHash.set(entry.hash, entry);
  }
  return [...byHash.values()].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || a.path.localeCompare(b.path));
}

/** One bounded metadata request serves the web's Read Later list. */
export async function listVaultKeptFeedEntries(input: VaultLocation & { items: readonly { itemId: string; relativePath: string }[] }) {
  return (await listVaultFeedEntries(input, "kept")).map(({ itemId, hash, path, title, source, topic, recordedAt, bookmarkReadAt, progress }) => ({
    itemId, hash, path, title, source, ...(topic ? { topic } : {}), keptAt: recordedAt, ...(bookmarkReadAt ? { readAt: bookmarkReadAt } : {}), ...(progress !== undefined ? { progress } : {}),
  }));
}

/** Unsaved stories live in Feeds/History and remain regular article TextPacks. */
export async function listVaultReadFeedEntries(input: VaultLocation & { items: readonly { itemId: string; relativePath: string }[] }) {
  return (await listVaultFeedEntries(input, "read")).map(({ itemId, hash, path, revision, title, source, topic, recordedAt, readAt, progress }) => ({
    itemId, hash, path, revision, title, source, ...(topic ? { topic } : {}), viewedAt: recordedAt, ...(readAt ? { readAt } : {}), ...(progress !== undefined ? { progress } : {}),
  }));
}

// Read roles only when a caller opens the template library. Cache by the same
// file revision used for guarded edits. Ordinary manifest scans stay cheap.
const sourceRoleCache = new Map<string, { revision: string; marked: boolean; legacyRejected?: true }>();
const sourceRoleCacheKey = (layout: Layout, itemId: string) => JSON.stringify([layout.workspace, itemId]);

const legacySourceFile = (layout: Layout, itemId: string) =>
  path.join(layout.control, `legacy-template-source-${segment(itemId)}.role`);

async function recordedLegacyTemplateSource(layout: Layout, itemId: string) {
  return (await maybeRead(legacySourceFile(layout, itemId)))?.toString() === itemId + "\n";
}

async function rememberLegacyTemplateSource(layout: Layout, relativePath: string, itemId: string, bytes: Uint8Array) {
  if (!isLegacyTemplateLibraryPath(relativePath)) return false;
  if (await recordedLegacyTemplateSource(layout, itemId)) return true;
  if (!hasLegacyTemplateDefinition(bytes)) return false;
  return await createExclusive(legacySourceFile(layout, itemId), Buffer.from(itemId + "\n")) ||
    await recordedLegacyTemplateSource(layout, itemId);
}

async function templateSourceRole(layout: Layout, item: { itemId: string; relativePath: string; revision?: string }, bytes?: Uint8Array) {
  if (isTemplateRetirementPath(item.relativePath)) return false;
  if (await recordedLegacyTemplateSource(layout, item.itemId)) return true;
  if (!isLegacyTemplateLibraryPath(item.relativePath)) {
    return bytes ? hasSourceRole(bytes, item.itemId) : markedTemplate(layout, item);
  }
  const key = sourceRoleCacheKey(layout, item.itemId);
  const cached = sourceRoleCache.get(key);
  if (cached && cached.revision === item.revision && (cached.marked || cached.legacyRejected)) return cached.marked;
  const archive = bytes ?? await maybeRead(await existingTargetPath(layout, item.relativePath));
  if (!archive) return false;
  const revision = hash(archive);
  if (item.revision && revision !== item.revision) return false;
  const marked = hasSourceRole(archive, item.itemId);
  if (!marked && await rememberLegacyTemplateSource(layout, item.relativePath, item.itemId, archive)) return true;
  if (sourceRoleCache.size >= 20_000) sourceRoleCache.delete(sourceRoleCache.keys().next().value!);
  sourceRoleCache.set(key, { revision, marked, ...(!marked && { legacyRejected: true }) });
  return marked;
}

async function markedTemplate(layout: Layout, item: { itemId: string; relativePath: string; revision?: string }) {
  const key = sourceRoleCacheKey(layout, item.itemId);
  const cached = sourceRoleCache.get(key);
  if (cached && cached.revision === item.revision) return cached.marked;
  const bytes = await maybeRead(await targetPath(layout, item.relativePath));
  if (!bytes) return false;
  const revision = hash(bytes);
  if (item.revision && revision !== item.revision) return false;
  let marked = false;
  try { marked = hasSourceRole(bytes, item.itemId); } catch { return false; }
  if (sourceRoleCache.size >= 20_000) sourceRoleCache.delete(sourceRoleCache.keys().next().value!);
  sourceRoleCache.set(key, { revision, marked });
  return marked;
}

export async function listVaultTemplateSources(input: VaultLocation & {
  items: readonly { itemId: string; relativePath: string; revision: string }[];
}) {
  const layout = await setup(input);
  const result: string[] = [];
  const retired = await locked(layout, () => retiredTemplateIds(layout));
  for (const item of input.items) {
    try {
      if (!await templateSourceRole(layout, item)) continue;
      if (retired.size) {
        const current = await readVaultTemplate({ ...input, itemId: item.itemId });
        if (!current?.templateJSON || current.path !== item.relativePath || current.hash !== item.revision ||
            retired.has(validateTemplateDefinition(JSON.parse(current.templateJSON)).id)) continue;
      }
      result.push(item.relativePath);
    }
    catch { /* An invalid or replaced pack cannot establish a role. */ }
  }
  return result;
}

export async function readVaultTemplate(input: VaultLocation & { itemId: string }): Promise<{
  path: string; hash: string; templateJSON?: string; templateAuthoringSourceJSON?: string;
} | null> {
  const item = await readVaultTextpack(input);
  if (!item) return null;
  const entries: string[] = [];
  let size = 0;
  const files = unzipSync(item.bytes, { filter(entry) {
    const selected = /(?:^|\/)template(?:-source)?\.json$/.test(entry.name);
    if (selected) {
      if ((size += entry.originalSize) > 8 * 1024 * 1024) throw new Error("TextPack template metadata exceeds limits");
      entries.push(entry.name);
    }
    return selected;
  } });
  const templates = entries.filter((name) => /(?:^|\/)template\.json$/.test(name));
  if (templates.length > 1) throw new Error("TextPack contains ambiguous templates");
  const result: { path: string; hash: string; templateJSON?: string; templateAuthoringSourceJSON?: string } = { path: item.relativePath, hash: item.revision };
  if (!templates.length) return result;
  const template = validateTemplateDefinition(JSON.parse(strFromU8(files[templates[0]])));
  result.templateJSON = JSON.stringify(template);
  const sourcePath = templates[0].replace(/template\.json$/, "template-source.json");
  if (files[sourcePath]) {
    const source = validatedLookSource(template, JSON.parse(strFromU8(files[sourcePath])));
    if (source) result.templateAuthoringSourceJSON = JSON.stringify(source);
  }
  return result;
}

/** Folder commands share the file engine lock, durable intent and audited receipt. */
async function existingFolder(layout: Layout, relativePath: string): Promise<string> {
  let current = layout.workspace;
  for (const part of relativePath ? relativePath.split("/") : []) {
    current = path.join(current, part);
    const info = await fs.lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Parent folder is unavailable");
  }
  return current;
}

function assertOrdinaryDocument(relativePath: string, itemId: string, bytes: Uint8Array) {
  if (isFolderPage({ itemId, path: relativePath }) || extractFolderViewMetadata(bytes, relativePath, "") ||
      isRetirementRecord(bytes, relativePath)) {
    throw new Error("This workspace metadata file must stay with its workspace role.");
  }
}

function isRetirementRecord(bytes: Uint8Array, relativePath: string) {
  if (bytes.length > 64 * 1024) return false;
  try { packRetirement(bytes, relativePath); return true; } catch { return false; }
}

async function finderParentMatches(layout: Layout, relativePath: string, folderId: string | null | undefined) {
  if (folderId === undefined) return true;
  const parent = path.posix.dirname(relativePath);
  if (parent === ".") return folderId === null;
  if (folderId === null) return false;
  const directory = await existingFolder(layout, parent).catch(() => null);
  return directory !== null && await matchesClaimedFolderMarker({ ...layout, directory, id: folderId, read: maybeRead });
}

async function requireFinderParent(layout: Layout, relativePath: string, folderId: string | null) {
  if (!await finderParentMatches(layout, relativePath, folderId)) throw new Error("Finder destination parent changed");
}

async function requireNoFolderIntroduction(layout: Layout, relativePath: string) {
  const folder = await existingFolder(layout, path.posix.dirname(relativePath)).catch(() => null);
  if (!folder) return;
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const itemId = /^Folder page ([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.textpack$/.exec(entry.name)?.[1];
    if (!itemId || !entry.isFile()) continue;
    const bytes = await maybeRead(path.join(folder, entry.name));
    if (!bytes) continue;
    try { validatePack(bytes, itemId); } catch { continue; }
    throw new Error("This folder already has an introduction.");
  }
}
const PROJECT_FOLDER_MARKER = ".texttext-project";
async function readLegacyProjectMarker(folder: string): Promise<string | null> {
  try {
    const handle = await fs.open(path.join(folder, PROJECT_FOLDER_MARKER), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== 64) return null;
      const bytes = Buffer.alloc(64);
      const result = await handle.read(bytes, 0, bytes.length, 0);
      if (result.bytesRead !== bytes.length) return null;
      const marker = bytes.toString("utf8");
      return /^[0-9a-f]{64}$/.test(marker) ? marker : null;
    } finally { await handle.close(); }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP" || code === "EISDIR") return null;
    throw error;
  }
}
async function projectFolderStatus(parent: string, name: string, operationId?: string) {
  const occupant = (await fs.readdir(parent)).find((entry) => entry.toLowerCase() === name.toLowerCase());
  if (!occupant) return "missing";
  if (occupant !== name) return "conflict";
  const folder = path.join(parent, name);
  const info = await fs.lstat(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) return "conflict";
  const markerId = await readLegacyProjectMarker(folder);
  const matches = operationId === undefined ? markerId !== null && projectMemoryFolderName(markerId) === name : markerId === operationId;
  return matches ? "ready" : "conflict";
}

async function requireProvisionedProjectMemoryFolder(layout: Layout, input: VaultWrite) {
  const [folder, child] = input.relativePath.split("/");
  if (!child || !isReservedProjectMemoryFolder(folder)) return;
  const actor = input.audit?.actorUserId;
  if (!actor) throw new Error("Automatic project memory requires an authenticated owner.");
  if (await boundProjectNotebookFolder(layout, actor, path.posix.dirname(input.relativePath))) return;
  const operationId = folder === PROJECT_MEMORY_INBOX ? projectMemoryFolderOperationId(input.workspaceId, actor) : undefined;
  if (await projectFolderStatus(layout.workspace, folder, operationId) !== "ready") {
    throw new Error("Provision the project memory folder with create_folder before saving to it.");
  }
}

export async function readVaultProjectFolder(input: VaultLocation & { operationId: string; relativePath: string; authorize: () => Promise<void> }) {
  segment(input.operationId);
  validatePortableFolderPath(input.relativePath);
  if (input.relativePath.includes("/")) throw new Error("Expected a workspace-root project folder.");
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.authorize();
    const status = await projectFolderStatus(layout.workspace, input.relativePath, input.operationId);
    if (status !== "missing") return status;
    return await maybeRead(path.join(layout.receipts, `${input.operationId}.json`)) ? "conflict" : "missing";
  });
}

type ProjectFolder = { status: "ready" | "missing" | "conflict"; relativePath: string; projectId: string; recordProjectId: string; folderId?: string };
const bindingIO = (layout: Layout) => ({ ...layout, read: maybeRead, write: atomicWrite });

async function projectBindingFor(layout: Layout, workspaceId: string, ownerId: string, locator: string, name?: string): Promise<ProjectFolder> {
  const projectId = projectIdentity(workspaceId, ownerId, locator);
  const ownerBindings = await readProjectBindings(bindingIO(layout), ownerId);
  const binding = ownerBindings.find(row => row.projectId === projectId || row.locator === locator);
  const legacyOperation = projectMemoryFolderOperationId(workspaceId, ownerId, locator);
  const legacyPath = projectMemoryFolderName(legacyOperation);
  const destination = name ?? legacyPath;
  const result = { projectId, relativePath: destination, recordProjectId: projectUUID.test(locator) || locator.startsWith("remote/")
    ? projectId : locator };
  if (binding) {
    const match = (await manifestSnapshot(layout)).folderIdentities.find(row => row.itemId === binding.folderId);
    if (!match) return { ...result, status: "conflict", folderId: binding.folderId };
    return { ...result, status: "ready", ...binding, relativePath: match.relativePath };
  }
  // Pre-upgrade markers become bindings only when their original operation was
  // committed. A copied marker or a look-alike name does not own the project.
  const receipt = await maybeRead(path.join(layout.receipts, `${legacyOperation}.json`));
  if (receipt) {
    const saved = JSON.parse(receipt.toString()) as Receipt<VaultFolderResult>;
    if (saved.result.status !== "folder_created" || saved.result.relativePath !== legacyPath || saved.mutation?.actorUserId !== ownerId) {
      return { ...result, status: "conflict" };
    }
    const snapshot = await manifestSnapshot(layout);
    const matches = [];
    for (const folder of snapshot.folderIdentities) {
      const slash = folder.relativePath.lastIndexOf("/");
      const parent = path.join(layout.workspace, folder.relativePath.slice(0, slash < 0 ? 0 : slash));
      const leaf = folder.relativePath.slice(slash + 1);
      if (await readLegacyProjectMarker(path.join(parent, leaf)) === legacyOperation) matches.push(folder);
    }
    if (matches.length !== 1) return { ...result, status: "conflict" };
    const match = matches[0];
    const recordProjectId = locator;
    await saveProjectBinding(bindingIO(layout), ownerId, { projectId, locator, recordProjectId, folderId: match.itemId });
    return { status: "ready", relativePath: match.relativePath, projectId, recordProjectId, folderId: match.itemId };
  }
  const names = new Set((await fs.readdir(layout.workspace)).map(entry => entry.normalize("NFC").toLowerCase()));
  const available = [destination, ...(name ? [`${name.slice(0, 65).trimEnd()} (${projectId.slice(0, 8)})`] : [])]
    .find(candidate => !names.has(candidate.normalize("NFC").toLowerCase()));
  return available ? { ...result, relativePath: available, status: "missing" } : { ...result, status: "conflict" };
}

export async function resolveVaultProjectBinding(input: VaultLocation & { ownerId: string; locator: string; name?: string; authorize: () => Promise<void> }) {
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.authorize();
    await recover(layout);
    const resolved = await projectBindingFor(layout, input.workspaceId, input.ownerId, input.locator, input.name);
    await input.authorize();
    return resolved;
  });
}

/** Read the locator for an explicitly selected stable folder. */
export async function resolveVaultProjectBindingId(input: VaultLocation & { ownerId: string; folderId: string }) {
  const bindings = await readProjectBindings(bindingIO(await setup(input)), input.ownerId);
  return bindings.find(binding => binding.folderId === input.folderId)?.projectId ?? null;
}

/** Read-only physical-ID check, also safe from a commit authorization callback
 * already inside the vault lock. Scanning here would recursively lock. */
export async function vaultProjectFolderMatches(input: VaultLocation & { relativePath: string; folderId: string }) {
  if (!validVaultFolderPath(input.relativePath)) return false;
  const layout = await setup(input);
  const directory = await existingFolder(layout, input.relativePath).catch(() => null);
  return directory !== null && await matchesClaimedFolderMarker({ ...layout, directory, id: input.folderId, read: maybeRead });
}

/** Safe inside a file write guard. Only the folder's introduction can publish it. */
export async function vaultProjectFolderUnpublished(input: VaultLocation & { relativePath: string; folderId: string }) {
  if (!validVaultFolderPath(input.relativePath)) return false;
  const layout = await setup(input);
  try {
    const directory = await existingFolder(layout, input.relativePath);
    if (!await matchesClaimedFolderMarker({ ...layout, directory, id: input.folderId, read: maybeRead })) return false;
    const introductions = (await fs.readdir(directory)).filter(name => /^Folder page [A-Za-z0-9_-]+\.textpack$/i.test(name));
    if (introductions.length > 1) return false;
    if (!introductions.length) return true;
    const { bytes } = await recoveryFile(path.join(directory, introductions[0]), 64 * 1024 * 1024);
    return !readVaultPublicationFromPack(bytes);
  } catch { return false; }
}

/** Resolve the closest bound notebook without acquiring the writer lock.
 * Used for existing preferences inside guarded mutation callbacks. */
export async function vaultProjectNotebookPath(input: VaultLocation & { ownerId: string; relativePath: string }) {
  if (!validVaultFolderPath(input.relativePath)) return null;
  return (await vaultProjectNotebookFolder(input))?.relativePath ?? null;
}

export async function vaultProjectNotebookFolder(input: VaultLocation & { ownerId: string; relativePath: string }) {
  if (!validVaultFolderPath(input.relativePath)) return null;
  return boundProjectNotebookFolder(await setup(input), input.ownerId, input.relativePath);
}

async function boundProjectNotebookFolder(layout: Layout, ownerId: string, inputPath: string) {
  const bindings = await readProjectBindings(bindingIO(layout), ownerId);
  if (!bindings.length) return null;
  const ids = new Set(bindings.map(binding => binding.folderId));
  const components = inputPath.split("/");
  for (let length = components.length; length > 0; length -= 1) {
    const relativePath = components.slice(0, length).join("/");
    const directory = await existingFolder(layout, relativePath).catch(() => null);
    if (!directory) continue;
    const id = await readFolderMarker(directory);
    if (id && ids.has(id) && await matchesClaimedFolderMarker({ ...layout, directory, id, read: maybeRead })) return { relativePath, folderId: id };
  }
  return null;
}

export async function listVaultProjectBindings(input: VaultLocation & { ownerId: string; authorize: () => Promise<void> }) {
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.authorize();
    await recover(layout);
    const identities = (await manifestSnapshot(layout)).folderIdentities;
    const paths = new Map(identities.map(folder => [folder.itemId, folder.relativePath]));
    const bindings = await readProjectBindings(bindingIO(layout), input.ownerId);
    const notebooks = new Set(bindings.flatMap(({ folderId }) => paths.get(folderId) ?? []));
    for (const { relativePath } of identities) {
      if (relativePath.includes("/") || !/^Project Memory [a-f0-9]{24}$/.test(relativePath) || notebooks.has(relativePath)) continue;
      const marker = await maybeRead(path.join(layout.workspace, relativePath, PROJECT_FOLDER_MARKER));
      const legacyOperation = marker?.toString("utf8");
      if (!legacyOperation || !/^[a-f0-9]{64}$/.test(legacyOperation) || projectMemoryFolderName(legacyOperation) !== relativePath) continue;
      const receipt = await maybeRead(path.join(layout.receipts, `${legacyOperation}.json`));
      const saved = receipt && JSON.parse(receipt.toString()) as Receipt<VaultFolderResult>;
      if (saved && saved.mutation?.actorUserId === input.ownerId && saved.result.status === "folder_created"
          && saved.result.relativePath === relativePath) notebooks.add(relativePath);
    }
    await input.authorize();
    return [...notebooks].sort();
  });
}

export async function bindVaultProject(input: VaultLocation & {
  ownerId: string; locator: string; name?: string; folderId?: string;
  audit: NonNullable<VaultWrite["audit"]>;
  authorize: (path: string) => Promise<void>;
}): Promise<ProjectFolder> {
  if (!input.onReceipt) throw new Error("Vault mutation requires its audit sink");
  if (input.ownerId !== input.audit.actorUserId) throw new Error("Only the workspace owner can bind a project.");
  if (input.name) {
    validatePortableFolderPath(input.name);
    if (input.name.includes("/")) throw new Error("Use a single project folder name.");
  }
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    const binding = await projectBindingFor(layout, input.workspaceId, input.ownerId, input.locator, input.name);
    if (binding.status === "ready") {
      await input.authorize(binding.relativePath);
      if (input.folderId && input.folderId !== binding.folderId) throw new Error("The project already belongs to another folder.");
      return binding;
    }
    if (input.receiptOnly) throw new Error("No completed project binding.");
    if (binding.status === "conflict") throw new Error("The project folder is unavailable.");
    const identities = input.folderId ? (await manifestSnapshot(layout)).folderIdentities : [];
    const claimed = identities.find(row => row.itemId === input.folderId);
    if (input.folderId && (!claimed || claimed.relativePath.split("/").some(isReservedProjectMemoryFolder))) {
      throw new Error("Choose a current ordinary folder.");
    }
    const relativePath = claimed?.relativePath ?? binding.relativePath;
    const bindings = await readProjectBindings(bindingIO(layout), input.ownerId);
    if (claimed && identities.some(row => bindings.some(binding => binding.folderId === row.itemId) &&
        (relativePath === row.relativePath || relativePath.startsWith(row.relativePath + "/") || row.relativePath.startsWith(relativePath + "/")))) {
      throw new Error("This folder overlaps another project notebook.");
    }
    await input.authorize(relativePath);
    const operationId = hash(json(["bind-project", input.ownerId, binding.projectId]));
    const requestHash = hash(json(["bind-project", relativePath, input.ownerId, binding.projectId, input.folderId ?? null]));
    const pendingDir = await directory(layout.pending, operationId);
    const intent: FolderIntent = {
      kind: "create_folder", workspaceId: input.workspaceId, operationId, relativePath, requestHash, audit: input.audit,
      project: true, binding: { locator: input.locator, projectId: binding.projectId, recordProjectId: binding.recordProjectId },
      adoptFolderId: claimed?.itemId,
    };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    const published = await applyFolder(layout, intent, pendingDir);
    await manifestSnapshot(layout);
    if (published.status !== "folder_created" || !published.folderId) throw new Error("Project folder identity was not recorded.");
    return { ...binding, status: "ready", relativePath, folderId: published.folderId };
  });
}

async function applyFolder(layout: Layout, intent: FolderIntent, pendingDir: string): Promise<VaultFolderResult> {
  const receiptPath = path.join(layout.receipts, `${segment(intent.operationId)}.json`);
  const saved = await maybeRead(receiptPath);
  if (saved) {
    const receipt = JSON.parse(saved.toString()) as Receipt<VaultFolderResult>;
    if (receipt.requestHash !== intent.requestHash) throw new Error("Operation id was reused");
    await deliverReceipt(layout, receipt);
    await fs.rm(pendingDir, { recursive: true });
    return receipt.result;
  }
  packPath(`${intent.relativePath}/placeholder.textpack`);
  if (!await finderParentMatches(layout, intent.relativePath, intent.finderParentId)) {
    await fs.rm(pendingDir, { recursive: true });
    await syncDirectory(layout.pending);
    throw new Error("Finder destination parent changed");
  }
  const slash = intent.relativePath.lastIndexOf("/");
  const parent = await existingFolder(layout, slash < 0 ? "" : intent.relativePath.slice(0, slash));
  const name = intent.relativePath.slice(slash + 1);
  if ((await fs.readdir(parent)).some(entry => entry !== name && entry.normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase())) throw new Error("Folder destination is occupied");
  const createMarker = (target: string, value: string) => createExclusive(target, Buffer.from(value));
  let folderId: string;
  if (intent.adoptFolderId) {
    if (!await matchesClaimedFolderMarker({ ...layout, directory: path.join(parent, name), id: intent.adoptFolderId, read: maybeRead })) {
      await fs.rm(pendingDir, { recursive: true });
      await syncDirectory(layout.pending);
      throw new Error("Project folder identity changed.");
    }
    folderId = intent.adoptFolderId;
  } else if (intent.project) {
    const status = await projectFolderStatus(parent, name, intent.operationId);
    if (status === "conflict") throw new Error("Project folder destination is occupied.");
    if (status === "missing") {
      // Publish the folder and its ownership marker together. Recovery can
      // distinguish a committed rename from a directory that was never ours.
      const staged = await directory(pendingDir, "project");
      await atomicWrite(path.join(staged, PROJECT_FOLDER_MARKER), intent.operationId);
      await initializeFolderMarker(staged, undefined, createMarker);
      if (intent.binding && !await renameDirectoryExclusively(staged, path.join(parent, name))) {
        await fs.rm(pendingDir, { recursive: true });
        await syncDirectory(layout.pending);
        throw new Error("Project folder destination is occupied.");
      }
      if (!intent.binding) await fs.rename(staged, path.join(parent, name));
      await syncDirectory(pendingDir);
    }
    folderId = await initializeFolderMarker(path.join(parent, name), undefined, createMarker);
  } else if ("finderParentId" in intent) {
    const staged = await preparePromotion(layout, intent.relativePath, pendingDir);
    if (!staged) throw new Error("Folder destination is occupied");
    folderId = await initializeFolderMarker(staged.directory, undefined, createMarker);
    if (!await staged.publish()) throw new Error("Folder destination is occupied");
  } else {
    const target = await directory(parent, name);
    folderId = await initializeFolderMarker(target, undefined, createMarker);
  }
  await syncDirectory(parent);
  if (intent.binding) await saveProjectBinding(bindingIO(layout), intent.audit.actorUserId, { ...intent.binding, folderId });
  const result: VaultFolderResult = { status: "folder_created", relativePath: intent.relativePath,
    ...(("finderParentId" in intent || intent.binding) && { folderId }) };
  const receipt: Receipt<VaultFolderResult> = { requestHash: intent.requestHash, result,
    mutation: { workspaceId: intent.workspaceId, operationId: intent.operationId, ...intent.audit, result,
      ...(intent.adoptFolderId && { actionName: "vault.project.bind" as const }) } };
  await atomicWrite(receiptPath, json(receipt));
  await deliverReceipt(layout, receipt);
  await fs.rm(pendingDir, { recursive: true });
  await syncDirectory(layout.pending);
  return result;
}
export async function createVaultFolder(input: VaultLocation & { operationId: string; relativePath: string; project?: true; finderParentId?: string | null; audit: NonNullable<VaultWrite["audit"]>; beforeCommit: (path: string) => Promise<void> }): Promise<VaultFolderResult> {
  if (!input.onReceipt) throw new Error("Vault mutation requires its audit sink");
  segment(input.operationId); packPath(`${input.relativePath}/placeholder.textpack`);
  if (input.relativePath.split("/").some(part => part.toLowerCase().endsWith(".textpack") || /[?*"<>|]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("Invalid folder path");
  if (input.project && input.relativePath.includes("/")) throw new Error("Expected a workspace-root project folder.");
  if (input.finderParentId !== undefined && input.project) throw new Error("Invalid Finder folder creation");
  const requestHash = hash(json(input.project
    ? ["create_project_folder", input.relativePath, input.audit.actorUserId]
    : ["create_folder", input.relativePath, input.audit, ...(input.finderParentId === undefined ? [] : [{ finderParentId: input.finderParentId }])]));
  const layout = await setup(input);
  return locked(layout, async () => {
    // Authorization precedes replay as well as any new directory mutation.
    await input.beforeCommit(input.relativePath);
    if (!input.receiptOnly) await recover(layout);
    const saved = await maybeRead(path.join(layout.receipts, `${input.operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultFolderResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      if (input.project && await projectFolderStatus(layout.workspace, input.relativePath, input.operationId) !== "ready") {
        throw new Error("Project folder was moved, removed, or replaced.");
      }
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    if (input.finderParentId !== undefined) await requireFinderParent(layout, input.relativePath, input.finderParentId);
    const slash = input.relativePath.lastIndexOf("/");
    const parent = await existingFolder(layout, slash < 0 ? "" : input.relativePath.slice(0, slash));
    const name = input.relativePath.slice(slash + 1);
    if ((await fs.readdir(parent)).some(entry => entry.normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase())) throw new Error("Folder destination is occupied");
    await input.beforeCommit(input.relativePath);
    const pendingDir = await directory(layout.pending, input.operationId);
    const intent: FolderIntent = { kind: "create_folder", workspaceId: input.workspaceId, operationId: input.operationId, relativePath: input.relativePath, requestHash, audit: input.audit, ...(input.project && { project: true }),
      ...(input.finderParentId !== undefined && { finderParentId: input.finderParentId }) };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return applyFolder(layout, intent, pendingDir);
  });
}

/** Provision ordinary empty directories without replacing existing content. */
export async function ensureVaultFolders(input: VaultLocation, folders: readonly string[]): Promise<void> {
  if (folders.length > 1000) throw new Error("Too many workspace folders");
  for (const folder of folders) {
    validatePortableFolderPath(folder);
    packPath(`${folder}/placeholder.textpack`);
  }
  const layout = await setup(input);
  await locked(layout, async () => {
    await recover(layout);
    for (const folder of folders) {
      let parent = layout.workspace;
      for (const part of folder.split("/")) {
        const child = await directory(parent, part);
        await syncDirectory(parent);
        parent = child;
      }
    }
  });
}

/** Replay pending operations before querying the database-backed Activity feed. */
export async function drainVaultMutationReceipts(input: VaultLocation) {
  const layout = await setup(input);
  const pending = await fs.readdir(layout.pending);
  if (pending.length) await locked(layout, () => recover(layout));
}

export async function listVaultTextpacks(input: VaultLocation & { includeModifiedDates?: boolean }, beforeScan?: () => void): Promise<{
  folders: string[];
  folderIdentities: FolderIdentity[];
  byteSizes: Record<string, number>;
  modifiedDates?: Record<string, number>;
  items: { itemId: string; relativePath: string; revision: string; lifecycle?: string; restoreFromRevision?: string }[];
  tombstones: { itemId: string; relativePath: string; revision: string; deleted: true; lifecycle?: string; restoreFromRevision?: string }[];
  revision: string;
  problems: { relativePath: string; reason: string }[];
}> {
  const layout = await setup(input);
  return locked(layout, async () => { beforeScan?.(); await recover(layout); return manifestSnapshot(layout, input.includeModifiedDates); });
}

/** A single writer-lock snapshot includes retained item and folder Trash IDs. */
export async function inventoryVaultAccountItems(input: VaultLocation): Promise<Map<string, boolean>> {
  try { await fs.lstat(path.join(input.root, segment(input.workspaceId))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    const manifest = await manifestSnapshot(layout);
    const items = new Map(manifest.tombstones.map(item => [item.itemId, false]));
    for (const item of manifest.items) {
      const bytes = await maybeRead(await existingTargetPath(layout, item.relativePath));
      items.set(item.itemId, Boolean(bytes && readVaultPublicationFromPack(bytes)));
    }
    return items;
  });
}

async function manifestSnapshot(layout: Layout, includeModifiedDates = false) {
    const modifiedDates: Record<string, number> | undefined = includeModifiedDates ? Object.create(null) : undefined;
    const folders: string[] = [];
    const byteSizes: Record<string, number> = Object.create(null);
    const { problems, ambiguousIds } = await discoverFiles(layout, folders);
    folders.sort();
    const pageIds = new Map<string, string | null>();
    const items: { itemId: string; relativePath: string; revision: string; lifecycle?: string; restoreFromRevision?: string }[] = [];
    const tombstones: { itemId: string; relativePath: string; revision: string; deleted: true; lifecycle?: string; restoreFromRevision?: string }[] = [];
    const initialLifecycles = new Set(await fs.readdir(path.join(layout.control, "initial-lifecycles")).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }));
    for (const name of (await fs.readdir(layout.items)).sort()) {
      const raw = await maybeRead(path.join(layout.items, name));
      if (!raw) continue;
      const item = JSON.parse(raw.toString()) as { itemId: string; relativePath: string; revision?: string; fingerprint?: string; deleted?: boolean };
      segment(item.itemId);
      // Ambiguous external replacements are neither a selected move nor a deletion.
      if (ambiguousIds.has(item.itemId)) continue;
      const saved = await readVaultLifecycle(layout, item.itemId, initialLifecycles.has(`${item.itemId}.json`));
      const generation = saved ? { lifecycle: saved.lifecycle,
        ...(saved.restoreFromRevision && { restoreFromRevision: saved.restoreFromRevision }) } : {};
      if (item.deleted && item.revision) {
        tombstones.push({ itemId: item.itemId, relativePath: item.relativePath, revision: item.revision, deleted: true, ...generation });
        continue;
      }
      const target = await targetPath(layout, item.relativePath);
      const state = await fileFingerprint(target);
      if (!state) {
        await observeCollaborationRevision(layout, item.itemId, null);
        if (item.revision) {
          const tombstone = { itemId: item.itemId, relativePath: item.relativePath, revision: item.revision, deleted: true as const, ...generation };
          await atomicWrite(path.join(layout.items, name), json(tombstone));
          tombstones.push(tombstone);
        }
        continue;
      }
      let revision = item.revision;
      if (!revision || state.signature !== item.fingerprint) {
        const bytes = await maybeRead(target);
        if (!bytes) continue;
        validatePack(bytes, item.itemId);
        revision = hash(bytes);
        await observeCollaborationRevision(layout, item.itemId, revision, true);
        const history = await directory(layout.history, item.itemId);
        await atomicWrite(path.join(history, `${revision}.textpack`), bytes);
        // Derived index only. Idle change waits need stat calls, never repeated
        // reads and hashes of every asset in the workspace.
        await atomicWrite(path.join(layout.items, name), json({ ...item, revision, fingerprint: state.signature }));
      }
      byteSizes[item.itemId] = state.byteSize;
      if (modifiedDates) modifiedDates[item.itemId] = state.updatedAt.getTime();
      items.push({ itemId: item.itemId, relativePath: item.relativePath, revision, ...generation });
      if (isLegacyTemplateLibraryPath(item.relativePath)) {
        await templateSourceRole(layout, { ...item, revision });
      } else if (isTemplateRetirementPath(item.relativePath)) {
        const record = await maybeRead(await existingTargetPath(layout, item.relativePath));
        if (record && hash(record) === revision) await rememberTemplateRetirement(layout, item.relativePath, item.itemId, record);
      }
      if (isFolderPage({ path: item.relativePath, itemId: item.itemId })) {
        const folder = path.posix.dirname(item.relativePath);
        pageIds.set(folder, pageIds.has(folder) ? null : item.itemId);
      }
    }
    const { identities: folderIdentities, problems: folderProblems } = await reconcileFolderIdentities({
      ...layout, folders, pageIds, read: maybeRead, write: atomicWrite,
      create: (target, value) => createExclusive(target, Buffer.from(value)),
    });
    problems.push(...folderProblems);
    return { items, tombstones, folders, folderIdentities, problems, byteSizes, ...(modifiedDates && { modifiedDates }),
      revision: hash(json([items, tombstones, folders, folderIdentities, problems])) };

}

async function discoverFiles(layout: Layout, folders: string[]): Promise<{
  problems: { relativePath: string; reason: string }[]; ambiguousIds: Set<string>;
}> {
  type Item = { itemId: string; relativePath: string; revision?: string; deleted?: boolean };
  const byId = new Map<string, Item>();
  const paths = new Set<string>();
  for (const name of await fs.readdir(layout.items)) {
    const bytes = await maybeRead(path.join(layout.items, name));
    if (!bytes) continue;
    const item = JSON.parse(bytes.toString()) as Item;
    byId.set(item.itemId, item);
    if (!item.deleted) paths.add(item.relativePath);
  }
  const problems: { relativePath: string; reason: string }[] = [];
  const candidates = new Map<string, string[]>();
  const ambiguousIds = new Set<string>();
  let visited = 0;
  async function walk(relativeDirectory: string): Promise<void> {
    for (const entry of await fs.readdir(path.join(layout.workspace, relativeDirectory), { withFileTypes: true })) {
      if (++visited > 100_000) throw new Error("Vault directory exceeds discovery limits");
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        // Use the same path validation as file writes; never expose internal,
        // symlinked or unaddressable directories as sidebar destinations.
        try { packPath(`${relativePath}/placeholder.textpack`); } catch { continue; }
        folders.push(relativePath);
        await walk(relativePath); continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".textpack") || paths.has(relativePath)) continue;
      let bytes: Buffer | null;
      let itemId: string;
      try {
        packPath(relativePath);
        bytes = await maybeRead(await targetPath(layout, relativePath));
        if (!bytes) continue;
        itemId = validatePack(bytes);
      } catch {
        problems.push({ relativePath, reason: "Invalid TextPack or missing identity" });
        continue;
      }
      const matches = candidates.get(itemId) ?? [];
      matches.push(relativePath);
      candidates.set(itemId, matches);
    }
  }
  await walk("");
  // Classify every observed candidate before publishing any new identity. In
  // particular, directory enumeration cannot choose between two fresh copies
  // or two replacements for a missing indexed path. Retain paths, not all pack
  // bytes, so discovery memory remains bounded by the directory entry limit.
  for (const [itemId, matches] of candidates) {
    const previous = byId.get(itemId);
    if (previous?.deleted) {
      for (const relativePath of matches) problems.push({ relativePath, reason: "This file conflicts with a deleted item" });
      continue;
    }
    // Preserve the established indexed original while its exact path exists.
    // A later raw copy is diagnosed, never allowed to steal that identity.
    if (previous && await fingerprint(await targetPath(layout, previous.relativePath))) {
      for (const relativePath of matches) problems.push({ relativePath, reason: "Another file has the same item identity" });
      continue;
    }
    if (matches.length !== 1) {
      ambiguousIds.add(itemId);
      for (const relativePath of matches) problems.push({ relativePath, reason: "Another file has the same item identity" });
      continue;
    }
    const relativePath = matches[0];
    // The scan may span external writes. Revalidate the chosen unique file
    // instead of retaining every candidate's bytes until traversal completes.
    let bytes: Buffer | null;
    try {
      bytes = await maybeRead(await targetPath(layout, relativePath));
      if (!bytes) continue;
      validatePack(bytes, itemId);
    } catch {
      problems.push({ relativePath, reason: "Invalid TextPack or missing identity" });
      continue;
    }
    // A new file, or an externally renamed file whose old path is absent.
    // This is a disposable index; the newly observed pack remains untouched.
    const revision = hash(bytes);
    await rememberLegacyTemplateSource(layout, previous?.relativePath ?? relativePath, itemId, bytes);
    await rememberTemplateRetirement(layout, previous?.relativePath ?? relativePath, itemId, bytes);
    await observeCollaborationRevision(layout, itemId, revision);
    const item = { itemId, relativePath, revision };
    const history = await directory(layout.history, itemId);
    await atomicWrite(path.join(history, `${revision}.textpack`), bytes);
    await atomicWrite(path.join(layout.items, `${itemId}.json`), json(item));
  }
  return { problems: problems.sort((a, b) => a.relativePath.localeCompare(b.relativePath)), ambiguousIds };
}

/** Request-scoped change wait. No permanent watcher and no file polling. */
export async function waitVaultTextpacks(input: VaultLocation & {
  revision: string; waitMs: number; signal?: AbortSignal;
}, scan = () => listVaultTextpacks(input)): Promise<Awaited<ReturnType<typeof listVaultTextpacks>>> {
  const signal = AbortSignal.any([readDrainSignal(), ...(input.signal ? [input.signal] : [])]);
  const layout = await setup(input);
  let wake!: () => void;
  const changed = new Promise<void>((resolve) => { wake = resolve; });
  const watcher = watch(layout.workspace, { recursive: true }, (_event, filename) => {
    const name = filename?.toString().replace(/\\/g, "/");
    if (!name || !name.startsWith(".texttext/") || name.startsWith(".texttext/receipts/")) wake();
  });
  watcher.once("error", wake);
  const timer = setTimeout(wake, Math.max(0, Math.min(input.waitMs, 25_000)));
  signal.addEventListener("abort", wake, { once: true });
  try {
    // Register before reading so a commit between initial read and wait cannot
    // get lost. Ignore our own lock files in the notification filter above.
    const initial = await scan();
    if (signal.aborted || initial.revision !== input.revision) return initial;
    await changed;
    return signal.aborted ? initial : await scan();
  } finally {
    clearTimeout(timer);
    watcher.close();
    signal.removeEventListener("abort", wake);
  }
}

/** A bounded request-scoped wait. Watch before reading so checkpoint publication
 * cannot fall between the initial read and subscription. No permanent poller. */
export async function waitVaultCollaboration(input: VaultLocation & {
  itemId: string; epoch: number; seq: number; waitMs: number; signal?: AbortSignal;
}) {
  segment(input.itemId);
  const signal = AbortSignal.any([readDrainSignal(), ...(input.signal ? [input.signal] : [])]);
  const layout = await setup(input);
  let wake!: () => void;
  const changed = new Promise<void>(resolve => { wake = resolve; });
  let checking = false;
  const checkForChange = async () => {
    if (checking) return;
    checking = true;
    try {
      const current = await readVaultCollaboration(input);
      if (!current || current.epoch !== input.epoch || current.seq !== input.seq) wake();
    } catch {
      wake();
    } finally {
      checking = false;
    }
  };
  // Watcher events can describe an early lock/temp-file change (and macOS may
  // report only a basename). Re-read the collaboration cursor before waking so
  // clients never receive the old checkpoint while a writer is still committing.
  const watcher = watch(layout.workspace, { recursive: true }, () => { void checkForChange(); });
  watcher.once("error", () => { void checkForChange(); });
  const timer = setTimeout(wake, Math.max(0, Math.min(input.waitMs, 25_000)));
  signal.addEventListener("abort", wake, { once: true });
  let interval: ReturnType<typeof setInterval> | undefined;
  try {
    const initial = await readVaultCollaboration(input);
    if (!initial || initial.epoch !== input.epoch || initial.seq !== input.seq || signal.aborted) return initial;
    // Some filesystem providers coalesce or omit a watch event. This scoped
    // fallback checks only while one bounded long-poll request is waiting.
    interval = setInterval(() => { void checkForChange(); }, 250);
    await changed;
    return signal.aborted ? initial : await readVaultCollaboration(input);
  } finally {
    clearTimeout(timer);
    if (interval) clearInterval(interval);
    watcher.close();
    signal.removeEventListener("abort", wake);
  }
}

export type VaultFolderTrashRequest = { relativePath: string; folderId: string; operationId: string; baseManifestRevision: string; requireEmpty?: boolean };
export type VaultFolderRestoreRequest = { relativePath: string; folderId: string; operationId: string; trashId: string };
type FolderTrashActor = VaultLocation & { audit: NonNullable<VaultWrite["audit"]>; authorize: () => Promise<void>; signal?: AbortSignal };
export class VaultFolderTrashConflict extends Error {}
export class VaultFolderTrashNotEmpty extends Error {}

async function directoryIdentity(location: string): Promise<string | null> {
  try {
    const stat = await fs.lstat(location, { bigint: true });
    return stat.isDirectory() ? folderDirectoryIdentity(stat) : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function folderArchive(layout: Layout, trashId: string) {
  const root = await directory(layout.control, "folder-trash");
  const archive = await directory(root, segment(trashId));
  await syncDirectory(layout.control);
  await syncDirectory(root);
  return archive;
}

async function restoreArchivedPack(layout: Layout, tree: string, intent: FolderTrashIntent, item: FolderTrashRecord["items"][number]) {
  const relativePath = packPath(item.relativePath);
  const suffix = relativePath.slice(intent.record.relativePath.length + 1);
  const file = path.join(tree, suffix);
  const previous = await maybeRead(path.join(layout.history, segment(item.itemId), `${item.revision}.textpack`));
  if (!previous || hash(previous) !== item.revision) throw new Error("Archived folder history is unavailable");
  validatePack(previous, item.itemId);
  const marker = json({ version: 1, generation: intent.operationId });
  const entries = unzipSync(previous);
  entries["texttext-lifecycle.json"] = strToU8(marker);
  // A restore preserves private grants. A previously public document must be
  // explicitly published again, as with a single document restored from Trash.
  for (const name of Object.keys(entries)) if (name === "publication.json" || name.endsWith("/publication.json")) delete entries[name];
  // Rebuild the same archive if the process stopped after replacing this
  // child but before writing its index. ZIP's default timestamp is current.
  const edition = zipSync(entries, { mtime: new Date(1980, 0, 1) });
  const revision = hash(edition);
  const current = await maybeRead(file);
  const currentRevision = current && hash(current);
  if (currentRevision !== item.revision && currentRevision !== revision) throw new Error("Archived folder content changed during recovery");
  const lifecycles = await directory(layout.control, "lifecycles");
  await atomicWrite(path.join(lifecycles, `${item.itemId}.json`), json({ marker, lifecycle: intent.operationId, restoreFromRevision: item.revision }));
  await atomicWrite(path.join(layout.history, item.itemId, `${revision}.textpack`), edition);
  if (currentRevision !== revision) await atomicWrite(file, edition);
  return revision;
}

/** The pending intent gates canonical readers and writers until the exclusive
 * directory rename and each derived index operation are durable. A rename
 * keeps the physical directory identities that existing grant rows verify. */
async function applyFolderTrash(layout: Layout, intent: FolderTrashIntent, pendingDir: string): Promise<VaultFolderTrashResult> {
  const { workspaceId, operationId, record, audit } = intent;
  const restoring = intent.kind === "restore_folder_tree";
  const receiptPath = path.join(layout.receipts, `${segment(operationId)}.json`);
  const archive = await folderArchive(layout, record.trashId);
  const recordPath = path.join(archive, "record.json");
  const retained = path.join(archive, "tree");
  const saved = await maybeRead(receiptPath);
  let receipt: Receipt<VaultFolderTrashResult>;
  if (saved) {
    receipt = JSON.parse(saved.toString()) as Receipt<VaultFolderTrashResult>;
    if (receipt.requestHash !== intent.requestHash) throw new Error("Operation id was reused");
  } else {
    let live: string;
    try { live = await verifyFolderParents(layout.workspace, record.relativePath); }
    catch (error) {
      if (restoring && await directoryIdentity(retained) === record.treeIdentity) {
        await fs.rm(pendingDir, { recursive: true });
        await syncDirectory(layout.pending);
        throw new VaultFolderTrashConflict("The original parent folder is unavailable.");
      }
      throw error;
    }
    const parent = path.dirname(live);
    const source = restoring ? retained : live;
    const destination = restoring ? live : retained;
    const sourceIdentity = await directoryIdentity(source);
    const destinationIdentity = await directoryIdentity(destination);
    const published = sourceIdentity !== record.treeIdentity && destinationIdentity === record.treeIdentity;
    if (!published) {
      // A pre-publication conflict leaves the directory where it already is.
      // Other commands can continue and the same Trash entry can be retried.
      try {
        if (sourceIdentity !== record.treeIdentity || await directoryIdentity(parent) !== record.parentIdentity) {
          throw new VaultFolderTrashConflict("The original folder or its parent changed.");
        }
        await assertFolderDestinationAvailable(destination);
        if ((await snapshotFolderTree(source)).hash !== record.treeHash) {
          throw new VaultFolderTrashConflict("The folder contents changed. Refresh the workspace before retrying.");
        }
      } catch (error) {
        await fs.rm(pendingDir, { recursive: true });
        await syncDirectory(layout.pending);
        if (error instanceof VaultFolderTrashConflict) throw error;
        if (error instanceof Error && /occupied/.test(error.message)) throw new VaultFolderTrashConflict("The original location is occupied.");
        throw error;
      }
    }
    if (!published) {
      if (!await renameDirectoryExclusively(source, destination)) {
        await fs.rm(pendingDir, { recursive: true });
        await syncDirectory(layout.pending);
        throw new VaultFolderTrashConflict("The original location is occupied.");
      }
      await syncDirectory(path.dirname(source));
      await syncDirectory(path.dirname(destination));
    }
    if (!restoring && (await snapshotFolderTree(retained)).hash !== record.treeHash) {
      if (!await renameDirectoryExclusively(retained, live)) throw new Error("Both versions of the folder were retained after a concurrent replacement.");
      await syncDirectory(parent);
      await syncDirectory(archive);
      await fs.rm(pendingDir, { recursive: true });
      await syncDirectory(layout.pending);
      throw new VaultFolderTrashConflict("The folder changed during Trash. Refresh it before retrying.");
    }
    for (const item of record.items) {
      await observeCollaborationRevision(layout, item.itemId, null);
      const revision = restoring ? await restoreArchivedPack(layout, live, intent, item) : item.revision;
      await atomicWrite(path.join(layout.items, `${segment(item.itemId)}.json`), json({
        ...item, revision, ...(!restoring && { deleted: true, trashFolder: record.trashId }),
      }));
    }
    if (!restoring) await atomicWrite(recordPath, json(record));
    const result: VaultFolderTrashResult = { ...archivedFolderEntry(record), operationId, status: restoring ? "folder_restored" : "folder_trashed" };
    receipt = { requestHash: intent.requestHash, result, mutation: { workspaceId, operationId, ...audit, result,
      ...(!restoring && { trashedItemIds: record.items.map(item => item.itemId) }) } };
    await atomicWrite(receiptPath, json(receipt));
  }
  if (restoring) {
    await fs.rm(recordPath, { force: true });
    await fs.rmdir(archive).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOTEMPTY") throw error;
    });
    await syncDirectory(path.dirname(archive));
  }
  await deliverReceipt(layout, receipt);
  await fs.rm(pendingDir, { recursive: true });
  await syncDirectory(layout.pending);
  return receipt.result;
}

async function changeFolderTrash(input: FolderTrashActor & (VaultFolderTrashRequest | VaultFolderRestoreRequest)): Promise<VaultFolderTrashResult> {
  const restoring = "trashId" in input;
  const kind = restoring ? "restore_folder_tree" : "trash_folder_tree";
  const { relativePath, folderId, operationId, workspaceId, audit } = input;
  if (!relativePath) throw new Error("Invalid folder path");
  packPath(`${relativePath}/placeholder.textpack`);
  segment(folderId);
  segment(operationId);
  if (restoring) segment(input.trashId);
  else if (!/^[a-f0-9]{64}$/.test(input.baseManifestRevision)) throw new Error("Invalid workspace revision");
  if (!input.onReceipt) throw new Error("Folder Trash requires its audit sink");
  const requestHash = hash(json([kind, relativePath, folderId, restoring ? input.trashId : [input.baseManifestRevision, input.requireEmpty === true], audit]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.authorize();
    if (!input.receiptOnly) await recover(layout);
    input.signal?.throwIfAborted();
    const saved = await maybeRead(path.join(layout.receipts, `${operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultFolderTrashResult>;
      if (receipt.requestHash !== requestHash) throw new Error("Operation id was reused");
      if (!input.receiptOnly) await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    if (input.receiptOnly) throw new Error("No completed receipt exists for this approved operation.");
    const live = await verifyFolderParents(layout.workspace, relativePath).catch(() => null);
    if (!live) throw new VaultFolderTrashConflict("The original parent folder is unavailable.");
    const parentIdentity = await directoryIdentity(path.dirname(live));
    if (!parentIdentity) throw new VaultFolderTrashConflict("The original parent folder is unavailable.");
    let record: FolderTrashRecord;
    if (restoring) {
      const archive = path.join(await directory(layout.control, "folder-trash"), input.trashId);
      if (!await directoryIdentity(archive)) throw new VaultFolderTrashConflict("This folder is no longer in Trash.");
      const raw = await maybeRead(path.join(archive, "record.json"));
      if (!raw) throw new VaultFolderTrashConflict("This folder is no longer in Trash.");
      record = JSON.parse(raw.toString()) as FolderTrashRecord;
      if (record.folderId !== folderId || record.relativePath !== relativePath || record.trashId !== input.trashId || record.parentIdentity !== parentIdentity) {
        throw new VaultFolderTrashConflict("This Trash entry or its original parent changed.");
      }
      try { await assertFolderDestinationAvailable(live); }
      catch { throw new VaultFolderTrashConflict("The original location is occupied. Rename or move the item there before restoring this folder."); }
      if (await directoryIdentity(path.join(archive, "tree")) !== record.treeIdentity) throw new Error("Archived folder is unavailable");
    } else {
      const within = (candidate: string) => candidate === relativePath || candidate.startsWith(`${relativePath}/`);
      const manifest = await manifestSnapshot(layout);
      if (manifest.revision !== input.baseManifestRevision || manifest.folderIdentities.find(entry => entry.relativePath === relativePath)?.itemId !== folderId) {
        throw new VaultFolderTrashConflict("The folder or workspace changed. Refresh it before trying again.");
      }
      if (manifest.problems.some(problem => within(problem.relativePath))) throw new VaultFolderTrashConflict("Resolve the folder's file conflicts before moving it to Trash.");
      const tree = await snapshotFolderTree(live);
      if (input.requireEmpty && tree.entries.some(entry => entry.path && entry.path !== ".texttext-folder-id")) {
        throw new VaultFolderTrashNotEmpty("The folder is not empty.");
      }
      const items = manifest.items.filter(item => within(item.relativePath)).map(({ itemId, relativePath, revision }) => ({ itemId, relativePath, revision }));
      for (const item of items) {
        const bytes = await maybeRead(path.join(layout.workspace, packPath(item.relativePath)));
        if (!bytes || hash(bytes) !== item.revision) throw new VaultFolderTrashConflict("Folder contents changed. Refresh the workspace first.");
        if (isRetirementRecord(bytes, item.relativePath)) throw new VaultFolderTrashConflict("A template retirement record must remain in the workspace.");
      }
      record = { folderId, relativePath, trashId: operationId, deletedAt: new Date().toISOString(), itemCount: items.length,
        treeIdentity: tree.entries[0].identity, treeHash: tree.hash, parentIdentity, items };
    }
    await input.authorize();
    input.signal?.throwIfAborted();
    const pendingDir = await directory(layout.pending, operationId);
    const intent: FolderTrashIntent = { kind, workspaceId, operationId, requestHash, record, audit };
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return applyFolderTrash(layout, intent, pendingDir);
  });
}

export function trashVaultFolder(input: FolderTrashActor & VaultFolderTrashRequest) {
  return changeFolderTrash(input);
}

export function restoreVaultFolder(input: FolderTrashActor & VaultFolderRestoreRequest) {
  return changeFolderTrash(input);
}

export async function listVaultFolderTrash(input: VaultLocation) {
  const layout = await setup(input);
  return locked(layout, async () => {
    await recover(layout);
    const archiveRoot = await directory(layout.control, "folder-trash");
    const names = await recoveryNames(archiveRoot, 5000, "directory");
    const folders: VaultFolderTrashEntry[] = [];
    for (const name of names.names) {
      if (name.startsWith(".")) continue;
      const archive = path.join(archiveRoot, segment(name));
      if (!await directoryIdentity(archive)) continue;
      const raw = await maybeRead(path.join(archive, "record.json"));
      if (raw) folders.push(archivedFolderEntry(JSON.parse(raw.toString()) as FolderTrashRecord));
    }
    return { folders: folders.sort((left, right) => right.deletedAt.localeCompare(left.deletedAt)), truncated: names.truncated };
  });
}

async function applySubtreeMove(layout: Layout, intent: FolderMoveIntent, pendingDir: string): Promise<VaultFolderResult> {
 if (!layout.onFolderMove) throw Error("Folder move metadata coordinator is unavailable");
 const receiptPath=path.join(layout.receipts,`${segment(intent.operationId)}.json`);
 const saved=await maybeRead(receiptPath);
 if(saved){const receipt=JSON.parse(saved.toString()) as Receipt<VaultFolderResult>;if(receipt.requestHash!==intent.requestHash)throw Error("Operation id was reused");await deliverReceipt(layout,receipt);await fs.rm(pendingDir,{recursive:true});return receipt.result;}
 const result:VaultFolderResult={status:"folder_moved",relativePath:intent.plan.destination};
 try { await applyFolderMoveIntent(intent,{workspace:layout.workspace,pendingDirectory:pendingDir,metadata:layout.onFolderMove,sync:syncDirectory,finish:async()=>{
  for(const item of intent.plan.items){
   const target=await targetPath(layout,item.destination);const info=await fingerprint(target);
   if(!info)throw Error("Moved item is unavailable");
   const metadataPath=path.join(layout.items,`${segment(item.itemId)}.json`);
   const previous=JSON.parse((await fs.readFile(metadataPath)).toString());
   await atomicWrite(metadataPath,json({...previous,relativePath:item.destination,fingerprint:info}));
  }
  if (intent.plan.caseOnly && result.status === "folder_moved") {
   const current = await manifestSnapshot(layout);
   result.caseMove = {operationId:intent.operationId,status:"moved",source:intent.plan.source,destination:intent.plan.destination,
    folders:intent.plan.folders.map(row=>row.to),items:intent.plan.items.map(row=>({itemId:row.itemId,relativePath:row.destination,revision:row.revision})),manifestRevision:current.revision};
  }
  const receipt:Receipt<VaultFolderResult>={requestHash:intent.requestHash,result,mutation:{workspaceId:intent.workspaceId,operationId:intent.operationId,actorUserId:intent.actorUserId,actorType:intent.actorType,result}};
  await atomicWrite(receiptPath,json(receipt));await deliverReceipt(layout,receipt);
 }}); } catch (error) {
  // A rejected pre-publication move releases its metadata reservation only
  // when the original directory object is still at the original path.
  const staged = await fs.lstat(path.join(pendingDir, "tree")).catch(() => null);
  const source = await verifyFolderParents(layout.workspace, intent.plan.source);
  const exactSource = (await fs.readdir(path.dirname(source))).includes(path.basename(source));
  const currentTree = exactSource ? await snapshotFolderTree(source).catch(() => null) : null;
  if (!staged && currentTree?.entries[0]?.identity === intent.treeIdentity) {
   await layout.onFolderMove(intent, "abort");
   await fs.rm(pendingDir, { recursive: true }); await syncDirectory(layout.pending);
  }
  throw error;
 }
 await fs.rm(pendingDir,{recursive:true});await syncDirectory(layout.pending);return result;
}

/** Owner-authorized immutable plan; no public adapter enables this until the
 * grant reservation and explicit expanded-access review are available. */
export async function moveVaultFolder(input:VaultLocation & {operationId:string;plan:ReturnType<typeof planFolderMove>;actorUserId:string;actorType:"human"|"external_agent";authorize:()=>Promise<void>}):Promise<VaultFolderResult>{
 if(!input.onReceipt||!input.onFolderMove)throw Error("Folder move requires metadata and audit coordinators");
 segment(input.operationId);const layout=await setup(input);
 const requestHash=hash(json(["move_folder",folderMovePlanHash(input.plan),input.actorUserId,input.actorType]));
 return locked(layout,async()=>{
  await input.authorize();if(!input.receiptOnly)await recover(layout);
  const saved=await maybeRead(path.join(layout.receipts,`${input.operationId}.json`));
  if(saved){const receipt=JSON.parse(saved.toString()) as Receipt<VaultFolderResult>;if(receipt.requestHash!==requestHash)throw Error("Operation id was reused");if(!input.receiptOnly)await deliverReceipt(layout,receipt);return receipt.result;}
  if(input.receiptOnly)throw Error("No completed receipt exists for this approved operation.");
  const current=await manifestSnapshot(layout);
  const reviewedManifest=reviewedFolderMoveManifest(input.plan,current);
  const source=await verifyFolderParents(layout.workspace,input.plan.source);
  const tree=await snapshotFolderTree(source);await input.authorize();
  const intent:FolderMoveIntent={kind:"move_folder",workspaceId:input.workspaceId,operationId:input.operationId,requestHash,actorUserId:input.actorUserId,actorType:input.actorType,plan:input.plan,manifest:reviewedManifest,treeHash:tree.hash,treeIdentity:tree.entries[0].identity};
  const pendingDir=await directory(layout.pending,input.operationId);await atomicWrite(path.join(pendingDir,"intent.json"),json(intent));await syncDirectory(layout.pending);
  return applySubtreeMove(layout,intent,pendingDir);
 });
}

export function folderCaseRequestHash(input: VaultFolderCaseRequest & {actorUserId:string}) {
 const folders=[...input.folders].sort();const items=input.items.map(({itemId,relativePath,revision})=>({itemId,relativePath,revision})).sort((a,b)=>a.itemId.localeCompare(b.itemId));
 if(new Set(folders).size!==folders.length||new Set(items.map(row=>row.itemId)).size!==items.length)throw Error("Duplicate folder case topology");
 return hash(json(["folder-case-v1",input.actorUserId,input.source,input.destination,input.baseManifestRevision,folders,items]));
}

export type VaultFinderFolderMove = {
  operationId: string;
  relativePath: string;
  destination: string;
  folderId: string;
  baseManifestRevision: string;
};

/** A native file-manager move may retain existing access. Expanding access
 * requires the same explicit proposal review as any other folder move. */
export async function moveVaultFinderFolder(input: VaultLocation & VaultFinderFolderMove & {
  actorUserId: string;
  authorize: () => Promise<void>;
  preparePlan: (current: Awaited<ReturnType<typeof manifestSnapshot>>, caseOnly: true | undefined) => Promise<ReturnType<typeof planFolderMove>>;
}): Promise<VaultFolderResult> {
  if (!input.onReceipt || !input.onFolderMove) throw new Error("Folder move requires metadata and audit coordinators");
  const { relativePath: source, destination, folderId, operationId, baseManifestRevision } = input;
  segment(operationId);
  segment(folderId);
  validatePortableFolderPath(source);
  validatePortableFolderPath(destination);
  if (!source || !destination || source === destination) {
    throw new Error("This folder cannot be moved in Finder");
  }
  const caseOnly = path.posix.dirname(source) === path.posix.dirname(destination) &&
    source.normalize("NFC").toLowerCase() === destination.normalize("NFC").toLowerCase() ? true : undefined;
  const requestHash = hash(json(["finder-folder-move", input.actorUserId, source, destination, folderId, baseManifestRevision]));
  const layout = await setup(input);
  return locked(layout, async () => {
    await input.authorize();
    await recover(layout);
    const saved = await maybeRead(path.join(layout.receipts, `${operationId}.json`));
    if (saved) {
      const receipt = JSON.parse(saved.toString()) as Receipt<VaultFolderResult>;
      if (receipt.requestHash !== requestHash || receipt.result.status !== "folder_moved") throw Error("Operation id was reused");
      await input.authorize();
      await deliverReceipt(layout, receipt);
      return receipt.result;
    }
    const current = await manifestSnapshot(layout);
    const within = (value: string) => value === source || value.startsWith(source + "/");
    if (current.revision !== baseManifestRevision ||
        current.folderIdentities.find(row => row.relativePath === source)?.itemId !== folderId ||
        current.problems.some(row => within(row.relativePath))) throw Error("Folder contents or identity changed");
    const plan = await input.preparePlan(current, caseOnly);
    if (plan.source !== source || plan.destination !== destination || plan.manifestRevision !== current.revision ||
        plan.caseOnly !== caseOnly || plan.addedAccess.length) throw Error("Review the additional folder access before moving");
    if ((await manifestSnapshot(layout)).revision !== current.revision) throw Error("Workspace changed before folder publication");
    await input.authorize();
    const sourceDirectory = await verifyFolderParents(layout.workspace, source);
    const tree = await snapshotFolderTree(sourceDirectory);
    if (!await matchesClaimedFolderMarker({ ...layout, directory: sourceDirectory, id: folderId, read: maybeRead })) {
      throw Error("Folder identity changed");
    }
    const intent: FolderMoveIntent = { kind: "move_folder", workspaceId: input.workspaceId, operationId, requestHash,
      actorUserId: input.actorUserId, actorType: "human", plan, manifest: { folders: current.folders, items: current.items },
      treeHash: tree.hash, treeIdentity: tree.entries[0].identity };
    const pendingDir = await directory(layout.pending, operationId);
    await atomicWrite(path.join(pendingDir, "intent.json"), json(intent));
    await syncDirectory(layout.pending);
    return applySubtreeMove(layout, intent, pendingDir);
  });
}

function folderCaseCancellationPath(layout:Layout,operationId:string){return path.join(layout.control,"folder-case-cancellations",`${segment(operationId)}.json`);}

/** Narrow owner-only native sync lane. The stable request freezes exact original
 * topology and revisions; unlike reviewed general moves, content drift refuses. */
export async function moveVaultFolderCase(input: VaultLocation & VaultFolderCaseRequest & {
 actorUserId:string; authorize:()=>Promise<void>;
 preparePlan:(current:{folders:string[];items:{itemId:string;relativePath:string;revision:string}[];revision:string})=>Promise<ReturnType<typeof planFolderMove>>;
}):Promise<VaultFolderCaseResult> {
 if(!input.onReceipt||!input.onFolderMove)throw Error("Folder move requires metadata and audit coordinators");
 segment(input.operationId);const layout=await setup(input);
 const folders=[...input.folders].sort();const items=input.items.map(({itemId,relativePath,revision})=>({itemId,relativePath,revision})).sort((a,b)=>a.itemId.localeCompare(b.itemId));
 if(new Set(folders).size!==folders.length||new Set(items.map(row=>row.itemId)).size!==items.length)throw Error("Duplicate folder case topology");
 const requestHash=folderCaseRequestHash(input);
 return locked(layout,async()=>{
  await input.authorize();
  if(await maybeRead(folderCaseCancellationPath(layout,input.operationId)))throw Error("Folder case operation was cancelled; retain its recovery receipt");
  await recover(layout);
  const saved=await maybeRead(path.join(layout.receipts,`${input.operationId}.json`));
  if(saved){const receipt=JSON.parse(saved.toString()) as Receipt<VaultFolderResult>;if(receipt.requestHash!==requestHash||receipt.result.status!=="folder_moved"||!receipt.result.caseMove)throw Error("Operation id was reused");await deliverReceipt(layout,receipt);return receipt.result.caseMove;}
  const current=await manifestSnapshot(layout);
  if(current.revision!==input.baseManifestRevision)throw Error("Workspace manifest changed before folder case move");
  const within=(value:string)=>value===input.source||value.startsWith(input.source+"/");
  const actualFolders=current.folders.filter(within).sort();const actualItems=current.items.filter(row=>within(row.relativePath)).map(({itemId,relativePath,revision})=>({itemId,relativePath,revision})).sort((a,b)=>a.itemId.localeCompare(b.itemId));
  if(json(actualFolders).toString()!==json(folders).toString()||json(actualItems).toString()!==json(items).toString()||current.problems.some(row=>within(row.relativePath)))throw Error("Folder original topology or revisions changed");
  const plan=await input.preparePlan(current);
  if(plan.caseOnly!==true||plan.source!==input.source||plan.destination!==input.destination||plan.manifestRevision!==current.revision||plan.addedAccess.length||plan.preserveInherited.length)throw Error("Invalid automatic folder case plan");
  const latest=await manifestSnapshot(layout);if(latest.revision!==current.revision)throw Error("Workspace changed before folder case publication");
  await input.authorize();const source=await verifyFolderParents(layout.workspace,plan.source);const tree=await snapshotFolderTree(source);
  const intent:FolderMoveIntent={kind:"move_folder",workspaceId:input.workspaceId,operationId:input.operationId,requestHash,actorUserId:input.actorUserId,actorType:"human",plan,manifest:{folders:current.folders,items:current.items},treeHash:tree.hash,treeIdentity:tree.entries[0].identity};
  const pendingDir=await directory(layout.pending,input.operationId);await atomicWrite(path.join(pendingDir,"intent.json"),json(intent));await syncDirectory(layout.pending);
  const result=await applySubtreeMove(layout,intent,pendingDir);if(result.status!=="folder_moved"||!result.caseMove)throw Error("Folder case receipt unavailable");return result.caseMove;
 });
}

export type VaultFolderCaseRecovery =
 | {state:"completed";requestHash:string;result:VaultFolderCaseResult}
 | {state:"review";operationId:string;requestHash:string;source:string;destination:string;inspection:string;manifestRevision:string;folders:string[];items:VaultFolderCaseRequest["items"]}
 | {state:"cancelled";operationId:string;requestHash:string;source:string;destination:string;inspection:string;manifestRevision:string};
/** A cancellation is a separate owner-reviewed tombstone, never inferred from
 * HTTP failure. The engine lock serializes it with every original/retry move.
 * Recovery must finish any retained intent before absence can authorize review. */
export async function recoverVaultFolderCase(input:VaultLocation & VaultFolderCaseRequest & {
 actorUserId:string;authorize:()=>Promise<void>;action:"inspect"|"cancel";inspection?:string;
 verifyUncommitted:()=>Promise<void>;
 auditCancellation:(result:Extract<VaultFolderCaseRecovery,{state:"cancelled"}>)=>Promise<void>;
}):Promise<VaultFolderCaseRecovery>{
 const layout=await setup(input);const requestHash=folderCaseRequestHash(input);
 return locked(layout,async()=>{
  await input.authorize();
  const cancellationPath=folderCaseCancellationPath(layout,input.operationId);
  const prior=await maybeRead(cancellationPath);
  if(prior){const result=JSON.parse(prior.toString()) as Extract<VaultFolderCaseRecovery,{state:"cancelled"}>;
   if(result.state!=="cancelled"||result.operationId!==input.operationId||result.requestHash!==requestHash||result.source!==input.source||result.destination!==input.destination)throw Error("Operation id was reused");
   await input.auditCancellation(result);return result;
  }
  await recover(layout);
  const saved=await maybeRead(path.join(layout.receipts,`${segment(input.operationId)}.json`));
  if(saved){const receipt=JSON.parse(saved.toString()) as Receipt<VaultFolderResult>;
   if(receipt.requestHash!==requestHash||receipt.result.status!=="folder_moved"||!receipt.result.caseMove)throw Error("Operation id was reused");
   await deliverReceipt(layout,receipt);return{state:"completed",requestHash,result:receipt.result.caseMove};
  }
  // SQL coordinator must refuse both reserved and applied metadata. It also
  // rechecks owner under the workspace row lock; no engine call is made there.
  await input.verifyUncommitted();
  if(await maybeRead(path.join(layout.pending,segment(input.operationId),"intent.json")))throw Error("Folder move must finish recovery before cancellation");
  const current=await manifestSnapshot(layout);
  const folders=[...current.folders].sort();const items=current.items.map(({itemId,relativePath,revision})=>({itemId,relativePath,revision})).sort((a,b)=>a.itemId.localeCompare(b.itemId));
  const inspection=hash(json(["folder-case-cancel-v1",input.workspaceId,input.actorUserId,requestHash,current.revision,folders,items,current.problems]));
  if(input.action==="inspect")return{state:"review",operationId:input.operationId,requestHash,source:input.source,destination:input.destination,inspection,manifestRevision:current.revision,folders,items};
  if(input.inspection!==inspection)throw Error("Folder recovery inspection changed; inspect again");
  await input.authorize();await input.verifyUncommitted();
  const latest=await manifestSnapshot(layout);if(latest.revision!==current.revision)throw Error("Folder recovery inspection changed; inspect again");
  const result:Extract<VaultFolderCaseRecovery,{state:"cancelled"}>={state:"cancelled",operationId:input.operationId,requestHash,source:input.source,destination:input.destination,inspection,manifestRevision:current.revision};
  await directory(layout.control,"folder-case-cancellations");await atomicWrite(cancellationPath,json(result));
  await input.auditCancellation(result);return result;
 });
}
