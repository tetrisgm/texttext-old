import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { vaultRequest, type VaultItem, type VaultListing } from "./bridge";
import { previewLabels } from "./preview-labels";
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

export function FolderNavigation({ tree, listing, visible, selectedFolder, selectedPath, selectedTitle, busy, onFolder, onItem }: {
  tree: VaultFolder;
  listing?: VaultListing | null;
  visible: boolean;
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

  const titles = useRef(new Map<string, { revision?: string; title: string }>());
  const [displayTitles, setDisplayTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
  const visibleItems = useMemo(() => {
    const items: VaultItem[] = [];
    const scan = (folder: VaultFolder) => {
      folder.folders.filter(child => navigation.expanded.has(child.path)).forEach(scan);
      items.push(...folder.items);
    };
    scan(tree);
    return items;
  }, [tree, navigation.expanded]);
  const titleRequest = JSON.stringify(visible ? visibleItems.filter(item => !item.title).map(item => [item.path, item.metadataRevision]) : []);
  useEffect(() => {
    if (!selectedPath || !selectedTitle) return;
    // Keep the label we already displayed while a save or refresh replaces the
    // inventory version. The next metadata result still wins for this path.
    if (titles.current.get(selectedPath)?.title !== selectedTitle) {
      titles.current.set(selectedPath, { title: selectedTitle });
      setDisplayTitles(previous => new Map(previous).set(selectedPath, selectedTitle));
    }
  }, [selectedPath, selectedTitle]);
  useEffect(() => {
    const controller = new AbortController();
    const existing = listing ? previewLabels(listing) : {};
    const requests = (JSON.parse(titleRequest) as [string, string | null][]).filter(([path, revision]) =>
      !titles.current.has(path) || titles.current.get(path)?.revision !== (revision ?? undefined));
    const reused = new Map<string, string>();
    const pending = requests.filter(([path, revision]) => {
      if (!existing[path]?.title || titles.current.has(path)) return true;
      const { title } = existing[path];
      titles.current.set(path, { title, revision: revision ?? undefined });
      reused.set(path, title);
      return false;
    });
    if (reused.size) setDisplayTitles(previous => new Map([...previous, ...reused]));
    void (async () => {
      for (let offset = 0; offset < pending.length && !controller.signal.aborted; offset += 24) {
        const batch = pending.slice(offset, offset + 24);
        const before = new Map(batch.map(([path]) => [path, titles.current.get(path)]));
        let result: { titles?: { path: string; title: string }[] };
        try { result = await vaultRequest("sidebarTitles", { paths: batch.map(([path]) => path) }, controller.signal); }
        catch { return; }
        if (controller.signal.aborted) return;
        const fetched = new Map(Array.isArray(result?.titles) ? result.titles.map(entry => [entry.path, entry.title]) : []);
        const updated = new Map<string, string>();
        for (const [path, revision] of batch) {
          if (before.get(path) !== titles.current.get(path) && titles.current.get(path)?.title) continue;
          const title = fetched.get(path) ?? "";
          titles.current.set(path, { title, revision: revision ?? undefined });
          updated.set(path, title);
        }
        if (updated.size) setDisplayTitles(previous => new Map([...previous, ...updated]));
      }
    })();
    return () => controller.abort();
  }, [listing, titleRequest]);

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
        const label = current && selectedTitle ? selectedTitle : itemLabel({ ...item, title: item.title || displayTitles.get(item.path) });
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
