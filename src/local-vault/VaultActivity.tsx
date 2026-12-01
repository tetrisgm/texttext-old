import { useEffect, useId, useRef, useState } from "react";
import { vaultRequest } from "./bridge";

type Entry = { id: string; itemId: string; date: string; name: string; path: string; title: string;
  action: "created" | "edited"; source?: string; changes: { field: string; before: string; after: string }[];
  reverted: boolean; canUndo: boolean; canCorrect: boolean; currentHash: string };
type Page = { entries: Entry[]; cursor: { date: string; id: string } | null };

export function VaultActivity({ initialFolder, onClose, onOpen, onChanged }: {
  initialFolder: string; onClose: () => void; onOpen: (path: string) => void; onChanged: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const title = useId();
  const [folder, setFolder] = useState(initialFolder);
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const element = dialog.current, previouslyFocused = document.activeElement;
    const controller = new AbortController();
    lifetime.current = controller;
    element?.showModal();
    return () => {
      controller.abort();
      element?.close();
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void vaultRequest<Page>("activityList", folder ? { folder } : {}, controller.signal)
      .then(result => { if (!controller.signal.aborted) setPage(result); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Activity is unavailable."); });
    return () => controller.abort();
  }, [folder, generation]);

  const loadMore = async () => {
    if (!page?.cursor || busy) return;
    const signal = lifetime.current?.signal;
    setBusy(true);
    setError("");
    try {
      const result = await vaultRequest<Page>("activityList", {
        ...(folder && { folder }), before: page.cursor.date, id: page.cursor.id,
      }, signal);
      if (!signal?.aborted) setPage({ entries: [...page.entries, ...result.entries], cursor: result.cursor });
    } catch (reason) {
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "Activity is unavailable.");
    } finally { if (!signal?.aborted) setBusy(false); }
  };

  const change = async (entry: Entry, action: "undo" | "correct") => {
    const signal = lifetime.current?.signal;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await vaultRequest("activityChange", { id: entry.id, action, expectedHash: entry.currentHash }, signal);
      if (signal?.aborted) return;
      setNotice(action === "undo" ? "Agent edit undone." : "Marked as not a decision.");
      onChanged();
      setGeneration(value => value + 1);
    } catch (reason) {
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "Activity could not be updated.");
    } finally { if (!signal?.aborted) setBusy(false); }
  };

  return <dialog ref={dialog} className="vault-activity-dialog" aria-labelledby={title} onCancel={event => {
    event.preventDefault(); onClose();
  }}>
    <header><h2 id={title}>Activity</h2><button type="button" onClick={onClose}>Close</button></header>
    {initialFolder && <label>Show <select value={folder} disabled={busy} onChange={event => {
      setPage(null); setError(""); setFolder(event.target.value);
    }}><option value={initialFolder}>This folder</option><option value="">Workspace</option></select></label>}
    {error && <p role="alert">{error} <button type="button" onClick={() => {
      setError(""); setGeneration(value => value + 1);
    }}>Refresh</button></p>}
    {notice && <p role="status">{notice}</p>}
    {!page && !error && <p role="status">Loading activity…</p>}
    {page && !page.entries.length && <p>No agent changes in this view.</p>}
    {page?.entries.map(entry => <article key={entry.id}>
      <button type="button" className="vault-activity-title" onClick={() => onOpen(entry.path)}>{entry.title}</button>
      <p>{entry.name} {entry.action} this document · <time dateTime={entry.date}>{new Date(entry.date).toLocaleString()}</time></p>
      {entry.source && <p><a href={entry.source} target="_blank" rel="noreferrer">Open source</a></p>}
      {entry.changes.length > 0 && <details><summary>Changed passages</summary>
        {entry.changes.map(change => <section key={change.field}><h3>{change.field}</h3>
          <p><strong>Before</strong> {change.before || "(empty)"}</p>
          <p><strong>After</strong> {change.after || "(empty)"}</p>
        </section>)}
      </details>}
      <div className="vault-activity-actions">
        {entry.reverted && <span>Undone</span>}
        {entry.canUndo && <button type="button" disabled={busy} onClick={() => void change(entry, "undo")}>Undo edit</button>}
        {entry.canCorrect && <button type="button" disabled={busy} onClick={() => void change(entry, "correct")}>Not a decision</button>}
      </div>
    </article>)}
    {page?.cursor && <button type="button" disabled={busy} onClick={() => void loadMore()}>Load more</button>}
  </dialog>;
}
