import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { VaultItem, VaultListing } from "./bridge";
import { folderForItem } from "./folders";
import { previewLabels, rememberPreviewLabel } from "./preview-labels";
import { requestPreview } from "./VaultDocumentGrid";
import { isProjectMemoryNotebook, isUserNotebook, PROJECT_MEMORY_INBOX } from "./workspace-folder-labels";

const notebookRoot = "Projects";
type Project = { path: string; label: string; notes: VaultItem[]; userNotebook: boolean };
const noteTitle = (item: VaultItem) => item.title || item.path.split("/").at(-1)?.replace(/(?:-[a-f0-9]{8})?\.textpack$/i, "") || "Untitled";
const byTitle = (a: VaultItem, b: VaultItem) => noteTitle(a).localeCompare(noteTitle(b));

function projectPath(path: string) {
  const [root, name] = path.split("/");
  if (root === notebookRoot && name) return `${root}/${name}`;
  return isProjectMemoryNotebook(root) ? root : undefined;
}

function workspaceProjects(listing: VaultListing) {
  const projects = new Map<string, Project>();
  function getProject(path: string) {
    let project = projects.get(path);
    if (!project) {
      const userNotebook = isUserNotebook(path);
      project = { path, label: userNotebook ? path.slice(notebookRoot.length + 1) : "", notes: [], userNotebook };
      projects.set(path, project);
    }
    return project;
  }
  for (const folder of listing.folders ?? []) {
    const path = projectPath(folder);
    if (path) getProject(path);
  }
  const inbox: VaultItem[] = [];
  for (const item of listing.items) {
    const folder = folderForItem(item.path);
    if (/\/Folder view\.textpack$/i.test(item.path)) continue;
    if (folder === PROJECT_MEMORY_INBOX) inbox.push(item);
    const path = projectPath(folder);
    if (path) getProject(path).notes.push(item);
  }
  for (const project of projects.values()) {
    project.notes.sort(byTitle);
    if (project.userNotebook) continue;
    const capturedNames = new Set(project.notes.flatMap(note => {
      const name = /^(.+?) project memory:/i.exec(note.title ?? "")?.[1].trim();
      return name ? [name] : [];
    }));
    project.label = capturedNames.size === 1 && project.notes.every(note => note.title) ? [...capturedNames][0] : "Saved project notebook";
  }
  return {
    projects: [...projects.values()].sort((a, b) => a.label.localeCompare(b.label)),
    inbox: inbox.sort(byTitle),
  };
}

export function WorkspaceStart({ listing, busy, onNote, onCreateNotebook, onOpenFolder, onOpen, connectHref, onNotebookLabels }: {
  listing: VaultListing;
  busy: boolean;
  onNote: () => void;
  onCreateNotebook: (folder: string, title: string) => Promise<void>;
  onOpenFolder: (path: string) => void;
  onOpen: (path: string) => void;
  connectHref?: string;
  onNotebookLabels?: (root: string, labels: Record<string, string>) => void;
}) {
  const [titles, setTitles] = useState<{ listing: VaultListing; labels: Record<string, string> }>();
  const initial = useMemo(() => workspaceProjects(listing), [listing]);
  useEffect(() => {
    let active = true;
    const entries = [...initial.inbox.slice(0, 3), ...initial.projects.slice(0, 6).flatMap(project => project.notes.slice(0, 2))];
    void (async () => {
      const labels: Record<string, string> = {};
      for (const item of entries) {
        if (!active) return;
        if (item.title) continue;
        try {
          const preview = previewLabels(listing)[item.path] ?? await requestPreview(item.path, () => active, true);
          if (active && preview?.title) {
            rememberPreviewLabel(listing, item.path, preview);
            labels[item.path] = preview.title;
          }
        } catch { /* The visible file name still opens the original document. */ }
      }
      if (active && Object.keys(labels).length) setTitles({ listing, labels });
    })();
    return () => { active = false; };
  }, [initial, listing]);
  const { projects, inbox } = useMemo(() => titles?.listing === listing ? workspaceProjects({ ...listing,
    items: listing.items.map(item => titles.labels[item.path] ? { ...item, title: titles.labels[item.path] } : item),
  }) : initial, [initial, listing, titles]);
  useEffect(() => {
    onNotebookLabels?.(listing.root, Object.fromEntries(projects.filter(project => !project.userNotebook).map(project => [project.path, project.label])));
  }, [listing.root, onNotebookLabels, projects]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = name.trim();
    if (!title || /[\\/:\u0000-\u001f]|^\.+$|[. ]$/.test(title)) {
      setProblem("Enter a name without slashes, colons, or trailing periods.");
      return;
    }
    const path = `${notebookRoot}/${title}`;
    if (projects.some(project => project.path.toLowerCase() === path.toLowerCase())) {
      setProblem("A notebook with that name already exists.");
      return;
    }
    setProblem("");
    await onCreateNotebook(path, title);
  }
  return <section className="vault-start" aria-labelledby="vault-start-title">
    <div className="vault-start-lead">
      <div>
        <h2 id="vault-start-title">Projects and memory</h2>
        <p>Write notes and keep project decisions, tasks, and context together.</p>
      </div>
      <div className="vault-start-actions">
        <button type="button" className="vault-primary-action" disabled={busy} onClick={onNote}>New note</button>
        <button type="button" disabled={busy} aria-expanded={creating} aria-controls={creating ? "vault-start-notebook-form" : undefined} onClick={() => { setCreating(!creating); setProblem(""); }}>Create notebook</button>
      </div>
    </div>
    {creating && <form id="vault-start-notebook-form" className="vault-start-form" onSubmit={event => void submit(event)}>
      <label>Notebook name<input autoFocus required maxLength={80} value={name} onChange={event => setName(event.currentTarget.value)} /></label>
      <button type="submit" className="vault-primary-action" disabled={busy}>Create and write</button>
      {problem && <p role="alert">{problem}</p>}
    </form>}
    <div className="vault-start-grid">
      <div>
        <h3>Project notebooks</h3>
        {projects.length ? <ul className="vault-start-list">
          {projects.map(project => <li key={project.path}>
            <button className="vault-start-row" type="button" disabled={busy} onClick={() => onOpenFolder(project.path)}>
              <strong>{project.label}</strong><span>{project.userNotebook ? "Your notebook" : "Agent memory"} · {project.notes.length} {project.notes.length === 1 ? "note" : "notes"}</span>
            </button>
            <div className="vault-start-records">{project.notes.slice(0, 2).map(note => <button key={note.path} type="button" disabled={busy} onClick={() => onOpen(note.path)}>{noteTitle(note)}</button>)}</div>
          </li>)}
        </ul> : <p className="vault-start-empty">Create a notebook to write about a project. Decisions saved by connected agents appear here too.</p>}
      </div>
      <div>
        <h3>Memory inbox</h3>
        {inbox.length > 0 && <><button className="vault-start-row vault-start-inbox" type="button" disabled={busy} onClick={() => onOpenFolder(PROJECT_MEMORY_INBOX)}><strong>Review unfiled notes</strong><span>{inbox.length} {inbox.length === 1 ? "note" : "notes"}</span></button>
          <div className="vault-start-records">{inbox.slice(0, 3).map(note => <button key={note.path} type="button" disabled={busy} onClick={() => onOpen(note.path)}>{noteTitle(note)}</button>)}</div></>}
        {!inbox.length && <p className="vault-start-empty">Unfiled project decisions appear here.</p>}
        {connectHref && <div className="vault-start-connect">
          <p>Connect Claude, Codex, or another supported agent to save agreed decisions and find them later.</p>
          <a href={connectHref}>Connect an agent <span aria-hidden="true">↗</span></a>
          <a href={connectHref + "#project-memory-heading"}>Set up project memory</a>
        </div>}
      </div>
    </div>
  </section>;
}
