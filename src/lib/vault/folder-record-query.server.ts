import type { FolderRecordQuery } from "@/lib/documents/folder-record-query";
import { matchesFolderRecordQuery } from "./folder-record-match";
import { readVaultItemIndex } from "@/lib/store";
import type { VaultIndexCandidate } from "./item-index.server";

type RecordCandidate = VaultIndexCandidate;
type QueryWorkspace = { root: string; workspaceId: string };
type CandidateManifest = {
  items: readonly RecordCandidate[];
  folderIdentities: readonly { itemId: string; relativePath: string }[];
  modifiedDates?: Record<string, number>;
};

/** Resolve a stored query only against the current viewer's candidate manifest. */
export async function queryVaultFolderRecords(location: QueryWorkspace, query: FolderRecordQuery, manifest: CandidateManifest, options: {
  allows: (entry: RecordCandidate) => boolean;
  allowsFolder: (folder: string) => Promise<boolean>;
  signal?: AbortSignal;
}) {
  const folder = query.source_folder_id && manifest.folderIdentities.find(entry => entry.itemId === query.source_folder_id);
  if (query.source_folder_id && (!folder || !await options.allowsFolder(folder.relativePath))) return { items: [], incomplete: false };
  const candidates = manifest.items.filter(item =>
    (!folder || item.relativePath.startsWith(folder.relativePath + "/")) && options.allows(item));
  const result = await readVaultItemIndex(location, candidates, options.signal);
  const modified = manifest.modifiedDates ?? {};
  const items = result.rows.filter(row => matchesFolderRecordQuery(query, row)).map(({ itemId, relativePath, revision }) => ({ itemId, relativePath, revision }));
  items.sort((a, b) => (modified[b.itemId] ?? 0) - (modified[a.itemId] ?? 0) || a.itemId.localeCompare(b.itemId));
  return { items, incomplete: result.incomplete };
}
