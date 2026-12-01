import { useEffect, useId, useRef, useState } from "react";
import { VaultError, vaultRequest } from "./bridge";

type Rule = { scope: "workspace" | "notebook"; folderPath: string | null; text: string | null; revision: string };
type MemoryPreference = { accountEnabled: boolean; paused: boolean; revision: string | null };
type ConnectionSummary = { name: string; status: string; recallAt: string | null };
type Rules = { local: Rule | null; inherited: Rule | null; effective: Rule | null; memory?: MemoryPreference; connections?: ConnectionSummary[]; lastNotebookRecall?: string | null };
type Scope = "notebook" | "workspace";
type Undo = { scope: Scope; text: string | null; expectedRevision: string };
const MAX_INSTRUCTION = 4000;
const EXAMPLE_INSTRUCTION = "When marking a release check as passed, link to the verification receipt.";

export function NotebookInstructions({ folder, notebookLabel, available, correction, onUseOnce, onClose, agentPanel }: {
  folder?: string;
  notebookLabel?: string;
  available: boolean;
  agentPanel?: boolean;
  correction?: string;
  onUseOnce?: (text: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const titleId = useId();
  const [scope, setScope] = useState<Scope>(folder ? "notebook" : "workspace");
  const [rules, setRules] = useState<Rules | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [once, setOnce] = useState(correction ?? "");
  const [preview, setPreview] = useState(false);
  const [writing, setWriting] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [focusEditor, setFocusEditor] = useState(false);
  const [choice, setChoice] = useState<"once" | "standing">(correction !== undefined && onUseOnce ? "once" : "standing");
  const target = scope === "notebook" ? folder : undefined;
  const params = target ? { folderPath: target } : {};
  const destination = scope === "notebook" ? notebookLabel ?? "This notebook" : "Account default";

  useEffect(() => {
    const element = dialog.current;
    const focus = document.activeElement;
    element?.showModal();
    const active = new AbortController();
    lifetime.current = active;
    return () => {
      active.abort();
      element?.close();
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus();
    };
  }, []);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    void vaultRequest<Rules>("notebookInstructionsRead", target ? { folderPath: target, ...(agentPanel && { connections: true }) } : {}, controller.signal)
      .then(result => { if (!controller.signal.aborted) setRules(result); })
      .catch(reason => { if (!controller.signal.aborted) setError(readError(reason)); });
    return () => controller.abort();
  }, [available, target, retry, agentPanel]);

  useEffect(() => {
    if (!focusEditor || !editor.current) return;
    editor.current.focus();
    setFocusEditor(false);
  }, [focusEditor, rules, preview]);

  const review = (next: Scope) => {
    setChoice("standing");
    setDraft(null);
    setPreview(false);
    setNotice("");
    if (scope !== next) {
      setRules(null);
      setError("");
      setScope(next);
    }
  };
  const openSource = (source: Scope) => {
    if (source !== scope) review(source);
    setFocusEditor(true);
  };
  const initialDraft = correction === undefined ? rules?.effective?.text ?? ""
    : [rules?.local?.text ?? rules?.effective?.text, correction].filter(Boolean).join("\n\n");
  const proposed = draft ?? initialDraft;
  const previousText = rules?.local?.text ?? null;
  const effective = rules?.effective;
  const memory = rules?.memory;

  const save = async (text: string | null, undoing = false) => {
    if (!rules || writing) return;
    const signal = lifetime.current?.signal;
    setWriting(true);
    setError("");
    setNotice("");
    try {
      const revision = undoing ? undo?.expectedRevision : rules.local?.revision ?? null;
      const next = await vaultRequest<Rules>("notebookInstructionsSave", { ...params, text, expectedRevision: revision }, signal);
      if (signal?.aborted) return;
      setRules(current => ({ ...next, connections: current?.connections, lastNotebookRecall: current?.lastNotebookRecall }));
      setDraft(next.local?.text ?? "");
      setPreview(false);
      setUndo(undoing || !next.local ? null : { scope, text: previousText, expectedRevision: next.local.revision });
      setNotice(undoing ? "Previous instruction restored." : text === null ? target ? "Notebook override disabled." : "Account default cleared." : "Instruction saved.");
    } catch (reason) {
      if (signal?.aborted) return;
      setError(readError(reason));
      if (reason instanceof VaultError && (reason.code === "409" || reason.code === "conflict")) {
        setRules(null);
        setUndo(null);
        setPreview(false);
        setRetry(value => value + 1);
      }
    } finally {
      if (!signal?.aborted) setWriting(false);
    }
  };

  const saveMemory = async (memory: MemoryPreference) => {
    if (!target || !rules || writing) return;
    const signal = lifetime.current?.signal;
    setWriting(true);
    setError("");
    setNotice("");
    try {
      const next = await vaultRequest<MemoryPreference>("notebookMemorySave", {
        folderPath: target, memoryPaused: !memory.paused, expectedRevision: memory.revision,
      }, signal);
      if (!signal?.aborted) setRules(current => current && { ...current, memory: next });
    } catch (reason) {
      if (signal?.aborted) return;
      setError(readError(reason));
      setRetry(value => value + 1);
    } finally {
      if (!signal?.aborted) setWriting(false);
    }
  };

  return <dialog ref={dialog} className="vault-notebook-instructions" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!writing) onClose(); }}>
    <header><h2 id={titleId}>{agentPanel ? "Notebook agents" : "Agent instructions"}</h2><button type="button" disabled={writing} onClick={onClose}>Close</button></header>
    {folder && <p>{notebookLabel ?? folder}</p>}
    {correction !== undefined && <div className="vault-instruction-actions">
      {onUseOnce && <button type="button" aria-pressed={choice === "once"} disabled={writing} onClick={() => setChoice("once")}>Use this time</button>}
      {available && folder && <button type="button" aria-pressed={choice === "standing" && scope === "notebook"} disabled={writing} onClick={() => review("notebook")}>Save for this notebook</button>}
      {available && <button type="button" aria-pressed={choice === "standing" && scope === "workspace"} disabled={writing} onClick={() => review("workspace")}>Set account default</button>}
    </div>}
    {!available && <p>Standing instructions require a connected TextText workspace you own.</p>}
    {choice === "once" && onUseOnce && <div className="vault-instruction-field">
      <label>Instruction for this request<textarea value={once} maxLength={MAX_INSTRUCTION} rows={4} onChange={event => setOnce(event.currentTarget.value)} /></label>
      {once.length > MAX_INSTRUCTION && <p>Keep the instruction to 4,000 characters.</p>}
      <p>This sends the instruction to the current assistant conversation.</p>
      <button type="button" className="vault-primary-action" disabled={!once.trim() || once.length > MAX_INSTRUCTION} onClick={() => onUseOnce(once.trim())}>Send once</button>
    </div>}
    {available && choice === "standing" && <>
      {!rules && !error && <p role="status">Loading instructions…</p>}
      {!rules && error && <button type="button" onClick={() => { setError(""); setRetry(value => value + 1); }}>Reload instructions</button>}
      {rules && <>
        {agentPanel && target && <section aria-label="Account agent connections">
          <h3>Account agent connections</h3>
          {rules.connections?.length ? <ul>{rules.connections.map((connection, index) => <li key={index}>
            <strong>{connection.name}</strong> · {connection.status}
            <div>Last confirmed account recall {connection.recallAt
              ? <time dateTime={connection.recallAt}>{new Date(connection.recallAt).toLocaleString()}</time>
              : "none yet"}</div>
          </li>)}</ul> : <p>No account agent connections reported.</p>}
        </section>}
        <section aria-label="Effective instructions">
          <h3>Effective instructions</h3>
          {!memory && <p>Enable project memory to use standing instructions automatically with supported agents.</p>}
          {effective?.text ? <>
            <p>{effective.scope === "notebook" ? "Source · This notebook" : target ? "Source · Inherited from account default" : "Source · Account default"}</p>
            <div className="vault-instruction-text">{effective.text}</div>
            {correction === undefined && !preview && <button type="button" disabled={writing}
              onClick={() => openSource(effective.scope)}>{effective.scope === "notebook" ? "Open notebook rule" : "Open account default rule"}</button>}
          </> : <p>No standing instruction has been set.</p>}
          {rules.local?.text && rules.inherited?.text && <details>
            <summary>Inherited account default</summary>
            <div className="vault-instruction-text">{rules.inherited.text}</div>
            {correction === undefined && !preview && <button type="button" disabled={writing} onClick={() => openSource("workspace")}>Open account default rule</button>}
          </details>}
        </section>
        {correction === undefined && memory && <section aria-label="Notebook memory">
          <h3>Notebook memory</h3>
          {agentPanel && <p>Last confirmed notebook recall {rules.lastNotebookRecall
            ? <time dateTime={rules.lastNotebookRecall}>{new Date(rules.lastNotebookRecall).toLocaleString()}</time>
            : "none yet"}</p>}
          <p role="status">{memory.paused ? "This notebook saves only when asked." : memory.accountEnabled
            ? "This notebook follows your account's automatic memory setting." : "Automatic memory is off for your account."}</p>
          <button type="button" disabled={writing} onClick={() => void saveMemory(memory)}>
            {memory.paused ? "Follow account setting" : "Save only when asked"}
          </button>
        </section>}
        {notice && <p role="status">{notice}</p>}
        {undo?.scope === scope && <button type="button" disabled={writing} onClick={() => void save(undo.text, true)}>Undo last change</button>}
        {preview ? <section aria-label="Instruction changes">
          <h3>Review changes</h3>
          <p>Destination · {destination}</p>
          <div className="vault-instruction-diff">
            <div><strong>Before</strong><div className="vault-instruction-text">{previousText ?? (target && rules.inherited?.text ? "Inherited from account default" : "No instruction")}</div></div>
            <div><strong>After</strong><div className="vault-instruction-text">{proposed.trim() || (target ? rules.inherited?.text ?? "No instruction" : "No instruction")}</div></div>
          </div>
          <div className="vault-instruction-actions">
            <button type="button" disabled={writing} onClick={() => setPreview(false)}>Back to editing</button>
            <button className="vault-primary-action" type="button" disabled={writing} onClick={() => void save(proposed.trim() || null)}>{writing ? "Saving…" : target ? "Save for this notebook" : "Set account default"}</button>
          </div>
        </section> : <div className="vault-instruction-field">
          <label>{target ? rules.local?.text ? "Revise notebook instruction" : "New notebook instruction" : "Account default instruction"}
            <textarea ref={editor} value={proposed} disabled={writing} maxLength={MAX_INSTRUCTION} rows={5} onChange={event => setDraft(event.currentTarget.value)} />
          </label>
          {proposed.length > MAX_INSTRUCTION && <p>Keep the proposed instruction to 4,000 characters.</p>}
          {target && !rules.local?.text && rules.inherited?.text && <p>Saving here overrides the account default in this notebook.</p>}
          <div className="vault-instruction-actions">
            <button type="button" disabled={writing || proposed.length > MAX_INSTRUCTION || !proposed.trim() || proposed.trim() === previousText} onClick={() => setPreview(true)}>Review changes</button>
            {rules.local?.text && <button type="button" disabled={writing} onClick={() => { setDraft(""); setPreview(true); }}>{target ? "Disable notebook override" : "Clear account default"}</button>}
            {correction === undefined && !effective && !proposed && <button type="button" disabled={writing}
              onClick={() => { setDraft(EXAMPLE_INSTRUCTION); setFocusEditor(true); }}>Use example</button>}
            {correction === undefined && folder && (scope === "workspace" || !rules.inherited?.text) && <button type="button" disabled={writing} onClick={() => review(scope === "notebook" ? "workspace" : "notebook")}>{scope === "notebook" ? "Manage account default" : "Return to notebook"}</button>}
          </div>
        </div>}
      </>}
      {error && <p role="alert">{error}</p>}
    </>}
    {correction === undefined && <nav className="vault-instruction-help" aria-label="Agent setup and guides">
      <a href="https://texttext.app/docs/ai#local-agent" target="_blank" rel="noreferrer">Agent skills guide</a>
      <a href="https://texttext.app/connect#codex-skill-check" target="_blank" rel="noreferrer">Check TextText skills in Codex</a>
      <a href="https://texttext.app/connect#connect-native-cli" target="_blank" rel="noreferrer">Set up an agent</a>
    </nav>}
  </dialog>;
}

function readError(reason: unknown) {
  return reason instanceof Error ? reason.message : "Agent instructions are unavailable.";
}
