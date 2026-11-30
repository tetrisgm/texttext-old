import { folderForItem } from "./folders";
import type { FolderIdentity } from "@/sync/engine/folder-identities";

export type VaultLocation = { folder: string; path?: string; folderId?: string };

const PREFIX = "texttext:vault-location:";
const MAX_PATH_LENGTH = 4096;

function ordinaryPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_PATH_LENGTH && !/[\u0000-\u001f]/.test(value);
}

export function readVaultLocation(storage: Pick<Storage, "getItem">, root: string): VaultLocation | null {
  try {
    const value = JSON.parse(storage.getItem(PREFIX + root) ?? "null") as unknown;
    if (!value || typeof value !== "object") return null;
    const { folder, path, folderId } = value as { folder?: unknown; path?: unknown; folderId?: unknown };
    if (!ordinaryPath(folder) || path !== undefined && !ordinaryPath(path) ||
        folderId !== undefined && (typeof folderId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(folderId))) return null;
    return { folder, ...(path ? { path } : {}), ...(folderId ? { folderId } : {}) };
  } catch {
    return null;
  }
}

export function resolveVaultLocation(
  saved: VaultLocation | null,
  itemPaths: readonly string[],
  folderPaths: readonly string[],
  folderIdentities?: readonly FolderIdentity[],
): VaultLocation {
  if (saved?.path && itemPaths.includes(saved.path)) {
    return { folder: folderForItem(saved.path), path: saved.path };
  }
  if (saved?.folderId && folderIdentities) {
    const matches = folderIdentities.filter(entry => entry.itemId === saved.folderId);
    return matches.length === 1 && folderPaths.includes(matches[0].relativePath)
      ? { folder: matches[0].relativePath, folderId: saved.folderId } : { folder: "" };
  }
  if (saved && (saved.folder === "" || folderPaths.includes(saved.folder))) {
    return { folder: saved.folder };
  }
  return { folder: "" };
}

export function writeVaultLocation(storage: Pick<Storage, "setItem">, root: string, location: VaultLocation) {
  storage.setItem(PREFIX + root, JSON.stringify(location));
}
