import type { FolderRecordQuery } from "@/lib/documents/folder-record-query";
import { ADOPTED_BOARD_NOTE_ID } from "@/lib/presentation/agent-folder-view";
import { FOLDER_VIEW_FIELD } from "@/local-vault/folder-view";
import { readVaultItemIndex } from "@/lib/store";
import type { VaultIndexedItem, VaultIndexCandidate } from "./item-index.server";

type RecordCandidate = VaultIndexCandidate;
type QueryWorkspace = { root: string; workspaceId: string };
type CandidateManifest = {
  items: readonly RecordCandidate[];
  folderIdentities: readonly { itemId: string; relativePath: string }[];
  modifiedDates?: Record<string, number>;
};

function matches(query: FolderRecordQuery, row: VaultIndexedItem) {
  const { fields, templateId, workflowStatusField } = row;
  if (row.truncated || Object.hasOwn(fields, FOLDER_VIEW_FIELD) || fields.texttextRecordType === "template-retirement") return false;
  if (query.project_id && fields.projectId !== query.project_id) return false;
  const superseded = (row.decisionTemplate || fields.texttextRecordType === "decision") && Boolean(fields.supersededBy);
  const status = superseded ? "superseded" : workflowStatusField ? fields[workflowStatusField] : undefined;
  if (query.workflow_status && query.workflow_status !== status) return false;
  if (!query.record_type) return true;
  if (fields.texttextRecordType !== undefined) return query.record_type === fields.texttextRecordType;
  if (row.decisionTemplate) return query.record_type === "decision";
  if (templateId === ADOPTED_BOARD_NOTE_ID && query.record_type === "note") return true;
  if (workflowStatusField) return query.record_type === "task";
  return templateId === `texttext.${query.record_type}`;
}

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
  const items = result.rows.filter(row => matches(query, row)).map(({ itemId, relativePath, revision }) => ({ itemId, relativePath, revision }));
  items.sort((a, b) => (modified[b.itemId] ?? 0) - (modified[a.itemId] ?? 0) || a.itemId.localeCompare(b.itemId));
  return { items, incomplete: result.incomplete };
}
