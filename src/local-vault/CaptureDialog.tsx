import { useEffect, useRef, useState } from "react";
import { useEscapeLayer } from "./LocalKeyboard";

export function captureInput(text: string, title: string) {
  const body = text.trim();
  if (!body) throw new Error("Paste a link or write a note first.");
  let sourceURL: string | undefined;
  const bareAddress = /^(?:localhost(?::\d+)?|(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+(?::\d+)?)(?:[/?#]\S*)?$/iu.test(body);
  if (/^https?:\/\/\S+$/i.test(body) || bareAddress) {
    const url = new URL(bareAddress ? `https://${body}` : body);
    if (url.username || url.password) throw new Error("Remove the username or password from this link before saving it.");
    sourceURL = url.href;
  }
  return { title: title.trim() || (sourceURL ? new URL(sourceURL).hostname : body.split("\n")[0].slice(0, 100)), body: sourceURL ?? body,
    kind: sourceURL ? "bookmark" : "note", ...(sourceURL ? { sourceURL } : {}) };
}

export type RawCaptureInput = { text: string; title: string };

export function CaptureDialog({ onClose, onCancel, onSave, beforeSave, bookmarkOnly = false, initialText = "", initialTitle = "", onDirtyChange, onRawChange, recoveryStatus }: {
  onClose: () => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
  onSave: (input: ReturnType<typeof captureInput>) => Promise<void>;
  beforeSave?: (raw: RawCaptureInput) => Promise<void>;
  bookmarkOnly?: boolean;
  initialText?: string;
  initialTitle?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onRawChange?: (raw: RawCaptureInput) => void;
  recoveryStatus?: string;
}) {
  const [text, setText] = useState(initialText);
  const [title, setTitle] = useState(initialTitle);
  const rawRef = useRef({ text: initialText, title: initialTitle });
  const rawCallback = useRef(onRawChange); rawCallback.current = onRawChange;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { const raw = rawRef.current; onDirtyChange?.(raw.text.length > 0 || raw.title.length > 0); }, [onDirtyChange]);
  useEffect(() => { rawCallback.current?.(rawRef.current); }, []);
  const changeRaw = (nextText: string, nextTitle: string) => {
    rawRef.current = { text: nextText, title: nextTitle };
    setText(nextText); setTitle(nextTitle);
    onDirtyChange?.(nextText.length > 0 || nextTitle.length > 0);
    onRawChange?.({ text: nextText, title: nextTitle });
  };
  const cancel = async () => {
    if (busy) return;
    setBusy(true); setError("");
    try { await (onCancel ?? onClose)(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not cancel. Your text is still here."); }
    finally { setBusy(false); }
  };
  const pasteLink = async () => {
    try {
      const copied = await navigator.clipboard.readText();
      if (!copied.trim()) throw new Error("Copy a web address first.");
      if (copied.length > 4096) throw new Error("The copied web address is too long.");
      if (!captureInput(copied, "").sourceURL) throw new Error("The copied text is not a web address.");
      changeRaw(copied, title); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not read the clipboard. Paste the link into the field."); }
  };
  useEscapeLayer(!busy, "capture", () => { void cancel(); });
  return <section className="vault-template-dialog vault-capture" role="dialog" aria-modal="true" aria-label={bookmarkOnly ? "Save bookmark" : "Save a link or note"}>
    <header><h2>{bookmarkOnly ? "Save bookmark" : "Save a link or note"}</h2><button disabled={busy} onClick={() => void cancel()}>Cancel</button></header>
    <form onSubmit={(event) => { event.preventDefault(); setBusy(true); setError(""); void (async () => {
      try { const input = captureInput(text, title); if (bookmarkOnly && !input.sourceURL) throw new Error("Enter the web address of the page to save."); await beforeSave?.({ text, title }); await onSave(input); await onClose(); }
      catch (error) { setError(error instanceof Error ? error.message : "Could not save. Your text is still here."); }
      finally { setBusy(false); }
    })(); }}>
      {bookmarkOnly ? <><label>Web address<input autoFocus type="text" inputMode="url" autoCapitalize="none" spellCheck={false} aria-label="Web address" placeholder="Paste a link or enter example.com" disabled={busy} value={text} onChange={(event) => changeRaw(event.target.value, title)} maxLength={4096} /></label><button className="vault-capture-paste" type="button" disabled={busy} onClick={() => void pasteLink()}>Paste copied link</button></> : <label>Link or note<textarea autoFocus aria-label="Link or note" disabled={busy} value={text} onChange={(event) => changeRaw(event.target.value, title)} maxLength={1_000_000} /></label>}
      {bookmarkOnly ? <details open={initialTitle.length > 0 || undefined}><summary>Set a title</summary><label>Title (optional)<input aria-label="Capture title" disabled={busy} value={title} onChange={(event) => changeRaw(text, event.target.value)} maxLength={200} /></label></details>
        : <label>Title (optional)<input aria-label="Capture title" disabled={busy} value={title} onChange={(event) => changeRaw(text, event.target.value)} maxLength={200} /></label>}
      {recoveryStatus && <p role="status">{recoveryStatus}</p>}
      {error && <p role="alert">{error}</p>}
      <button disabled={busy || !text.trim()} type="submit">{busy ? "Saving…" : bookmarkOnly ? "Save bookmark" : "Save to folder"}</button>
    </form>
  </section>;
}
