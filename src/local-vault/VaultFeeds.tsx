import { usePersonalReading } from "./personal-reading";
import { useEffect, useRef, useState } from "react";
import { createFeedSubscriptionPack, type FeedSubscription } from "@/lib/vault/rss";
import { MAX_OPML_BYTES, type OpmlImportResult } from "@/lib/reading/opml";
import { encodeBase64 } from "./image-import";
import { vaultRequest, type VaultFile } from "./bridge";
import { useEscapeLayer } from "./LocalKeyboard";
import styles from "./VaultFeeds.module.css";

type FeedCandidate = { url: string; title: string; format: FeedSubscription["format"]; entryCount: number; siteUrl: string | null; sampleTitles: string[] };
type Discovery = { pageTitle: string | null; candidates: FeedCandidate[]; detail: string | null };
type FeedChild = { itemId: string; title: string; relativePath: string; kept: boolean };

function message(error: unknown): string { return error instanceof Error ? error.message : "The feed request did not finish."; }

export function FeedSubscribeDialog({ folder, folders, onClose, onSaved, canManageOpml, onImported }: {
  folder: string; folders: string[]; onClose: () => void; onSaved: (file: VaultFile) => void;
  canManageOpml: boolean; onImported: () => void;
}) {
  const [address, setAddress] = useState("");
  const [targetFolder, setTargetFolder] = useState(folder);
  const [topic, setTopic] = useState("");
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [action, setAction] = useState<"discover" | "subscribe" | "import" | "export" | null>(null);
  const busy = action !== null;
  const [error, setError] = useState("");
  const [imported, setImported] = useState<OpmlImportResult | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const opmlFile = useRef<HTMLInputElement>(null);
  useEscapeLayer(!busy, "subscribe-feed", onClose);
  useEffect(() => () => inFlight.current?.abort(), []);

  const discover = async () => {
    if (busy) return;
    const controller = new AbortController(); inFlight.current?.abort(); inFlight.current = controller;
    setAction("discover"); setError(""); setDiscovery(null);
    try {
      const found = await vaultRequest<Discovery>("feedDiscover", { address: address.trim() }, controller.signal);
      if (!controller.signal.aborted) setDiscovery(found);
    } catch (reason) { if (!controller.signal.aborted) setError(message(reason)); }
    finally { if (!controller.signal.aborted) setAction(null); }
  };
  const subscribe = async (candidate: FeedCandidate) => {
    if (busy) return;
    setAction("subscribe"); setError("");
    try {
      const pack = createFeedSubscriptionPack({ feedURL: candidate.url, title: candidate.title,
        description: null, siteUrl: candidate.siteUrl, format: candidate.format, topic });
      const file = await vaultRequest<VaultFile>("importPack", { title: pack.title, data: encodeBase64(pack.bytes), folder: targetFolder.trim() });
      onSaved(file); onClose();
    } catch (reason) { setError(message(reason)); }
    finally { setAction(null); }
  };
  const transfer = async (file?: File) => {
    if (busy || !canManageOpml) return;
    setError("");
    if (file && file.size > MAX_OPML_BYTES) { setError("Choose an OPML file up to 2 MB."); return; }
    const controller = new AbortController(); inFlight.current = controller;
    setAction(file ? "import" : "export");
    try {
      if (file) {
        setImported(null);
        const opml = await file.text();
        const result = await vaultRequest<OpmlImportResult>("feedOpmlImport", { folder: targetFolder.trim(), opml }, controller.signal);
        if (!controller.signal.aborted) { setImported(result); onImported(); }
      } else {
        const { opml } = await vaultRequest<{ opml: string }>("feedOpmlExport", {}, controller.signal);
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(new Blob([opml], { type: "text/x-opml;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "TextText subscriptions.opml";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (reason) { if (!controller.signal.aborted) setError(message(reason)); }
    finally { if (!controller.signal.aborted) setAction(null); }
  };
  return <section className={`vault-template-dialog ${styles.dialog}`} role="dialog" aria-modal="true" aria-label="Subscribe to a feed">
    <header className={styles.header}><div><h2>Add a source</h2><p>Follow a publisher or site to see its latest stories.</p></div><button disabled={busy} onClick={onClose}>Close</button></header>
    <form onSubmit={event => { event.preventDefault(); void discover(); }}>
      <label htmlFor="feed-address">Website or feed address</label>
      <div className={styles.formRow}><input id="feed-address" autoFocus type="text" inputMode="url" value={address} onChange={event => { setAddress(event.target.value); setDiscovery(null); }} placeholder="https://example.com" maxLength={4096} disabled={busy} required />
        <button type="submit" disabled={busy || !address.trim()}>{action === "discover" ? "Finding…" : "Find feeds"}</button></div>
    </form>
    {error && <p className={styles.notice} role="alert">{error}</p>}
    {(canManageOpml || !!discovery?.candidates.length) && <details className={styles.options}>
      <summary>Destination folder</summary><div>
        <label htmlFor="feed-folder">Folder</label><input className={styles.folderInput} id="feed-folder" list="feed-folders" value={targetFolder} onChange={event => setTargetFolder(event.target.value)} placeholder="Workspace root" maxLength={500} disabled={busy} />
        <datalist id="feed-folders">{folders.map(path => <option key={path} value={path} />)}</datalist>
        {!!discovery?.candidates.length && <><label htmlFor="feed-topic">Topic</label><select className={styles.folderInput} id="feed-topic" value={topic} onChange={event => setTopic(event.target.value)} disabled={busy}><option value="">No topic</option>{["Technology", "Science", "Design", "World", "Gaming", "Arts", "Business", "Health"].map(value => <option key={value} value={value}>{value}</option>)}</select></>}
      </div>
    </details>}
    {discovery && <div className={styles.candidates}>
      <h3>{discovery.candidates.length ? "Choose a source" : "No feeds found"}</h3>
      {discovery.detail && <p>{discovery.detail}</p>}
      {discovery.candidates.map(candidate => <div className={styles.candidate} key={candidate.url}>
        <div><strong>{candidate.title || new URL(candidate.url).hostname}</strong><span>{candidate.url}</span>
          <small>{candidate.format?.toUpperCase()} · {candidate.entryCount} {candidate.entryCount === 1 ? "entry" : "entries"}</small></div>
        <button type="button" disabled={busy} onClick={() => void subscribe(candidate)}>Subscribe</button>
      </div>)}
    </div>}
    {canManageOpml && <div className={styles.opml}>
      <div className={styles.formRow}>
        <input ref={opmlFile} type="file" hidden accept=".opml,.xml,text/x-opml,text/xml,application/xml" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void transfer(file);
        }} />
        <button type="button" disabled={busy} onClick={() => opmlFile.current?.click()}>{action === "import" ? "Importing…" : "Import OPML"}</button>
        <button type="button" disabled={busy} onClick={() => void transfer()}>{action === "export" ? "Exporting…" : "Export OPML"}</button>
      </div>
      {imported && <div className={styles.notice} role="status">
        <p>{imported.results.filter(entry => entry.status === "added").length} added, {imported.results.filter(entry => entry.status === "existing").length} already subscribed, {imported.results.filter(entry => entry.status === "failed").length} failed{imported.skipped ? `, ${imported.skipped} skipped` : ""}.</p>
        {imported.results.some(entry => entry.status === "failed") && <ul>{imported.results.filter(entry => entry.status === "failed").map((entry, index) =>
          <li key={`${entry.url}:${index}`}>{entry.title || entry.url}. {entry.detail}</li>
        )}</ul>}
      </div>}
    </div>}
  </section>;
}

export function FeedSubscriptionReader({ subscription, subscriptionId, canRead, canKeep, onOpenEntry, onChanged }: {
  subscription: FeedSubscription; subscriptionId: string; canRead: boolean; canKeep: boolean;
  onOpenEntry: (itemId: string) => void; onChanged: () => void;
}) {
  const [entries, setEntries] = useState<FeedChild[] | null>(null);
  const [version, setVersion] = useState(0);
  const reading = usePersonalReading((entries ?? []).map(entry => entry.itemId));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const actionController = useRef<AbortController | null>(null);
  useEffect(() => () => actionController.current?.abort(), []);
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    void vaultRequest<{ entries: FeedChild[] }>("feedChildren", { subscriptionId }, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setEntries(value.entries); setError(""); } })
      .catch(reason => { if (!controller.signal.aborted) setError(message(reason)); });
    return () => controller.abort();
  }, [canRead, subscriptionId, version]);
  const change = async (entry: FeedChild, method: "feedKeep" | "feedDismiss") => {
    if (actionController.current || !canKeep) return;
    const controller = new AbortController();
    actionController.current = controller;
    setBusy(entry.itemId); setError("");
    try {
      await vaultRequest(method, { subscriptionId, itemId: entry.itemId }, controller.signal);
      if (controller.signal.aborted) return;
      setEntries(items => method === "feedDismiss"
        ? (items ?? []).filter(item => item.itemId !== entry.itemId)
        : (items ?? []).map(item => item.itemId === entry.itemId ? { ...item, kept: true } : item));
      onChanged();
    } catch (reason) { if (!controller.signal.aborted) setError(message(reason)); }
    finally {
      if (actionController.current === controller) actionController.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  };
  const markRead = async (entry: FeedChild) => {
    if (busy !== null || !reading.ready) return;
    setBusy(entry.itemId); setError("");
    try { await reading.setRead(entry.itemId, !reading.readIds.has(entry.itemId)); }
    catch (reason) { setError(message(reason)); }
    finally { setBusy(null); }
  };
  return <section className={styles.reader} aria-label={`${subscription.title} feed`}>
    <header className={styles.readerHeader}>
      <div><span className={styles.eyebrow}>Feed subscription</span><h2>{subscription.title}</h2>
        <a href={subscription.feedURL} target="_blank" rel="noopener noreferrer">{subscription.feedURL}</a></div>
      <button type="button" disabled={!canRead || busy !== null} onClick={() => setVersion(value => value + 1)}>Refresh list</button>
    </header>
    {!canRead && <p className={styles.notice}>Connect this folder to your TextText workspace to see its feed articles.</p>}
    {(error || reading.error) && <p className={styles.notice} role="alert">{error || reading.error}</p>}
    {canRead && !entries && !error && <p className={styles.notice} role="status">Loading saved articles…</p>}
    {canRead && entries?.length === 0 && <p className={styles.notice}>New articles will appear here after TextText checks this source.</p>}
    {canRead && !!entries?.length && <ol className={styles.entries}>{entries.map(entry => <li key={entry.itemId}>
      <div className={styles.entryHeading}>
        <button type="button" className={styles.articleTitle} onClick={() => onOpenEntry(entry.itemId)}>{entry.title}</button>
        <div className={styles.articleActions}>
          <button type="button" disabled={!reading.ready || busy !== null} onClick={() => void markRead(entry)}>{reading.readIds.has(entry.itemId) ? "Mark unread" : "Mark read"}</button>
          <button type="button" disabled={!canKeep || busy !== null || entry.kept} onClick={() => void change(entry, "feedKeep")}>{entry.kept ? "Kept" : "Keep"}</button>
          <button type="button" disabled={!canKeep || busy !== null} onClick={() => void change(entry, "feedDismiss")}>Dismiss</button>
        </div>
      </div>
    </li>)}</ol>}
  </section>;
}
