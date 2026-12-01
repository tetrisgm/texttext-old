import { useState } from "react";
import { useEscapeLayer } from "./LocalKeyboard";
import type { NativeCaptureRecoveryRecord } from "./native-capture-recovery";

export function CaptureRecoveryPicker({ records, onRestore, onClose }: {
  records: NativeCaptureRecoveryRecord[];
  onRestore: (record: NativeCaptureRecoveryRecord) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState("");
  useEscapeLayer(!busy, "capture-recovery", onClose);
  return <section className="vault-template-dialog" role="dialog" aria-modal="true" aria-label="Recover captures">
    <header><h2>Recover captures</h2><button disabled={!!busy} onClick={onClose}>Close</button></header>
    <p>These recovery copies belong to this workspace and account. Restore opens the draft for review. It does not save a new item.</p>
    {!records.length && <p>No capture recovery copies are available.</p>}
    {records.map(record => <div key={record.id}>
      <strong>{record.snapshot.title || record.snapshot.text.split(/\r?\n/)[0].slice(0, 100) || "Untitled capture"}</strong>
      <p>{record.snapshot.folder || "Workspace root"}{record.created ? " · Item already created" : " · Draft recovery copy"}</p>
      <button disabled={!!busy} onClick={() => { setBusy(record.id); setError(""); void onRestore(record).catch(reason => setError(reason instanceof Error ? reason.message : "The recovery copy could not be opened.")).finally(() => setBusy(null)); }}>{busy === record.id ? "Restoring…" : record.created ? "Open captured item" : "Restore draft"}</button>
    </div>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
