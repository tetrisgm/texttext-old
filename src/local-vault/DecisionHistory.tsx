import { useEffect, useRef, useState } from "react";
import { vaultRequest } from "./bridge";

import type { DecisionHistory as DecisionHistoryResult, DecisionReference as DecisionLink } from "@/lib/documents/decision-supersession";

export type DecisionActions = {
  open: (itemId: string) => void;
  saved: () => void;
};

function decisionTitle(entry: DecisionLink) {
  return entry.title.trim() || entry.path.split("/").at(-1)?.replace(/\.textpack$/i, "") || "Untitled decision";
}

export function hasDecisionReplacement(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
}

export function DecisionHistory({ itemId, actions, disabled, expanded = false }: { itemId: string; actions: DecisionActions; disabled?: boolean; expanded?: boolean }) {
  const [open, setOpen] = useState(expanded);
  const [history, setHistory] = useState<DecisionHistoryResult | null>(null);
  const [candidateId, setCandidateId] = useState("");
  const [loading, setLoading] = useState(expanded);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: true } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const operation = useRef<{ key: string; id: string } | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void vaultRequest<DecisionHistoryResult>("decisionHistory", { itemId }, controller.signal).then(value => {
      if (!controller.signal.aborted) setHistory(value);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setMessage({ error: true, text: error instanceof Error ? error.message : "Decision history is unavailable." });
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, itemId, attempt]);

  const candidate = history?.candidates.find(entry => entry.id === candidateId);
  const reload = () => {
    setLoading(true);
    setHistory(null);
    setAttempt(value => value + 1);
  };
  const submit = async () => {
    if (!candidate || !history?.canSupersede || pending.current || disabled) return;
    const key = JSON.stringify([candidate.id, candidate.hash, itemId]);
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() };
    pending.current = true;
    setSaving(true);
    setMessage(null);
    try {
      await vaultRequest("supersedeDecision", { itemId: candidate.id, replacementId: itemId,
        hash: candidate.hash, operationId: operation.current.id });
      operation.current = null;
      setCandidateId("");
      setMessage({ text: `Superseded ${decisionTitle(candidate)}.` });
      actions.saved();
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : "The decision could not be replaced." });
    } finally { pending.current = false; setSaving(false); reload(); }
  };
  const link = (entry: DecisionLink) => <button type="button" className="vault-decision-link"
    disabled={disabled || saving} onClick={() => actions.open(entry.id)}>{decisionTitle(entry)}</button>;
  const links = Boolean(history && (history.previous.length || history.next || history.current && history.current.id !== itemId));
  const titleCounts = new Map<string, number>();
  for (const entry of history?.candidates ?? []) {
    const title = decisionTitle(entry);
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const content = <>
    {loading && <p role="status">Loading decision history…</p>}
    {history && <>
      {links && <dl>
        {history.previous.map(predecessor => <div key={predecessor.id}><dt>Replaces</dt><dd>{link(predecessor)}</dd></div>)}
        {history.next && <div><dt>{history.current?.id === history.next.id ? "Superseded by the current decision" : "Superseded by"}</dt><dd>{link(history.next)}</dd></div>}
        {history.current && history.current.id !== itemId && history.current.id !== history.next?.id &&
          <div><dt>Current decision</dt><dd>{link(history.current)}</dd></div>}
      </dl>}
      {!links && <p>No linked decisions yet.</p>}
      {history.current?.id === itemId && history.previous.length > 0 && <p>Current decision</p>}
      {history.canSupersede && history.candidates.length > 0 && <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label>Decision to replace <select value={candidateId} onChange={event => setCandidateId(event.currentTarget.value)}
          disabled={disabled || saving}>
          <option value="">Choose an earlier decision</option>
          {history.candidates.map(entry => <option key={entry.id} value={entry.id}>{decisionTitle(entry)}{(titleCounts.get(decisionTitle(entry)) ?? 0) > 1 ? ` (${entry.path})` : ""}</option>)}
        </select></label>
        <button type="submit" disabled={!candidate || disabled || saving}>{saving ? "Saving…" : "Confirm replacement"}</button>
      </form>}
    </>}
    {message && <p role={message.error ? "alert" : "status"}>{message.text}</p>}
  </>;
  if (expanded) return <div className="vault-decision-history">{content}</div>;
  return <details className="vault-decision-history" onToggle={event => {
    const expanded = event.currentTarget.open;
    setOpen(expanded);
    if (expanded) { setMessage(null); reload(); }
    else setCandidateId("");
  }}>
    <summary>Decision history</summary>
    {content}
  </details>;
}
