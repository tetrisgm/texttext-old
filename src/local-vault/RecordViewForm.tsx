import { useRef, useState } from "react";
import { folderRecordQuerySchema, type FolderRecordQuery } from "@/lib/documents/folder-record-query";
import { vaultRequest, type VaultListing } from "./bridge";

const layouts = ["list", "board", "gallery", "reader"] as const;
type Layout = typeof layouts[number];
const filters: { value: NonNullable<FolderRecordQuery["record_type"]>; label: string }[] = [
  { value: "task", label: "Tasks" }, { value: "decision", label: "Decisions" }, { value: "note", label: "Notes" },
  { value: "source", label: "Sources" }, { value: "instruction", label: "Instructions" }, { value: "session_note", label: "Session notes" },
  { value: "article", label: "Articles" }, { value: "bookmark", label: "Bookmarks" }, { value: "gallery", label: "Galleries" },
  { value: "talk", label: "Talks" },
];

export function RecordViewForm({ destination, folderId, folders, revision, initial, onSaved, onClose }: {
  destination: string; folderId: string | null; folders: NonNullable<VaultListing["folderIdentities"]>;
  revision: string | null; initial?: { query: FolderRecordQuery; layout?: Layout };
  onSaved: () => void; onClose: () => void;
}) {
  const [layout, setLayout] = useState<Layout>(initial?.layout ?? "list");
  const [recordType, setRecordType] = useState(initial?.query.record_type ?? (initial ? "" : "task"));
  const [source, setSource] = useState(initial?.query.source_folder_id ?? "");
  const [project, setProject] = useState(initial?.query.project_id ?? "");
  const [status, setStatus] = useState(initial?.query.workflow_status ?? "");
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState("");
  const retry = useRef<{ request: string; id: string }>(null);

  async function save() {
    const parsed = folderRecordQuerySchema.safeParse({
      ...(recordType && { record_type: recordType }), ...(source && { source_folder_id: source }),
      ...(project.trim() && { project_id: project.trim() }), ...(status.trim() && { workflow_status: status.trim() }),
    });
    if (!parsed.success) { setError("Choose at least one valid filter. Use a project ID and its exact workflow status when provided."); return; }
    const change = { folder_path: destination, layout, query: parsed.data, if_match_hash: revision };
    const request = JSON.stringify(change);
    if (retry.current?.request !== request) retry.current = { request, id: crypto.randomUUID() };
    setWriting(true);
    setError("");
    try {
      await vaultRequest("saveRecordView", { folderId, command: { ...change, idempotency_key: retry.current.id } });
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The record view could not be saved.");
    } finally { setWriting(false); }
  }

  return <form className="vault-folder-design-controls" aria-label="Record query"
    onSubmit={event => { event.preventDefault(); if (!writing) void save(); }}>
    <p>Show matching records in {destination || "Workspace home"}. {revision ? "Saving replaces this folder’s current view." : ""}</p>
    <label>Layout <select value={layout} disabled={writing} onChange={event => setLayout(event.target.value as Layout)}>
      {layouts.map(choice => <option value={choice} key={choice}>{choice[0].toUpperCase() + choice.slice(1)}</option>)}
    </select></label>
    <label>Record type <select value={recordType} disabled={writing} onChange={event => setRecordType(event.target.value as typeof recordType)}>
      <option value="">Any type</option>{filters.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select></label>
    <label>Source folder <select value={source} disabled={writing} onChange={event => setSource(event.target.value)}>
      <option value="">All accessible folders</option>
      {source && !folders.some(folder => folder.itemId === source) && <option value={source}>Previously selected folder</option>}
      {folders.map(folder => <option key={folder.itemId} value={folder.itemId}>{folder.relativePath}</option>)}
    </select></label>
    <label>Project ID <input value={project} disabled={writing} maxLength={260} onChange={event => setProject(event.target.value)} /></label>
    <label>Workflow status <input value={status} disabled={writing} maxLength={120} onChange={event => setStatus(event.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={writing}>{writing ? "Saving…" : "Save record view"}</button>
    <button type="button" disabled={writing} onClick={onClose}>Cancel</button>
  </form>;
}
