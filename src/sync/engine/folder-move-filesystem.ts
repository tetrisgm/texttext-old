import * as fs from "node:fs/promises";
import path from "node:path";
export { folderDirectoryIdentity, snapshotFolderTree } from "../../../release/oracle/folder-tree.mjs";

export async function verifyFolderParents(workspace: string, relative: string): Promise<string> {
  if (!relative || relative.startsWith("/") || relative.split("/").some(part => !part || part === "." || part === ".." || part.startsWith(".") || /[\\\x00-\x1f]/.test(part))) throw Error("Invalid folder path");
  let current = workspace;
  const root = await fs.lstat(current);
  if (!root.isDirectory() || root.isSymbolicLink()) throw Error("Invalid workspace directory");
  for (const part of relative.split("/").slice(0, -1)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Folder parent is unavailable");
  }
  return path.join(current, relative.split("/").at(-1)!);
}

export async function assertFolderDestinationAvailable(destination: string, allowedSource?: string): Promise<void> {
  const name = path.basename(destination).normalize("NFC").toLowerCase();
  if ((await fs.readdir(path.dirname(destination))).some(entry => entry.normalize("NFC").toLowerCase() === name && !(allowedSource && path.dirname(allowedSource) === path.dirname(destination) && entry === path.basename(allowedSource)))) throw Error("Folder destination is occupied");
}
