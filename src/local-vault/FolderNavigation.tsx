import { useContext, useState, type CSSProperties } from "react";
import type { VaultItem } from "./bridge";
import { workspaceFolderLabel, WorkspaceFolderLabels } from "./workspace-folder-labels";
import type { VaultFolder } from "./folders";

function revealFolder(expanded: ReadonlySet<string>, path: string) {
  const next = new Set(expanded);
  let parent = "";
  for (const name of path.split("/").filter(Boolean)) {
    parent = parent ? `${parent}/${name}` : name;
    next.add(parent);
  }
  return next;
}

function itemLabel(item: VaultItem) {
  const filename = item.path.split("/").at(-1)?.replace(/\.textpack$/i, "") ?? "";
  const generatedSuffix = item.itemId ? `-${item.itemId.slice(0, 8)}` : "";
  const name = generatedSuffix && filename.endsWith(generatedSuffix) ? filename.slice(0, -generatedSuffix.length) : filename;
  return item.title?.trim() || name || "Untitled";
}

export function FolderNavigation({ tree, selectedFolder, selectedPath, selectedTitle, busy, onFolder, onItem }: {
  tree: VaultFolder;
  selectedFolder: string;
  selectedPath?: string;
  selectedTitle?: string;
  busy: boolean;
  onFolder: (path: string) => void;
  onItem: (path: string) => void;
}) {
  const labels = useContext(WorkspaceFolderLabels);
  const selection = selectedPath ? `item:${selectedPath}` : `folder:${selectedFolder}`;
  const [navigation, setNavigation] = useState(() => ({ selection, expanded: revealFolder(new Set(), selectedFolder) }));
  if (navigation.selection !== selection) {
    setNavigation({ selection, expanded: revealFolder(navigation.expanded, selectedFolder) });
  }

  function setExpanded(path: string, open: boolean) {
    setNavigation(current => {
      const expanded = new Set(current.expanded);
      if (open) expanded.add(path);
      else expanded.delete(path);
      return { ...current, expanded };
    });
  }

  function entries(parent: VaultFolder, depth = 0) {
    return <ul className="vault-tree-list" style={{ "--vault-tree-indent": `${Math.min(depth, 8) * 12}px` } as CSSProperties}>
      {parent.folders.map(folder => {
        const label = workspaceFolderLabel(folder.path, labels).split("/").at(-1) || folder.name;
        const current = !selectedPath && selectedFolder === folder.path;
        const expandable = folder.folders.length > 0 || folder.items.length > 0;
        const expanded = expandable && navigation.expanded.has(folder.path);
        return <li className="vault-tree-branch" key={folder.path}>
          {expandable && <button type="button" className="vault-tree-disclosure" data-sidebar-disclosure
            aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${label}`}
            onClick={() => setExpanded(folder.path, !expanded)}>
            <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          </button>}
          <details className="vault-folder" open={expanded}>
            <summary className={current ? "selected" : ""} title={folder.path} aria-current={current ? "page" : undefined}
              aria-disabled={busy || undefined}
              onClick={event => {
                event.preventDefault();
                if (busy) return;
                setExpanded(folder.path, true);
                onFolder(folder.path);
              }}>
              <span aria-hidden="true" className="vault-tree-folder-icon" /><span className="vault-tree-label">{label}</span>
            </summary>
            {expanded && entries(folder, depth + 1)}
          </details>
        </li>;
      })}
      {parent.items.map(item => {
        const current = selectedPath === item.path;
        const label = current && selectedTitle ? selectedTitle : itemLabel(item);
        return <li key={item.path}>
          <button type="button" className={`vault-tree-document${current ? " selected" : ""}`}
            title={label} aria-current={current ? "page" : undefined} disabled={busy}
            onClick={() => onItem(item.path)}>
            <span aria-hidden="true" className="vault-tree-page-icon" /><span className="vault-tree-label">{label}</span>
          </button>
        </li>;
      })}
    </ul>;
  }

  return entries(tree);
}
