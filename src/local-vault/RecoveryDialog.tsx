import { useEffect, useRef, useState } from "react";
import { captureVaultRequest, vaultRequest, type VaultFile } from "./bridge";
import { readDocument } from "./model";
import { folderForItem } from "./folders";
import { RecoveryAssets, type RecoveryAssetEntry } from "./RecoveryAssets";
import { FolderSyncMoveRecovery, type FolderSyncMoveRecoveryEntry } from "./FolderSyncMoveRecovery";
import { FolderRenameRecovery, type FolderRenameRecoveryEntry } from "./FolderRenameRecovery";
import { ReplacementRecovery, type ReplacementRecoveryEntry } from "./ReplacementRecovery";
import { SavedFileMoveRecovery, type SavedFileMoveRecoveryEntry } from "./SavedFileMoveRecovery";
import { PathCollisionRecovery, type PathCollisionEntry } from "./PathCollisionRecovery";

export type TrashItem = { itemId: string; relativePath: string; revision: string };
export type TrashRestore = TrashItem & { operationId: string; basePath: string; baseRevision: string };
type TrashFolder = { folderId: string; trashId: string; relativePath: string; itemCount: number; deletedAt: string };
type TrashPage = { items: TrashItem[]; folders?: TrashFolder[]; truncated: boolean };
type TrashFolderRestore = TrashFolder & { operationId: string };
type RecoveryEntry = { id: string; path: string; kind: "deleted" | "revision" | "conflict"; savedAt: string; hash: string };
type RecoveryPage = { entries: RecoveryEntry[]; truncated: boolean; replacements?: ReplacementRecoveryEntry[]; folderRenames?: FolderRenameRecoveryEntry[]; folderSyncMoves?: FolderSyncMoveRecoveryEntry[]; savedFileMoves?: SavedFileMoveRecoveryEntry[]; savedFileMovesTruncated?: boolean; pathCollisions?: PathCollisionEntry[]; warning?: string; assets?: RecoveryAssetEntry[]; assetsTruncated?: boolean };
type ArchiveReview = { revision: string; paths: string[]; ineligible: number; individualPaths: string[]; reDeletedPaths?: string[] };
type RecoveryFile = VaultFile & { data: string };
const labels = { deleted: "Deleted file", revision: "Saved revision", conflict: "Conflict copy" };

export function RecoveryDialog({ path, workspaceRoot = "", localOnly = false, canArchiveConflicts = false, onOpenConflict, onClose, onRestore, onRestoreDeleted, onRestoreFolder }: {
  path?: string; workspaceRoot?: string; localOnly?: boolean; canArchiveConflicts?: boolean; onOpenConflict?: (path: string) => void; onClose: () => void;
  onRestoreDeleted: (request: TrashRestore) => Promise<void>;
  onRestoreFolder: (request: TrashFolderRestore) => Promise<void>;
  onRestore: (file: RecoveryFile, folder: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [request] = useState(() => (window as unknown as { webkit?: { messageHandlers?: { localVault?: unknown } } }).webkit?.messageHandlers?.localVault ? vaultRequest : captureVaultRequest());
  const [trash, setTrash] = useState<TrashPage | null>(null);
  const [deleted, setDeleted] = useState<TrashRestore | null>(null);
  const [deletedFolder, setDeletedFolder] = useState<TrashFolderRestore | null>(null);
  const [trashError, setTrashError] = useState("");
  const [page, setPage] = useState<RecoveryPage | null>(null);
  const [file, setFile] = useState<RecoveryFile | null>(null);
  const [chosen, setChosen] = useState<RecoveryEntry | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [archive, setArchive] = useState<ArchiveReview>();
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveMessage, setArchiveMessage] = useState("");
  const [folder, setFolder] = useState(path ? folderForItem(path) : "");
  const active = useRef(true);
  const sequence = useRef(0);
  const lifetime = useRef(0);
  useEffect(() => {
    active.current = true;
    const generation = ++lifetime.current;
    const controller = new AbortController();
    setPage(null); setFile(null); setChosen(null); setDeleted(null); setDeletedFolder(null); setError(""); setTrash(null); setTrashError("");
    const element = dialog.current;
    element?.showModal();
    if (!path && !localOnly) void request<TrashPage>("trashList", {}, controller.signal).then(value => { if (active.current && lifetime.current === generation) setTrash(value); }).catch((error: Error) => { if (active.current && lifetime.current === generation) setTrashError(error.message); });
    void request<RecoveryPage>("recoveryList", { ...(path ? { path } : {}), workspaceRoot }, controller.signal).then((value) => { if (active.current && lifetime.current === generation) setPage(value); })
      .catch((error: Error) => { if (active.current && lifetime.current === generation) setError(error.message); });
    return () => { active.current = false; ++sequence.current; ++lifetime.current; controller.abort(); element?.close(); };
  }, [path, request, workspaceRoot, localOnly]);
  useEffect(() => {
    const element = dialog.current;
    const cancel = (event: Event) => { if (restoring) event.preventDefault(); };
    element?.addEventListener("cancel", cancel);
    element?.addEventListener("close", onClose);
    return () => { element?.removeEventListener("cancel", cancel); element?.removeEventListener("close", onClose); };
  }, [onClose, restoring]);
  const reviewArchive = async (confirm = false) => {
    const generation = lifetime.current;
    if (archiveBusy || confirm && !archive) return;
    const selectedCopy = path && chosen?.kind === "conflict" && file?.hash === chosen.hash ? chosen.id : undefined;
    if (path && !selectedCopy) return;
    setArchiveBusy(true); setArchiveMessage("");
    try {
      const next = await request<NonNullable<typeof archive>>(confirm ? "acknowledgeConflictArchive" : "reviewConflictArchive", {
        workspaceRoot, ...(selectedCopy ? { path, copyId: selectedCopy } : {}), ...(confirm && archive ? { revision: archive.revision, consent: true } : {}),
      });
      if (!active.current || lifetime.current !== generation) return;
      setArchive(confirm ? undefined : next);
      if (confirm) setArchiveMessage(`Kept ${next.paths.length} ${next.paths.length === 1 ? "item" : "items"} in recovery.`);
    } catch (cause) {
      if (!active.current || lifetime.current !== generation) return;
      setArchive(undefined);
      setArchiveMessage(cause instanceof Error ? cause.message : "The retained conflicts could not be reviewed.");
    } finally {
      if (active.current && lifetime.current === generation) setArchiveBusy(false);
    }
  };
  const dismiss = () => { dialog.current?.close(); onClose(); };
  const preview = async (entry: RecoveryEntry) => {
    setArchive(undefined); setArchiveMessage("");
    const captured = ++sequence.current;
    setDeleted(null); setDeletedFolder(null); setFolder(folderForItem(entry.path)); setChosen(entry); setFile(null); setLoading(true); setError("");
    try {
      const recovered = await request<RecoveryFile>("recoveryRead", { id: entry.id });
      if (recovered.hash !== entry.hash) throw new Error("This recovery copy changed. Close and reopen recovery before restoring it.");
      readDocument(recovered);
      if (!recovered.data) throw new Error("The complete recovery file is unavailable.");
      if (active.current && sequence.current === captured) setFile(recovered);
    } catch (error) { if (active.current && sequence.current === captured) setError(error instanceof Error ? error.message : "The recovery copy could not be opened."); }
    finally { if (active.current && sequence.current === captured) setLoading(false); }
  };
  const restore = async () => {
    if ((!file && !deleted && !deletedFolder) || restoring) return;
    setRestoring(true); setError("");
    try {
      if (deletedFolder) await onRestoreFolder(deletedFolder);
      else if (deleted) await onRestoreDeleted(deleted);
      else if (file) await onRestore(file, folder.trim());
      dismiss();
    }
    catch (error) { if (active.current) setError(error instanceof Error ? error.message : "The recovery copy could not be restored."); }
    finally { if (active.current) setRestoring(false); }
  };
  const document = file ? readDocument(file) : null;
  return <dialog ref={dialog} className="vault-recovery" aria-labelledby="vault-recovery-title">
    <header><h2 id="vault-recovery-title">{path ? "Version history" : localOnly ? "Local recovery" : "Trash and recovery"}</h2><button autoFocus disabled={restoring} onClick={dismiss}>Close recovery</button></header>
    <p>{path || (localOnly ? "Deleted files, saved versions, and conflicts retained on this Mac." : "Deleted folders, files and conflict copies retained in this workspace.")}</p>
    <p>{localOnly ? "Recover a retained version as a separate file." : "Restore deleted items to their original location. Saved versions and conflict copies can be restored as separate files."}</p>
    {trashError && <p role="status">Trash is unavailable. {trashError}</p>}
    {error && <p role="alert">{error}</p>}
    {!page && !error && <p role="status">Loading recovery files…</p>}
    {page && !page.entries.length && !page.replacements?.length && !page.folderRenames?.length && !page.folderSyncMoves?.length && !page.savedFileMoves?.length && !page.savedFileMovesTruncated && !page.pathCollisions?.length && !page.assets?.length && !trash?.items.length && !trash?.folders?.length && <p>No retained {path ? "versions for this file" : "deleted folders, files or conflict copies"}.</p>}
    {page?.warning && <p role="status">{page.warning}</p>}
    {page?.truncated && <p role="status">Recovery reached its scan limit. More copies may exist in the workspace’s .texttext folder.</p>}
    {!!page?.pathCollisions?.length && <PathCollisionRecovery entries={page.pathCollisions} workspaceRoot={workspaceRoot} disabled={restoring} onResolved={() => {
      const captured = ++sequence.current, generation = lifetime.current;
      setFile(null); setChosen(null); setDeleted(null); setDeletedFolder(null);
      void request<RecoveryPage>("recoveryList", { ...(path ? { path } : {}), workspaceRoot }).then(value => {
        if (active.current && lifetime.current === generation && sequence.current === captured) setPage(value);
      }).catch(() => { if (active.current && lifetime.current === generation && sequence.current === captured) setError("Recovery could not be refreshed. Close and reopen it to inspect the current files."); });
    }} />}
    {(!!page?.savedFileMoves?.length || page?.savedFileMovesTruncated) && <SavedFileMoveRecovery entries={page.savedFileMoves ?? []} truncated={page.savedFileMovesTruncated} workspaceRoot={workspaceRoot} disabled={restoring} onResolved={() => {
      const captured = ++sequence.current, generation = lifetime.current;
      void request<RecoveryPage>("recoveryList", { ...(path ? { path } : {}), workspaceRoot }).then(value => {
        if (active.current && lifetime.current === generation && sequence.current === captured) setPage(value);
      }).catch(() => { if (active.current && lifetime.current === generation && sequence.current === captured) setError("Recovery could not be refreshed. Close and reopen it to inspect the current files."); });
    }} />}
    {!!page?.folderSyncMoves?.length && <FolderSyncMoveRecovery entries={page.folderSyncMoves} workspaceRoot={workspaceRoot} disabled={restoring} onResolved={() => {
      const captured = ++sequence.current, generation = lifetime.current;
      setFile(null); setChosen(null); setDeleted(null); setDeletedFolder(null);
      void request<RecoveryPage>("recoveryList", { ...(path ? { path } : {}), workspaceRoot }).then(value => {
        if (active.current && lifetime.current === generation && sequence.current === captured) setPage(value);
      }).catch((cause: Error) => { if (active.current && lifetime.current === generation && sequence.current === captured) setError(cause.message); });
      if (!path) void request<TrashPage>("trashList", {}).then(value => {
        if (active.current && lifetime.current === generation && sequence.current === captured) { setTrash(value); setTrashError(""); }
      }).catch((cause: Error) => { if (active.current && lifetime.current === generation && sequence.current === captured) setTrashError(cause.message); });
    }} />}
    {!!page?.folderRenames?.length && <FolderRenameRecovery entries={page.folderRenames} workspaceRoot={workspaceRoot} disabled={restoring} onResolved={() => {
      const captured = ++sequence.current, generation = lifetime.current;
      setFile(null); setChosen(null); setDeleted(null); setDeletedFolder(null);
      void request<RecoveryPage>("recoveryList", { ...(path ? { path } : {}), workspaceRoot }).then(value => {
        if (active.current && lifetime.current === generation && sequence.current === captured) setPage(value);
      }).catch((cause: Error) => { if (active.current && lifetime.current === generation && sequence.current === captured) setError(cause.message); });
      if (!path) void request<TrashPage>("trashList", {}).then(value => {
        if (active.current && lifetime.current === generation && sequence.current === captured) { setTrash(value); setTrashError(""); }
      }).catch((cause: Error) => { if (active.current && lifetime.current === generation && sequence.current === captured) setTrashError(cause.message); });
    }} />}
    {!!page?.replacements?.length && <ReplacementRecovery entries={page.replacements} workspaceRoot={workspaceRoot} disabled={restoring} onRestore={async file => { await onRestore(file, folderForItem(file.path)); dismiss(); }} />}
    {(!!page?.assets?.length || page?.assetsTruncated) && <RecoveryAssets entries={page.assets ?? []} truncated={page.assetsTruncated} workspaceRoot={workspaceRoot} />}
    {canArchiveConflicts && (!path || chosen?.kind === "conflict" && file?.hash === chosen.hash) && <section aria-label="Removed items in recovery">
      <button type="button" disabled={archiveBusy || restoring} onClick={() => void reviewArchive()}>{path ? "Review this retained conflict" : "Review removed items"}</button>
      {archive && <>
        <p>{archive.paths.length} removed {archive.paths.length === 1 ? "item" : "items"} can stay in recovery without a sync warning. Their files will remain available here.</p>
        {archive.individualPaths?.length > 0 && <>
          <p>These copies have retained edits or were removed again after a restore. Open each copy to review it individually.</p>
          <ul>{archive.individualPaths.map(item => <li key={item}>
            <button type="button" disabled={archiveBusy || restoring} onClick={() => onOpenConflict?.(item)}>Review {item}</button>
          </li>)}</ul>
        </>}
        {archive.ineligible > 0 && <p>{archive.ineligible} {archive.ineligible === 1 ? "conflict still needs" : "conflicts still need"} individual review.</p>}
        {!!archive.reDeletedPaths?.length && <p>This item was restored and then removed again. You’re reviewing a copy from the earlier removal. Keeping it here preserves the copy and both removal records.</p>}
        {archive.paths.length > 0 && <><details><summary>Review {archive.paths.length} {archive.paths.length === 1 ? "item path" : "item paths"}</summary>
          <ul>{archive.paths.map((item, index) => <li key={index}>{item}</li>)}</ul></details>
          <button type="button" disabled={archiveBusy || restoring} onClick={() => void reviewArchive(true)}>Keep {archive.paths.length} {archive.paths.length === 1 ? "item" : "items"} in recovery</button></>}
      </>}
      {archiveMessage && <p role="status">{archiveMessage}</p>}
    </section>}
    <div className="vault-recovery-columns">
      <nav aria-label="Recovery files">{trash?.folders?.map(entry => <button key={`folder-trash:${entry.trashId}`} disabled={restoring} aria-pressed={deletedFolder?.trashId === entry.trashId} onClick={() => {
        ++sequence.current; setFile(null); setChosen(null); setDeleted(null); setLoading(false); setError("");
        setDeletedFolder(current => current?.trashId === entry.trashId ? current : { ...entry, operationId: crypto.randomUUID() });
      }}><strong>{entry.relativePath}</strong><span>Deleted folder</span></button>)}{trash?.items.map(item => <button key={`trash:${item.itemId}`} disabled={restoring} aria-pressed={deleted?.itemId === item.itemId} onClick={() => { ++sequence.current; setFile(null); setChosen(null); setDeletedFolder(null); setLoading(false); setError(""); setDeleted(current => current?.itemId === item.itemId ? current : { ...item, operationId: crypto.randomUUID(), basePath: item.relativePath, baseRevision: item.revision }); }}><strong>{item.relativePath}</strong><span>Deleted item</span></button>)}{page?.entries.map((entry) => <button key={entry.id} disabled={restoring} aria-pressed={chosen?.id === entry.id} onClick={() => void preview(entry)}>
        <strong>{entry.path}</strong><span>{labels[entry.kind]}</span><time dateTime={entry.savedAt}>{Number.isNaN(Date.parse(entry.savedAt)) ? "Date unavailable" : new Date(entry.savedAt).toLocaleString()}</time>
      </button>)}</nav>
      <section aria-label="Recovery preview">
        {deletedFolder && <><h3>{deletedFolder.relativePath}</h3><p>Restore this folder and its {deletedFolder.itemCount} {deletedFolder.itemCount === 1 ? "file" : "files"} to their original location.</p><button disabled={restoring} onClick={() => void restore()}>{restoring ? "Restoring…" : "Restore folder"}</button></>}
        {deleted && <><h3>{deleted.relativePath}</h3><p>Restore this item with its existing links and comments.</p><button disabled={restoring} onClick={() => void restore()}>{restoring ? "Restoring…" : "Restore item"}</button></>}
        {loading && <p role="status">Loading saved version…</p>}
        {document && file && <><h3>{document.content.title || "Untitled"}</h3>
          <pre className="vault-recovery-text">{document.content.body?.slice(0, 50_000) || "No body text in this version."}</pre>
          {document.content.body.length > 50_000 && <p>Showing the first 50,000 characters. Restore includes the complete file.</p>}
          <p>{file.assets?.length ?? 0} {file.assets?.length === 1 ? "attachment" : "attachments"} retained. {file.templateJSON ? "Saved design included." : "Standard design."}</p>
          <label>Restore into folder<input aria-label="Restore into folder" value={folder} disabled={restoring} onChange={(event) => setFolder(event.target.value)} placeholder="Workspace root" /></label>
          <button disabled={restoring} onClick={() => void restore()}>{restoring ? "Restoring…" : "Restore as a new file"}</button>
        </>}
      </section>
    </div>
  </dialog>;
}
