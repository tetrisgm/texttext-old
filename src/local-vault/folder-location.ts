import type { VaultListing } from "./bridge";
import { folderPaths, folderTree } from "./folders";

/** Follow a stable folder ID, or infer a relocation on older manifests when
 * all known file identities agree. Missing folders fall back to an ancestor. */
export function reconcileFolderLocation(folder: string, before: VaultListing | null, after: VaultListing): string {
  if (!folder || !before || before.root !== after.root || !after.folders) return folder;
  const previousId = before.folderIdentities?.find(entry => entry.relativePath === folder)?.itemId;
  if (previousId && after.folderIdentities) {
    const matches = after.folderIdentities.filter(entry => entry.itemId === previousId);
    if (matches.length === 1) return matches[0].relativePath;
    const paths = new Set(after.folders);
    return survivingAncestor(folder, paths);
  }
  if (after.fullAccess !== true) return folder;
  const paths = new Set(folderPaths(folderTree(after.items, after.folders)));
  if (paths.has(folder)) return folder;
  const oldPaths = new Set(folderPaths(folderTree(before.items, before.folders)));
  if (!oldPaths.has(folder)) return folder;
  const byId = new Map<string, string | null>();
  for (const item of after.items) if (item.itemId) {
    byId.set(item.itemId, byId.has(item.itemId) ? null : item.path);
  }
  const children = before.items.filter(item => item.path.startsWith(folder + "/"));
  let destination: string | undefined;
  const identities = new Set<string>();
  let coherent = children.length > 0;
  for (const item of children) {
    const suffix = item.path.slice(folder.length);
    const moved = item.itemId ? byId.get(item.itemId) : null;
    if (!item.itemId || identities.has(item.itemId) || !moved?.endsWith(suffix)) { coherent = false; break; }
    identities.add(item.itemId);
    const candidate = moved.slice(0, -suffix.length);
    if (!candidate || (destination !== undefined && destination !== candidate)) { coherent = false; break; }
    destination = candidate;
  }
  if (coherent && destination && paths.has(destination)) return destination;
  return survivingAncestor(folder, paths);
}

function survivingAncestor(folder: string, paths: ReadonlySet<string>): string {
  let ancestor = folder;
  while (ancestor) {
    ancestor = ancestor.split("/").slice(0, -1).join("/");
    if (paths.has(ancestor)) return ancestor;
  }
  return "";
}
