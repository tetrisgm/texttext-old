import { createHash } from "node:crypto";
import { PROJECT_MEMORY_INBOX } from "./project-memory-path";

export { PROJECT_MEMORY_INBOX } from "./project-memory-path";

export function projectMemoryFolderOperationId(workspaceId: string, userId: string, projectId?: string): string {
  return createHash("sha256").update(JSON.stringify(["project-memory-v1", workspaceId, userId, projectId ?? null])).digest("hex");
}

export function projectMemoryFolderName(operationId: string): string {
  return `Project Memory ${operationId.slice(0, 24)}`;
}

export function isReservedProjectMemoryFolder(folder: string): boolean {
  return folder.toLowerCase() === PROJECT_MEMORY_INBOX.toLowerCase() || /^Project Memory [0-9a-f]{24}$/i.test(folder);
}
