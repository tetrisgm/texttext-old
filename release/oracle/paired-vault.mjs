import { constants, createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { folderDirectoryIdentity, snapshotFolderTree } from "./folder-tree.mjs";

export const pairedBackupPattern = /^texttext-\d{8}T\d{6}Z-[a-f0-9]{8}\.pair$/;

async function sync(path) {
  const descriptor = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { await descriptor.sync(); } finally { await descriptor.close(); }
}

function sameFile(before, after) {
  return ["dev", "ino", "size", "mtimeNs", "ctimeNs"].every(key => before[key] === after[key]);
}

export async function hashBackupFile(path, maxBytes, destination) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.size > BigInt(maxBytes)) throw new Error("Backup file is unsafe or exceeds the remaining byte budget.");
  const descriptor = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const digest = createHash("sha256");
  let bytes = 0;
  try {
    if (!sameFile(before, await descriptor.stat({ bigint: true }))) throw new Error("Backup file changed while opening.");
    const stream = createReadStream(path, { fd: descriptor.fd, autoClose: false });
    const append = chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error("Backup file exceeds the remaining byte budget.");
      digest.update(chunk);
    };
    if (destination) {
      const measure = new Transform({
        transform(chunk, _encoding, callback) {
          try { append(chunk); callback(null, chunk); } catch (error) { callback(error); }
        },
      });
      await pipeline(stream, measure, createWriteStream(destination, { flags: "wx", mode: 0o600 }));
      await sync(destination);
    } else {
      for await (const chunk of stream) append(chunk);
    }
    if (BigInt(bytes) !== before.size || !sameFile(before, await lstat(path, { bigint: true }))) {
      throw new Error("Backup file changed while reading.");
    }
    return { bytes, sha256: digest.digest("hex") };
  } finally {
    await descriptor.close();
  }
}

/** Whole-tree inventory includes hidden control data and empty folders. */
export async function snapshotVault(source, maxBytes, destination) {
  const digest = createHash("sha256");
  let bytes = 0, files = 0, directories = 0;
  async function visit(path, relative) {
    const before = await lstat(path, { bigint: true });
    if (before.isDirectory()) {
      if (relative.split("/").length > 128) throw new Error("Vault backup exceeds its directory depth budget.");
      directories++;
      if (directories + files > 250_000) throw new Error("Vault backup exceeds its entry budget.");
      const target = destination && join(destination, relative);
      const parts = relative.split("/");
      if (parts.length === 4 && parts[1] === ".texttext" && parts[2] === "pending") {
        const intentPath = join(path, "intent.json");
        let intent;
        try {
          if ((await lstat(intentPath)).size > 16 * 1024 ** 2) throw new Error("Pending operation intent exceeds the backup limit.");
          intent = JSON.parse(await readFile(intentPath, { flag: constants.O_RDONLY | constants.O_NOFOLLOW }));
        } catch (error) { if (error.code !== "ENOENT") throw error; }
        if (["move_folder", "trash_folder_tree", "restore_folder_tree"].includes(intent?.kind) || intent?.promotionFolder) {
          throw new Error("Resolve pending folder moves, Trash operations and page promotions before pairing the vault.");
        }
      }
      if (target) await mkdir(target, { mode: 0o700 });
      digest.update(JSON.stringify(["directory", relative]) + "\n");
      const entries = (await readdir(path)).sort();
      for (const entry of entries) await visit(join(path, entry), relative ? relative + "/" + entry : entry);
      if (target) await sync(target);
    } else if (before.isFile() && relative) {
      files++;
      if (directories + files > 250_000) throw new Error("Vault backup exceeds its entry budget.");
      const target = destination && join(destination, relative);
      const file = await hashBackupFile(path, maxBytes - bytes, target);
      bytes += file.bytes;
      digest.update(JSON.stringify(["file", relative, file.bytes, file.sha256]) + "\n");
    } else {
      throw new Error("Vault backup requires ordinary files and directories.");
    }
    if (!sameFile(before, await lstat(path, { bigint: true }))) throw new Error("Vault changed while copying.");
  }
  await visit(source, "");
  return { bytes, files, directories, sha256: digest.digest("hex") };
}

const workspacePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const signaturePattern = /^[a-f0-9]{64}$/;
const operationPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const maxGrantBytes = 16 * 1024 ** 2;

function folderPathParts(folder) {
  if (typeof folder !== "string" || folder.length > 1000) throw new Error("Invalid folder grant path.");
  if (!folder) return [];
  const parts = folder.split("/");
  if (parts.some(part => !part || part.startsWith(".") || /[\\\x00-\x1f:]/.test(part))) throw new Error("Invalid folder grant path.");
  return parts;
}

async function directoryIdentity(root, parts) {
  let current = root, identity = null;
  for (const part of parts) {
    current = join(current, part);
    try {
      const info = await lstat(current, { bigint: true });
      if (!info.isDirectory()) return null;
      identity = folderDirectoryIdentity(info);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  return identity;
}

const identitySignature = identity => identity && createHash("sha256").update(identity).digest("hex");
const archiveParts = (workspaceId, trashId) => [workspaceId, ".texttext", "folder-trash", trashId];
const entryParts = (workspaceId, folder, trashId) => {
  if (!workspacePattern.test(workspaceId) || trashId !== undefined && !operationPattern.test(trashId)) throw new Error("Invalid folder grant location.");
  const parts = folderPathParts(folder);
  return trashId === undefined ? [workspaceId, ...parts] : [...archiveParts(workspaceId, trashId), "tree", ...parts];
};

async function readArchiveRecord(location) {
  try {
    const info = await lstat(location);
    if (!info.isFile() || info.size > 64 * 1024 ** 2) throw new Error("Invalid folder Trash record.");
    return JSON.parse(await readFile(location, { flag: constants.O_RDONLY | constants.O_NOFOLLOW }));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function archivedFolders(root) {
  const result = [];
  const roots = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && workspacePattern.test(entry.name));
  let scanned = 0;
  for (const { name: workspaceId } of roots) {
    const archives = [workspaceId, ".texttext", "folder-trash"];
    if (!await directoryIdentity(root, archives)) continue;
    const registry = await readArchiveRecord(join(root, workspaceId, ".texttext", "folder-identities.json"));
    const claimsByIdentity = new Map(Object.entries(registry?.folders ?? {}).map(([id, claim]) => [claim.directory, { id, relativePath: claim.relativePath }]));
    for (const entry of await readdir(join(root, ...archives), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (++scanned > 25_000 || !operationPattern.test(entry.name)) throw new Error("Invalid folder Trash inventory.");
      const trashId = entry.name;
      const parts = archiveParts(workspaceId, trashId);
      const record = await readArchiveRecord(join(root, ...parts, "record.json"));
      if (!record) continue;
      if (record.trashId !== trashId || !folderPathParts(record.relativePath).length) throw new Error("Invalid folder Trash record.");
      const tree = await snapshotFolderTree(join(root, ...parts, "tree"));
      if (tree.hash !== record.treeHash || tree.entries[0]?.identity !== record.treeIdentity) throw new Error("A retained folder changed before backup.");
      const directories = new Map(tree.entries.filter(row => row.type === "directory").map(row => [row.path, row.identity]));
      const claims = [];
      for (const [relative, identity] of directories) {
        const signature = identitySignature(identity);
        const claim = claimsByIdentity.get(signature);
        if (claim?.relativePath === [record.relativePath, relative].filter(Boolean).join("/")) claims.push({ id: claim.id, path: relative, signature });
      }
      result.push({ workspaceId, trashId, record, directories, claims });
    }
  }
  return result;
}

function findArchivedFolder(archives, workspaceId, scopePath, matches) {
  for (const archive of archives) {
    if (archive.workspaceId !== workspaceId) continue;
    const { relativePath } = archive.record;
    if (scopePath !== relativePath && !scopePath.startsWith(`${relativePath}/`)) continue;
    const relative = scopePath.slice(relativePath.length + 1);
    if (matches(archive.directories.get(relative))) return { trashId: archive.trashId, path: relative };
  }
  return null;
}

export async function captureFolderGrants(client, root) {
  const pending = await client.query("SELECT EXISTS (SELECT 1 FROM vault_folder_moves WHERE status = 'reserved') AS present");
  if (pending.rows[0]?.present) throw new Error("Resolve reserved folder moves before pairing the vault.");
  const { rows } = await client.query(`SELECT id, workspace_id, scope_key, folder_signature FROM vault_grants
    WHERE scope_type = 'folder' AND revoked_at IS NULL ORDER BY id LIMIT 25001`);
  if (rows.length > 25_000) throw new Error("Folder grant inventory exceeds its entry budget.");
  const archives = await archivedFolders(root);
  const grants = [];
  for (const grant of rows) {
    const live = await directoryIdentity(root, entryParts(grant.workspace_id, grant.scope_key));
    if (identitySignature(live) === grant.folder_signature) grants.push(grant);
    else {
      const archived = findArchivedFolder(archives, grant.workspace_id, grant.scope_key,
        identity => identitySignature(identity) === grant.folder_signature);
      if (archived) grants.push({ ...grant, archived });
    }
  }
  const folderTrash = [];
  for (const { workspaceId, trashId, record, claims } of archives) {
    const parentPath = folderPathParts(record.relativePath).slice(0, -1).join("/");
    const live = await directoryIdentity(root, entryParts(workspaceId, parentPath));
    // If the original parent disappeared before backup, preserve the conflict.
    const parent = live === record.parentIdentity ? { path: parentPath } :
      findArchivedFolder(archives, workspaceId, parentPath, identity => identity === record.parentIdentity);
    folderTrash.push({ workspaceId, trashId, parent, claims });
  }
  const { liveFolders, notebookKeys } = await captureNotebookRecovery(client, root, archives);
  return { version: 3, grants, folderTrash, liveFolders, notebookKeys };
}

const notebookTables = ["notebook_instructions", "notebook_memory_preferences"];
const maxRecoveryFolders = 100_000;

async function captureNotebookRecovery(client, root, archives) {
  const references = new Map();
  for (const table of notebookTables) {
    const exists = await client.query("SELECT to_regclass($1) IS NOT NULL AS present", ["public." + table]);
    if (!exists.rows[0]?.present) continue;
    const { rows } = await client.query(`SELECT n.workspace_id, n.owner_id, n.folder_key, n.revision
      FROM ${table} n JOIN blogs b ON b.id = n.workspace_id AND b.owner_id = n.owner_id
      WHERE n.folder_key <> '' ORDER BY n.workspace_id, n.folder_key LIMIT ${maxRecoveryFolders + 1}`);
    if (rows.length > maxRecoveryFolders) throw new Error("Notebook recovery exceeds its entry budget.");
    for (const row of rows) {
      const key = row.workspace_id + ":" + row.folder_key;
      const entries = references.get(key) ?? [];
      entries.push({ table, ownerId: row.owner_id, revision: row.revision });
      references.set(key, entries);
    }
  }

  const liveFolders = [], notebookKeys = [];
  let scanned = 0;
  function captureKey(workspaceId, signature, path, trashId) {
    const key = workspaceId + ":" + signature;
    const rows = references.get(key);
    if (!rows) return;
    notebookKeys.push({ workspaceId, signature, path, ...(trashId && { trashId }), rows });
    references.delete(key);
  }
  const roots = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && workspacePattern.test(entry.name));
  for (const { name: workspaceId } of roots) {
    const registry = await readArchiveRecord(join(root, workspaceId, ".texttext", "folder-identities.json"));
    const byDirectory = new Map(Object.entries(registry?.folders ?? {}).map(([id, claim]) => [claim.directory, id]));
    const claims = [];
    async function visit(relative) {
      const here = join(root, workspaceId, relative);
      for (const entry of await readdir(here, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.toLowerCase().endsWith(".textpack") ||
            /[\\\x00-\x1f:]/.test(entry.name)) continue;
        if (++scanned > maxRecoveryFolders) throw new Error("Notebook recovery exceeds its folder budget.");
        const path = [relative, entry.name].filter(Boolean).join("/");
        if (path.length > 1000) continue;
        const signature = identitySignature(await directoryIdentity(root, entryParts(workspaceId, path)));
        if (!signature) throw new Error("A vault folder disappeared during recovery capture.");
        const id = byDirectory.get(signature);
        if (id) claims.push({ id, path, signature });
        captureKey(workspaceId, signature, path);
        await visit(path);
      }
    }
    await visit("");
    if (registry) liveFolders.push({ workspaceId, claims });
  }
  for (const { workspaceId, trashId, directories } of archives) {
    for (const [path, identity] of directories) {
      captureKey(workspaceId, identitySignature(identity), path, trashId);
    }
  }
  return { liveFolders, notebookKeys };
}

async function replaceRecoveryRecord(location, record) {
  const temp = join(dirname(location), `.restore-${randomUUID()}`);
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(record));
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temp, location);
    await sync(dirname(location));
  } finally { await rm(temp, { force: true }); }
}

async function rebindFolderTrash(root, archives) {
  if (!Array.isArray(archives) || archives.length > 25_000) throw new Error("Invalid folder Trash inventory.");
  const registries = new Map();
  for (const { workspaceId, trashId, parent, claims } of archives) {
    const treePath = entryParts(workspaceId, "", trashId);
    if (!trashId || !await directoryIdentity(root, treePath)) throw new Error("Backed up folder Trash is unavailable.");
    const recordPath = join(root, ...treePath.slice(0, -1), "record.json");
    const record = await readArchiveRecord(recordPath);
    if (!record || record.trashId !== trashId || !folderPathParts(record.relativePath).length) throw new Error("Invalid folder Trash record.");
    const tree = await snapshotFolderTree(join(root, ...treePath));
    const parentIdentity = parent ? await directoryIdentity(root, entryParts(workspaceId, parent.path, parent.trashId)) : record.parentIdentity;
    if (!parentIdentity) throw new Error("Backed up folder Trash parent is unavailable.");
    await replaceRecoveryRecord(recordPath, { ...record, treeHash: tree.hash, treeIdentity: tree.entries[0].identity, parentIdentity });
    if (!Array.isArray(claims) || claims.length > 100_000) throw new Error("Invalid archived folder claims.");
    if (!claims.length) continue;
    const registryPath = join(root, workspaceId, ".texttext", "folder-identities.json");
    if (!registries.has(registryPath)) registries.set(registryPath, await readArchiveRecord(registryPath));
    const registry = registries.get(registryPath);
    if (registry?.version !== 1 || !registry.folders) throw new Error("Backed up folder registry is unavailable.");
    const directories = new Map(tree.entries.filter(row => row.type === "directory").map(row => [row.path, row.identity]));
    for (const { id, path, signature } of claims) {
      if (typeof id !== "string" || !operationPattern.test(id) || !signaturePattern.test(signature)) throw new Error("Invalid archived folder claim.");
      const claim = Object.hasOwn(registry.folders, id) && registry.folders[id];
      const rebound = identitySignature(directories.get(path));
      if (!rebound || claim?.directory !== signature || claim.relativePath !== [record.relativePath, path].filter(Boolean).join("/")) {
        throw new Error("Backed up archived folder identity differs from the registered folder.");
      }
      claim.directory = rebound;
    }
  }
  for (const [location, registry] of registries) await replaceRecoveryRecord(location, registry);
}

async function rebindLiveFolderClaims(root, liveFolders) {
  if (!Array.isArray(liveFolders) || liveFolders.length > maxRecoveryFolders) throw new Error("Invalid live folder recovery inventory.");
  let count = 0;
  for (const { workspaceId, claims } of liveFolders) {
    const parts = entryParts(workspaceId, "");
    const registryPath = join(root, workspaceId, ".texttext", "folder-identities.json");
    const registry = await readArchiveRecord(registryPath);
    const workspace = identitySignature(await directoryIdentity(root, parts));
    if (!workspace || registry?.version !== 1 || !registry.folders || !Array.isArray(claims)) {
      throw new Error("Backed up live folder registry is unavailable.");
    }
    for (const { id, path, signature } of claims) {
      if (++count > maxRecoveryFolders || !operationPattern.test(id) || !signaturePattern.test(signature) || !path) {
        throw new Error("Invalid live folder claim.");
      }
      const claim = Object.hasOwn(registry.folders, id) && registry.folders[id];
      const rebound = identitySignature(await directoryIdentity(root, entryParts(workspaceId, path)));
      if (!rebound || claim?.directory !== signature) throw new Error("Backed up live folder claim differs from its registry.");
      claim.directory = rebound;
      claim.relativePath = path;
    }
    // Suppress the engine's legacy same-path import fallback. Only source
    // directories proven above may keep old claims; copied markers stay closed.
    registry.workspace = workspace;
    await replaceRecoveryRecord(registryPath, registry);
  }
  return count;
}

async function rebindNotebookKeys(client, root, notebookKeys) {
  if (!Array.isArray(notebookKeys) || notebookKeys.length > maxRecoveryFolders) throw new Error("Invalid notebook recovery inventory.");
  let count = 0;
  for (const { workspaceId, signature, path, trashId, rows } of notebookKeys) {
    if (!signaturePattern.test(signature) || !Array.isArray(rows) || rows.length > notebookTables.length || !path && !trashId) {
      throw new Error("Invalid notebook recovery key.");
    }
    const rebound = identitySignature(await directoryIdentity(root, entryParts(workspaceId, path, trashId)));
    if (!rebound) throw new Error("Backed up notebook folder is unavailable.");
    for (const { table, ownerId, revision } of rows) {
      if (!notebookTables.includes(table) || !workspacePattern.test(ownerId) || !workspacePattern.test(revision)) {
        throw new Error("Invalid notebook recovery row.");
      }
      const result = await client.query(`UPDATE ${table} SET folder_key = $1
        WHERE workspace_id = $2 AND owner_id = $3 AND folder_key = $4 AND revision = $5`,
      [rebound, workspaceId, ownerId, signature, revision]);
      if (result.rowCount !== 1) throw new Error("Restored notebook row differs from its archived revision.");
      count++;
    }
  }
  return count;
}

export async function restoreFolderGrants(client, root, inventory) {
  const { grants, folderTrash, liveFolders, notebookKeys } = Array.isArray(inventory) ? { grants: inventory, folderTrash: [] } :
    [2, 3].includes(inventory?.version) ? inventory : {};
  if (!Array.isArray(grants) || grants.length > 25_000) throw new Error("Invalid paired folder grant inventory.");
  await rebindFolderTrash(root, folderTrash);
  const notebookRecovery = inventory?.version === 3 ? "verified" : "legacy_incomplete";
  const liveFoldersRebound = notebookRecovery === "verified" ? await rebindLiveFolderClaims(root, liveFolders) : 0;
  await client.query("BEGIN");
  try {
    for (const grant of grants) {
      if (!workspacePattern.test(grant.id) || !signaturePattern.test(grant.folder_signature)) throw new Error("Invalid paired folder grant.");
      const location = grant.archived;
      if (location && !location.trashId) throw new Error("Invalid paired archived folder grant.");
      const signature = identitySignature(await directoryIdentity(root, location
        ? entryParts(grant.workspace_id, location.path, location.trashId)
        : entryParts(grant.workspace_id, grant.scope_key)));
      if (!signature) throw new Error("Backed up shared folder was not restored.");
      const result = await client.query(`UPDATE vault_grants SET folder_signature = $1
        WHERE id = $2 AND workspace_id = $3 AND scope_type = 'folder' AND scope_key = $4
          AND folder_signature = $5 AND revoked_at IS NULL`,
      [signature, grant.id, grant.workspace_id, grant.scope_key, grant.folder_signature]);
      if (result.rowCount !== 1) throw new Error("Restored grant differs from the backed up active grant.");
    }
    const notebookKeysRebound = notebookRecovery === "verified" ? await rebindNotebookKeys(client, root, notebookKeys) : 0;
    await client.query("COMMIT");
    return { grantsRebound: grants.length, liveFoldersRebound, notebookKeysRebound, notebookRecovery };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
