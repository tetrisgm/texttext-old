import { createContext } from "react";

export const PROJECT_MEMORY_INBOX = "Project Memory Inbox";
export const WorkspaceFolderLabels = createContext<Readonly<Record<string, string>>>({});
export const isProjectMemoryNotebook = (path: string) => /^Project Memory [a-f0-9]{24}$/.test(path);
export const isUserNotebook = (path: string) => /^Projects\/[^/]+$/.test(path);

export function notebookForFolder(path: string): string | undefined {
  const [root, child] = path.split("/");
  if (isProjectMemoryNotebook(root)) return root;
  if (root === "Projects" && child) return `Projects/${child}`;
}

export function workspaceFolderLabel(path: string, labels: Readonly<Record<string, string>>): string {
  const [root, ...rest] = path.split("/");
  if (root === PROJECT_MEMORY_INBOX) return ["Memory inbox", ...rest].join("/");
  if (isProjectMemoryNotebook(root)) return [labels[root] ?? "Saved project notebook", ...rest].join("/");
  return path;
}
