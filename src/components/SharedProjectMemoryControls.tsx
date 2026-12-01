"use client";

import { useEffect, useState } from "react";
import { VAULT_ACCOUNT_HEADER } from "@/lib/vault/account-fence";

type Mode = "off" | "recall" | "recall_save";
type State = { folder_path: string; ownerEnabled: boolean; mode: Mode; connectionMode: Mode; canSave: boolean; is_owner: boolean;
  private_records?: { source: number; session_note: number; incomplete: boolean };
  undo?: { activityId: string; expectedHash: string; path: string; created: boolean; blocked: boolean } | null };
type Change = { kind: "owner"; enabled: boolean } | { kind: "preference"; mode: Mode } |
  { kind: "connection"; connectionId: string; mode: Mode } | { kind: "undo"; activityId: string; expectedHash: string };
type Connection = { id: string; name: string; canWrite: boolean };

export function sharedMemorySettingsHref(base: string, workspaceId: string, folderId: string, accountId?: string) {
  try {
    const href = new URL("/connect", base);
    if (!["http:", "https:"].includes(href.protocol)) return null;
    href.searchParams.set("sharedWorkspace", workspaceId);
    href.searchParams.set("sharedFolder", folderId);
    if (accountId) href.searchParams.set("account", accountId);
    href.hash = "shared-project-memory";
    return href.href;
  } catch { return null; }
}

function Modes({ value, disabled, canWrite, label, onChange }: {
  value: Mode; disabled: boolean; canWrite: boolean; label: string; onChange: (mode: Mode) => void;
}) {
  return <label>{label}<select value={value} disabled={disabled} onChange={event => onChange(event.target.value as Mode)}>
    <option value="off">Off</option><option value="recall">Recall only</option>
    <option value="recall_save" disabled={!canWrite}>Recall and save</option>
  </select></label>;
}

export function SharedProjectMemoryControls({ workspaceId, folderId, accountId, activityId, ownerOnly = false, connections = [] }: {
  workspaceId: string; folderId: string; accountId?: string; activityId?: string; ownerOnly?: boolean; connections?: Connection[];
}) {
  const [connectionId, selectConnection] = useState("");
  const [loaded, setLoaded] = useState<{ key: string; state: State | null } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const selection = connections.find(connection => connection.id === connectionId);
  const query = new URLSearchParams({ folder: folderId,
    ...(connectionId && { connection: connectionId }), ...(activityId && { activity: activityId }) });
  const endpoint = `/api/vault/${encodeURIComponent(workspaceId)}/shared-memory?${query}`;
  const requestKey = JSON.stringify([endpoint, accountId, reload]);
  const state = loaded?.key === requestKey ? loaded.state : null;
  const unavailable = loaded?.key === requestKey && loaded.state === null;
  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint, { signal: controller.signal, credentials: "same-origin", cache: "no-store",
      ...(accountId && { headers: { [VAULT_ACCOUNT_HEADER]: accountId } }) })
      .then(async response => {
        if (response.status === 404) return null;
        if (!response.ok) throw Error("Shared memory settings could not load.");
        return response.json() as Promise<State>;
      }).then(result => {
        if (controller.signal.aborted) return;
        setLoaded({ key: requestKey, state: result });
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Settings could not load."); });
    return () => controller.abort();
  }, [endpoint, accountId, requestKey]);

  const save = async (change: Change) => {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(endpoint, { method: "PUT", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json", ...(accountId && { [VAULT_ACCOUNT_HEADER]: accountId }) },
        body: JSON.stringify(change) });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw Error(typeof body?.error === "string" ? body.error : "Shared memory settings could not be saved.");
      }
      setNotice(change.kind === "undo" ? "Save undone." : "Settings saved.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Settings could not be saved."); }
    finally { setReload(value => value + 1); setBusy(false); }
  };
  if (!state || ownerOnly && !state.is_owner) {
    if (error) return <p role="alert">{error}</p>;
    return unavailable && !ownerOnly ? <p>Shared memory settings are unavailable for this folder.</p> : null;
  }
  const privateRecords = state.private_records;
  const privateCount = privateRecords ? privateRecords.source + privateRecords.session_note : 0;
  const cannotEnable = Boolean(privateCount || privateRecords?.incomplete);
  return <section id="shared-project-memory" className="shared-project-memory" aria-label="Shared project memory">
    <h3>Shared project memory</h3>
    {!ownerOnly && <p>Project folder <strong>{state.folder_path}</strong></p>}
    <p>People with access to this folder can read decisions, tasks, and instructions saved here.</p>
    {state.is_owner && <>
      {privateRecords && (privateCount > 0 || privateRecords.incomplete) && <p role="status">
        {privateRecords.incomplete ? "TextText could not finish checking this folder for private records. Review its files before granting access." :
          `${privateRecords.source} ${privateRecords.source === 1 ? "source" : "sources"} and ${privateRecords.session_note} ${privateRecords.session_note === 1 ? "session note" : "session notes"} are in this folder. People you give access to this folder can read these files. Move private records out before granting access.`}
      </p>}
      <p>Allowing shared memory lets each person opt in for this folder and choose which of their connections can use it.</p>
      <button type="button" disabled={busy || !state.ownerEnabled && cannotEnable}
        onClick={() => void save({ kind: "owner", enabled: !state.ownerEnabled })}>
        {state.ownerEnabled ? "Pause shared memory" : "Allow shared memory"}
      </button>
    </>}
    {!ownerOnly && <>
      <p>{state.ownerEnabled ? "Shared memory is allowed for this folder." : "Shared memory is off for this folder. The owner controls when it is available."}</p>
      <p>Choose your own preference for this folder and set permissions for each agent connection you want to use here.</p>
      <Modes label="My preference" value={state.mode} disabled={busy} canWrite={state.canSave}
        onChange={mode => void save({ kind: "preference", mode })} />
      {connections.length > 0 && <label>Agent connection<select value={connectionId} disabled={busy} onChange={event => {
        setError(""); setNotice("");
        selectConnection(event.target.value);
      }}><option value="">Choose a connection</option>
        {connections.map(connection => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
      </select></label>}
      {selection && <Modes label="Connection permission" value={state.connectionMode} disabled={busy}
        canWrite={state.canSave && selection.canWrite}
        onChange={mode => void save({ kind: "connection", connectionId, mode })} />}
      {state.undo && <div>
        <p>{state.undo.path}</p>
        {state.undo.blocked ? <p>This file changed after creation.</p> :
          <button type="button" disabled={busy} onClick={() => state.undo && void save({
            kind: "undo", activityId: state.undo.activityId, expectedHash: state.undo.expectedHash,
          })}>{state.undo.created ? "Move unchanged file to Trash" : "Undo agent edit"}</button>}
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
