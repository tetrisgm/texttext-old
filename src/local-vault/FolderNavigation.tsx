import { useContext } from "react";
import { workspaceFolderLabel, WorkspaceFolderLabels } from "./workspace-folder-labels";
import type { VaultFolder } from "./folders";
export function FolderNavigation({ tree, selectedFolder, onFolder }: {
  tree: VaultFolder; selectedFolder: string; onFolder: (path: string) => void;
}) {
  const labels = useContext(WorkspaceFolderLabels);
  return <>{tree.folders.map((folder) => <details className="vault-folder" key={folder.path} open>
    <summary className={selectedFolder === folder.path ? "selected" : ""} title={folder.path} onClick={() => onFolder(folder.path)}>{workspaceFolderLabel(folder.path, labels).split("/").at(-1)}</summary>
    <div className="vault-folder-children"><FolderNavigation tree={folder} selectedFolder={selectedFolder} onFolder={onFolder} /></div>
  </details>)}</>;
}
