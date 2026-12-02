import { useCallback, useEffect, useState } from "react";
import { vaultRequest } from "./bridge";
import { AccountMenu, type AccountProfile } from "./AccountMenu";
import { nativeWorkspaceSaveState, nativeSyncNotice, type WorkspaceSaveState } from "./native-sync-notice";

type Connection = { workspaceId?: string; accountId?: string; connected: boolean; available: boolean; connecting?: boolean; onlineReady?: boolean; authenticationRequired?: boolean; webURL?: string; message?: string; hasConflicts?: boolean; mirrorPending?: boolean; attentionPaths?: string[] };
export type NativeWorkspaceName = { root: string; workspaceId: string; accountId: string; name: string };

/** Account actions for the open workspace. Sync runs automatically. */
export function NativeConnection({ root, editorState, editorPath, onReview, onWorkspaceName }: {
  root: string; editorState?: WorkspaceSaveState; editorPath?: string; onReview: (path?: string) => void;
  onWorkspaceName?: (workspace: NativeWorkspaceName) => void;
}) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [connectionFailure, setConnectionFailure] = useState("");
  const [startupFailure, setStartupFailure] = useState("");

  useEffect(() => {
    let active = true, receivedStatus = false;
    setConnection(null); setFailure(""); setConnectionFailure(""); setStartupFailure("");
    const update = (event: Event) => {
      const next = (event as CustomEvent<Connection>).detail;
      if (active && next && typeof next.connected === "boolean" && typeof next.available === "boolean") {
        receivedStatus = true; setConnection(next); setConnectionFailure("");
      }
    };
    window.addEventListener("texttext:vault-sync-status", update);
    const startupFailed = () => { if (active) setStartupFailure("Initial sync could not start. Reopen the workspace to retry."); };
    window.addEventListener("texttext:initial-view-failed", startupFailed);
    void vaultRequest<Connection>("connection").then((next) => {
      if (active && !receivedStatus) { setConnection(next); setConnectionFailure(""); }
    }).catch((error: Error) => { if (active && !receivedStatus) setConnectionFailure(error.message); });
    return () => { active = false; window.removeEventListener("texttext:vault-sync-status", update); window.removeEventListener("texttext:initial-view-failed", startupFailed); };
  }, [root]);

  const perform = async (method: "openWeb" | "signIn" | "signOut" | "settings" | "recovery") => {
    setBusy(true); setFailure("");
    try {
      await vaultRequest(method);
    } catch (error) { setFailure(error instanceof Error ? error.message : "The action could not be completed."); }
    finally { setBusy(false); }
  };
  const signedIn = connection?.available === true;
  const notice = nativeSyncNotice(connection);
  const mirrorState = connectionFailure || startupFailure ? "Sync needs attention" : nativeWorkspaceSaveState(connection, notice, editorState);
  const attentionPaths = [...new Set([
    ...(editorState === "Sync needs attention" && editorPath ? [editorPath] : []),
    ...(Array.isArray(connection?.attentionPaths) ? connection.attentionPaths.filter(path => typeof path === "string") : []),
  ])].slice(0, 50);
  const attentionPreview = attentionPaths.slice(0, 3);
  const workspaceId = connection?.workspaceId;
  const accountId = connection?.accountId;
  const onProfileLoaded = useCallback((profile: AccountProfile) => {
    if (workspaceId && accountId && profile.workspaceId === workspaceId && profile.accountId === accountId && typeof profile.workspaceName === "string" && profile.workspaceName.trim()) {
      onWorkspaceName?.({ root, workspaceId, accountId, name: profile.workspaceName });
    }
  }, [root, workspaceId, accountId, onWorkspaceName]);

  return <AccountMenu profileKey={`${root}:${workspaceId ?? ""}:${accountId ?? ""}`} signedIn={connection ? signedIn : null}
    authenticationRequired={notice?.kind === "authentication"} statusLabel={mirrorState}
    accountSite={connection?.webURL}
    onProfileLoaded={onProfileLoaded}
    logOut={() => vaultRequest<void>("signOut")} signIn={() => vaultRequest<void>("signIn")}
    actions={<>
      {(notice || attentionPaths.length > 0) && mirrorState === "Sync needs attention" && <div className="vault-account-message" role="status">
        <p>{notice?.message ?? "The open document needs attention."}</p>
        {notice?.folders && <ul>{notice?.folders.map((folder, index) => <li key={index}>{folder}</li>)}</ul>}
        {notice?.kind !== "authentication" && attentionPreview.length > 0 && <>
          <ul aria-label="Files needing attention">{attentionPreview.map(path => <li key={path}>
            <button className="vault-account-review-path" type="button" title={path} onClick={() => onReview(path)}>Review {path}</button>
          </li>)}</ul>
          {attentionPaths.length > attentionPreview.length && <p>More files need review. Open Review saved work to see them.</p>}
        </>}
        {notice?.kind === "authentication" && <button type="button" disabled={busy} onClick={() => void perform("signIn")}>Sign in again</button>}
      </div>}
      {connection?.onlineReady && <button type="button" disabled={busy || !connection.webURL} onClick={() => void perform("openWeb")}>Open workspace on web</button>}
      {notice?.kind === "attention" && mirrorState === "Sync needs attention" &&
        <button type="button" onClick={() => onReview()}>Review saved work</button>}
      {connection?.hasConflicts && <button type="button" disabled={busy} onClick={() => void perform("recovery")}>View recovery copies in Finder</button>}
      {connectionFailure && <div className="vault-account-message" role="alert"><p>{connectionFailure}</p></div>}
      {startupFailure && <div className="vault-account-message" role="alert"><p>{startupFailure}</p></div>}
      {failure && <div className="vault-account-message" role="alert"><p>{failure}</p></div>}
    </>} />;
}
