import { z } from "zod";

export const FOLDER_RECORD_QUERY_FIELD = "texttextFolderRecordQuery";

export const folderRecordQuerySchema = z.object({
  // A folder promoted from a page keeps that page's vault item ID.
  source_folder_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).optional(),
  project_id: z.string().trim().min(3).max(260).regex(/^[a-z0-9][a-z0-9./_-]*$/).optional(),
  record_type: z.enum(["decision", "task", "source", "instruction", "session_note", "note", "article", "bookmark", "gallery", "talk"]).optional(),
  workflow_status: z.string().trim().min(1).max(120).optional(),
}).strict().refine(value => Object.values(value).some(value => value !== undefined), "Choose at least one record query filter.");

export type FolderRecordQuery = z.infer<typeof folderRecordQuerySchema>;

export function encodeFolderRecordQuery(query: FolderRecordQuery) {
  return JSON.stringify({ version: 1, filters: folderRecordQuerySchema.parse(query) });
}

export function readFolderRecordQuery(value: unknown): FolderRecordQuery | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.length > 2048) throw new Error("Invalid folder record query.");
  return z.object({ version: z.literal(1), filters: folderRecordQuerySchema }).strict().parse(JSON.parse(value)).filters;
}
