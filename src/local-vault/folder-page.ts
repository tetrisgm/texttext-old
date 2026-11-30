import { VaultError, vaultRequest, type VaultFile, type VaultItem } from "./bridge";

/** The native mirror can still be projecting a confirmed folder introduction. */
export async function readFolderPage(path: string, native: boolean, signal?: AbortSignal, prefetchCollaboration = false): Promise<VaultFile> {
  const delays = native ? [120, 300, 600, 1200, 1800] : [];
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await vaultRequest<VaultFile>("read", { path, ...(prefetchCollaboration ? { prefetchCollaboration: true } : {}) }, signal);
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !(error instanceof VaultError) || error.code !== "file-error") throw error;
      await new Promise<void>((resolve, reject) => {
        const finish = () => { signal?.removeEventListener("abort", cancel); resolve(); };
        const timer = setTimeout(finish, delay);
        const cancel = () => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); reject(signal?.reason); };
        signal?.addEventListener("abort", cancel, { once: true });
        if (signal?.aborted) cancel();
      });
    }
  }
}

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
