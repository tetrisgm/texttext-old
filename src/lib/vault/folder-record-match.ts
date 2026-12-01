import type { FolderRecordQuery } from "@/lib/documents/folder-record-query";
import { ADOPTED_BOARD_NOTE_ID } from "@/lib/presentation/agent-folder-view";
import { FOLDER_VIEW_FIELD } from "@/local-vault/folder-view";
import type { VaultIndexProjection } from "./item-index";

export function matchesFolderRecordQuery(query: FolderRecordQuery, row: VaultIndexProjection) {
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
