import type { VaultItem } from "./bridge";

export function folderPagePath(folder: string, itemId: string): string {
  return `${folder}/Folder page ${itemId}.textpack`;
}

export function isFolderPage(item: VaultItem): boolean {
  const slash = item.path.lastIndexOf("/");
  return slash > 0 && Boolean(item.itemId) && item.path === folderPagePath(item.path.slice(0, slash), item.itemId!);
}

export function folderPageFor(items: readonly VaultItem[], folder: string): VaultItem | undefined {
  const pages = items.filter(item => isFolderPage(item) && item.path.slice(0, item.path.lastIndexOf("/")) === folder);
  return pages.length === 1 ? pages[0] : undefined;
}
