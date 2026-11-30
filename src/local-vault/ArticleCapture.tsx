import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DocumentSnapshot } from "@/lib/documents/model";
import { applyArticleCapture, applyLinkedPageCapture, articleSource, isLinkPlaceholder, linkedPageSources, type ArticleCapture as CaptureResult } from "@/lib/vault/article-capture";
import { DocumentRenderer } from "@/components/document/DocumentRenderer";
import { BUILTIN_TEMPLATES } from "@/lib/presentation/templates";
import { vaultRequest } from "./bridge";

export function SavedArticleSource({ document }: { document: DocumentSnapshot }) {
  const source = articleSource(document);
  const captured = document.content.fields.capturedSourceBody;
  if (!source || typeof captured !== "string" || !captured.trim()) return null;
  return <aside className="vault-article" aria-label="Article source">
    <a href={source} target="_blank" rel="noopener noreferrer">Open original ↗</a>
    {captured !== document.content.body && <details><summary>Captured source</summary>
      <div className="tt-prose"><ReactMarkdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]}>{captured}</ReactMarkdown></div>
    </details>}
  </aside>;
}

const unconfirmedSave = "The page was captured, but its save could not be confirmed. Keep this note open and retry saving.";

export function ArticleCapture({ document, readCurrent, update, beforeCapture, saveCapture, onMediaPending, onCapturePending, allowLinkedPage = false }: {
  document: DocumentSnapshot;
  readCurrent: () => DocumentSnapshot;
  update: (transform: (current: DocumentSnapshot) => DocumentSnapshot) => void;
  beforeCapture: () => Promise<boolean>;
  saveCapture: () => Promise<DocumentSnapshot | null>;
  onMediaPending?: () => void;
  allowLinkedPage?: boolean;
  onCapturePending?: (pending: boolean) => void;
}) {
  const source = articleSource(document);
  const links = useMemo(() => allowLinkedPage && !source ? linkedPageSources(document.content.body) : [], [allowLinkedPage, document.content.body, source]);
  const [selectedLink, setSelectedLink] = useState("");
  const active = useRef(true), running = useRef(false), attempted = useRef(false);
  const pending = useRef<{ result: CaptureResult; applied: boolean } | null>(null);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");

  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const capture = useCallback(async (linkedPage?: string) => {
    if (running.current) return;
    running.current = true; onCapturePending?.(true); setBusy(true); setNotice("");
    let base: DocumentSnapshot | undefined;
    try {
      if (!pending.current) {
        if (!await beforeCapture()) throw new Error("Save or resolve the current note before capturing a page.");
        if (!active.current) return;
        base = structuredClone(readCurrent());
        const sourceURL = linkedPage ?? articleSource(base);
        if (linkedPage && (articleSource(base) || !linkedPageSources(base.content.body).includes(linkedPage))) {
          throw new Error("The selected link changed. Choose a current link to try again.");
        }
        if (!sourceURL) throw new Error("This item no longer has a source link.");
        const result = await vaultRequest<CaptureResult>("extractArticle", { sourceURL });
        if (!active.current) return;
        let applied = false;
        if (result.sourceURL !== sourceURL) throw new Error("The captured page did not match the selected link.");
        update((current) => {
          const merged = linkedPage ? applyLinkedPageCapture(current, base!, result) : applyArticleCapture(current, base!, result);
          applied = merged.appliedToBody;
          return merged.document;
        });
        pending.current = { result, applied };
      }
      const { result, applied } = pending.current;
      const saved = await saveCapture();
      if (!active.current) return;
      if (!saved || articleSource(saved) !== result.sourceURL ||
          saved.content.fields.capturedAt !== result.capturedAt ||
          saved.content.fields.capturedSourceBody !== result.markdown) {
        throw new Error(unconfirmedSave);
      }
      pending.current = null;
      if (result.media?.length) onMediaPending?.();
      setNotice(applied ? "Article captured. Your original link is retained." : "Source captured separately. Your writing is unchanged.");
    } catch (error) {
      if (!active.current) return;
      // Persist the failure so reopening does not start an automatic retry loop.
      if (!pending.current && !linkedPage && base && articleSource(readCurrent()) === articleSource(base) &&
        readCurrent().content.fields.capturedAt === base.content.fields.capturedAt &&
        readCurrent().content.fields.capturedSourceBody === base.content.fields.capturedSourceBody) {
        try { update((current) => ({ ...current, content: { ...current.content, fields: { ...current.content.fields, captureStatus: "failed" } } })); } catch { /* Keep unresolved file conflicts intact. */ }
      }
      setNotice(pending.current
        ? unconfirmedSave
        : error instanceof Error ? error.message : "Could not capture the article. Your link is saved.");
    } finally { running.current = false; onCapturePending?.(false); if (active.current) setBusy(false); }
  }, [beforeCapture, saveCapture, onMediaPending, onCapturePending, readCurrent, update]);
  useEffect(() => {
    let cancelled = false;
    // New links are already durable before this component mounts. Extraction
    // runs once when opened and never polls or blocks writing.
    void Promise.resolve().then(() => {
      const current = readCurrent();
      const status = current.content.fields.captureStatus;
      if (!cancelled && !attempted.current && source && (status === undefined || status === "pending") && current.content.fields.capturePreservesBody !== true && isLinkPlaceholder(current.content.body, source)) {
        attempted.current = true; void capture();
      }
    });
    return () => { cancelled = true; };
  }, [source, capture, readCurrent]);
  if (!source) {
    if (!links.length && !notice) return null;
    const choice = links.length === 1 ? links[0] : links.includes(selectedLink) ? selectedLink : "";
    return <aside className="vault-article" aria-label="Save a linked page">
      <div className="vault-linked-page-actions">{links.length > 1 && <label>Linked page <select disabled={busy} value={choice} onChange={event => setSelectedLink(event.target.value)}>
        <option value="">Choose a link</option>
        {links.map(link => <option key={link} value={link}>{link}</option>)}
      </select></label>}
      {links.length > 0 && <button type="button" disabled={busy || !choice} onClick={() => void capture(choice)}>{busy ? "Saving linked page…" : "Save linked page"}</button>}</div>
      {notice && <p role="status">{notice}</p>}
    </aside>;
  }
  const captured = document.content.fields.capturedSourceBody;
  const sourceTemplate = BUILTIN_TEMPLATES.find((template) => template.id === "texttext.article")!;
  return <aside className="vault-article" aria-label="Article source">
    <div><a href={source} target="_blank" rel="noopener noreferrer">Open original ↗</a>
      <button disabled={busy} onClick={() => void capture()}>{busy ? "Saving article…" : pending.current ? "Retry saving page" : captured ? "Refresh article" : "Read article"}</button></div>
    {(notice || document.content.fields.captureStatus === "failed") && <p role="status">{notice || "The article could not be captured. Your link is saved; retry when ready."}</p>}
    {typeof captured === "string" && captured !== document.content.body && <details><summary>Captured source</summary><DocumentRenderer documentId="vault-captured-source" document={{ ...document, content: { ...document.content, body: captured, fields: { sourceUrl: source } }, presentation: { ...document.presentation, template: { id: sourceTemplate.id, version: sourceTemplate.version } } }} template={sourceTemplate} /></details>}
    <details><summary>Your notes</summary><textarea aria-label="Your article notes" value={String(document.content.fields.commentary ?? "")} onChange={(event) => {
      const value = event.target.value;
      update((current) => ({ ...current, content: { ...current.content, fields: { ...current.content.fields, commentary: value } } }));
    }} /></details>
  </aside>;
}
