import { ADOPTED_BOARD_NOTE_ID, STANDARD_BOARD_ID } from "@/lib/presentation/agent-folder-view";
import { matchesPortableFolderDesign } from "./folder-view";
import { isDecisionTemplate } from "@/lib/documents/decision-supersession";
import { DecisionHistory, hasDecisionReplacement, type DecisionActions } from "./DecisionHistory";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { FIELD_PREFIX } from "@/lib/documents/collection-query";
import type { TemplateDefinition } from "@/lib/presentation/schema";
import { collectionBoardGroups } from "@/lib/presentation/collection-layout";
import { statusWorkflowOptions } from "@/lib/presentation/workflow";
import type { VaultItem } from "./bridge";
import type { FolderPreview } from "./folder-collection";
import type { BoardMove, BoardMoveOutcome, QueryBoard } from "./board-move";

export function VaultTaskBoard({ items, previews, template, busy, onOpen, onMove, decisionActions, standardBoard }: {
  items: readonly VaultItem[];
  previews: Record<string, FolderPreview>;
  template: TemplateDefinition;
  busy: boolean;
  onOpen: (path: string) => void;
  onMove?: (move: BoardMove) => Promise<BoardMoveOutcome>;
  decisionActions?: DecisionActions;
  standardBoard?: { adoptViewHash?: string; queryBoard?: QueryBoard };
}) {
  const drag = useRef<string | null>(null);
  const pending = useRef(false);
  const selects = useRef(new Map<string, HTMLSelectElement>());
  const focusAfterMove = useRef<{ path: string; value: string } | null>(null);
  const [history, setHistory] = useState<{ id: string; title: string } | null>(null);
  const historyId = useId();
  const historyTitle = useRef<HTMLHeadingElement>(null);
  const historyTrigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => { if (history) historyTitle.current?.focus(); }, [history]);
  const [moving, setMoving] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  useLayoutEffect(() => {
    const target = focusAfterMove.current;
    const select = target && selects.current.get(target.path);
    if (!target || moving) return;
    if (feedback?.error || select?.value === target.value) {
      focusAfterMove.current = null;
      if (document.activeElement === document.body) select?.focus();
    }
  }, [feedback, moving, previews]);
  const fieldId = template.collection.groupBy?.slice(FIELD_PREFIX.length);
  const field = template.fields.find(entry => entry.id === fieldId);
  if (field?.type !== "enum") return null;
  const rows = items.map(item => {
    const preview = previews[item.path];
    const document = preview?.document;
    const reference = document?.presentation.template;
    const complete = preview?.incompleteFields
      ? !preview.incompleteFields.some(key => key === "*" || key === `${FIELD_PREFIX}${field.id}`)
      : !preview?.metadataTruncated;
    const matching = reference && (reference.id === template.id && reference.version === template.version ||
      standardBoard && template.id === STANDARD_BOARD_ID && field.id === "status" && reference.id === ADOPTED_BOARD_NOTE_ID ||
      matchesPortableFolderDesign(template, reference, preview?.templateJSON));
    const adoptViewHash = standardBoard?.adoptViewHash;
    const adopt = adoptViewHash && template.id === STANDARD_BOARD_ID && reference?.id === "texttext.note" &&
      document && !["status", "texttextFolderView", "texttextRecordType"].some(key => Object.hasOwn(document.content.fields, key))
      ? adoptViewHash : undefined;
    const fields = matching && complete
      ? document?.content.fields ?? {} : {};
    const value = fields[field.id];
    const destinations = (adopt ? field.options : statusWorkflowOptions(field, value)?.next ?? field.options)
      .filter(option => option.value !== value);
    const decision = Boolean(reference && isDecisionTemplate(reference.id,
      matching ? { ...template, id: reference.id } : undefined));
    const archived = decision && hasDecisionReplacement(document?.content.fields.supersededBy) &&
      !preview?.incompleteFields?.some(key => key === "*" || key === `${FIELD_PREFIX}supersededBy`);
    return { item, reference, decision, archived, title: preview?.title || item.title || item.path.split("/").at(-1) || "Untitled", fields,
      editable: Boolean(!archived && onMove && item.itemId && item.canEditContent && (matching || adopt) && complete && (typeof value === "string" || value == null)),
      adopt, destinations, value: typeof value === "string" ? value : null };
  });
  const groups = collectionBoardGroups(rows.filter(row => !row.archived), template.collection, template.fields);
  if (!groups) return null;
  const move = async (path: string, value: string) => {
    const row = rows.find(row => row.item.path === path);
    const option = row?.destinations.find(option => option.value === value);
    if (busy || pending.current || !onMove || !row?.editable || !row.item.itemId || !row.reference || !option || value === row.value) return;
    pending.current = true;
    setMoving(true);
    setFeedback(null);
    try {
      const outcome = await onMove({ path, itemId: row.item.itemId, template: row.reference, field: field.id, from: row.value, to: value,
        ...(row.adopt && { adoptViewHash: row.adopt, ...(standardBoard?.queryBoard && { queryBoard: standardBoard.queryBoard }) }) });
      const text = outcome === "local"
        ? `${row.title} moved to ${option.label} on this device. Sync is pending.`
        : `${row.title} moved to ${option.label}.`;
      setFeedback({ error: false, text });
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : "Could not move this task." });
    } finally { pending.current = false; setMoving(false); }
  };
  const columns = [
    ...groups.columns.map(column => ({ ...column, key: column.value, target: column.value })),
    ...(rows.some(row => row.archived) ? [{ key: "superseded", label: "Superseded", target: null, items: rows.filter(row => row.archived) }] : []),
    ...(groups.unsorted.length ? [{ key: "unsorted", label: "Unsorted", target: null, items: groups.unsorted }] : []),
  ];

  return <>
    {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    {decisionActions && history && items.some(item => item.itemId === history.id) && <section
      className="vault-board-decision-history" id={historyId} aria-labelledby={`${historyId}-title`}>
      <h4 id={`${historyId}-title`} ref={historyTitle} tabIndex={-1}>Decision history for {history.title}</h4>
      <button type="button" onClick={() => { setHistory(null); historyTrigger.current?.focus(); }}>Close decision history</button>
      <DecisionHistory key={history.id} itemId={history.id} actions={decisionActions} disabled={busy || moving} expanded />
    </section>}
    <div className="vault-task-board" role="group" aria-label={template.name} aria-busy={moving}>
      {columns.map(column => (
        <section key={column.target === null ? column.key : `status:${column.key}`} aria-label={column.label}
          onDragOver={event => {
            if (column.target === null || moving || busy ||
              !rows.find(row => row.item.path === drag.current)?.destinations.some(option => option.value === column.target)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }}
          onDrop={event => {
            const path = drag.current;
            drag.current = null;
            if (column.target === null || !path) return;
            event.preventDefault();
            void move(path, column.target);
          }}>
          <h4>{column.label}</h4>
          <ul>{column.items.map(row => {
            const itemId = row.item.itemId;
            const knownValue = field.options.some(option => option.value === row.value) ? row.value! : "";
            return <li key={row.item.path} draggable={row.editable && row.destinations.length > 0 && !busy && !moving}
              onDragStart={event => {
                if (!row.editable || busy || pending.current) { event.preventDefault(); return; }
                drag.current = row.item.path;
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("application/x-texttext-board-task", "move");
              }}
              onDragEnd={() => { drag.current = null; }}>
              <button type="button" disabled={busy} onClick={() => onOpen(row.item.path)}>{row.title}</button>
              {row.editable && <select aria-label={`${field.label} for ${row.title}`} value={knownValue}
                ref={element => { if (element) selects.current.set(row.item.path, element); else selects.current.delete(row.item.path); }}
                disabled={busy || moving || row.destinations.length === 0} onChange={event => {
                  if (busy || pending.current) return;
                  const value = event.currentTarget.value;
                  focusAfterMove.current = { path: row.item.path, value };
                  void move(row.item.path, value);
                }}>
                {!knownValue && <option value="" disabled>Choose {field.label.toLowerCase()}</option>}
                {knownValue && <option value={knownValue}>{field.options.find(option => option.value === knownValue)?.label}</option>}
                {row.destinations.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>}
              {decisionActions && row.decision && itemId && <button type="button" disabled={busy || moving}
                aria-expanded={history?.id === itemId} aria-controls={history?.id === itemId ? historyId : undefined}
                onClick={event => {
                  historyTrigger.current = event.currentTarget;
                  setHistory({ id: itemId, title: row.title });
                }}>Decision history</button>}
            </li>;
          })}</ul>
        </section>
      ))}
    </div>
  </>;
}
