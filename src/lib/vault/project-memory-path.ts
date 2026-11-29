export const PROJECT_MEMORY_INBOX = "Project Memory Inbox";
export const isProjectMemoryNotebook = (path: string) => /^Project Memory [a-f0-9]{24}$/.test(path);
export const isUserNotebook = (path: string) => /^Projects\/[^/]+$/.test(path);

export function notebookForFolder(path: string): string | undefined {
  const [root, child] = path.split("/");
  if (isProjectMemoryNotebook(root)) return root;
  if (root === "Projects" && child) return `Projects/${child}`;
}
