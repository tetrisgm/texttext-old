import { createContext } from "react";
import { isProjectMemoryNotebook, PROJECT_MEMORY_INBOX } from "@/lib/vault/project-memory-path";

export { isProjectMemoryNotebook, isUserNotebook, notebookForFolder, PROJECT_MEMORY_INBOX } from "@/lib/vault/project-memory-path";
export const WorkspaceFolderLabels = createContext<Readonly<Record<string, string>>>({});

export function workspaceFolderLabel(path: string, labels: Readonly<Record<string, string>>): string {
  const [root, ...rest] = path.split("/");
  if (root === PROJECT_MEMORY_INBOX) return ["Memory inbox", ...rest].join("/");
  if (isProjectMemoryNotebook(root)) return [labels[root] ?? "Saved project notebook", ...rest].join("/");
  return path;
}
