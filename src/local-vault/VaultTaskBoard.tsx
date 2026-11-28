import { useLayoutEffect, useRef, useState } from "react";
import { FIELD_PREFIX } from "@/lib/documents/collection-query";
import type { TemplateDefinition } from "@/lib/presentation/schema";
import { collectionBoardGroups } from "@/lib/presentation/collection-layout";
import type { VaultItem } from "./bridge";
import type { FolderPreview } from "./folder-collection";
import type { BoardMove } from "./board-move";

export function VaultTaskBoard({ items, previews, template, busy, onOpen, onMove }: {
  items: readonly VaultItem[];
  previews: Record<string, FolderPreview>;
  template: TemplateDefinition;
  busy: boolean;
  onOpen: (path: string) => void;
  onMove?: (move: BoardMove) => Promise<void>;
}) {
  const drag = useRef<string | null>(null);
  const pending = useRef(false);
  const selects = useRef(new Map<string, HTMLSelectElement>());
  const focusAfterMove = useRef<{ path: string; value: string } | null>(null);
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
    const fields = reference?.id === template.id && reference.version === template.version && complete
      ? document?.content.fields ?? {} : {};
    const value = fields[field.id];
    return { item, title: preview?.title || item.title || item.path.split("/").at(-1) || "Untitled", fields,
      editable: Boolean(onMove && item.itemId && item.canEditContent && reference?.id === template.id &&
        reference.version === template.version && complete && (typeof value === "string" || value == null)),
      value: typeof value === "string" ? value : null };
  });
  const groups = collectionBoardGroups(rows, template.collection, template.fields);
  if (!groups) return null;
  const move = async (path: string, value: string) => {
    const row = rows.find(row => row.item.path === path);
    const option = field.options.find(option => option.value === value);
    if (busy || pending.current || !onMove || !row?.editable || !row.item.itemId || !option || value === row.value) return;
    pending.current = true;
    setMoving(true);
    setFeedback(null);
    try {
      await onMove({ path, itemId: row.item.itemId, template: { id: template.id, version: template.version }, field: field.id, from: row.value, to: value });
      setFeedback({ error: false, text: `${row.title} moved to ${option.label}.` });
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : "Could not move this task." });
    } finally { pending.current = false; setMoving(false); }
  };
  const columns = [
    ...groups.columns.map(column => ({ ...column, key: column.value, target: column.value })),
    ...(groups.unsorted.length ? [{ key: "unsorted", label: "Unsorted", target: null, items: groups.unsorted }] : []),
  ];

  return <>
    {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    <div className="vault-task-board" role="group" aria-label="Task board" aria-busy={moving}>
      {columns.map(column => (
        <section key={column.target === null ? "unsorted" : `status:${column.key}`} aria-label={column.label}
          onDragOver={event => {
            if (column.target === null || !drag.current || moving || busy) return;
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
            const knownValue = field.options.some(option => option.value === row.value) ? row.value! : "";
            return <li key={row.item.path} draggable={row.editable && !busy && !moving}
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
                disabled={busy || moving} onChange={event => {
                  if (busy || pending.current) return;
                  const value = event.currentTarget.value;
                  focusAfterMove.current = { path: row.item.path, value };
                  void move(row.item.path, value);
                }}>
                {!knownValue && <option value="" disabled>Choose {field.label.toLowerCase()}</option>}
                {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>}
            </li>;
          })}</ul>
        </section>
      ))}
    </div>
  </>;
}
