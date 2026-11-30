import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/** @param {import("node:fs").BigIntStats} stat */
export function folderDirectoryIdentity(stat) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

/** The same fingerprints gate subtree publication and rebind a checked copy.
 * Directory rename changes ctime but preserves object identity.
 * @param {string} root */
export async function snapshotFolderTree(root) {
  /** @type {{path: string, type: "directory" | "file", identity: string}[]} */
  const entries = [];
  /** @param {string} relative */
  async function walk(relative) {
    const current = join(root, relative);
    const stat = await lstat(current, { bigint: true });
    if (!stat.isDirectory() && !stat.isFile()) throw new Error("Folder contains an unsupported filesystem entry");
    if (entries.length >= 100_000) throw new Error("Folder move exceeds the supported entry limit");
    const identity = stat.isDirectory()
      ? folderDirectoryIdentity(stat)
      : `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    entries.push({ path: relative, type: stat.isDirectory() ? "directory" : "file", identity });
    if (stat.isDirectory()) {
      for (const name of (await readdir(current)).sort()) await walk(relative ? `${relative}/${name}` : name);
    }
  }
  await walk("");
  return { entries, hash: createHash("sha256").update(JSON.stringify(entries)).digest("hex") };
}
