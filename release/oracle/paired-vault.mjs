import { constants, createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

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
        if (intent?.kind === "move_folder" || intent?.promotionFolder) throw new Error("Resolve pending folder moves and page promotions before pairing the vault.");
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
export const maxGrantBytes = 16 * 1024 ** 2;

// Same directory-object fence used by src/lib/vault/folder-identity.ts.
async function folderSignature(root, workspaceId, folder) {
  if (!workspacePattern.test(workspaceId) || typeof folder !== "string" || folder.length > 1000) throw new Error("Invalid folder grant path.");
  let current = root;
  for (const part of [workspaceId, ...folder.split("/")]) {
    if (!part || part.startsWith(".") || /[\\\x00-\x1f:]/.test(part)) throw new Error("Invalid folder grant path.");
    current = join(current, part);
    try {
      const info = await lstat(current, { bigint: true });
      if (!info.isDirectory()) return null;
      if (current === join(root, workspaceId, folder)) {
        return createHash("sha256").update(`${info.dev}:${info.ino}:${info.birthtimeNs}`).digest("hex");
      }
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
}

export async function captureFolderGrants(client, root) {
  const pending = await client.query("SELECT EXISTS (SELECT 1 FROM vault_folder_moves WHERE status = 'reserved') AS present");
  if (pending.rows[0]?.present) throw new Error("Resolve reserved folder moves before pairing the vault.");
  const { rows } = await client.query(`SELECT id, workspace_id, scope_key, folder_signature FROM vault_grants
    WHERE scope_type = 'folder' AND revoked_at IS NULL ORDER BY id LIMIT 25001`);
  if (rows.length > 25_000) throw new Error("Folder grant inventory exceeds its entry budget.");
  const active = [];
  for (const grant of rows) {
    if (await folderSignature(root, grant.workspace_id, grant.scope_key) === grant.folder_signature) active.push(grant);
  }
  return active;
}

export async function restoreFolderGrants(client, root, grants) {
  if (!Array.isArray(grants) || grants.length > 25_000) throw new Error("Invalid paired folder grant inventory.");
  await client.query("BEGIN");
  try {
    for (const grant of grants) {
      if (!workspacePattern.test(grant.id) || !signaturePattern.test(grant.folder_signature)) throw new Error("Invalid paired folder grant.");
      const signature = await folderSignature(root, grant.workspace_id, grant.scope_key);
      if (!signature) throw new Error("Backed up shared folder was not restored.");
      const result = await client.query(`UPDATE vault_grants SET folder_signature = $1
        WHERE id = $2 AND workspace_id = $3 AND scope_type = 'folder' AND scope_key = $4
          AND folder_signature = $5 AND revoked_at IS NULL`,
      [signature, grant.id, grant.workspace_id, grant.scope_key, grant.folder_signature]);
      if (result.rowCount !== 1) throw new Error("Restored grant differs from the backed up active grant.");
    }
    await client.query("COMMIT");
    return grants.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
