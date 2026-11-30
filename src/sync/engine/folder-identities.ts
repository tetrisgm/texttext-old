import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { validVaultItemId, validVaultFolderPath } from "@/lib/vault/folder-identity";

export const FOLDER_ID_MARKER = ".texttext-folder-id";
export type FolderIdentity = { relativePath: string; itemId: string };
type Claim = { relativePath: string; directory: string; marker?: string };
type Claims = { version: 1; workspace: string; folders: Record<string, Claim> };
type Marker = { state: "missing" } | { state: "invalid" } | { state: "valid"; id: string; signature: string };
type Observed = { relativePath: string; directory: string; marker: Marker; pageId?: string };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const directoryPattern = /^[a-f0-9]{64}$/;
const ordinaryIdPattern = /^folder_(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
const markerSignature = (stat: BigIntStats) =>
  digest([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"));

async function inBatches<T, U>(values: readonly T[], map: (value: T) => Promise<U>) {
  const results: U[] = [];
  for (let offset = 0; offset < values.length; offset += 16) {
    const batch = await Promise.allSettled(values.slice(offset, offset + 16).map(map));
    for (const result of batch) {
      if (result.status === "rejected") throw result.reason;
      results.push(result.value);
    }
  }
  return results;
}

async function directoryKey(directory: string): Promise<string | null> {
  try {
    const stat = await fs.lstat(directory, { bigint: true });
    return stat.isDirectory() ? digest(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`) : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function markerStat(directory: string) {
  return fs.lstat(path.join(directory, FOLDER_ID_MARKER), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

async function inspectMarker(directory: string, previous?: { id: string; signature: string }): Promise<Marker> {
  if (previous) {
    const stat = await markerStat(directory);
    if (!stat) return { state: "missing" };
    if (!stat.isFile()) return { state: "invalid" };
    if (markerSignature(stat) === previous.signature) return { state: "valid", ...previous };
  }
  try {
    const handle = await fs.open(path.join(directory, FOLDER_ID_MARKER),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.size < 2n || stat.size > 129n) return { state: "invalid" };
      const bytes = Buffer.alloc(130);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      const value = bytes.subarray(0, bytesRead).toString("utf8");
      const id = value.slice(0, -1);
      return value.endsWith("\n") && validVaultItemId(id)
        ? { state: "valid", id, signature: markerSignature(stat) } : { state: "invalid" };
    } finally { await handle.close(); }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { state: "missing" };
    if (code === "ELOOP" || code === "EISDIR") return { state: "invalid" };
    throw error;
  }
}

/** A raw marker is not proof that this directory owns the ID. */
export async function readFolderMarker(directory: string): Promise<string | null> {
  const marker = await inspectMarker(directory);
  return marker.state === "valid" ? marker.id : null;
}

export async function initializeFolderMarker(directory: string, preferredId: string | undefined,
  create: (file: string, value: string) => Promise<boolean>): Promise<string> {
  const previous = await inspectMarker(directory);
  if (previous.state === "valid" && (!preferredId || preferredId === previous.id)) return previous.id;
  if (previous.state !== "missing") throw new Error("Folder identity marker changed.");
  const id = preferredId ?? `folder_${randomUUID()}`;
  if (!await create(path.join(directory, FOLDER_ID_MARKER), id + "\n")) throw new Error("Folder identity marker already exists.");
  return id;
}

function parseClaims(raw: Buffer | null, workspace: string): Claims {
  if (!raw) return { version: 1, workspace, folders: {} };
  const value = JSON.parse(raw.toString()) as Claims;
  if (value?.version !== 1 || !directoryPattern.test(value.workspace) || !value.folders ||
      typeof value.folders !== "object" || Array.isArray(value.folders) ||
      Object.entries(value.folders).some(([id, claim]) => !validVaultItemId(id) || !claim ||
        typeof claim.relativePath !== "string" || !validVaultFolderPath(claim.relativePath) ||
        !directoryPattern.test(claim.directory) || claim.marker !== undefined && !directoryPattern.test(claim.marker))) {
    throw new Error("Invalid folder identity registry");
  }
  return value;
}

/** A structural write may only target the physical directory whose ID
 * appeared in the catalog, even if a raw copy kept the same marker bytes. */
export async function matchesClaimedFolderMarker(input: {
  workspace: string; control: string; directory: string; id: string;
  read: (file: string) => Promise<Buffer | null>;
}): Promise<boolean> {
  const { workspace, control, directory, id, read } = input;
  const workspaceKey = await directoryKey(workspace);
  if (!workspaceKey) return false;
  const records = parseClaims(await read(path.join(control, "folder-identities.json")), workspaceKey);
  const claim = Object.hasOwn(records.folders, id) ? records.folders[id] : undefined;
  if (records.workspace !== workspaceKey || !claim || await directoryKey(directory) !== claim.directory) return false;
  const marker = await inspectMarker(directory, claim.marker ? { id, signature: claim.marker } : undefined);
  return marker.state === "valid" && marker.id === id;
}

/** Discover folder IDs under the workspace writer lock. The registry defends
 * existing claims against portable folder copies while the marker carries the
 * ID in a subtree move, archive, or whole-workspace backup. */
export async function reconcileFolderIdentities(input: {
  workspace: string; control: string; folders: readonly string[]; pageIds: ReadonlyMap<string, string | null>;
  read: (file: string) => Promise<Buffer | null>;
  write: (file: string, value: string) => Promise<void>;
  create: (file: string, value: string) => Promise<boolean>;
}) {
  const { workspace, folders, pageIds, read, write, create } = input;
  const registryPath = path.join(input.control, "folder-identities.json");
  const workspaceKey = await directoryKey(workspace);
  if (!workspaceKey) throw new Error("Workspace directory is unavailable");
  const records = parseClaims(await read(registryPath), workspaceKey);
  const restoringWorkspace = records.workspace !== workspaceKey;
  const claims = new Map(Object.entries(records.folders));
  const byDirectory = new Map([...claims].map(([id, claim]) => [claim.directory, id]));
  const possibleOwners = new Map<string, Observed[]>();
  const identities: FolderIdentity[] = [];
  const problems: { relativePath: string; reason: string }[] = [];
  const warn = (relativePath: string, reason: string) => problems.push({ relativePath, reason });

  const observation = await inBatches(folders, async relativePath => {
    const target = path.join(workspace, relativePath);
    const directory = await directoryKey(target);
    if (!directory) return null;
    const id = byDirectory.get(directory);
    const previous = id && claims.get(id)?.marker;
    const marker = await inspectMarker(target, id && previous ? { id, signature: previous } : undefined);
    return { relativePath, directory, marker, pageId: pageIds.get(relativePath) ?? undefined };
  });
  const observed: Observed[] = [];
  for (const folder of observation) {
    if (!folder) continue;
    const { marker, relativePath } = folder;
    if (marker.state === "invalid") {
      warn(relativePath, "Invalid folder identity marker");
      continue;
    }
    observed.push(folder);
    if (marker.state === "valid") {
      const owners = possibleOwners.get(marker.id) ?? [];
      owners.push(folder);
      possibleOwners.set(marker.id, owners);
    }
  }

  const winners = new Map<string, Observed>();
  for (const [id, owners] of possibleOwners) {
    const claim = claims.get(id);
    const winner = claim
      ? owners.find(folder => folder.directory === claim.directory) ??
        (restoringWorkspace ? owners.find(folder => folder.relativePath === claim.relativePath) : undefined)
      : owners.length === 1 && (ordinaryIdPattern.test(id) || owners[0].pageId === id) ? owners[0] : undefined;
    if (winner) winners.set(id, winner);
  }
  const published = await inBatches(observed, async folder => {
    const { relativePath, directory, marker, pageId } = folder;
    const target = path.join(workspace, relativePath);
    // An already registered directory owns its ID even if its marker was
    // removed. A raw copy never displaces that directory or a missing claim.
    const previousId = byDirectory.get(directory);
    const ownsMarker = marker.state === "valid" && winners.get(marker.id) === folder;
    const unusedPageId = pageId && !claims.has(pageId) && !possibleOwners.has(pageId);
    const id = previousId ?? (ownsMarker && marker.state === "valid" ? marker.id : unusedPageId ? pageId :
      marker.state === "missing" ? `folder_${digest(`${path.basename(workspace)}:${directory}`)}` : `folder_${randomUUID()}`);
    if (!id) return null;
    let signature: string | undefined;
    if (marker.state === "valid" && marker.id === id) {
      signature = marker.signature;
    } else {
      if (await directoryKey(target) !== directory) return null;
      const filename = path.join(target, FOLDER_ID_MARKER);
      if (marker.state === "missing") {
        if (!await create(filename, id + "\n")) return null;
      } else {
        if (marker.state !== "valid" || await readFolderMarker(target) !== marker.id) return null;
        await write(filename, id + "\n");
      }
      const saved = await inspectMarker(target);
      if (saved.state !== "valid" || saved.id !== id) return null;
      signature = saved.signature;
    }
    return { id, relativePath, directory, marker: signature };
  });
  let changed = restoringWorkspace;
  for (const folder of published) {
    if (!folder) continue;
    const { id, relativePath, directory, marker } = folder;
    const claim = claims.get(id);
    if (claim?.directory !== directory || claim.relativePath !== relativePath || claim.marker !== marker) {
      claims.set(id, { relativePath, directory, marker });
      changed = true;
    }
    identities.push({ relativePath, itemId: id });
  }
  if (changed) {
    await write(registryPath, JSON.stringify({ version: 1, workspace: workspaceKey, folders: Object.fromEntries(claims) }));
  }
  return { identities, problems };
}
