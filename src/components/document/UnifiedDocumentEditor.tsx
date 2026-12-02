"use client";

import { useShortcutLabel } from "@/components/accessibility/useShortcutLabel";
import { DocumentUndoManager, replaceSharedText } from "@/lib/collab/text-transactions";
import { templateExperience } from "@/lib/presentation/templates";
import { NOTE_COLORS, noteColor } from "@/lib/note-colors";

import { dismissOpenDetails } from "@/components/accessibility/keyboard";
import { DocumentHistoryDialog } from "@/components/workspace/DocumentHistoryDialog";
import { StatusAnnouncement } from "@/components/accessibility/StatusAnnouncement";
import { EditorSaveNotice, editorSaveLabel } from "./EditorSaveNotice";
import { NoteIconControl } from "./NoteIconControl";
import { NoteEmojiPicker } from "./NoteEmojiPicker";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChangeEvent,
  CSSProperties,
  KeyboardEvent,
  ReactNode,
  UIEvent,
} from "react";
import * as Y from "yjs";
import {
  activeBodySelection,
  DOCUMENT_REDO_EVENT,
  DOCUMENT_SET_CARET_EVENT,
  DOCUMENT_UNDO_EVENT,
  registerDocumentHistory,
  requestDocumentCaret,
} from "@/lib/document-history-events";
import { setActiveDocumentBody } from "@/lib/document-outline";
import { promoteTab } from "@/lib/workspace/tabs";
import {
  DOCUMENT_REPLACE_EVENT,
  FOCUS_REPLACE_EVENT,
  replaceAllInText,
  requestDocumentReplaceAll,
  type ReplaceRequest,
} from "@/lib/document-replace";
import { Awareness } from "y-protocols/awareness";
import { EpochUndoHistory, captureUndoHistory, caretAfterBodyChange, mapSelection, type CapturedHistory, type HistoryStep } from "@/lib/collab/epoch-adoption";
import { formatArticleDate } from "@/lib/content";
import type { Blog, Post } from "@/lib/content";
import { capturePreReadyDocumentBaseline, capturePreReadyTextBaseline, type PreReadyTextBaseline, applyPreReadyMetadata, applyPreReadyTextOperations, preReadyTextOperations } from "@/lib/collab/pre-ready";
import { acknowledgeRetiredOutboxes, readDocumentRecoveries, CollabProvider, type PresencePeer } from "@/lib/collab/provider";
import {
  keepMaterializationRecovery,
  readMaterializationRecoveries,
  acknowledgeMaterializationRecoveries,
  type MaterializationRecovery,
  type RecoveryReason,
  recoveryHeading,
} from "@/lib/collab/materialization-recovery";
import { ParticipantsRow } from "@/components/workspace/ParticipantsRow";
import { WorkspaceActionBarPortal } from "@/components/workspace/WorkspaceActionBarPortal";
import type { AssistantAgentIdentity } from "@/components/workspace/assistant/agent-identity";
import {
  registerOpenWorkspaceItemDraft,
  setOpenWorkspaceItemSelection,
} from "@/lib/ai/workspace-item-draft";
import {
  applyDocumentBaseline,
  applyDocumentSnapshot,
  documentSnapshotFromYDoc,
  documentRoot,
  documentText,
  hasDocumentSnapshot,
} from "@/lib/collab/document";
import {
  requireDocumentSnapshot,
  type DocumentSnapshot,
} from "@/lib/documents/model";
import { registerLiveDocumentInspector } from "@/lib/documents/live-inspection";
import type { TemplateDefinition } from "@/lib/presentation/schema";
import { DocumentRenderer } from "./DocumentRenderer";
import { noteCardHref } from "@/lib/note-card-links";
import { peerLabelInk } from "@/lib/collab/peer-color";
import { downloadJsonCopy } from "@/lib/native-download";
import { isDecisionTemplate } from "@/lib/documents/decision-supersession";
import { MarkdownSurface } from "./MarkdownSurface";
import { AgentEditReplay, type AgentEditReplaySource } from "./AgentEditReplay";
import { AgentPointers, resolveAgentPointers } from "./AgentPointers";
import type { AgentPointerMarker } from "@/lib/collab/agent-pointer";
import { WorkspaceTypeLibrary } from "./WorkspaceTypeLibrary";
import {
  FieldInput,
  collectBoundFields,
} from "./FieldInput";
import type { WorkspaceReferenceChoice } from "@/lib/presentation/workspace-reference-choices";
import type { DocumentFieldValue } from "@/lib/documents/model";

export type UnifiedEditorCollab = {
  postId: string;
  userName: string;
  color: string;
  canEdit: boolean;
};

type SaveState = "local" | "saving" | "saved" | "offline" | "error" | "unconfirmed";
type EditableField = "title" | "subtitle" | "body";

type RemoteSelection = {
  clientId: number;
  userName: string;
  color: string;
  field: EditableField;
  from: number;
  to: number;
  pointer?: AgentPointerMarker;
};

type RelativeSelectionState = {
  field: EditableField;
  anchor: string;
  head: string;
};

export type EditorImagePasteRequest = {
  files: readonly File[];
  document: DocumentSnapshot;
  selection: { from: number; to: number };
};

export type EditorImagePasteResult = { caret: number } | undefined;

/** A declared conditional title remains owned by its authored render. Only a
 * truly unbound core field receives an editor-only metadata fallback. */
function declaresDocumentBinding(node: unknown, binding: string): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(child => declaresDocumentBinding(child, binding));
  const record = node as Record<string, unknown>;
  return record.bind === binding || Object.values(record).some(child => declaresDocumentBinding(child, binding));
}

/** Swap the live file-relay document in place; see `registerLocalRebind`. */
export type LocalDocumentRebind = (next: Y.Doc, awareness: Awareness) => Promise<void>;

export type UnifiedDocumentEditorProps = {
  /** Local vaults persist through their native file bridge. */
  transport?: "cloud" | "local";
  externalDocument?: DocumentSnapshot;
  /** An authoritative file-relay Y.Doc, owned and persisted by the caller. */
  localDocument?: Y.Doc;
  /** A file-vault session owns awareness beyond edit mode, including reading. */
  localPresence?: { awareness: Awareness; peers: PresencePeer[] };
  /** Start recording replay baselines once the authoritative initial state is visible. */
  agentReplayReady?: boolean;
  /** Live epoch adoption. The owner registers a handle that swaps the bound
   * `localDocument` and awareness without remounting this editor; the
   * returned promise settles once the editor, caret and history are rebound.
   * Registered with null on unmount. */
  registerLocalRebind?: (rebind: LocalDocumentRebind | null) => void;
  /** Resolve embedded assets for rendering without changing canonical Yjs data. */
  resolveDocumentAssets?: (document: DocumentSnapshot) => DocumentSnapshot;
  renderTemplateLibrary?: (props: {
    onApply: (template: TemplateDefinition) => void;
    onClose: () => void;
  }) => ReactNode;
  renderNoteTemplatePicker?: (props: { body: string; onPick: (body: string) => void; onCancel: () => void }) => ReactNode;
  renderNoteCardLinkPicker?: (props: { onPick: (target: { id: string; title: string }) => void; onCancel: () => void }) => ReactNode;
  /** Focus the body when opening a newly created note, including after its optimistic ID is saved. */
  focusNewNote?: boolean;
  focusNewNoteTitle?: boolean;
  /** The control that started local note creation, used to avoid stealing a later focus choice. */
  focusNewNoteOrigin?: HTMLElement | null;
  /** Keep the title or body selection when a just-created local note joins shared editing. */
  focusNewNoteSelection?: { anchor: number; head: number; direction?: "forward" | "backward" | "none" } | null;
  onNewNoteFocusHandled?: () => void;
  canReviewAgentChanges?: boolean;
  activeAgent?: AssistantAgentIdentity | null;
  onOpenAgent?: () => void;
  active?: boolean;
  blog: Blog;
  post: Post;
  template: TemplateDefinition;
  availableTemplates?: readonly TemplateDefinition[];
  referenceChoices?: readonly WorkspaceReferenceChoice[];
  documentReferences?: import("@/lib/presentation/workspace-reference-choices").DocumentReferenceSource;
  onOpenReference?: (id: string) => void;
  collab: UnifiedEditorCollab;
  onDocumentChange?: (document: DocumentSnapshot) => void;
  onMaterialized?: (document: DocumentSnapshot, revision?: number) => void;
  /** Persist image bytes and their document edit in the open TextPack. */
  onPasteImages?: (request: EditorImagePasteRequest) => Promise<EditorImagePasteResult>;
  onDone: () => Promise<void> | void;
  onDelete?: () => Promise<void> | void;
  onChooseTemplate?: () => void;
  onCustomizeDocument?: () => void;
  leadingControls?: ReactNode;
};

/**
 * Overlay pre-ready local edits onto the authoritative remote baseline.
 *
 * Pure and exported so the regression for the clobber sequence is testable
 * without React: a remote update arriving while the provider started used to
 * overwrite the only copy of a just-typed edit, and this merge then compared
 * the clobbered state against `initial` and concluded there was nothing to
 * keep. The caller now hands this function the pre-ready LEDGER, which remote
 * updates never touch. Returns null when local made no changes worth keeping.
 */
export function overlayPreReadyEdits(
  localBeforeReady: DocumentSnapshot,
  initial: DocumentSnapshot,
  remote: DocumentSnapshot,
): DocumentSnapshot | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // A key changed on both sides uses the explicit local value, including a
  // deletion. Unchanged keys always follow remote. Collections without entry
  // IDs (row-valued fields) remain atomic at their field key.
  const mergeMap = <T,>(local: Record<string, T>, base: Record<string, T>, current: Record<string, T>) => {
    const merged = { ...current };
    for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
      if (same(local[key], base[key])) continue;
      if (Object.hasOwn(local, key)) merged[key] = local[key];
      else delete merged[key];
    }
    return merged;
  };
  const mergeEntries = <T,>(local: T[], base: T[], current: T[], key: (value: T) => string) => {
    if (same(local, base)) return current;
    const byKey = (values: T[]) => Object.fromEntries(values.map((value) => [key(value), value]));
    const merged = mergeMap(byKey(local), byKey(base), byKey(current));
    // Keep remote order, then append locally added entries. A reorder alone
    // cannot delete remote entries or recreate entries deleted by a peer.
    return [...new Set([...current.map(key), ...local.map(key)])]
      .filter((id) => Object.hasOwn(merged, id)).map((id) => merged[id]);
  };
  const result: DocumentSnapshot = {
    ...remote,
    content: {
      ...remote.content,
      fields: mergeMap(localBeforeReady.content.fields, initial.content.fields, remote.content.fields),
      assets: mergeEntries(localBeforeReady.content.assets, initial.content.assets, remote.content.assets, (asset) => asset.id),
      tags: mergeEntries(localBeforeReady.content.tags, initial.content.tags, remote.content.tags, (tag) => tag),
    },
    presentation: {
      template: same(localBeforeReady.presentation.template, initial.presentation.template)
        ? remote.presentation.template : localBeforeReady.presentation.template,
      theme: mergeMap(localBeforeReady.presentation.theme, initial.presentation.theme, remote.presentation.theme),
    },
  };
  return same(result, remote) ? null : result;
}

function bytesToBase64(bytes: Uint8Array): string {
  // Chunked fromCharCode: the one-char-at-a-time loop built the binary
  // string with one allocation per byte, megabytes of GC churn per save of a
  // large document.
  let binary = "";
  const CHUNK = 0x8000;
  for (let index = 0; index < bytes.length; index += CHUNK) {
    binary += String.fromCharCode(
      ...bytes.subarray(index, Math.min(index + CHUNK, bytes.length)),
    );
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Mirror of one Y.Text's current string, maintained so the per-keystroke
 * replaceYText need not walk the whole CRDT (Y.Text.toString() is O(document)
 * and was a per-keystroke cost at large bodies). `applying` marks the update
 * events replaceYText itself causes; every other update to the doc must
 * invalidate the mirror (see the doc-level subscription in the editor).
 */
type YTextMirror = { value?: string; applying: boolean };
type TextReplacement = { from: number; to: number; insert: string };

function replaceYText(
  target: Y.Text,
  value: string,
  origin: unknown,
  mirror?: YTextMirror,
  range?: TextReplacement,
): void {
  const current = mirror?.value ?? target.toString();
  if (current === value) {
    if (mirror) mirror.value = value;
    return;
  }
  // Blockwise prefix/suffix scans: slice comparison is a memcmp, where the
  // per-character loop walked a multi-megabyte body one char per iteration on
  // every keystroke. The per-char step only runs inside the one block that
  // straddles the edit.
  const BLOCK = 2048;
  let prefix = 0;
  // A selected replacement must delete the entire original range. Reusing
  // common characters inside that range lets a concurrent delete remove
  // pieces of the user's newly inserted text.
  const exact = range && current.slice(0, range.from) + range.insert + current.slice(range.to) === value;
  const sharedLength = exact ? range.from : Math.min(current.length, value.length);
  while (prefix < sharedLength) {
    const step = Math.min(BLOCK, sharedLength - prefix);
    if (
      step > 16 &&
      current.slice(prefix, prefix + step) === value.slice(prefix, prefix + step)
    ) {
      prefix += step;
      continue;
    }
    if (current[prefix] === value[prefix]) {
      prefix += 1;
      continue;
    }
    break;
  }
  let currentSuffix = current.length;
  let valueSuffix = value.length;
  const suffixFloor = exact ? range.to : prefix;
  while (currentSuffix > suffixFloor && valueSuffix > prefix) {
    const step = Math.min(BLOCK, currentSuffix - suffixFloor, valueSuffix - prefix);
    if (
      step > 16 &&
      current.slice(currentSuffix - step, currentSuffix) ===
        value.slice(valueSuffix - step, valueSuffix)
    ) {
      currentSuffix -= step;
      valueSuffix -= step;
      continue;
    }
    if (current[currentSuffix - 1] === value[valueSuffix - 1]) {
      currentSuffix -= 1;
      valueSuffix -= 1;
      continue;
    }
    break;
  }
  if (mirror) mirror.applying = true;
  try {
    replaceSharedText(target, prefix, currentSuffix - prefix, value.slice(prefix, valueSuffix), origin);
  } finally {
    if (mirror) {
      mirror.applying = false;
      mirror.value = value;
    }
  }
}

function selectionForField(
  awareness: Awareness,
  doc: Y.Doc,
  field: EditableField,
  peers: readonly PresencePeer[] = [],
  pointerSessions?: ReadonlySet<string>,
): RemoteSelection[] {
  const bySessionId = new Map(peers.map((peer) => [peer.clientId, peer]));
  const selections: RemoteSelection[] = [];
  for (const [clientId, state] of awareness.getStates()) {
    if (clientId === awareness.clientID || !state) continue;
    const selection = state.selection as RelativeSelectionState | undefined;
    if (!selection || selection.field !== field) continue;
    const user = state.user as
      | { name?: unknown; color?: unknown; clientId?: unknown }
      | undefined;
    try {
      const anchor = Y.createAbsolutePositionFromRelativePosition(
        Y.decodeRelativePosition(base64ToBytes(selection.anchor)),
        doc,
      );
      const head = Y.createAbsolutePositionFromRelativePosition(
        Y.decodeRelativePosition(base64ToBytes(selection.head)),
        doc,
      );
      if (!anchor || !head || anchor.type !== head.type) continue;
      // The stable session id inside the blob is the same key the presence
      // sweep prunes on, so it is what ties a caret to its server-resolved row.
      const peer =
        typeof user?.clientId === "string"
          ? bySessionId.get(user.clientId)
          : undefined;
      if (peer && pointerSessions?.has(peer.clientId)) continue;
      selections.push({
        clientId,
        userName:
          peer?.userName?.trim() ||
          (typeof user?.name === "string" && user.name.trim()
            ? user.name.trim()
            : "Someone"),
        color:
          peer?.color ||
          (typeof user?.color === "string" ? user.color : "#0071e3"),
        field,
        from: Math.min(anchor.index, head.index),
        to: Math.max(anchor.index, head.index),
      });
    } catch {
      // Awareness is ephemeral. Ignore a malformed remote selection.
    }
  }
  return selections;
}

function SelectionMirror({
  value,
  selections,
}: {
  value: string;
  selections: RemoteSelection[];
}) {
  const boundaries = new Set<number>([0, value.length]);
  for (const selection of selections) {
    boundaries.add(Math.max(0, Math.min(value.length, selection.from)));
    boundaries.add(Math.max(0, Math.min(value.length, selection.to)));
  }
  const points = Array.from(boundaries).sort((left, right) => left - right);
  const output: ReactNode[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const start = points[index];
    for (const selection of selections.filter(
      (candidate) => candidate.from === candidate.to && candidate.from === start,
    )) {
      if (selection.pointer) {
        output.push(<span className="tt-agent-pointer-target" aria-hidden="true"
          key={`target-${selection.pointer.id}-${selection.pointer.edge}`}
          {...{ [`data-agent-pointer-${selection.pointer.edge}`]: selection.pointer.id }} />);
        continue;
      }
      output.push(
        <span
          className="tt-remote-caret"
          key={`caret-${selection.clientId}-${start}`}
          style={{ "--tt-peer": selection.color, "--tt-peer-ink": peerLabelInk(selection.color) } as CSSProperties}
        >
          <span>{selection.userName}</span>
        </span>,
      );
    }
    const end = points[index + 1];
    if (end === undefined || end <= start) continue;
    const active = selections.find(
      (selection) => selection.from < end && selection.to > start,
    );
    const text = value.slice(start, end);
    output.push(
      active ? (
        <mark
          key={`selection-${start}-${end}`}
          style={{ "--tt-peer": active.color, "--tt-peer-ink": peerLabelInk(active.color) } as CSSProperties}
        >
          {text}
        </mark>
      ) : (
        <span key={`text-${start}-${end}`}>{text}</span>
      ),
    );
  }
  output.push(<span key="trailing-line">{"\n"}</span>);
  return <>{output}</>;
}

function CollaborativeTextarea({
  field,
  label,
  value,
  placeholder,
  selections,
  replay,
  onChange,
  onSelection,
  inputRef,
  onAdvance,
  rows = 1,
  grow = false,
}: {
  field: EditableField;
  label: string;
  value: string;
  placeholder: string;
  selections: RemoteSelection[];
  replay?: AgentEditReplaySource;
  onChange: (value: string) => void;
  onSelection: (field: EditableField, anchor: number, head: number) => void;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  onAdvance?: () => void;
  rows?: number;
  grow?: boolean;
}) {
  const localRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLPreElement>(null);
  const ref = inputRef ?? localRef;

  useLayoutEffect(() => {
    if (!grow || !ref.current) return;
    const control = ref.current;
    const container = control.parentElement;
    const fit = () => {
      control.style.height = "auto";
      control.style.height = `${Math.max(control.scrollHeight, 40)}px`;
    };
    fit();
    if (!container) return;
    let width = container.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const nextWidth = container.getBoundingClientRect().width;
      if (Math.abs(nextWidth - width) < 0.5) return;
      width = nextWidth;
      fit();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [grow, ref, value]);

  const reportSelection = () => {
    const control = ref.current;
    if (!control) return;
    onSelection(field, control.selectionStart, control.selectionEnd);
  };

  const syncScroll = useCallback(
    (event: UIEvent<HTMLTextAreaElement>) => {
      if (!mirrorRef.current) return;
      mirrorRef.current.scrollTop = event.currentTarget.scrollTop;
      mirrorRef.current.scrollLeft = event.currentTarget.scrollLeft;
    },
    [],
  );

  return (
    <div className={`tt-collaborative-field tt-field-${field}`}>
      <pre ref={mirrorRef} className="tt-collaborative-mirror" aria-hidden="true">
        <SelectionMirror value={value} selections={selections} />
      </pre>
      <textarea
        ref={ref}
        aria-label={label}
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
          onChange(event.currentTarget.value)
        }
        onInput={reportSelection}
        onKeyUp={reportSelection}
        onMouseUp={reportSelection}
        onSelect={reportSelection}
        onKeyDown={(event) => {
          if (onAdvance && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && (event.key === "Enter" || event.key === "Tab")) {
            event.preventDefault(); onAdvance();
          }
        }}
        onScroll={syncScroll}
        onBlur={() => onSelection(field, -1, -1)}
      />
      {replay && <AgentEditReplay source={replay} field={field} value={value} />}
    </div>
  );
}

export function UnifiedDocumentEditor({
  active = true,
  transport = "cloud",
  externalDocument,
  localDocument,
  localPresence,
  agentReplayReady,
  registerLocalRebind,
  resolveDocumentAssets,
  renderTemplateLibrary,
  renderNoteTemplatePicker,
  renderNoteCardLinkPicker,
  focusNewNote = false,
  focusNewNoteTitle = false,
  focusNewNoteOrigin,
  focusNewNoteSelection,
  onNewNoteFocusHandled,
  blog,
  post,
  template,
  availableTemplates,
  referenceChoices,
  documentReferences,
  onOpenReference,
  collab,
  onDocumentChange,
  onMaterialized,
  onPasteImages,
  onDone,
  onDelete,
  onChooseTemplate,
  onCustomizeDocument,
  leadingControls,
  canReviewAgentChanges = false,
}: UnifiedDocumentEditorProps) {
  const initialDocument = useMemo(
    () =>
      requireDocumentSnapshot(
        post.document,
        `Item ${post.id ?? post.slug}`,
      ),
    [post],
  );
  const shortcut = useShortcutLabel();
  const initialDocumentRef = useRef(initialDocument);
  const initialRevisionRef = useRef(post.revision ?? 0);
  // A caller-owned local Y.Doc is already authoritative before this editor
  // mounts. Building deterministic pre-ready identities for it is both unused
  // and proportional to the whole body (hundreds of milliseconds for a large
  // cached note). Cloud editors still need the identities to merge typing that
  // lands before their provider catches up.
  const [preReadyBaseline] = useState(() => localDocument ? null :
    capturePreReadyDocumentBaseline(
      initialDocument, `${collab.postId}:${post.revision ?? 0}`,
    ));
  const [document, setDocument] = useState(initialDocument);
  const [tagDraft, setTagDraft] = useState("");
  const [galleryTagDrafts, setGalleryTagDrafts] = useState<Record<string, string>>({});
  const [articleSelection, setArticleSelection] = useState<{ start: number; end: number; backward: boolean; text: string; x: number; y: number } | null>(null);
  const [articleLinkTarget, setArticleLinkTarget] = useState<typeof articleSelection>(null);
  const [articleLinkURL, setArticleLinkURL] = useState("");
  const [articleLinkError, setArticleLinkError] = useState("");
  const [articleCaret, setArticleCaret] = useState<{ offset: number; x: number; y: number } | null>(null);
  const [articleInsertOpen, setArticleInsertOpen] = useState(false);
  const articleInsertRef = useRef<HTMLDivElement>(null);
  const articleImageInput = useRef<HTMLInputElement>(null);
  const articleBodyOffset = useRef(0);
  const noteImageInput = useRef<HTMLInputElement>(null);
  const noteImageSelection = useRef({ from: 0, to: 0 });
  const [noteInsertOpen, setNoteInsertOpen] = useState(false);
  const [noteColorOpen, setNoteColorOpen] = useState(false);
  const [noteParentOpen, setNoteParentOpen] = useState(false);
  const [noteTemplate, setNoteTemplate] = useState<{body: string; at: number} | null>(null);
  const [noteEmojiOpen, setNoteEmojiOpen] = useState(false);
  const [noteLink, setNoteLink] = useState<{ from: number; to: number; body: string; label: string; url: string; error: string } | null>(null);
  const [noteCardLink, setNoteCardLink] = useState<{ from: number; to: number; body: string; label: string; error: string } | null>(null);
  const noteInsertRef = useRef<HTMLDivElement>(null);
  const noteTagInput = useRef<HTMLInputElement>(null);
  const noteSlashLiteral = useRef<((text: string) => void) | null>(null);
  useEffect(() => {
    if (!noteInsertOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !noteInsertRef.current?.contains(event.target)) {
        noteSlashLiteral.current?.("/");
        noteSlashLiteral.current = null;
        setNoteInsertOpen(false);
      }
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" || (event.key === " " && noteSlashLiteral.current)) {
        event.preventDefault();
        event.stopPropagation();
        noteSlashLiteral.current?.(event.key === " " ? "/ " : "/");
        noteSlashLiteral.current = null;
        setNoteInsertOpen(false);
        bodySurfaceRef.current?.focus();
      }
    };
    window.document.addEventListener("pointerdown", dismiss);
    window.document.addEventListener("keydown", escape, true);
    const frame = window.requestAnimationFrame(() => noteInsertRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
    return () => { window.cancelAnimationFrame(frame); window.document.removeEventListener("pointerdown", dismiss); window.document.removeEventListener("keydown", escape, true); };
  }, [noteInsertOpen]);
  useEffect(() => {
    if (!articleInsertOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !articleInsertRef.current?.contains(event.target)) setArticleInsertOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setArticleInsertOpen(false); bodySurfaceRef.current?.focus(); } };
    window.document.addEventListener("pointerdown", dismiss);
    window.document.addEventListener("keydown", escape, true);
    const frame = window.requestAnimationFrame(() => articleInsertRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
    return () => { window.cancelAnimationFrame(frame); window.document.removeEventListener("pointerdown", dismiss); window.document.removeEventListener("keydown", escape, true); };
  }, [articleInsertOpen]);
  useEffect(() => {
    if (!articleSelection) return;
    const dismiss = () => setArticleSelection(null);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => { window.removeEventListener("scroll", dismiss, true); window.removeEventListener("resize", dismiss); };
  }, [articleSelection]);
  useEffect(() => {
    if (!articleLinkTarget) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".tt-article-link")) setArticleLinkTarget(null);
    };
    const dismissOnScroll = () => setArticleLinkTarget(null);
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("scroll", dismissOnScroll, true);
    return () => { window.removeEventListener("pointerdown", dismiss); window.removeEventListener("scroll", dismissOnScroll, true); };
  }, [articleLinkTarget]);
  const documentRef = useRef(document);
  const networkEnabled = transport === "cloud" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    collab.postId,
  );
  const localOrigin = useRef(Symbol("unified-document-editor"));
  // A SEPARATE origin for edits the person actually made, so undo can track
  // those and nothing else. localOrigin also tags seeding and the pre-ready
  // reconciliation - tracking it would let the first Cmd+Z undo the seed and
  // empty the document.
  const [userEditOriginValue] = useState(() => Symbol("unified-document-editor:user-edit"));
  const userEditOrigin = useRef(userEditOriginValue);
  /**
   * Local edits made BEFORE the provider is ready, kept where an incoming
   * remote update cannot clobber them. documentRef mirrors whatever was
   * published last, INCLUDING remote snapshots pulled while the provider is
   * still starting; a user who types during that window would have their edit
   * exist only in documentRef until the doc accepts writes, so one remote
   * baseline arriving first silently erased it. The ready-merge reads this
   * ledger, applies it over the authoritative baseline, then clears it.
   */
  const preReadyLocalRef = useRef<DocumentSnapshot | null>(null);
  /** The newest LOCAL state: the pre-ready ledger when it exists, else the
   * last published snapshot. Every local edit builds on this. */
  const currentLocalDocument = useCallback(
    () => preReadyLocalRef.current ?? documentRef.current,
    [],
  );
  // An optimistic item has no authoritative Yjs identities yet. Keep its
  // typing in the pre-ready ledger until creation gives it a server ID and
  // the provider catches up. Seeding a second root here makes the server's
  // blank root compete with (and sometimes replace) the person's first edit.
  // The initial `localDocument` only. A later epoch adoption swaps it through
  // the registered rebind handle, never through this prop, so the editor can
  // capture its caret and history on the old document first.
  const [doc, setDoc] = useState(() => localDocument ?? new Y.Doc());
  /** Set between a rebind request and the commit that binds the next document. */
  const rebindRef = useRef<{ next: Y.Doc; body: string; selection: { anchor: number; head: number } | null; focused: boolean;
    history: CapturedHistory | null; textSelection: { field: "title" | "subtitle"; value: string; start: number; end: number; direction: "forward" | "backward" | "none"; element: HTMLTextAreaElement } | null; resolve: () => void } | null>(null);
  /** History recorded on documents replaced by epoch adoption; see EpochUndoHistory. */
  const epochHistoryRef = useRef<EpochUndoHistory | null>(null);
  const capturingRef = useRef(false);
  /** Caret to place once the surface shows the merged text of an adopted epoch. */
  const textCaretRestoreRef = useRef<{ field: "title" | "subtitle"; value: string; start: number; end: number; direction: "forward" | "backward" | "none"; element: HTMLTextAreaElement } | null>(null);
  const articleSelectionPlacementRef = useRef<{
    doc: Y.Doc; itemId: UnifiedEditorCollab["postId"]; body: string;
    anchor: number; head: number; focusOrigin: Element | null;
  } | null>(null);
  const caretRestoreRef = useRef<{ body: string; anchor: number; head: number } | null>(null);
  const [imagePastePending, setImagePastePending] = useState(false);
  const imagePastePendingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const pasteImages = useCallback((files: File[], selection: { from: number; to: number }) => {
    if (!onPasteImages || imagePastePendingRef.current) return;
    imagePastePendingRef.current = true;
    setImagePastePending(true);
    const request = { files, selection, document: currentLocalDocument() };
    void onPasteImages(request).then(result => {
      if (!result || !mountedRef.current) return;
      window.requestAnimationFrame(() => requestDocumentCaret(result.caret, result.caret));
    }).catch(() => {
      // The owning vault editor reports the guarded write failure beside the document.
    }).finally(() => {
      imagePastePendingRef.current = false;
      if (mountedRef.current) setImagePastePending(false);
    });
  }, [currentLocalDocument, onPasteImages]);
  /** Body-text mirror for replaceYText; see YTextMirror. */
  const bodyMirrorRef = useRef<YTextMirror>({ applying: false });
  const compositionBaselineRef = useRef<PreReadyTextBaseline | null>(null);
  // Undo, from the CRDT rather than the browser. The editable surface is
  // rendered by React from the source string, so the browser's own undo would
  // mutate DOM that React immediately rewrites - it cannot work here. Yjs
  // also gives the thing hand-rolled undo cannot: tracking ONLY this client's
  // edits, so undo never reaches through a collaborator's work.
  const undoManagerRef = useRef<DocumentUndoManager | null>(null);
  // Sublime's undo behaviour: each step remembers where the caret was when it
  // was recorded, and undoing puts the caret back there rather than leaving
  // it wherever it happens to be. Yjs gives us the hook - stack items carry
  // their own metadata - so the selection rides with the step.
  useLayoutEffect(() => {
    // Create and destroy in the same effect. React may replay effects without
    // recomputing render memos; reusing a manager destroyed by the first
    // cleanup silently drops every later undo step.
    // The ROOT map, not the three Y.Texts, survives a late baseline.
    const undoManager = new DocumentUndoManager(documentRoot(doc), {
      trackedOrigins: new Set([userEditOriginValue]),
      captureTimeout: 400,
    });
    undoManagerRef.current = undoManager;
    const onAdded = (event: { stackItem: { meta: Map<string, unknown> }; type: "undo" | "redo" }) => {
      const selection = activeBodySelection();
      if (selection) event.stackItem.meta.set("tt-selection", selection);
      // A fresh edit (not an undo or redo moving an item) ends every redo path,
      // including steps captured from a document replaced by epoch adoption.
      if (event.type === "undo" && !undoManager.undoing && !undoManager.redoing) epochHistoryRef.current?.noteEdit();
    };
    const onPopped = (event: { stackItem: { meta: Map<string, unknown> } }) => {
      // The rebind capture walks this history on the document being replaced;
      // those pops must not move the caret the rebind is about to restore.
      if (capturingRef.current) return;
      const selection = event.stackItem.meta.get("tt-selection") as
        | { anchor: number; head: number }
        | undefined;
      if (!selection) return;
      // After the document has been rewritten, not before.
      window.requestAnimationFrame(() =>
        requestDocumentCaret(selection.anchor, selection.head),
      );
    };
    undoManager.on("stack-item-added", onAdded);
    undoManager.on("stack-item-popped", onPopped);
    return () => {
      undoManager.off("stack-item-added", onAdded);
      undoManager.off("stack-item-popped", onPopped);
      if (undoManagerRef.current === undoManager) undoManagerRef.current = null;
      undoManager.destroy();
    };
  }, [doc, userEditOriginValue]);
  // Replace-all goes through updateText, so it lands as one ordinary local
  // edit: it syncs like any other, and Cmd+Z takes it back in one step.
  const updateTextRef = useRef<
    ((field: EditableField, value: string) => void) | null
  >(null);
  const [findActive, setFindActive] = useState(false);
  const [findValue, setFindValue] = useState("");
  const [replaceValue, setReplaceValue] = useState("");
  const findFieldRef = useRef<HTMLInputElement>(null);
  const replaceFieldRef = useRef<HTMLInputElement>(null);
  const runReplaceAll = useCallback(() => {
    if (!findValue) return;
    requestDocumentReplaceAll({ find: findValue, replace: replaceValue });
  }, [findValue, replaceValue]);
  useEffect(() => {
    const focus = () => {
      setFindActive(true);
      window.requestAnimationFrame(() => {
        findFieldRef.current?.focus();
        findFieldRef.current?.select();
      });
    };
    window.addEventListener(FOCUS_REPLACE_EVENT, focus);
    return () => window.removeEventListener(FOCUS_REPLACE_EVENT, focus);
  }, []);
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<ReplaceRequest>).detail;
      if (!detail?.find) return;
      const body = documentRef.current.content.body ?? "";
      const { text, count } = replaceAllInText(
        body,
        detail.find,
        detail.replace,
        { caseSensitive: detail.caseSensitive },
      );
      if (!count) return;
      updateTextRef.current?.("body", text);
    };
    window.addEventListener(DOCUMENT_REPLACE_EVENT, handler);
    return () => window.removeEventListener(DOCUMENT_REPLACE_EVENT, handler);
  }, []);

  /** Apply a step captured from a replaced document, outside the live manager's tracking. */
  const applyHistoryStep = useCallback((step: HistoryStep) => {
    const before = documentSnapshotFromYDoc(doc).content.body;
    applyDocumentSnapshot(doc, step.document, EpochUndoHistory.origin);
    const caret = step.bodyEdits?.length
      ? step.bodyEdits[0].start + step.bodyEdits[0].replacement.length
      : caretAfterBodyChange(before, step.document.content.body);
    window.requestAnimationFrame(() => requestDocumentCaret(caret, caret));
  }, [doc]);
  // Live steps first (recorded on the bound document), then the steps carried
  // over from the document an epoch adoption replaced.
  const historyUndo = useCallback(() => {
    const manager = undoManagerRef.current, history = epochHistoryRef.current;
    if (manager?.undoStack.length) { manager.undo(); history?.noteLiveUndo(); return; }
    if (!history?.canUndo) return;
    const step = history.stepBack(documentSnapshotFromYDoc(doc));
    if (step) applyHistoryStep(step);
  }, [applyHistoryStep, doc]);
  const historyRedo = useCallback(() => {
    const manager = undoManagerRef.current, history = epochHistoryRef.current;
    if (history?.nextRedo() === "captured") {
      const step = history.stepForward(documentSnapshotFromYDoc(doc));
      if (step) applyHistoryStep(step);
      return;
    }
    if (manager?.redoStack.length) { manager.redo(); history?.noteLiveRedo(); }
  }, [applyHistoryStep, doc]);
  const historyRef = useRef({ undo: historyUndo, redo: historyRedo });
  useEffect(() => { historyRef.current = { undo: historyUndo, redo: historyRedo }; }, [historyUndo, historyRedo]);
  useEffect(() => {
    const undo = () => historyRef.current.undo();
    const redo = () => historyRef.current.redo();
    window.addEventListener(DOCUMENT_UNDO_EVENT, undo);
    window.addEventListener(DOCUMENT_REDO_EVENT, redo);
    const release = registerDocumentHistory();
    return () => {
      window.removeEventListener(DOCUMENT_UNDO_EVENT, undo);
      window.removeEventListener(DOCUMENT_REDO_EVENT, redo);
      release();
    };
  }, []);
  useEffect(() => {
    // Any update replaceYText did not make itself (a remote edit, a baseline
    // merge, an applyDocumentSnapshot) can change the body text behind the
    // mirror's back. Drop it; the next keystroke re-reads once.
    const invalidate = () => {
      if (!bodyMirrorRef.current.applying) {
        bodyMirrorRef.current.value = undefined;
      }
    };
    doc.on("update", invalidate);
    return () => {
      doc.off("update", invalidate);
    };
  }, [doc]);
  const [awareness, setAwareness] = useState(() => localPresence?.awareness ?? new Awareness(doc));
  const [ownsAwareness] = useState(() => !localPresence);
  const [peers, setPeers] = useState<PresencePeer[]>([]);
  const visiblePeers = localPresence?.peers ?? peers;
  const [remoteRevision, setRemoteRevision] = useState(0);
  useEffect(() => {
    const changed = () => setRemoteRevision(value => value + 1);
    awareness.on("change", changed);
    return () => awareness.off("change", changed);
  }, [awareness]);
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);

  const [saveState, setSaveState] = useState<SaveState>("local");
  const [error, setError] = useState<string | null>(null);
  const [baselineFailure, setBaselineFailure] = useState<string | null>(null);
  const [providerAttempt, setProviderAttempt] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [choosingTemplate, setChoosingTemplate] = useState(false);
  const [showSubtitle, setShowSubtitle] = useState(false);
  const providerRef = useRef<CollabProvider | null>(null);
  // Presence follows the shown editor, not the mounted one: the warm editor
  // behind the reader must not announce an editing session.
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
    providerRef.current?.setPresenceEnabled(active);
  }, [active]);
  const recoveryBlockedRef = useRef(false);
  const [recoveryCopies, setRecoveryCopies] = useState<MaterializationRecovery[]>([]);
  const [recoveryDurable, setRecoveryDurable] = useState(true);
  const [recoveryDownloaded, setRecoveryDownloaded] = useState(false);
  // Separate from `error`: only failures raised on the recovery screen itself
  // may be shown there. The shared editor error can still hold an earlier
  // message ("This document changed elsewhere") that names a cause this
  // recovery did not have.
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [accessLoss, setAccessLoss] = useState<string | null>(null);
  const preserveRecovery = useCallback((epoch: number, reason?: RecoveryReason) => {
    if (recoveryBlockedRef.current) return;
    const copy: MaterializationRecovery = {
      id: crypto.randomUUID(),
      postId: collab.postId,
      epoch,
      reason,
      state: bytesToBase64(Y.encodeStateAsUpdate(doc)),
      document: preReadyLocalRef.current ?? (hasDocumentSnapshot(doc)
        ? documentSnapshotFromYDoc(doc) : documentRef.current),
    };
    const durable = keepMaterializationRecovery(copy);
    recoveryBlockedRef.current = true;
    setRecoveryDurable(durable);
    setRecoveryCopies([copy]);
    setSaveState("error");
    setError(`${recoveryHeading([copy])}. Download your local copy before reopening.`);
    return { copy, durable };
  }, [collab.postId, doc]);
  const materializeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // Networked editors discover both stores together through provider startup.
    if (networkEnabled) return;
    let cancelled = false;
    const copies = readMaterializationRecoveries(collab.postId);
    if (copies.length) {
      if (preReadyLocalRef.current) preserveRecovery(copies[0].epoch ?? 0, "local-recovery");
      recoveryBlockedRef.current = true;
      queueMicrotask(() => {
        if (!cancelled) setRecoveryCopies((previous) => [...previous, ...copies]);
      });
    }
    return () => { cancelled = true; };
  }, [collab.postId, networkEnabled, preserveRecovery]);
  const materializeQueueRef = useRef(Promise.resolve());
  // Every CRDT mutation invalidates requests encoded before it, including
  // remote edits and mutations while another request is queued or in flight.
  const documentMutationVersionRef = useRef(0);
  const localMaterializationVersionRef = useRef(0);
  const savedMaterializationVersionRef = useRef(0);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const subtitleRef = useRef<HTMLTextAreaElement>(null);
  const bodySurfaceRef = useRef<HTMLDivElement>(null);
  const newNoteFocusClaimedRef = useRef(false);
  useEffect(() => {
    if (!active || !focusNewNote || newNoteFocusClaimedRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      const surface = focusNewNoteTitle ? titleRef.current : bodySurfaceRef.current;
      if (!surface || !activeRef.current) return;
      const focused = window.document.activeElement;
      const editor = surface.closest(".tt-unified-editor");
      if (focusNewNoteOrigin !== undefined && focused !== window.document.body &&
          focused !== focusNewNoteOrigin && focused !== surface) {
        newNoteFocusClaimedRef.current = true;
        onNewNoteFocusHandled?.();
        return;
      }
      if (focused instanceof HTMLElement && editor?.contains(focused) && focused !== surface) {
        newNoteFocusClaimedRef.current = true;
        onNewNoteFocusHandled?.();
        return;
      }
      surface.focus({ preventScroll: true });
      const end = focusNewNoteTitle ? documentRef.current.content.title.length : documentRef.current.content.body.length;
      if (focusNewNoteTitle && surface instanceof HTMLTextAreaElement) {
        const start = Math.max(0, Math.min(end, focusNewNoteSelection?.anchor ?? end));
        const finish = Math.max(0, Math.min(end, focusNewNoteSelection?.head ?? end));
        surface.setSelectionRange(Math.min(start, finish), Math.max(start, finish), focusNewNoteSelection?.direction ?? (start > finish ? "backward" : "none"));
      }
      else if (focusNewNoteSelection) {
        const anchor = Math.max(0, Math.min(end, focusNewNoteSelection.anchor));
        const head = Math.max(0, Math.min(end, focusNewNoteSelection.head));
        requestDocumentCaret(anchor, head);
      } else if (end > 0) requestDocumentCaret(end, end);
      newNoteFocusClaimedRef.current = true;
      onNewNoteFocusHandled?.();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, focusNewNote, focusNewNoteTitle, focusNewNoteOrigin, focusNewNoteSelection, onNewNoteFocusHandled]);
  const publishDocument = useCallback(
    (next: DocumentSnapshot) => {
      documentRef.current = next;
      setDocument(next);
      onDocumentChange?.(next);
    },
    [onDocumentChange],
  );
  const localPublishRef = useRef(publishDocument);
  localPublishRef.current = publishDocument;
  useEffect(() => {
    if (transport !== "local") return;
    if (!localDocument) applyDocumentSnapshot(doc, initialDocumentRef.current, localOrigin.current);
    readyRef.current = true;
    // The local Yjs document has now been seeded; expose that external readiness.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReady(true);
    // Walking the old history during a rebind capture rewrites the document
    // being discarded; none of those states are this editor's content.
    const publish = () => { if (!capturingRef.current) localPublishRef.current(documentSnapshotFromYDoc(doc)); };
    doc.on("update", publish);
    return () => { doc.off("update", publish); if (ownsAwareness) awareness.destroy(); if (!localDocument) doc.destroy(); };
  }, [awareness, doc, transport, localDocument, ownsAwareness]);
  // Live epoch adoption. The owner's collaboration client swapped its Y.Doc for
  // the merged replacement; bind it here without remounting the surface. The
  // old document is only read (its history walk is discarded with it), so the
  // owner may destroy it after the returned promise settles.
  const hasLocalDocument = Boolean(localDocument);
  useEffect(() => {
    if (!registerLocalRebind || transport !== "local" || !hasLocalDocument) return;
    const rebind: LocalDocumentRebind = (next, nextAwareness) => new Promise<void>(resolve => {
      rebindRef.current?.resolve();
      const surface = bodySurfaceRef.current;
      const focused = Boolean(surface && globalThis.document?.activeElement === surface);
      const selection = focused ? activeBodySelection() : null;
      const activeText = titleRef.current === globalThis.document?.activeElement ? { field: "title" as const, element: titleRef.current } :
        subtitleRef.current === globalThis.document?.activeElement ? { field: "subtitle" as const, element: subtitleRef.current } : null;
      const textSelection = activeText?.element ? { field: activeText.field, element: activeText.element, value: activeText.element.value, start: activeText.element.selectionStart,
        end: activeText.element.selectionEnd, direction: activeText.element.selectionDirection } : null;

      let history: CapturedHistory | null = null;
      const manager = undoManagerRef.current;
      if (manager && (manager.undoStack.length || manager.redoStack.length)) {
        capturingRef.current = true;
        try { history = captureUndoHistory(manager, () => hasDocumentSnapshot(manager.doc) ? documentSnapshotFromYDoc(manager.doc) : null); }
        catch { history = null; }
        finally { capturingRef.current = false; }
      }
      rebindRef.current = { next, body: documentRef.current.content.body, selection, focused, history, textSelection, resolve };
      bodyMirrorRef.current.value = undefined;
      setAwareness(nextAwareness);
      setDoc(next);
    });
    registerLocalRebind(rebind);
    return () => { registerLocalRebind(null); rebindRef.current?.resolve(); rebindRef.current = null; };
  }, [registerLocalRebind, transport, hasLocalDocument]);
  useLayoutEffect(() => {
    const pending = rebindRef.current;
    if (!pending || pending.next !== doc) return;
    rebindRef.current = null;
    // Steps from the replaced document continue the live history; an earlier
    // adoption's leftover is superseded, its states no longer reachable.
    epochHistoryRef.current = pending.history ? new EpochUndoHistory(pending.history) : null;
    const snapshot = documentSnapshotFromYDoc(doc);
    localPublishRef.current(snapshot);
    textCaretRestoreRef.current = pending.textSelection;
    if (pending.focused && pending.selection) {
      // Placed once the surface renders the merged text; placing it earlier
      // would clamp the caret to the old text's length.
      caretRestoreRef.current = { body: snapshot.content.body, ...mapSelection(pending.body, snapshot.content.body, pending.selection) };
    }
    pending.resolve();
  }, [doc]);
  useLayoutEffect(() => {
    const restore = textCaretRestoreRef.current;
    if (!restore) return;
    textCaretRestoreRef.current = null;
    const field = restore.field === "title" ? titleRef.current : subtitleRef.current;
    // Keep another control's newly chosen focus; a handoff does not own it.
    if (!field || window.document.activeElement !== restore.element) return;
    const next = document.content[restore.field] ?? "";
    const mapped = mapSelection(restore.value, next, { anchor: restore.start, head: restore.end });
    field.setSelectionRange(Math.min(mapped.anchor, mapped.head), Math.max(mapped.anchor, mapped.head), restore.direction);
  }, [document]);
  useLayoutEffect(() => {
    const restore = caretRestoreRef.current;
    if (!restore || document.content.body !== restore.body) return;
    caretRestoreRef.current = null;
    bodySurfaceRef.current?.focus({ preventScroll: true });
    requestDocumentCaret(restore.anchor, restore.head);
  }, [document]);

  useLayoutEffect(() => {
    const pending = articleSelectionPlacementRef.current;
    if (!pending) return;
    articleSelectionPlacementRef.current = null;
    if (pending.doc !== doc || pending.itemId !== collab.postId || pending.body !== document.content.body) return;
    const surface = bodySurfaceRef.current;
    const activeElement = window.document.activeElement;
    if (!surface?.isConnected || (activeElement !== window.document.body && activeElement !== pending.focusOrigin)) return;
    // The child's Markdown DOM has committed. Restore once before a new user
    // action can select or replace that text, with no later caret callback.
    surface.dispatchEvent(new CustomEvent(DOCUMENT_SET_CARET_EVENT, {
      bubbles: true,
      detail: { anchor: pending.anchor, head: pending.head },
    }));
  }, [collab.postId, doc, document.content.body, articleLinkTarget, articleSelection]);

  useEffect(() => {
    if (transport !== "local" || localDocument || !externalDocument) return;
    // A disk change has already passed the vault's three-way reconciliation.
    // Keep this Y.Doc and its undo history alive while replacing its snapshot.
    preReadyLocalRef.current = null;
    applyDocumentSnapshot(doc, externalDocument, localOrigin.current);
  }, [doc, transport, externalDocument, localDocument]);

  // Mount included: publishDocument only fires on CHANGES, so an untouched
  // document would never register its body and the outline would be empty on
  // exactly the documents most worth outlining.
  useEffect(() => {
    setActiveDocumentBody(document.content.body ?? "");
    return () => setActiveDocumentBody(null);
  }, [document]);

  const updateDocumentSnapshot = useCallback(
    (next: DocumentSnapshot) => {
      if (recoveryBlockedRef.current) return;
      publishDocument(next);
      if (!ready) {
        preReadyLocalRef.current = next;
        setSaveState("local");
        return;
      }
      // userEditOrigin, not localOrigin: everything that reaches here is a
      // person changing the document - a field, the look it is rendered
      // with - so it belongs in undo alongside typing. Seeding and the
      // pre-ready reconciliation keep localOrigin and stay outside it.
      if (!hasDocumentSnapshot(doc) && (!networkEnabled || ready)) {
        applyDocumentSnapshot(doc, next, userEditOrigin.current);
      } else if (hasDocumentSnapshot(doc)) {
        applyDocumentSnapshot(doc, next, userEditOrigin.current);
        if (ready) preReadyLocalRef.current = null;
        else preReadyLocalRef.current = next;
      } else {
        // The doc did not accept this edit yet; ledger it so a remote update
        // arriving before ready cannot erase it.
        preReadyLocalRef.current = next;
      }
      if (!ready || !networkEnabled) setSaveState("local");
    },
    [doc, networkEnabled, publishDocument, ready],
  );

  const updateField = useCallback(
    (fieldId: string, value: DocumentFieldValue) => {
      const current = currentLocalDocument();
      updateDocumentSnapshot({
        ...current,
        content: {
          ...current.content,
          fields: { ...current.content.fields, [fieldId]: value },
        },
      });
    },
    [currentLocalDocument, updateDocumentSnapshot],
  );

  const activeTemplate = useMemo(() => {
    const reference = document.presentation.template;
    return (
      availableTemplates?.find(
        (candidate) =>
          candidate.id === reference.id && candidate.version === reference.version,
      ) ?? template
    );
  }, [availableTemplates, document.presentation.template, template]);
  const experience = templateExperience(activeTemplate);
  const canAddSubtitle = experience !== "article" && !showSubtitle && !document.content.subtitle?.trim();

  // The canonical revision changes on every successful save, and nothing here
  // reads it. It must never be a dependency of the provider effect, and it
  // must never be handed to the provider as a fence: the session learns its
  // own baseline revision from the relay, and seeding that fence with this
  // number is what left a document with no writer while the person kept
  // typing.

  const flushMaterialization = useCallback(
    (keepalive = false) => {
      if (recoveryBlockedRef.current) return Promise.resolve();
      // Capture the provider for the queued unmount flush, before cleanup clears the ref.
      const provider = providerRef.current;
      if (!networkEnabled || !collab.canEdit || !hasDocumentSnapshot(doc) || !provider) {
        setSaveState("local");
        return Promise.resolve();
      }
      if (materializeTimerRef.current) {
        clearTimeout(materializeTimerRef.current);
        materializeTimerRef.current = null;
      }
      const localVersion = localMaterializationVersionRef.current;
      if (localVersion <= savedMaterializationVersionRef.current) {
        return Promise.resolve();
      }
      setSaveState("saving");
      const request = materializeQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          // Encode in an idle slot, never on the input path: the debounce
          // timer can fire in the middle of a typing burst, and encoding a
          // multi-megabyte doc there is a visible hitch. Idle time encodes
          // the latest state, which is at least as new as what was
          // scheduled. keepalive flushes (pagehide/unmount) cannot wait for
          // idle time that may never come, so they encode immediately.
          if (!keepalive && typeof requestIdleCallback === "function") {
            await new Promise<void>((resolve) => {
              requestIdleCallback(() => resolve(), { timeout: 1000 });
            });
          }
          if (recoveryBlockedRef.current || provider.materializationBlocked) return;
          // Capture each request's own fence at encoding time, after queue
          // and idle waits. Earlier requests may already have saved this work.
          // The provider encodes the state and sends the learned epoch with it.
          const localVersion = localMaterializationVersionRef.current;
          if (localVersion <= savedMaterializationVersionRef.current) return;
          const documentVersion = documentMutationVersionRef.current;
          const response = await provider.materialize(blog.handle, keepalive);
          if (recoveryBlockedRef.current || provider.materializationBlocked) return;
          if (!response) {
            // Two very different silences share this one null.
            //
            // A session that has not caught up yet (opened offline, or the
            // relay answered the catch-up with a 5xx) has a writer; it just
            // has nothing to write against. The poll loop keeps retrying and
            // learns the baseline and the epoch on its own, so say the text is
            // not saved yet, keep typing enabled, and let it heal. Blocking
            // the editor here would make every offline keystroke end in the
            // recovery screen.
            //
            // A session that cannot write again is the other case, and it is
            // the one this document's text disappears in: keep a recovery copy,
            // say so, and ask for a fresh provider.
            if (provider.caughtUp) {
              preserveRecovery(provider.currentEpoch, "local-recovery");
              setError("This document is not saving. Your text is kept on this device; reopen the item to continue.");
              setSaveState("error");
              setProviderAttempt((attempt) => attempt + 1);
              return;
            }
            setError("Not saved yet. This device is still catching up with the server.");
            setSaveState(navigator.onLine ? "error" : "offline");
            return;
          }
          if (!response.ok) throw new Error("Document could not be saved");
          const result = (await response.json()) as {
            document?: DocumentSnapshot;
            revision?: number;
          };
          if (recoveryBlockedRef.current || provider.materializationBlocked) return;
          // A successful but superseded save has no persisted snapshot to
          // acknowledge. Keep the draft dirty, just as for a failed request.
          if (!result.document) throw new Error("Document could not be saved");
          // Only acknowledge the draft/cache if no local or remote mutation
          // has landed since encoding this request. The snapshot is proof of
          // persistence, never a source of operations for the live Y.Doc.
          const responseIsCurrent =
            documentMutationVersionRef.current === documentVersion &&
            localMaterializationVersionRef.current === localVersion;
          if (result.document && responseIsCurrent) {
            // The response may include unseen peer operations. Its plain text
            // cannot be inserted with new identities: only the relay applies
            // peer CRDT state. Acknowledge the visible, fenced local projection.
            onMaterialized?.(documentSnapshotFromYDoc(doc), result.revision);
          }
          savedMaterializationVersionRef.current = Math.max(
            savedMaterializationVersionRef.current,
            localVersion,
          );
          // Intervening local edits or remote merges into a pending save
          // schedule another flush. Only a current response acknowledges the
          // visible draft/cache; an older response covers its own version.
          setSaveState(responseIsCurrent ? "saved" : "local");
          setError(null);
        })
        .catch((cause) => {
          setSaveState(navigator.onLine ? "error" : "offline");
          setError(cause instanceof Error ? cause.message : "Document could not be saved");
        });
      materializeQueueRef.current = request;
      return request;
    },
    [
      blog.handle,
      collab.canEdit,
      doc,
      networkEnabled,
      onMaterialized,
      preserveRecovery,
    ],
  );

  const scheduleMaterialization = useCallback(() => {
    if (!networkEnabled || !collab.canEdit || recoveryBlockedRef.current) return;
    localMaterializationVersionRef.current += 1;
    setSaveState("local");
    if (materializeTimerRef.current) clearTimeout(materializeTimerRef.current);
    materializeTimerRef.current = setTimeout(() => {
      materializeTimerRef.current = null;
      void flushMaterialization();
    }, 500);
  }, [collab.canEdit, flushMaterialization, networkEnabled]);

  const retrySaving = useCallback(() => {
    // A failed initial catch-up can leave no unsaved materialization version.
    // Flushing then returns immediately, so the visible Retry button must
    // establish a fresh authoritative provider before claiming the item saved.
    if (!providerRef.current?.caughtUp ||
        localMaterializationVersionRef.current <= savedMaterializationVersionRef.current) {
      setSaveState("local");
      setProviderAttempt((attempt) => attempt + 1);
      return;
    }
    void flushMaterialization();
  }, [flushMaterialization]);

  const startupRetryCountRef = useRef(0);
  useEffect(() => {
    startupRetryCountRef.current = 0;
  }, [collab.postId]);

  useEffect(() => {
    if (!networkEnabled || !preReadyBaseline || recoveryBlockedRef.current) return;

    let cancelled = false;
    let startupRetryTimer: ReturnType<typeof setTimeout> | null = null;
    const provider = new CollabProvider(doc, {
      postId: collab.postId,
      userName: collab.userName,
      color: collab.color,
      awareness,
      canPush: collab.canEdit,
      // A warm editor behind the reader keeps the document live but must not
      // announce an editing session nobody is in.
      presence: activeRef.current,
      onPresence: setPeers,
      onError: (message) => {
        if (!cancelled) {
          setError(message);
          setSaveState(navigator.onLine ? "error" : "offline");
          if (!hasDocumentSnapshot(doc)) {
            setBaselineFailure(message);
          }
        }
      },
      onBaselineMismatch: () => {
        if (!cancelled) {
          setError("This document changed elsewhere. Local edits were kept for recovery.");
          setSaveState("error");
        }
      },
      onRetired: preserveRecovery,
      onAccessLost: (message, reason) => {
        if (cancelled) return;
        preserveRecovery(provider.learnedEpoch ?? 0, reason);
        setAccessLoss(message);
        setError(message);
      },
      onRecovery: (copies, durable) => {
        // Persist the independent typing ledger before recovery takes ownership.
        const local = preReadyLocalRef.current
          ? preserveRecovery(copies[0]?.epoch ?? 0, "local-recovery") : undefined;
        recoveryBlockedRef.current = true;
        if (!cancelled) {
          setRecoveryCopies((previous) => [...previous, ...copies.filter((copy) => !previous.some((saved) => saved.id === copy.id))]);
          setRecoveryDurable((previous) => previous && durable && (local?.durable ?? true));
          setSaveState("error");
        }
      },
    });
    providerRef.current = provider;

    const handleDocumentUpdate = (_update: Uint8Array, origin: unknown) => {
      documentMutationVersionRef.current += 1;
      if (!hasDocumentSnapshot(doc)) return;
      if (origin === undoManagerRef.current) {
        // Undo/redo rewrote the CRDT under React. Publish the result and save it.
        try {
          publishDocument(documentSnapshotFromYDoc(doc));
        } catch {
          setError("This document contains unsupported data.");
          return;
        }
        scheduleMaterialization();
        return;
      }
      const local =
        origin === localOrigin.current || origin === userEditOrigin.current;
      if (local) {
        // A local edit was published to React BEFORE it was applied to the
        // doc (updateText/updateDocumentSnapshot), so rebuilding the snapshot
        // from the doc and publishing it again only re-rendered the editor a
        // second time per keystroke - with a full Y.Text walk on top. Only
        // the save needs scheduling.
        scheduleMaterialization();
        return;
      }
      try {
        // A pending request cannot acknowledge this merge. Schedule it even
        // when the pre-ready ledger temporarily owns the visible document.
        const localSavePending =
          localMaterializationVersionRef.current >
          savedMaterializationVersionRef.current;
        if (localSavePending) scheduleMaterialization();
        // A remote history arriving before the provider is ready must not
        // replace what the person already typed: the ledger holds that edit
        // and the reconciliation in provider.start().then() republishes the
        // merge. Publishing here first showed the server text for a beat and,
        // with a fast keystroke, for good (owner, 2026-09-05: a deletion came
        // back).
        if (!readyRef.current) return;
        const next = documentSnapshotFromYDoc(doc);
        // Visibility follows the merged CRDT even while persistence is dirty.
        publishDocument(next);
      } catch {
        setError("This document contains unsupported data.");
      }
    };
    doc.on("update", handleDocumentUpdate);

    if ((window as unknown as { __ttEditorInspect?: unknown }).__ttEditorInspect === true) {
      (window as unknown as { __ttEditor?: () => unknown }).__ttEditor = () => ({
        ready: readyRef.current,
        ledger: preReadyLocalRef.current?.content.body.length ?? null,
        ydoc: hasDocumentSnapshot(doc) ? documentText(doc, "body").toString().length : null,
        surface: documentRef.current.content.body.length,
      });
    }
    void provider.start().then((result) => {
      if (cancelled || recoveryBlockedRef.current) return;
      // The ledger, never documentRef: a remote update that arrived while the
      // provider was starting has already overwritten documentRef.
      const localBeforeReady = preReadyLocalRef.current ?? initialDocumentRef.current;
      if (!hasDocumentSnapshot(doc)) {
        applyDocumentBaseline(
          doc,
          initialDocumentRef.current,
          `${collab.postId}:${initialRevisionRef.current}`,
          "provider-baseline",
        );
      }
      const initial = initialDocumentRef.current;
      const textChanges: EditableField[] = ["title", "subtitle", "body"];
      // Plan every field before mutating any of them. If a highly divergent
      // diff exceeds the work bound, keep the entire ledger for recovery.
      let plans;
      const remote = documentSnapshotFromYDoc(doc);
      const overlaid = overlayPreReadyEdits(localBeforeReady, initial, remote);
      try {
        plans = textChanges.map((field) => ({
          field,
          operations: preReadyTextOperations(initial.content[field] ?? "",
            localBeforeReady.content[field] ?? "", documentText(doc, field).toString(),
            { baseline: preReadyBaseline[field], target: documentText(doc, field) }),
        }));
        const content = { ...(overlaid ?? remote).content };
        for (const { field, operations } of plans) {
          content[field] = operations.reduce((value, operation) =>
            value.slice(0, operation.start) + operation.insert + value.slice(operation.end),
          content[field] ?? "");
        }
        // Keeping both sides can exceed a schema limit. Preserve both the
        // ledger and caught-up CRDT for recovery before making any mutation.
        requireDocumentSnapshot({ ...(overlaid ?? remote), content });
      } catch {
        preserveRecovery(provider.learnedEpoch ?? 0);
        return;
      }
      {
        for (const { field, operations } of plans) {
          applyPreReadyTextOperations(documentText(doc, field), operations, localOrigin.current);
        }
        // This writes metadata entries only and cannot undo text reconciliation.
        if (overlaid) applyPreReadyMetadata(doc, overlaid, localOrigin.current);
      }
      preReadyLocalRef.current = null;
      publishDocument(documentSnapshotFromYDoc(doc));
      readyRef.current = true;
      setReady(true);
      // WebKit can start before its network process is ready. Give one
      // inconclusive initial catch-up a fresh provider automatically, with
      // the same Y.Doc and durable outbox, instead of asking the person to
      // press Retry on every cold open. Retired or access-lost writers stop.
      if (!result.authoritative && !provider.materializationBlocked &&
          startupRetryCountRef.current === 0) {
        startupRetryCountRef.current = 1;
        setSaveState("local");
        startupRetryTimer = setTimeout(() => {
          if (!cancelled) setProviderAttempt((attempt) => attempt + 1);
        }, 250);
        return;
      }
      setSaveState(!result.authoritative ? result.failure === "offline" ? "offline" : result.failure === "server" ? "error" : "unconfirmed" :
        localMaterializationVersionRef.current > savedMaterializationVersionRef.current ? "local" : "saved");
    });

    const handlePageHide = () => {
      void flushMaterialization(true);
    };
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      cancelled = true;
      if (startupRetryTimer) clearTimeout(startupRetryTimer);
      window.removeEventListener("pagehide", handlePageHide);
      doc.off("update", handleDocumentUpdate);
      if (materializeTimerRef.current) clearTimeout(materializeTimerRef.current);
      // Catch-up may still be pending. The ledger has not entered the outbox
      // yet, so unmount must preserve it explicitly instead of abandoning it.
      if (!readyRef.current && preReadyLocalRef.current) preserveRecovery(provider.learnedEpoch ?? 0);
      void flushMaterialization(true);
      provider.destroy();
      providerRef.current = null;
    };
  }, [
    awareness,
    collab.canEdit,
    collab.color,
    collab.postId,
    collab.userName,
    doc,
    flushMaterialization,
    networkEnabled,
    publishDocument,
    providerAttempt,
    preReadyBaseline,
    preserveRecovery,
    scheduleMaterialization,
  ]);

  // Typing is the commitment that makes a preview tab permanent - not merely
  // having the document open in an editable view, which for a note is true
  // the moment it opens.
  const promoteOnEdit = useCallback(() => {
    if (collab.postId) promoteTab(collab.postId);
  }, [collab.postId]);

  const updateText = useCallback(
    (field: EditableField, value: string, range?: TextReplacement) => {
      if (recoveryBlockedRef.current) return;
      promoteOnEdit();
      const normalized = field === "title" ? value.replace(/[\r\n]+/g, " ") : value;
      const base = currentLocalDocument();
      const next: DocumentSnapshot = {
        ...base,
        content: {
          ...base.content,
          [field]: normalized || (field === "subtitle" ? undefined : ""),
        },
      };
      publishDocument(next);
      if (!ready) {
        preReadyLocalRef.current = next;
        setSaveState("local");
        return;
      }
      if (!hasDocumentSnapshot(doc) && (!networkEnabled || ready)) {
        applyDocumentSnapshot(doc, next, localOrigin.current);
      }
      if (!hasDocumentSnapshot(doc)) {
        preReadyLocalRef.current = next;
        setSaveState("local");
        return;
      }
      replaceYText(
        documentText(doc, field),
        normalized,
        userEditOrigin.current,
        field === "body" ? bodyMirrorRef.current : undefined,
        range,
      );
      if (!ready || !networkEnabled) setSaveState("local");
    },
    [
      currentLocalDocument,
      doc,
      networkEnabled,
      promoteOnEdit,
      publishDocument,
      ready,
    ],
  );
  useLayoutEffect(() => {
    updateTextRef.current = updateText;
  }, [updateText]);

  // Read-only inspection shares the editor's accepted pre-ready local snapshot.
  useEffect(() => {
    if (!collab.canEdit) return;
    return registerLiveDocumentInspector(collab.postId, currentLocalDocument);
  }, [collab.canEdit, collab.postId, currentLocalDocument]);

  // The bridge the assistant reads through. Selections used to flow only
  // into Yjs awareness, which paints collaborative cursors and nothing else;
  // the draft store that feeds the assistant's context, the selection quick
  // actions, and the selection toolbar had lost its writer in a refactor, so
  // "Selected body text" could never appear and every selection feature was
  // quietly dead. The editor is the one thing that knows the live text, so it
  // registers the draft for as long as the item is open to edit.
  useEffect(() => {
    if (!collab.canEdit) return;
    const unregister = registerOpenWorkspaceItemDraft(collab.postId, {
      read: () => {
        const snapshot = currentLocalDocument();
        return {
          revision: post.revision,
          title: snapshot.content.title ?? "",
          excerpt: snapshot.content.subtitle ?? "",
          body: snapshot.content.body ?? "",
          tags: snapshot.content.tags,
        };
      },
      apply: (patch) => {
        if (typeof patch.title === "string") updateText("title", patch.title);
        if (typeof patch.excerpt === "string") updateText("subtitle", patch.excerpt);
        if (typeof patch.body === "string") updateText("body", patch.body);
      },
    });
    return unregister;
  }, [collab.canEdit, collab.postId, currentLocalDocument, post.revision, updateText]);

  const updateSelection = useCallback(
    (field: EditableField, anchor: number, head: number) => {
      if (experience === "note" && field === "body" && anchor >= 0 && head >= 0) {
        noteImageSelection.current = { from: Math.min(anchor, head), to: Math.max(anchor, head) };
      }
      if (experience === "article" && field === "body" && anchor >= 0 && head >= 0) {
        articleBodyOffset.current = head;
        const selection = window.getSelection();
        const rect = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
        if (anchor !== head) {
          const start = Math.min(anchor, head), end = Math.max(anchor, head);
          setArticleSelection(rect ? { start, end, backward: anchor > head, text: currentLocalDocument().content.body.slice(start, end), x: rect.left + rect.width / 2, y: rect.top } : null);
          setArticleCaret(null);
        } else {
          setArticleSelection(null);
          const bodyRect = bodySurfaceRef.current?.getBoundingClientRect();
          const body = currentLocalDocument().content.body;
          const lineStart = body.lastIndexOf("\n", head - 1) + 1;
          const nextLine = body.indexOf("\n", head);
          const line = body.slice(lineStart, nextLine < 0 ? body.length : nextLine);
          if (!articleInsertOpen) setArticleCaret(rect && bodyRect && !line.trim() ? { offset: head, x: bodyRect.left - 34, y: Math.max(bodyRect.top, rect.top) } : null);
        }
      } else { setArticleSelection(null); if (!articleInsertOpen) setArticleCaret(null); }
      // The draft store names the subtitle field "excerpt"; same text, two
      // vocabularies.
      const draftField = field === "subtitle" ? "excerpt" : field;
      if (anchor < 0 || head < 0) {
        setOpenWorkspaceItemSelection(collab.postId, null);
      } else {
        const start = Math.min(anchor, head);
        const end = Math.max(anchor, head);
        // The live text is already in memory on the snapshot; walking the
        // Y.Text into a fresh string on EVERY caret move made a multi-MB
        // allocation per keystroke and arrow press.
        const content = currentLocalDocument().content;
        const fieldText =
          (field === "title"
            ? content.title
            : field === "subtitle"
              ? content.subtitle
              : content.body) ?? "";
        setOpenWorkspaceItemSelection(collab.postId, {
          field: draftField,
          start,
          end,
          text: fieldText.slice(start, end),
        });
      }
      if (!ready || anchor < 0 || head < 0) {
        awareness.setLocalStateField("selection", null);
        return;
      }
      const target = documentText(doc, field);
      const selection: RelativeSelectionState = {
        field,
        anchor: bytesToBase64(
          Y.encodeRelativePosition(
            Y.createRelativePositionFromTypeIndex(target, anchor, -1),
          ),
        ),
        head: bytesToBase64(
          Y.encodeRelativePosition(
            Y.createRelativePositionFromTypeIndex(target, head, -1),
          ),
        ),
      };
      awareness.setLocalStateField("selection", selection);
    },
    [experience, articleInsertOpen, awareness, collab.postId, currentLocalDocument, doc, ready],
  );

  const resolveBodySelection = useCallback(() => {
    const selection = awareness.getLocalState()?.selection as RelativeSelectionState | null | undefined;
    if (!selection || selection.field !== "body") return null;
    try {
      const anchor = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(base64ToBytes(selection.anchor)), doc);
      const head = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(base64ToBytes(selection.head)), doc);
      const body = documentText(doc, "body");
      return anchor?.type === body && head?.type === body ? { anchor: anchor.index, head: head.index } : null;
    } catch { return null; }
  }, [awareness, doc]);

  const updateFormattedArticleBody = useCallback((body: string, start: number, end: number, backward: boolean) => {
    articleSelectionPlacementRef.current = {
      doc, itemId: collab.postId, body, anchor: backward ? end : start,
      head: backward ? start : end, focusOrigin: window.document.activeElement,
    };
    updateText("body", body);
    setArticleSelection(null);
  }, [collab.postId, doc, updateText]);

  const formatArticleSelection = useCallback((marker: "**" | "*") => {
    if (!articleSelection || experience !== "article") return;
    const body = currentLocalDocument().content.body;
    const { start, end, backward, text } = articleSelection;
    if (!text || body.slice(start, end) !== text) { setArticleSelection(null); return; }
    const next = `${body.slice(0, start)}${marker}${text}${marker}${body.slice(end)}`;
    updateFormattedArticleBody(next, start + marker.length, end + marker.length, backward);
  }, [experience, articleSelection, currentLocalDocument, updateFormattedArticleBody]);

  const formatArticleBlock = useCallback((prefix: "# " | "## " | "> ") => {
    if (!articleSelection || experience !== "article") return;
    const body = currentLocalDocument().content.body;
    const { start, end, backward, text } = articleSelection;
    if (!text || body.slice(start, end) !== text) { setArticleSelection(null); return; }
    const lineStart = body.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const nextNewline = body.indexOf("\n", Math.max(start, end - 1));
    const lineEnd = nextNewline < 0 ? body.length : nextNewline;
    const block = body.slice(lineStart, lineEnd);
    const nextBlock = block.split("\n").map((line) => line.startsWith(prefix) ? line.slice(prefix.length) : `${prefix}${line}`).join("\n");
    updateFormattedArticleBody(body.slice(0, lineStart) + nextBlock + body.slice(lineEnd),
      lineStart, lineStart + nextBlock.length, backward);
  }, [experience, articleSelection, currentLocalDocument, updateFormattedArticleBody]);

  const insertArticleDivider = useCallback(() => {
    if (experience !== "article") return;
    const body = currentLocalDocument().content.body;
    const at = Math.max(0, Math.min(articleBodyOffset.current, body.length));
    const before = body.slice(0, at), after = body.slice(at);
    const prefix = before && !before.endsWith("\n\n") ? before.endsWith("\n") ? "\n" : "\n\n" : "";
    const suffix = after && !after.startsWith("\n\n") ? after.startsWith("\n") ? "\n" : "\n\n" : "\n\n";
    const inserted = `${prefix}---${suffix}`;
    updateText("body", `${before}${inserted}${after}`);
    setArticleInsertOpen(false);
    bodySurfaceRef.current?.focus();
    window.requestAnimationFrame(() => requestDocumentCaret(at + inserted.length, at + inserted.length));
  }, [experience, currentLocalDocument, updateText]);

  const insertArticleBlock = useCallback((kind: "quote" | "bullet" | "number" | "code") => {
    if (experience !== "article") return;
    const body = currentLocalDocument().content.body;
    const at = Math.max(0, Math.min(articleBodyOffset.current, body.length));
    const lineStart = body.lastIndexOf("\n", at - 1) + 1;
    const nextLine = body.indexOf("\n", at);
    const lineEnd = nextLine < 0 ? body.length : nextLine;
    const blank = body.slice(lineStart, lineEnd);
    if (blank.trim()) return;
    const marker = kind === "quote" ? "> " : kind === "bullet" ? "- " : kind === "number" ? "1. " : "```\n\n```";
    const inserted = `${blank}${marker}`;
    updateText("body", `${body.slice(0, lineStart)}${inserted}${body.slice(lineEnd)}`);
    setArticleInsertOpen(false);
    bodySurfaceRef.current?.focus();
    const caret = lineStart + blank.length + (kind === "code" ? 4 : marker.length);
    window.requestAnimationFrame(() => requestDocumentCaret(caret, caret));
  }, [experience, currentLocalDocument, updateText]);

  const linkArticleSelection = useCallback(() => {
    if (!articleLinkTarget || experience !== "article") return;
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(articleLinkURL.trim()) ? articleLinkURL.trim() : `https://${articleLinkURL.trim()}`);
      if (!(["https:", "http:"].includes(url.protocol) && url.hostname)) throw new Error("Invalid URL");
    } catch { setArticleLinkError("Enter a valid web address."); return; }
    const body = currentLocalDocument().content.body;
    const { start, end, backward, text } = articleLinkTarget;
    if (body.slice(start, end) !== text) { setArticleLinkError("The selected text changed. Select it again."); return; }
    const markdown = `[${text.replaceAll("]", "\\]")}](<${url.href}>)`;
    updateFormattedArticleBody(body.slice(0, start) + markdown + body.slice(end),
      start, start + markdown.length, backward);
    setArticleLinkTarget(null);
    setArticleLinkError("");
  }, [experience, articleLinkTarget, articleLinkURL, currentLocalDocument, updateFormattedArticleBody]);

  const openNoteLink = useCallback(() => {
    const body = currentLocalDocument().content.body;
    const { from, to } = noteImageSelection.current;
    const start = Math.max(0, Math.min(from, body.length));
    const end = Math.max(start, Math.min(to, body.length));
    noteSlashLiteral.current = null;
    setNoteInsertOpen(false);
    setNoteLink({ from: start, to: end, body, label: body.slice(start, end), url: "", error: "" });
  }, [currentLocalDocument]);

  const openNoteCardLink = useCallback(() => {
    const body = currentLocalDocument().content.body;
    const { from, to } = noteImageSelection.current;
    const start = Math.max(0, Math.min(from, body.length));
    const end = Math.max(start, Math.min(to, body.length));
    noteSlashLiteral.current = null;
    setNoteInsertOpen(false);
    setNoteCardLink({ from: start, to: end, body, label: body.slice(start, end), error: "" });
  }, [currentLocalDocument]);

  const insertNoteCardLink = useCallback((target: { id: string; title: string }) => {
    if (!noteCardLink) return;
    if (currentLocalDocument().content.body !== noteCardLink.body) {
      setNoteCardLink(current => current && { ...current, error: "The note changed. Close this link and try again." });
      return;
    }
    const label = (noteCardLink.label.trim() || target.title).replaceAll("[", "\\[").replaceAll("]", "\\]");
    const markdown = `[${label}](<${noteCardHref(target.id)}>)`;
    updateText("body", `${noteCardLink.body.slice(0, noteCardLink.from)}${markdown}${noteCardLink.body.slice(noteCardLink.to)}`);
    setNoteCardLink(null);
    window.requestAnimationFrame(() => { bodySurfaceRef.current?.focus(); requestDocumentCaret(noteCardLink.from + markdown.length, noteCardLink.from + markdown.length); });
  }, [noteCardLink, currentLocalDocument, updateText]);

  const insertNoteChecklist = useCallback(() => {
    if (experience !== "note") return;
    const body = currentLocalDocument().content.body;
    const at = Math.max(0, Math.min(noteImageSelection.current.from, body.length));
    const prefix = at > 0 && body[at - 1] !== "\n" ? "\n" : "";
    const insertion = `${prefix}- [ ] `;
    updateText("body", `${body.slice(0, at)}${insertion}${body.slice(at)}`);
    noteSlashLiteral.current = null;
    setNoteInsertOpen(false);
    window.requestAnimationFrame(() => { bodySurfaceRef.current?.focus(); requestDocumentCaret(at + insertion.length, at + insertion.length); });
  }, [experience, currentLocalDocument, updateText]);

  const insertNoteEmoji = useCallback((emoji: string) => {
    const body = currentLocalDocument().content.body;
    const from = Math.max(0, Math.min(noteImageSelection.current.from, body.length));
    const to = Math.max(from, Math.min(noteImageSelection.current.to, body.length));
    updateText("body", `${body.slice(0, from)}${emoji}${body.slice(to)}`);
    setNoteEmojiOpen(false);
    window.requestAnimationFrame(() => { bodySurfaceRef.current?.focus(); requestDocumentCaret(from + emoji.length, from + emoji.length); });
  }, [currentLocalDocument, updateText]);

  const insertNoteLink = useCallback(() => {
    if (!noteLink) return;
    let url: URL;
    try {
      const raw = noteLink.url.trim();
      url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (!(["https:", "http:"].includes(url.protocol) && url.hostname)) throw new Error("Invalid URL");
    } catch { setNoteLink(current => current && { ...current, error: "Enter a valid web address." }); return; }
    if (!noteLink.label.trim()) { setNoteLink(current => current && { ...current, error: "Add link text." }); return; }
    if (currentLocalDocument().content.body !== noteLink.body) { setNoteLink(current => current && { ...current, error: "The note changed. Close this link and select the text again." }); return; }
    const markdown = `[${noteLink.label.trim().replaceAll("[", "\\[").replaceAll("]", "\\]")}](<${url.href}>)`;
    updateText("body", `${noteLink.body.slice(0, noteLink.from)}${markdown}${noteLink.body.slice(noteLink.to)}`);
    setNoteLink(null);
    window.requestAnimationFrame(() => { bodySurfaceRef.current?.focus(); requestDocumentCaret(noteLink.from + markdown.length, noteLink.from + markdown.length); });
  }, [noteLink, currentLocalDocument, updateText]);


  const [agentPointerRoot, setAgentPointerRoot] = useState<HTMLElement | null>(null);
  const { targets: agentTargets, sessions: pointerSessions } = useMemo(
    () => resolveAgentPointers(doc, active && agentReplayReady ? visiblePeers : []),
    [doc, active, agentReplayReady, visiblePeers, document.content.body, document.content.title, document.content.subtitle],
  );
  const remoteSelections = useMemo(() => {
    // Awareness mutates in place. Its event revision invalidates this cache.
    void remoteRevision;
    const fieldSelections = (field: EditableField) => {
      const selections = selectionForField(awareness, doc, field, visiblePeers, pointerSessions);
      agentTargets.forEach(({ actorId, color, name, from, to, field: targetField }, index) => {
        if (targetField !== field || from === undefined || to === undefined) return;
        selections.push({ clientId: -1 - index * 2, userName: name, color, field, from, to: from, pointer: { id: actorId, edge: "anchor" } });
        if (to !== from) selections.push({ clientId: -2 - index * 2, userName: name, color, field, from: to, to, pointer: { id: actorId, edge: "head" } });
      });
      return selections;
    };
    return { title: fieldSelections("title"), subtitle: fieldSelections("subtitle"), body: fieldSelections("body") };
  }, [awareness, doc, agentTargets, pointerSessions, visiblePeers, remoteRevision]);

  const stopEditing = useCallback(async () => {
    await flushMaterialization();
    await onDone();
  }, [flushMaterialization, onDone]);

  const handleKeyboard = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented || dismissOpenDetails(event.target, event)) return;
      if (experience === "article" && articleSelection && !articleLinkTarget &&
          (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        event.stopPropagation();
        setArticleLinkTarget(articleSelection);
        setArticleLinkURL("");
        setArticleLinkError("");
        return;
      }
      // Folder workspaces do not mount the cloud workspace command dispatcher.
      // Handle history at the editor so browser undo cannot change only the DOM.
      if (transport === "local" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "z" || key === "y") {
          event.preventDefault();
          event.stopPropagation();
          if (key === "y" || event.shiftKey) historyRef.current.redo();
          else historyRef.current.undo();
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        void stopEditing();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void stopEditing();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushMaterialization();
      }
    },
    [articleLinkTarget, articleSelection, experience, flushMaterialization, stopEditing, transport],
  );

  // When this was written. A look that declares a metadata node is asking for
  // it, and the note-taking apps this engine answers to show it while typing.
  const editorDate = useMemo(
    () => formatArticleDate(post.updatedAt ?? post.date, { style: "short" }),
    [post.date, post.updatedAt],
  );
  const displayDocument = useMemo(
    () => resolveDocumentAssets ? resolveDocumentAssets(document) : document,
    [document, resolveDocumentAssets],
  );
  const bodyImageSources = useMemo(() => Object.fromEntries(
    document.content.assets.flatMap((asset, index) => {
      const source = displayDocument.content.assets[index]?.src;
      return asset.kind === "image" && source ? [[asset.src, source]] : [];
    }),
  ), [document.content.assets, displayDocument.content.assets]);
  const bodyImageCaptions = useMemo(() => Object.fromEntries(
    document.content.assets.filter((asset) => asset.kind === "image").map((asset) => [asset.src, asset.caption ?? ""]),
  ), [document.content.assets]);
  const bodyImageAltTexts = useMemo(() => Object.fromEntries(
    document.content.assets.filter((asset) => asset.kind === "image" && asset.alt !== undefined).map((asset) => [asset.src, asset.alt!]),
  ), [document.content.assets]);
  const bodyImagePlacements = useMemo(() => Object.fromEntries(
    document.content.assets.filter((asset) => asset.kind === "image").map((asset) => [asset.src, asset.placement ?? "inline"]),
  ), [document.content.assets]);
  const [selectedBodyImage, setSelectedBodyImage] = useState<string | null>(null);
  const [editingBodyImageAlt, setEditingBodyImageAlt] = useState<string | null>(null);
  const galleryImages = useMemo(() => document.content.assets.filter((asset) => asset.kind === "image"), [document.content.assets]);
  const updateImageCaption = useCallback((path: string, value: string) => {
    const current = currentLocalDocument();
    if (!current.content.assets.some((asset) => asset.src === path)) return;
    const caption = value.trim();
    updateDocumentSnapshot({
      ...current,
      content: {
        ...current.content,
        assets: current.content.assets.map((asset) => asset.src === path ? { ...asset, caption: caption || undefined } : asset),
      },
    });
  }, [currentLocalDocument, updateDocumentSnapshot]);
  const updateImageAlt = useCallback((path: string, value: string) => {
    const current = currentLocalDocument();
    if (!current.content.assets.some((asset) => asset.src === path)) return;
    updateDocumentSnapshot({ ...current, content: { ...current.content,
      assets: current.content.assets.map((asset) => asset.src === path ? { ...asset, alt: value.trim() } : asset),
    } });
  }, [currentLocalDocument, updateDocumentSnapshot]);
  const updateImagePlacement = useCallback((path: string, placement: "inline" | "wide" | "full") => {
    const current = currentLocalDocument();
    if (!current.content.assets.some((asset) => asset.src === path)) return;
    updateDocumentSnapshot({ ...current, content: { ...current.content,
      assets: current.content.assets.map((asset) => asset.src === path ? { ...asset, placement } : asset),
    } });
  }, [currentLocalDocument, updateDocumentSnapshot]);
  const agentReplay = useMemo(() => active && agentReplayReady && localPresence
    ? { doc, peers: localPresence.peers, pointerTargets: agentTargets } : undefined, [active, agentReplayReady, doc, localPresence, agentTargets]);
  const decisionTemplate = isDecisionTemplate(activeTemplate.id, activeTemplate);
  const archivedDecision = decisionTemplate && Boolean(document.content.fields.supersededBy);
  const editableFields = useMemo(() => activeTemplate.fields
    .filter(field => field.visibility !== "hidden" &&
      !(decisionTemplate && field.id === "supersededBy") && !(archivedDecision && field.id === "status"))
    .map(field => decisionTemplate && field.id === "status" && field.type === "enum" && document.content.fields.status !== "superseded"
      ? { ...field, options: field.options.filter(option => option.value !== "superseded") } : field),
  [activeTemplate.fields, archivedDecision, decisionTemplate, document.content.fields.status]);
  const slots = useMemo(
    () => ({
      bindings: {
        "content.title": (experience === "note" ? <div className="tt-note-title-row"><CollaborativeTextarea
            field="title"
            label="Title"
            placeholder="Untitled"
            value={document.content.title}
            selections={remoteSelections.title}
            replay={agentReplay}
            onChange={(value) => updateText("title", value)}
            onSelection={updateSelection}
            inputRef={titleRef}
            onAdvance={() => { bodySurfaceRef.current?.focus(); requestDocumentCaret(0, 0); }}
            grow
          /><div ref={noteInsertRef} className="tt-note-insert">
            <button type="button" aria-label="Add to note" aria-expanded={noteInsertOpen} title="Add to card" onClick={() => { noteSlashLiteral.current = null; setNoteInsertOpen((open) => !open); }}>+</button>
            {noteInsertOpen && <div className="tt-note-insert-menu" role="menu" aria-label="Add to note" onKeyDown={(event) => {
              if (event.key === "#" || event.key === "^" || event.key === "!" || event.key === "*" || event.key === "=") {
                const choice = event.key === "#" ? "Tag" : event.key === "^" ? "Link" : event.key === "!" ? "Image" : event.key === "=" ? "Template" : "Color";
                const item = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(button => button.textContent === choice && !button.disabled);
                if (item) { event.preventDefault(); item.click(); }
                return;
              }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
              const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
              if (!items.length) return;
              event.preventDefault();
              const current = items.indexOf(window.document.activeElement as HTMLButtonElement);
              const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
                (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }}>
              {document.content.tags.length < 500 && <button type="button" role="menuitem" onClick={() => { noteSlashLiteral.current = null; setNoteInsertOpen(false); noteTagInput.current?.focus(); }}>Tag</button>}
              {(!activeTemplate.fields.some(field => field.id === "parents") || activeTemplate.fields.some(field => field.id === "parents" && field.type === "reference" && field.target === "document" && field.visibility !== "hidden")) && <button type="button" role="menuitem" onClick={() => {
                noteSlashLiteral.current = null; setNoteInsertOpen(false); setNoteParentOpen(true);
                requestAnimationFrame(() => {
                  const field = noteInsertRef.current?.closest(".tt-unified-editor")?.querySelector<HTMLElement>('[data-field-id="parents"]');
                  const picker = field?.querySelector<HTMLDetailsElement>("details");
                  if (picker) picker.open = true;
                  field?.closest<HTMLDetailsElement>(".tt-field-details")?.setAttribute("open", "");
                  field?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
                });
              }}>Parent</button>}
              <button type="button" role="menuitem" onClick={renderNoteCardLinkPicker ? openNoteCardLink : openNoteLink}>Link</button>
              {renderNoteCardLinkPicker && <button type="button" role="menuitem" onClick={openNoteLink}>Web link</button>}
              {onPasteImages && <button type="button" role="menuitem" disabled={imagePastePending} onClick={() => { noteSlashLiteral.current = null; setNoteInsertOpen(false); noteImageInput.current?.click(); }}>Image</button>}
              {renderNoteTemplatePicker && <button type="button" role="menuitem" onClick={() => { noteSlashLiteral.current = null; setNoteInsertOpen(false); setNoteTemplate({body: currentLocalDocument().content.body, at: noteImageSelection.current.from}); }}>Template</button>}
              <button type="button" role="menuitem" onClick={insertNoteChecklist}>Checklist</button>
              <button type="button" role="menuitem" onClick={() => { noteSlashLiteral.current = null; setNoteInsertOpen(false); setNoteEmojiOpen(true); }}>Emoji</button>
              <button type="button" role="menuitem" onClick={() => { noteSlashLiteral.current = null; setNoteInsertOpen(false); setNoteColorOpen(true); }}>Color</button>
            </div>}
            {noteEmojiOpen && <NoteEmojiPicker onPick={insertNoteEmoji} onCancel={() => { setNoteEmojiOpen(false); bodySurfaceRef.current?.focus(); }} />}
          </div></div> :
          <CollaborativeTextarea
            field="title"
            label="Title"
            placeholder={experience === "article" ? "Title" : "Untitled"}
            value={document.content.title}
            selections={remoteSelections.title}
            replay={agentReplay}
            onChange={(value) => updateText("title", value)}
            onSelection={updateSelection}
            inputRef={titleRef}
            onAdvance={experience === "article" ? () => subtitleRef.current?.focus() : undefined}
            grow
          />),
        ...(experience === "article" || showSubtitle || document.content.subtitle?.trim()
          ? {
              "content.subtitle": (
                <CollaborativeTextarea
                  field="subtitle"
                  label={experience === "article" ? "Subtitle" : "Description"}
                  placeholder={experience === "article" ? "Add a subtitle" : "Add a description"}
                  value={document.content.subtitle ?? ""}
                  selections={remoteSelections.subtitle}
                  replay={agentReplay}
                  onChange={(value) => updateText("subtitle", value)}
                  onSelection={updateSelection}
                  inputRef={subtitleRef}
                  onAdvance={experience === "article" ? () => { bodySurfaceRef.current?.focus(); requestDocumentCaret(0, 0); } : undefined}
                  grow
                />
              ),
            }
          : {}),
        ...Object.fromEntries(
          editableFields
            .map((field) => {
              const previewValue = displayDocument.content.fields[field.id];
              return [
                `content.fields.${field.id}`,
                <FieldInput
                  key={field.id}
                  field={field}
                  value={document.content.fields[field.id]}
                  imagePreviewSource={field.type === "image" && typeof previewValue === "string" ? previewValue : undefined}
                  onChange={(value) => updateField(field.id, value)}
                  referenceChoices={referenceChoices} documentReferences={documentReferences}
                  onOpenReference={onOpenReference}
                  embedded
                />,
              ];
            }),
        ),
      },
      // The body is markdown, and saying so here is what lets the renderer
      // hand it to a markdown surface instead of the plain one every other
      // binding gets.
      prose: {
        "content.body": (
          <div className="tt-collaborative-field tt-field-body">
            <MarkdownSurface
              label="Document body"
              placeholder="Start writing"
              value={document.content.body}
              selections={remoteSelections.body}
              onChange={(value, range) => updateText("body", value, range)}
              onCompositionStart={() => {
                compositionBaselineRef.current = ready
                  ? capturePreReadyTextBaseline(documentText(doc, "body")) : null;
                undoManagerRef.current?.stopCapturing();
              }}
              onCompositionCommit={(value, caret, range) => {
                const baseline = compositionBaselineRef.current;
                compositionBaselineRef.current = null;
                if (!baseline || recoveryBlockedRef.current) return { value, caret };
                try {
                  const target = documentText(doc, "body");
                  // The DOM stayed at the composition's starting history while
                  // peers continued editing. Delete only those starting IDs.
                  const operations = preReadyTextOperations(baseline.text, value,
                    target.toString(), { baseline, target },
                    range && { start: range.from, end: range.to, insert: range.insert });
                  const merged = operations.reduce((text, operation) =>
                    text.slice(0, operation.start) + operation.insert + text.slice(operation.end),
                  target.toString());
                  requireDocumentSnapshot({ ...documentRef.current,
                    content: { ...documentRef.current.content, body: merged } });
                  applyPreReadyTextOperations(target, operations, userEditOrigin.current);
                  undoManagerRef.current?.stopCapturing();
                  return { value: merged, caret: caret === null ? null
                    : mapSelection(value, merged, { anchor: caret, head: caret }).head };
                } catch {
                  preReadyLocalRef.current = { ...documentRef.current,
                    content: { ...documentRef.current.content, body: value } };
                  preserveRecovery(providerRef.current?.learnedEpoch ?? 0, "local-recovery");
                  return { value, caret };
                }
              }}
              onSelection={(anchor, head) =>
                updateSelection("body", anchor, head)
              }
              surfaceRef={bodySurfaceRef}
              resolveSelection={resolveBodySelection}
              onPasteImages={onPasteImages ? pasteImages : undefined}
              onSlash={experience === "note" ? (insertLiteral) => { noteSlashLiteral.current = insertLiteral; setNoteInsertOpen(true); } : undefined}
              checklistShortcut={experience === "note"}
              imageSources={experience === "article" || experience === "note" ? bodyImageSources : undefined}
              imageCaptions={experience === "article" ? bodyImageCaptions : undefined}
              imageAltTexts={experience === "article" ? bodyImageAltTexts : undefined}
              imagePlacements={experience === "article" ? bodyImagePlacements : undefined}
              selectedImagePath={experience === "article" ? selectedBodyImage : undefined}
              onImageSelect={experience === "article" ? setSelectedBodyImage : undefined}
              editingAltPath={experience === "article" ? editingBodyImageAlt : undefined}
              onImageAltOpen={experience === "article" ? setEditingBodyImageAlt : undefined}
              onImageAltClose={experience === "article" ? () => setEditingBodyImageAlt(null) : undefined}
              onImageCaptionChange={experience === "article" ? updateImageCaption : undefined}
              onImageAltChange={experience === "article" ? updateImageAlt : undefined}
              onImagePlacementChange={experience === "article" ? updateImagePlacement : undefined}
              renderDividers={experience === "article"}
              disabled={imagePastePending}
            />
            {agentReplay && <AgentEditReplay source={agentReplay} field="body" value={document.content.body} />}
          </div>
        ),
      },
    }),
    [agentReplay, editableFields, experience, displayDocument.content.fields, document.content.body, document.content.fields, document.content.subtitle, document.content.title, bodyImageSources, bodyImageCaptions, updateImageCaption, imagePastePending, noteInsertOpen, noteEmojiOpen, renderNoteTemplatePicker, currentLocalDocument, insertNoteEmoji, onPasteImages, openNoteLink, openNoteCardLink, renderNoteCardLinkPicker, insertNoteChecklist, pasteImages, referenceChoices, documentReferences, onOpenReference, remoteSelections, resolveBodySelection, showSubtitle, updateField, updateSelection, updateText],
  );

  /** Declared fields the template does not bind anywhere in its item spec.
   * They still need an input, or a declared field is writable only by agents. */
  const unboundFields = useMemo(() => {
    const bound = collectBoundFields(activeTemplate.item);
    return editableFields.filter(field => !bound.has(field.id));
  }, [activeTemplate, editableFields]);
  const declaresTitle = useMemo(() => declaresDocumentBinding(activeTemplate.item, "content.title"), [activeTemplate.item]);
  const fallbackTitle = collab.canEdit && activeTemplate.id !== "texttext.gallery" && !declaresTitle;
  const detailsCount = unboundFields.length + (fallbackTitle ? 1 : 0);
  const retryBaseline = useCallback(() => {
    setBaselineFailure(null);
    setError(null);
    setSaveState("local");
    setProviderAttempt((attempt) => attempt + 1);
  }, []);
  const saveStateLabel = localDocument ? "" : editorSaveLabel(saveState, networkEnabled, ready, error);

  if (!active) return null;
  if (recoveryCopies.length) {
    return (
      <section className="tt-unified-editor tt-baseline-failure" role="alert">
        <div className="tt-baseline-failure-copy">
          <h1>{accessLoss ?? recoveryHeading(recoveryCopies)}</h1>
          <p>Editing has stopped. Download the recovery copies before reopening.</p>
          <p>{recoveryDurable
            ? "Your local copy is kept on this device. Download it to recover your edits."
            : "Device storage is unavailable. Download your local copy before closing this page."}</p>
          <button type="button" className="ac-btn ac-btn-gray" onClick={async () => {
            setRecoveryError(null);
            const saved = await downloadJsonCopy(`texttext-recovery-${collab.postId}-${Date.now()}.json`, recoveryCopies);
            setRecoveryDownloaded(saved);
            if (!saved) setRecoveryError("The copy was not saved. Choose a location and try again before reopening.");
          }}>Download local copy</button>
          <button type="button" className="ac-btn ac-btn-gray" disabled={!recoveryDownloaded} onClick={async () => {
            if (!await acknowledgeRetiredOutboxes(recoveryCopies)) {
              setRecoveryError("Your local recovery copy could not be acknowledged. Please try again.");
              return;
            }
            acknowledgeMaterializationRecoveries(recoveryCopies);
            let remaining;
            try {
              remaining = await readDocumentRecoveries(collab.postId);
            } catch {
              setRecoveryError("The remaining local copies could not be checked. Please try again before reopening.");
              return;
            }
            if (remaining.copies.length) {
              setRecoveryCopies(remaining.copies);
              setRecoveryDurable(remaining.durable);
              setRecoveryDownloaded(false);
              setRecoveryError("Another local copy needs saving before this document can reopen.");
              return;
            }
            window.location.reload();
          }}>Open current version</button>
          {recoveryError && <p>{recoveryError}</p>}
        </div>
      </section>
    );
  }
  if (baselineFailure && !hasDocumentSnapshot(doc)) {
    return (
      <section className="tt-unified-editor tt-baseline-failure" role="alert">
        <div className="tt-baseline-failure-copy">
          <h1>This document could not be loaded for editing</h1>
          <p>The saved version could not be loaded. Any text entered here has not been confirmed by the server. Keep this page open and retry, or download your local copy.</p>
          <button type="button" className="ac-btn ac-btn-gray" onClick={retryBaseline}>
            Reload document
          </button>
          <button type="button" className="ac-btn ac-btn-gray" onClick={() => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(currentLocalDocument(), null, 2)], { type: "application/json" }));
            const link = window.document.createElement("a");
            link.href = url;
            link.download = `texttext-local-${collab.postId}.json`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>Download local copy</button>
        </div>
      </section>
    );
  }
  const documentSurface = <DocumentRenderer
    document={displayDocument}
    documentId={networkEnabled ? (post.id ?? post.slug) : undefined}
    template={activeTemplate}
    metadata={{ date: editorDate }}
    slots={slots}
    className="tt-document-editor"
  />;
  return (
    <section ref={setAgentPointerRoot} className="tt-unified-editor" role="main" aria-label="Edit item" data-ai-item-id={collab.postId} data-note-color={experience === "note" ? noteColor(document.content.fields.texttextNoteColor) : undefined} onKeyDown={handleKeyboard}>
      {experience === "note" && <NoteIconControl value={document.content.fields.texttextNoteIcon} onChange={icon => updateField("texttextNoteIcon", icon)} />}
      {choosingTemplate && availableTemplates && availableTemplates.length > 0 && (
        // eslint-disable-next-line react-hooks/refs -- The injected library receives event handlers; it does not invoke them during render.
        renderTemplateLibrary ? renderTemplateLibrary({
          // These are event callbacks; the library must not invoke them while rendering.
          onClose: () => setChoosingTemplate(false),
          onApply: (selected) => {
            updateDocumentSnapshot({ ...currentLocalDocument(), presentation: {
              ...currentLocalDocument().presentation,
              template: { id: selected.id, version: selected.version },
            } });
            setChoosingTemplate(false);
          },
        }) : <WorkspaceTypeLibrary
          handle={blog.handle}
          document={document}
          targetItemCount={1}
          onClose={() => setChoosingTemplate(false)}
          onApply={(selected) => {
            updateDocumentSnapshot({
              ...currentLocalDocument(),
              presentation: {
                ...currentLocalDocument().presentation,
                template: { id: selected.id, version: selected.version },
              },
            });
            setChoosingTemplate(false);
          }}
        />
      )}
      <WorkspaceActionBarPortal>
        <div className="post-top-action-bar applecms is-edit" role="group" aria-label="Document controls">
          <div className="post-action-toolbar ac-chrome">
            {leadingControls}
        {networkEnabled && <ParticipantsRow key={collab.postId} postId={networkEnabled ? collab.postId : null}
          handle={blog.handle} canReviewChanges={canReviewAgentChanges} />}
          {experience !== "article" && (onChooseTemplate || (availableTemplates && availableTemplates.length > 0)) && (
            <button
              type="button"
              className="ac-btn ac-btn-gray tt-look-button"
              onClick={() => {
                if (availableTemplates?.length) setChoosingTemplate(true);
                else onChooseTemplate?.();
              }}
            >
              <span>Look</span>
              <span className="tt-look-name">{activeTemplate.name}</span>
            </button>
          )}
          {(
            <details className="tt-editor-more">
            <summary aria-label="Editor actions" title="Editor actions">
              <span aria-hidden="true">•••</span>
            </summary>
            <div className="tt-editor-more-menu">
              {experience === "article" && (onChooseTemplate || (availableTemplates && availableTemplates.length > 0)) && (
                <button type="button" onClick={() => {
                  if (availableTemplates?.length) setChoosingTemplate(true);
                  else onChooseTemplate?.();
                }}>Change look</button>
              )}
              {onCustomizeDocument && (
                <button type="button" onClick={onCustomizeDocument}>
                  Customize this document
                </button>
              )}
              {canAddSubtitle && (
                <button
                  type="button"
                  onClick={() => {
                    setShowSubtitle(true);
                    window.requestAnimationFrame(() =>
                      subtitleRef.current?.focus(),
                    );
                  }}
                >
                  Add a description
                </button>
              )}
              {networkEnabled && post.id && blog.handle && (
                <button type="button" onClick={() => setHistoryOpen(true)}>
                  Earlier versions
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  className="tt-editor-more-destructive"
                  onClick={() => void onDelete()}
                >
                  Move to Trash
                </button>
              )}
            </div>
          </details>
          )}
          {experience !== "note" && <button type="button" className="ac-btn ac-btn-gray" onClick={() => void stopEditing()}>
            <span className="tt-stop-edit-label-full">{experience === "article" ? "Done" : transport === "local" ? "Save" : "Stop editing"}</span>
            <span className="tt-stop-edit-label-compact">{experience === "article" ? "Done" : transport === "local" ? "Save" : "Done"}</span>
          </button>}
            <div className={`tt-save-state is-${saveState}`}>
              {saveStateLabel}
            </div>
            <StatusAnnouncement message={saveStateLabel || null} />
          </div>
        </div>
      </WorkspaceActionBarPortal>
      {historyOpen && post.id && (
        <DocumentHistoryDialog
          handle={blog.handle}
          post={post}
          onClose={() => setHistoryOpen(false)}
          onRestored={() => setProviderAttempt((attempt) => attempt + 1)}
        />
      )}
      {findActive && (
        <div className="post-action-find-row" role="search" aria-label="Find and replace">
          {/* Replace lands as one ordinary edit through updateText, which is
              why Cmd+Z takes the whole change back in a single step. */}
          <div className="post-action-replace">
            <input
              ref={findFieldRef}
              className="post-action-replace-input"
              type="text"
              aria-label="Find in document"
              placeholder="Find"
              value={findValue}
              onChange={(event) => setFindValue(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  replaceFieldRef.current?.focus();
                  return;
                }
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (findValue) setFindValue("");
                else setFindActive(false);
              }}
            />
            <input
              ref={replaceFieldRef}
              className="post-action-replace-input"
              type="text"
              aria-label="Replace with"
              placeholder="Replace with"
              value={replaceValue}
              onChange={(event) => setReplaceValue(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  runReplaceAll();
                  return;
                }
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (replaceValue) setReplaceValue("");
                else setFindActive(false);
              }}
            />
            <button
              type="button"
              className="ac-btn ac-btn-gray post-action-replace-run"
              disabled={!findValue}
              onClick={runReplaceAll}
            >
              Replace all
            </button>
          </div>
        </div>
      )}
      {!localDocument && <EditorSaveNotice state={saveState} onRetry={retrySaving} />}
      {!(experience === "article" || experience === "note") && !document.content.title.trim() && !document.content.body.trim() && (detailsCount > 0 || activeTemplate.id === "texttext.gallery") && <p className="workspace-post-body-status">Add details to get started.</p>}
      {/* No byline while writing: an author and a reading time are reader
          chrome, and showing them here turns the page into a preview of
          itself instead of the thing being written.

          The DATE is different. It is when you wrote this, a look that
          declares a metadata node is asking for it as part of its design, and
          the note-taking apps this engine answers to all show it while you
          type. Withholding it meant a look could ask for a date line and get
          nothing in the one place its author was looking. */}
      {activeTemplate.id === "texttext.gallery" ? <div className="tt-gallery-edit-layout">{documentSurface}<aside className="tt-gallery-edit-details" aria-label="Image details">
        <h2>Details</h2>
        <label>Title<input aria-label="Image title" value={document.content.title} onChange={(event) => updateText("title", event.target.value)} maxLength={240} /></label>
        {galleryImages.map((asset, index) => <div key={asset.id} className="tt-gallery-image-fields">{galleryImages.length > 1 && <><h3>Image {index + 1}</h3><label>Photo title<input aria-label={`Image ${index + 1} title`} value={asset.title ?? ""} onChange={(event) => {
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, assets: current.content.assets.map((entry) => entry.id === asset.id ? { ...entry, title: event.target.value } : entry) } });
        }} maxLength={240} placeholder={asset.alt || `Image ${index + 1}`} /></label></>}<label>Caption<textarea aria-label={galleryImages.length === 1 ? "Image caption" : `Image ${index + 1} caption`} value={asset.caption ?? (galleryImages.length === 1 ? document.content.body : "")} onChange={(event) => {
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, assets: current.content.assets.map((entry) => entry.id === asset.id ? { ...entry, caption: event.target.value } : entry) } });
        }} rows={3} placeholder="Add a caption" /></label><label>Summary<textarea aria-label={galleryImages.length === 1 ? "Image summary" : `Image ${index + 1} summary`} value={asset.summary ?? ""} onChange={(event) => {
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, assets: current.content.assets.map((entry) => entry.id === asset.id ? { ...entry, summary: event.target.value } : entry) } });
        }} rows={3} maxLength={4000} placeholder="Add a summary" /></label><label>Source<input aria-label={galleryImages.length === 1 ? "Image source" : `Image ${index + 1} source`} type="url" placeholder="https://" value={asset.sourceUrl ?? (typeof document.content.fields.sourceUrl === "string" ? document.content.fields.sourceUrl : "")} onChange={(event) => {
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, assets: current.content.assets.map((entry) => entry.id === asset.id ? { ...entry, sourceUrl: event.target.value } : entry) } });
        }} /></label><div className="tt-gallery-edit-tags"><h4>Tags</h4><div>{(asset.tags ?? document.content.tags).map(tag => <span key={tag}>{tag}<button type="button" aria-label={galleryImages.length === 1 ? `Remove ${tag}` : `Remove ${tag} from image ${index + 1}`} onClick={() => {
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, assets: current.content.assets.map(entry => entry.id === asset.id ? { ...entry, tags: (entry.tags ?? current.content.tags).filter(value => value !== tag) } : entry) } });
        }}>×</button></span>)}</div><form onSubmit={event => {
          event.preventDefault();
          const tag = (galleryTagDrafts[asset.id] ?? "").trim().replace(/^#/, "").slice(0, 120);
          if (!tag || (asset.tags ?? document.content.tags).some(value => value.toLocaleLowerCase() === tag.toLocaleLowerCase())) return;
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, assets: current.content.assets.map(entry => entry.id === asset.id ? { ...entry, tags: [...(entry.tags ?? current.content.tags), tag] } : entry) } });
          setGalleryTagDrafts(drafts => ({ ...drafts, [asset.id]: "" }));
        }}><input aria-label={galleryImages.length === 1 ? "Add image tag" : `Add tag to image ${index + 1}`} placeholder="Add a tag" value={galleryTagDrafts[asset.id] ?? ""} onChange={event => setGalleryTagDrafts(drafts => ({ ...drafts, [asset.id]: event.target.value }))} maxLength={121} /><button type="submit" disabled={!(galleryTagDrafts[asset.id] ?? "").trim()}>Add</button></form></div></div>)}
        {document.content.body.trim() && galleryImages.length > 1 && <label>Collection note<textarea aria-label="Collection note" value={document.content.body} onChange={(event) => updateText("body", event.target.value)} rows={3} /></label>}
        {galleryImages.length !== 1 && <><label>Source<input aria-label="Image source" type="url" placeholder="https://" value={typeof document.content.fields.sourceUrl === "string" ? document.content.fields.sourceUrl : ""} onChange={(event) => {
          const current = currentLocalDocument();
          const source = event.target.value;
          updateDocumentSnapshot({ ...current, content: { ...current.content, fields: { ...current.content.fields,
            sourceUrl: source || null, sourceLabel: source || null, links: source ? [{ href: source, label: source }] : [],
          } } });
        }} /></label>
        <div className="tt-gallery-edit-tags"><h3>Tags</h3><div>{document.content.tags.map((tag) => <span key={tag}>{tag}<button type="button" aria-label={`Remove ${tag}`} onClick={() => {
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, tags: current.content.tags.filter((value) => value !== tag) } });
        }}>×</button></span>)}</div>{document.content.tags.length < 500 && <form onSubmit={(event) => {
          event.preventDefault();
          const tag = tagDraft.trim().replace(/^#/, "").slice(0, 120);
          if (!tag) return;
          const current = currentLocalDocument();
          if (current.content.tags.some((value) => value.toLocaleLowerCase() === tag.toLocaleLowerCase())) return;
          updateDocumentSnapshot({ ...current, content: { ...current.content, tags: [...current.content.tags, tag] } });
          setTagDraft("");
        }}><input aria-label="Add image tag" placeholder="Add a tag" value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} maxLength={121} /><button type="submit" disabled={!tagDraft.trim()}>Add</button></form>}</div></>}
      </aside></div> : documentSurface}
      {experience === "note" && <section className="tt-article-topics tt-note-tags" aria-label="Note tags">
      {experience === "note" && !activeTemplate.fields.some(field => field.id === "parents") && (noteParentOpen || Array.isArray(document.content.fields.parents) && document.content.fields.parents.length > 0) && <div className="tt-note-parents" aria-label="Note parents" data-field-id="parents">
        <FieldInput field={{ id: "parents", label: "Parents", type: "reference", target: "document", multiple: true, required: false, visibility: "public" }} value={document.content.fields.parents}
          onChange={value => updateField("parents", value)} documentReferences={documentReferences} referenceChoices={referenceChoices} onOpenReference={onOpenReference} />
        {noteParentOpen && <button type="button" onClick={event => {
          const picker = event.currentTarget.closest(".tt-note-parents")?.querySelector<HTMLDetailsElement>("details");
          if (picker) picker.open = false;
          setNoteParentOpen(false); bodySurfaceRef.current?.focus();
        }}>Done choosing parents</button>}
      </div>}
      {experience === "note" && noteLink && <form className="tt-note-link" aria-label="Add note link" onSubmit={event => { event.preventDefault(); insertNoteLink(); }} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setNoteLink(null); bodySurfaceRef.current?.focus(); } }}>
        <input autoFocus aria-label="Note link address" type="url" placeholder="https://example.com" value={noteLink.url} onChange={event => setNoteLink(current => current && { ...current, url: event.target.value, error: "" })} />
        <input aria-label="Note link text" placeholder="Link text" value={noteLink.label} onChange={event => setNoteLink(current => current && { ...current, label: event.target.value, error: "" })} />
        <button type="submit">Insert link</button><button type="button" onClick={() => { setNoteLink(null); bodySurfaceRef.current?.focus(); }}>Cancel</button>
        {noteLink.error && <p role="alert">{noteLink.error}</p>}
      </form>}
      {experience === "note" && noteTemplate && renderNoteTemplatePicker && renderNoteTemplatePicker({body: noteTemplate.body, onCancel: () => { setNoteTemplate(null); bodySurfaceRef.current?.focus(); }, onPick: text => {
        const body = currentLocalDocument().content.body;
        if (body !== noteTemplate.body) throw new Error("The note changed. Reopen templates at the insertion point.");
        const at = Math.max(0, Math.min(noteTemplate.at, body.length));
        updateText("body", body.slice(0, at) + text + body.slice(at)); setNoteTemplate(null);
        requestAnimationFrame(() => { bodySurfaceRef.current?.focus(); requestDocumentCaret(at + text.length, at + text.length); });
      }})}
      {experience === "note" && noteCardLink && renderNoteCardLinkPicker && <div className="tt-note-link" aria-label="Add card link">{renderNoteCardLinkPicker({ onPick: insertNoteCardLink, onCancel: () => { setNoteCardLink(null); bodySurfaceRef.current?.focus(); } })}{noteCardLink.error && <p role="alert">{noteCardLink.error}</p>}</div>}
      {experience === "note" && noteColorOpen && <div className="tt-note-colors" role="group" aria-label="Card color" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setNoteColorOpen(false); bodySurfaceRef.current?.focus(); } }}><span>Card color</span>{NOTE_COLORS.map(color => <button key={color} type="button" data-color={color} aria-label={color === "default" ? "Default card color" : `${color} card color`} aria-pressed={noteColor(document.content.fields.texttextNoteColor) === color} onClick={() => { updateField("texttextNoteColor", color); setNoteColorOpen(false); bodySurfaceRef.current?.focus(); }}>{color}</button>)}</div>}
        <h3>Tags</h3>
        <div className="tt-article-topic-list">{document.content.tags.slice(0, 500).map((topic) => <span key={topic}>#{topic}<button type="button" aria-label={`Remove ${topic}`} onClick={() => {
          const current = currentLocalDocument();
          updateDocumentSnapshot({ ...current, content: { ...current.content, tags: current.content.tags.filter((tag) => tag !== topic) } });
        }}>×</button></span>)}</div>
        {document.content.tags.length < 500 && <form onSubmit={(event) => {
          event.preventDefault();
          const topic = tagDraft.trim().replace(/^#/, "").slice(0, 40);
          if (!topic) return;
          const current = currentLocalDocument();
          if (current.content.tags.some((tag) => tag.toLocaleLowerCase() === topic.toLocaleLowerCase())) return;
          updateDocumentSnapshot({ ...current, content: { ...current.content, tags: [...current.content.tags, topic].slice(0, 500) } });
          setTagDraft("");
        }}><input ref={noteTagInput} aria-label="Add note tag" placeholder="Add a tag" value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} maxLength={41} /><button type="submit" disabled={!tagDraft.trim()}>Add</button></form>}
        <button type="button" className="tt-note-finish" onClick={() => void stopEditing()} title={`Finish card (${shortcut("⌘ Enter")})`}>Finish</button>
      </section>}
      {onPasteImages && experience === "note" && <input ref={noteImageInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden aria-label="Choose note images" onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        if (files.length) pasteImages(files, noteImageSelection.current);
      }} />}
      {onPasteImages && articleCaret && experience === "article" && <div ref={articleInsertRef} className="tt-article-insert" style={{ left: articleCaret.x, top: articleCaret.y }}>
        <button type="button" aria-label="Insert story content" aria-expanded={articleInsertOpen} title="Insert content" onMouseDown={(event) => event.preventDefault()} onClick={() => setArticleInsertOpen(open => !open)}>+</button>
        {articleInsertOpen && <div className="tt-article-insert-menu" role="menu" aria-label="Insert story content" style={articleCaret.y > (typeof window === "undefined" ? Infinity : window.innerHeight - 240) ? { top: "auto", bottom: 0 } : undefined} onMouseDown={event => event.preventDefault()} onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
          if (!items.length) return;
          event.preventDefault();
          const current = items.indexOf(window.document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}><button type="button" role="menuitem" onClick={() => { setArticleInsertOpen(false); articleImageInput.current?.click(); }}>Image</button><button type="button" role="menuitem" onClick={() => insertArticleBlock("quote")}>Quote</button><button type="button" role="menuitem" onClick={() => insertArticleBlock("bullet")}>Bulleted list</button><button type="button" role="menuitem" onClick={() => insertArticleBlock("number")}>Numbered list</button><button type="button" role="menuitem" onClick={() => insertArticleBlock("code")}>Code block</button><button type="button" role="menuitem" onClick={insertArticleDivider}>Divider</button></div>}
      </div>}
      {onPasteImages && experience === "article" && <input ref={articleImageInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden aria-label="Choose story images" onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        if (files.length) pasteImages(files, { from: articleBodyOffset.current, to: articleBodyOffset.current });
      }} />}
      {articleSelection && !articleLinkTarget && experience === "article" && <div className="tt-article-format" role="toolbar" aria-label="Format selected story text" style={{ left: Math.max(90, Math.min(typeof window === "undefined" ? articleSelection.x : window.innerWidth - 90, articleSelection.x)), top: Math.max(8, articleSelection.y - 48) }}>
        <button type="button" aria-label="Bold" title="Bold" onMouseDown={(event) => event.preventDefault()} onClick={() => formatArticleSelection("**")}><strong>B</strong></button>
        <button type="button" aria-label="Italic" title="Italic" onMouseDown={(event) => event.preventDefault()} onClick={() => formatArticleSelection("*")}><em>I</em></button>
        <button type="button" aria-label="Link" title="Link" onMouseDown={(event) => event.preventDefault()} onClick={() => { setArticleLinkTarget(articleSelection); setArticleLinkURL(""); setArticleLinkError(""); }}>⌁</button>
        <button type="button" aria-label="Heading" title="Heading" onMouseDown={(event) => event.preventDefault()} onClick={() => formatArticleBlock("# ")}>T</button>
        <button type="button" aria-label="Subheading" title="Subheading" onMouseDown={(event) => event.preventDefault()} onClick={() => formatArticleBlock("## ")}><small>T</small></button>
        <button type="button" aria-label="Quote" title="Quote" onMouseDown={(event) => event.preventDefault()} onClick={() => formatArticleBlock("> ")}>“</button>
      </div>}
      {articleLinkTarget && experience === "article" && <form className="tt-article-format tt-article-link" aria-label="Add story link" style={{ left: Math.max(170, Math.min(typeof window === "undefined" ? articleLinkTarget.x : window.innerWidth - 170, articleLinkTarget.x)), top: Math.max(8, articleLinkTarget.y - 48) }} onSubmit={(event) => { event.preventDefault(); linkArticleSelection(); }}>
        <input autoFocus aria-label="Link address" placeholder="Paste or type a link" value={articleLinkURL} onChange={(event) => { setArticleLinkURL(event.target.value); setArticleLinkError(""); }} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setArticleLinkTarget(null); } }} />
        <button type="submit" disabled={!articleLinkURL.trim()}>Add link</button>
        {articleLinkError && <span role="alert">{articleLinkError}</span>}
      </form>}
      {detailsCount > 0 && (
        // Fields the look declares but does not place stay one level down, so
        // the writing surface is a document rather than a form.
        // Open. These are fields the look declared and did not place, and a
        // closed drawer over a task's due date means the thing cannot be used
        // without hunting for it. A look that places its fields never gets
        // here at all, so this only ever shows what would otherwise be lost.
        <details className="tt-field-details" open>
          <summary className="tt-field-details-title">
            Details
            <span className="tt-field-details-count" aria-hidden="true">
              {detailsCount}
            </span>
          </summary>
          <div className="tt-field-details-body">
            {fallbackTitle && <div className="tt-fallback-title">{slots.bindings["content.title"]}</div>}
            {unboundFields.map((field) => {
              const previewValue = displayDocument.content.fields[field.id];
              return <FieldInput
                key={field.id}
                field={field}
                value={document.content.fields[field.id]}
                imagePreviewSource={field.type === "image" && typeof previewValue === "string" ? previewValue : undefined}
                onChange={(value) => updateField(field.id, value)}
                referenceChoices={referenceChoices} documentReferences={documentReferences}
                  onOpenReference={onOpenReference}
              />;
            })}
          </div>
        </details>
      )}
      <AgentPointers root={agentPointerRoot} targets={agentTargets} />
      <style>{`
        .tt-unified-editor{min-height:100%;background:var(--paper,#fff)}
        .tt-document-editor{min-height:100vh;padding-bottom:3rem}
        .tt-article-format{position:fixed;z-index:80;display:flex;transform:translateX(-50%);gap:2px;padding:5px;border-radius:7px;background:#242424;color:#fff;box-shadow:0 8px 28px #0005;font:500 14px/1.2 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif}
        .tt-article-format button{display:grid;place-items:center;min-width:32px;height:30px;padding:0 7px;border:0;border-radius:4px;background:transparent;color:inherit;cursor:pointer}
        .tt-article-format button:hover,.tt-article-format button:focus-visible{background:#ffffff29;outline:0}
        .tt-article-link{width:min(340px,calc(100vw - 20px));flex-wrap:wrap;padding:7px}
        .tt-article-link input{flex:1;min-width:0;padding:5px 8px;border:0;border-radius:4px;background:#fff;color:#222;font:inherit}
        .tt-article-link button{min-width:auto;white-space:nowrap}
        .tt-article-link button:disabled{opacity:.5;cursor:default}
        .tt-article-link [role=alert]{width:100%;padding:4px 7px;color:#ffd5d5;font-size:12px}
        .tt-article-insert{position:fixed;z-index:70;transform:translateY(-4px)}
        .tt-article-insert button{display:grid;place-items:center;width:28px;height:28px;padding:0;border:1px solid color-mix(in srgb,var(--ink,#1d1d1f) 55%,transparent);border-radius:50%;background:var(--paper,#fff);color:var(--ink,#1d1d1f);font:300 23px/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;cursor:pointer}
        .tt-article-insert button:hover,.tt-article-insert button:focus-visible{border-color:var(--tt-accent,#0071e3);color:var(--tt-accent,#0071e3);outline:0}
        .tt-article-insert .tt-article-insert-menu{position:absolute;left:38px;top:0;display:grid;min-width:150px;padding:5px;border:1px solid color-mix(in srgb,var(--ink,#1d1d1f) 16%,transparent);border-radius:7px;background:var(--paper,#fff);box-shadow:0 8px 28px #0003}
        .tt-article-insert .tt-article-insert-menu button{display:block;width:100%;height:auto;padding:8px 10px;border:0;border-radius:4px;font:500 13px/1.25 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;text-align:left}
        .tt-article-insert .tt-article-insert-menu button:hover,.tt-article-insert .tt-article-insert-menu button:focus-visible{background:color-mix(in srgb,var(--ink,#1d1d1f) 8%,transparent)}
        .tt-article-topics{max-width:720px;margin:0 auto 48px;padding:24px 0;border-top:1px solid color-mix(in srgb,var(--ink,#1d1d1f) 15%,transparent);font:13px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;color:var(--muted,#666)}
        .tt-article-topics h3{margin:0 0 12px;font-size:12px;font-weight:600;color:var(--ink,#1d1d1f)}
        .tt-article-topic-list{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
        .tt-article-topic-list span{display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border:1px solid color-mix(in srgb,var(--ink,#1d1d1f) 20%,transparent);border-radius:99px}
        .tt-article-topic-list button{border:0;background:transparent;color:inherit;cursor:pointer;font-size:16px;line-height:1}
        .tt-article-topics form{display:flex;gap:8px}.tt-article-topics input{min-width:0;padding:7px 8px;border:1px solid color-mix(in srgb,var(--ink,#1d1d1f) 20%,transparent);border-radius:4px;background:var(--paper,#fff);color:var(--ink,#1d1d1f)}
        .tt-article-topics form button{border:0;background:transparent;color:var(--tt-accent,#0071e3);cursor:pointer}.tt-article-topics form button:disabled{opacity:.5}
        .tt-note-tags{display:flex;flex-wrap:wrap;align-items:center;gap:8px;max-width:520px;margin:-1px auto 40px;padding:12px 24px 20px;border:1px solid var(--line,#ddd);border-top:0;border-radius:0 0 10px 10px;background:var(--paper,#fff)}
        .tt-note-title-row{display:flex;align-items:flex-start;gap:10px;min-width:0}
        .tt-note-title-row> :first-child{flex:1;min-width:0}
        .tt-note-insert{position:relative;flex:none;z-index:5}
        .tt-note-insert>button{display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--muted,#666);font:400 22px/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;cursor:pointer}
        .tt-note-insert>button:hover,.tt-note-insert>button:focus-visible{background:var(--selection,#eee);color:var(--ink,#222);outline:2px solid var(--tt-accent,#2762ac);outline-offset:1px}
        .tt-note-insert-menu{position:absolute;right:0;top:32px;display:grid;min-width:130px;padding:4px;border:1px solid var(--line,#ddd);border-radius:6px;background:var(--paper,#fff);box-shadow:0 8px 24px #0003}
        .tt-note-insert-menu button{border:0;border-radius:4px;padding:8px 10px;background:transparent;color:var(--ink,#222);font:500 13px/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;text-align:left;cursor:pointer}
        .tt-note-insert-menu button:hover,.tt-note-insert-menu button:focus-visible{background:var(--selection,#eee);outline:0}
        .tt-unified-editor[data-note-color=blue]{--note-tint:#5b94d5}.tt-unified-editor[data-note-color=green]{--note-tint:#60ad81}.tt-unified-editor[data-note-color=orange]{--note-tint:#d99054}.tt-unified-editor[data-note-color=pink]{--note-tint:#d978a2}.tt-unified-editor[data-note-color=purple]{--note-tint:#a07bd1}.tt-unified-editor[data-note-color=red]{--note-tint:#d66b69}.tt-unified-editor[data-note-color=yellow]{--note-tint:#d1ad49}
        .tt-unified-editor[data-note-color]:not([data-note-color=default]) .tt-document-editor{background:color-mix(in srgb,var(--note-tint) 15%,var(--paper,#fff));border-color:color-mix(in srgb,var(--note-tint) 38%,var(--line,#ddd))}
        .tt-note-colors{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:12px 0;padding:10px;border:1px solid var(--line,#ddd);border-radius:8px;background:var(--paper,#fff)}
        .tt-note-colors span{flex-basis:100%;color:var(--muted,#666);font-size:12px}
        .tt-note-colors button{padding:6px 8px;border:1px solid var(--line,#ddd);border-radius:6px;background:transparent;color:var(--ink,#222);font-size:12px;text-transform:capitalize;cursor:pointer}
        .tt-note-colors button[aria-pressed=true]{border-color:var(--tt-accent,#0071e3);outline:1px solid var(--tt-accent,#0071e3)}
        .tt-note-colors button:focus-visible{outline:2px solid var(--tt-accent,#0071e3);outline-offset:2px}
        .tt-note-emoji-picker{display:grid;grid-template-columns:minmax(0,1fr);gap:9px;min-width:0;box-sizing:border-box;margin:12px 0;padding:10px;border:1px solid var(--line,#ddd);border-radius:8px;background:var(--paper,#fff);color:var(--ink,#222)}
        .tt-note-insert>.tt-note-emoji-picker{position:absolute;right:0;top:32px;width:min(220px,calc(100vw - 32px));margin:0;box-shadow:0 8px 24px #0003}
        .tt-note-emoji-choices{display:grid;grid-template-columns:repeat(4,34px);gap:5px}
        .tt-note-emoji-choices button{width:34px;height:34px;border:0;border-radius:6px;background:transparent;font-size:22px;cursor:pointer}
        .tt-note-emoji-choices button:hover,.tt-note-emoji-choices button:focus-visible{background:color-mix(in srgb,currentColor 10%,transparent)}
        .tt-note-emoji-custom{display:flex;min-width:0;gap:6px}.tt-note-emoji-custom input{min-width:0;flex:1;border:1px solid var(--line,#ddd);border-radius:6px;padding:6px;background:transparent;color:inherit;font:13px/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif}.tt-note-emoji-custom button{border:1px solid var(--line,#ddd);border-radius:6px;padding:6px 8px;background:transparent;color:inherit;font:13px/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;cursor:pointer}.tt-note-emoji-picker [role=alert]{color:var(--tt-destructive,#d70015);font-size:12px}
        .tt-note-tags h3{font-size:11px;color:var(--muted,#666)}
        .tt-note-tags .tt-article-topic-list{margin-bottom:8px}
        .tt-note-tags .tt-note-finish{flex:none;margin-left:auto;padding:6px 12px;border:0;border-radius:5px;background:var(--tt-accent,#2762ac);color:#fff;font:600 12px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;cursor:pointer}
        .tt-note-tags .tt-note-finish:hover{filter:brightness(1.08)}
        .tt-note-tags .tt-note-finish:focus-visible{outline:2px solid var(--tt-accent,#2762ac);outline-offset:3px}
        .tt-note-link{display:flex;flex:1 0 100%;flex-wrap:wrap;gap:8px;margin:0 0 8px;padding:0 0 12px;border:0;border-bottom:1px solid var(--line,#ddd);background:transparent}
        .tt-note-link input{flex:1 1 180px;min-width:0;padding:8px;border:1px solid var(--line,#ddd);border-radius:5px;background:var(--surface,#fff);color:var(--ink,#222);font:inherit}
        .tt-note-link button{padding:8px 11px;border:1px solid var(--line,#ddd);border-radius:5px;background:var(--surface,#fff);color:var(--ink,#222);font:inherit;cursor:pointer}
        .tt-note-link button[type=submit]{background:var(--tt-accent,#2762ac);color:#fff}
        .tt-note-link [role=alert]{flex-basis:100%;margin:0;color:#b42318;font-size:12px}
        .tt-gallery-edit-layout{display:grid;grid-template-columns:minmax(0,1fr) 240px;align-items:start;gap:24px;max-width:1300px;margin:24px auto;padding:0 24px}
        .tt-gallery-edit-layout .tt-document-editor{min-width:0;max-width:none;margin:0;padding:0}
        .tt-gallery-edit-details{position:sticky;top:24px;padding:4px 0;color:var(--ink,#1d1d1f)}
        .tt-gallery-edit-details h2{margin:0 0 22px;font-size:13px;font-weight:650}
        .tt-gallery-image-fields:not(:last-child){margin-bottom:18px;padding-bottom:4px;border-bottom:1px solid var(--line,#ddd)}
        .tt-gallery-image-fields h3{margin:0 0 12px;color:var(--ink,#1d1d1f);font-size:12px;font-weight:650}
        .tt-gallery-edit-details label{display:block;margin-bottom:18px;color:var(--muted,#666);font-size:12px}
        .tt-gallery-edit-details input,.tt-gallery-edit-details textarea{display:block;width:100%;margin-top:7px;padding:9px 10px;border:1px solid var(--line,#ddd);border-radius:5px;background:var(--paper,#fff);color:var(--ink,#1d1d1f);font:inherit;font-size:14px;line-height:1.5;resize:vertical}
        .tt-gallery-edit-details :is(input,textarea):focus-visible{outline:2px solid var(--tt-accent,#2762ac);outline-offset:2px}
        .tt-gallery-edit-tags h3{margin:0 0 9px;color:var(--muted,#666);font-size:12px;font-weight:400}
        .tt-gallery-edit-tags>div{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px}
        .tt-gallery-edit-tags span{display:inline-flex;align-items:center;gap:4px;padding:3px 6px;border-radius:4px;background:var(--sidebar,#f6f6f5);font-size:12px}
        .tt-gallery-edit-tags span button{padding:0 2px;font-size:16px;line-height:1}
        .tt-gallery-edit-tags form{display:flex;align-items:center;gap:5px}
        .tt-gallery-edit-tags form button{padding:7px;font-size:12px}
        .tt-gallery-edit-tags form button:disabled{opacity:.5}
        @media(max-width:800px){.tt-gallery-edit-layout{grid-template-columns:1fr;padding:0 16px}.tt-gallery-edit-details{position:static}}
        @media(max-width:700px){.tt-document-editor{padding-top:3.5rem}.tt-look-name{display:none}.tt-field-row.is-embedded{grid-template-columns:1fr;gap:0.3125rem;padding-inline:0.5rem}}
        :is(.tt-document-editor,.tt-fallback-title) .tt-collaborative-field{position:relative;width:100%;min-width:0}
        :is(.tt-document-editor,.tt-fallback-title) .tt-collaborative-field textarea,:is(.tt-document-editor,.tt-fallback-title) .tt-collaborative-mirror{box-sizing:border-box;width:100%;margin:0;padding:0;border:0;outline:0;background:transparent;color:inherit;font:inherit;line-height:inherit;letter-spacing:0;white-space:pre-wrap;overflow-wrap:anywhere;resize:none;text-align:inherit}
        :is(.tt-document-editor,.tt-fallback-title) .tt-collaborative-field textarea{position:relative;z-index:2;display:block;caret-color:var(--tt-accent);overflow:visible}
        /* Nothing is drawn around the writing. The caret is the focus
           indicator, the way it is in every editor people actually like. A
           tinted field turns a document into a form, and at body height that
           tint was a coloured panel behind the whole page. High contrast is
           the exception: there a caret is easy to lose, so it gets a real
           outline. */
        @media(forced-colors:active){:is(.tt-document-editor,.tt-fallback-title) .tt-collaborative-field:focus-within::before{content:"";position:absolute;inset:-4px -8px;outline:2px solid Highlight;pointer-events:none}}
        :is(.tt-document-editor,.tt-fallback-title) .tt-collaborative-mirror{position:absolute;z-index:1;inset:0;pointer-events:none;overflow:hidden;color:transparent}
        :is(.tt-document-editor,.tt-fallback-title) .tt-collaborative-mirror mark{background:color-mix(in srgb,var(--tt-peer) 28%,transparent);color:transparent;border-radius:2px}
        :is(.tt-document-editor,.tt-fallback-title) .tt-remote-caret{position:relative;border-inline-start:2px solid var(--tt-peer);margin-inline-start:-0.0625rem;color:transparent}
        :is(.tt-document-editor,.tt-fallback-title) .tt-remote-caret>span{position:absolute;left:-2px;bottom:100%;padding:0.125rem 0.3125rem;background:var(--tt-peer);color:var(--tt-peer-ink);font:600 0.625rem/1.2 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;white-space:nowrap;border-radius:3px}
        .tt-document-editor .tt-field-body textarea,.tt-document-editor .tt-field-body .tt-collaborative-mirror{min-height:36vh;text-align:start}
        /* The writing surface renders the source itself, styled, so what you
           type looks like what a reader gets without the document stopping
           being Markdown. */
        /* A look spaces its masthead for what it publishes: a byline, a date,
           a cover. Edit mode hides those, so the published gap became a hole
           between the title and the first line you write - 44px of nothing on
           Article. Fall back to the look's own comfortable gap, which still
           varies with its density, so looks stay distinct while writing. */
        .tt-document.tt-document-editor[data-template]:not(.tt-collection-item)>.tt-stack{gap:var(--tt-gap-md)}
        .tt-md-surface{min-height:36vh;outline:0;white-space:pre-wrap;overflow-wrap:anywhere;text-align:start;caret-color:var(--tt-accent,#0071e3)}
        /* Each line is its own block so a keystroke relayouts one line, not
           the document: one giant inline formatting context cost ~1.9s to lay
           out at a 900kB body, which was the entire input lag. The literal
           newline character stays in the text (every offset depends on it)
           but renders zero-height, because the block break already shows it. */
        .tt-md-surface>[data-tt-ln]{display:block}
        .tt-md-surface .tt-md-image-preview{display:block;width:100%;max-height:480px;margin:1rem 0;object-fit:contain;user-select:none}
        .tt-md-surface .tt-md-image-preview[role=button]{cursor:pointer}
        .tt-md-surface .tt-md-image-selected .tt-md-image-preview{outline:2px solid var(--tt-accent,#0071e3);outline-offset:3px}
        .tt-md-surface .tt-md-image-preview[data-placement=wide]{position:relative;left:50%;width:min(56rem,calc(100vw - 4rem));max-width:none;transform:translateX(-50%)}
        .tt-md-surface .tt-md-image-preview[data-placement=full]{position:relative;left:50%;width:min(72rem,calc(100vw - 2rem));max-width:none;transform:translateX(-50%)}
        .tt-md-surface .tt-md-image-placement{display:none;justify-content:center;gap:4px;margin:-.7rem auto .6rem}
        .tt-md-surface .tt-md-image-selected .tt-md-image-placement{display:flex}
        .tt-md-surface .tt-md-image-placement[data-active=true]{display:flex}
        .tt-md-surface .tt-md-image-placement button{padding:4px 8px;border:1px solid var(--line,#ddd);border-radius:4px;background:var(--surface,#fff);color:var(--muted,#6e6e73);font:500 .72rem/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;cursor:pointer}
        .tt-md-surface .tt-md-image-placement button::before{content:attr(data-label)}
        .tt-md-surface .tt-md-image-placement button[aria-pressed=true]{border-color:var(--tt-accent,#0071e3);color:var(--ink,#222)}
        .tt-md-surface .tt-md-image-placement button:focus-visible{outline:2px solid var(--tt-accent,#0071e3);outline-offset:2px}
        .tt-md-surface .tt-md-image-placement button[hidden]{display:none!important}
        .tt-md-surface .tt-md-image-placement[data-hint]::after{content:attr(data-hint);align-self:center;color:var(--muted,#6e6e73);font:400 .69rem/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif}
        .tt-md-surface .tt-md-image-caption{display:block;box-sizing:border-box;width:100%;margin:-.5rem 0 1.5rem;padding:.35rem .5rem;border:0;border-radius:0;background:transparent;color:var(--muted,#6e6e73);font:400 .82rem/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;text-align:center;outline:none}
        .tt-md-surface .tt-md-image-caption::placeholder{color:color-mix(in srgb,var(--muted,#6e6e73) 60%,transparent)}
        .tt-md-surface .tt-md-image-caption:focus{box-shadow:0 1px 0 var(--tt-accent,#0071e3)}
        .tt-md-surface .tt-md-image-alt-button{display:none;margin:-.75rem auto .5rem;padding:3px 8px;border:0;border-radius:4px;background:transparent;color:var(--muted,#6e6e73);font:500 .72rem/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;cursor:pointer}
        .tt-md-surface .tt-md-image-selected .tt-md-image-alt-button{display:block}
        .tt-md-surface .tt-md-image-alt-button[data-active=true]{display:block}
        .tt-md-surface .tt-md-image-alt-button::before{content:"Alt text"}
        .tt-md-surface .tt-md-image-alt-button:focus-visible{outline:2px solid var(--tt-accent,#0071e3);outline-offset:2px}
        .tt-md-surface .tt-md-image-alt{display:block;box-sizing:border-box;width:100%;margin:0 auto .75rem;padding:7px 9px;border:1px solid var(--line,#ddd);border-radius:5px;background:var(--surface,#fff);color:var(--ink,#222);font:400 .8rem/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif}
        .tt-md-surface .tt-md-image-alt[hidden]{display:none!important}
        .tt-md-surface .tt-md-divider{display:grid;place-items:center;height:2.5rem;color:color-mix(in srgb,currentColor 55%,transparent);pointer-events:none;user-select:none}
        .tt-md-surface .tt-md-divider::before{content:"• • •";font:400 .75rem/1 Georgia,Charter,serif;letter-spacing:.2rem}
        .tt-md-nl{font-size:0;line-height:0}
        .tt-md-surface[data-empty="true"]::before{content:attr(data-placeholder);color:var(--muted,#6e6e73);pointer-events:none}
        /* Syntax the styling already speaks for shows only on the line you are
           writing on. The markers stay in the DOM, so textContent is still
           exactly the source and every character offset is unmoved; only their
           display changes. List and quote markers are not in this set: nothing
           else on the line says "list". */
        .tt-md-marker{color:color-mix(in srgb,currentColor 32%,transparent);font-weight:400}
        .tt-md-syntax{display:none}
        .tt-md-syntax.is-open{display:inline}
        .tt-md-link-syntax{display:inline;font-size:0;line-height:0}
        .tt-md-link-syntax.is-open{font-size:inherit;line-height:inherit}
        .tt-md-image-syntax{display:inline;font-size:0;line-height:0}
        .tt-md-image-syntax.is-open{font-size:inherit;line-height:inherit}
        .tt-md-strong{font-weight:700}
        .tt-md-em{font-style:italic}
        .tt-md-link{color:var(--tt-accent);text-decoration:underline;text-underline-offset:.12em}
        .tt-md-code{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:.94em}
        .tt-md-h1{font-size:1.85em;font-weight:700;line-height:1.2}
        .tt-md-h2{font-size:1.45em;font-weight:700;line-height:1.25}
        .tt-md-h3{font-size:1.2em;font-weight:700;line-height:1.3}
        .tt-md-h4{font-size:1.05em;font-weight:700}
        .tt-md-quote{color:color-mix(in srgb,currentColor 76%,transparent);font-style:italic}
        .tt-collaborative-field:has(>.tt-agent-edit-replay:not([hidden])){display:grid}
        .tt-collaborative-field:has(>.tt-agent-edit-replay:not([hidden]))>:is(textarea,.tt-md-surface,.tt-agent-edit-replay){grid-area:1/1}
        .tt-collaborative-field:has(>.tt-agent-edit-replay:not([hidden]))>:is(textarea,.tt-collaborative-mirror,.tt-md-surface[role=textbox]){opacity:0}
        .tt-agent-edit-replay{align-self:start;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;pointer-events:none;user-select:none}
        @media(prefers-reduced-motion:reduce){
          .tt-collaborative-field:has(>.tt-agent-edit-replay:not([hidden]))>:is(textarea,.tt-collaborative-mirror,.tt-md-surface[role=textbox]){opacity:1}
          .tt-agent-edit-replay{display:none}
        }
        .tt-agent-pointer-target{display:inline-block;width:0;height:1em;vertical-align:text-bottom;pointer-events:none;user-select:none}
        .tt-agent-pointer-layer{position:fixed;inset:0;z-index:150;pointer-events:none;user-select:none}
        .tt-agent-pointer-highlight{position:absolute;border-radius:2px;background:color-mix(in srgb,var(--tt-pointer-color) 24%,transparent)}
        .tt-agent-pointer{position:absolute;left:0;top:0;display:flex;align-items:center;color:var(--tt-pointer-color)}
        @media(prefers-reduced-motion:no-preference){.tt-agent-pointer[data-replaying]{transition:transform 90ms linear}}
        .tt-agent-pointer[data-side="left"]{flex-direction:row-reverse;translate:calc(-100% + 17px) 0}
        .tt-agent-pointer>span{max-width:10rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:.16rem .32rem;border-radius:3px;background:var(--tt-pointer-color);color:var(--tt-pointer-ink);font:600 .68rem/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif}
        [data-agent-replay-pointer].tt-md-remote-caret::after{display:none}
        .tt-agent-pointer[data-worker-label]>span{max-width:min(13rem,45vw);white-space:normal;overflow-wrap:anywhere}
        .tt-md-peer{background:color-mix(in srgb,var(--tt-peer) 26%,transparent);border-radius:2px}
        .tt-md-remote-caret{display:inline;position:relative;pointer-events:none;user-select:none}
        .tt-md-remote-caret::after{content:attr(data-name);position:absolute;left:-2px;bottom:100%;padding:0.125rem 0.3125rem;background:var(--tt-peer);color:var(--tt-peer-ink);font:600 0.625rem/1.2 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;white-space:nowrap;border-radius:3px}
        @media(forced-colors:active){.tt-md-marker{color:GrayText}}
        .tt-document-editor .tt-field-body textarea{resize:none}
        .tt-unified-presence{display:flex;align-items:center;gap:0.25rem;padding-inline:0.1875rem}
        .tt-person-presence,.tt-agent-avatar{display:grid;place-items:center;width:1.5625rem;height:1.5625rem;border:2px solid var(--ac-material,#fff);border-radius:50%;color:#fff;font-size:0.625rem;font-weight:700}
        .tt-person-presence+.tt-person-presence{margin-inline-start:-0.5625rem}
        .tt-agent-presence{display:inline-flex;align-items:center;max-width:132px;min-width:0;padding:0.125rem 0.5rem 0.125rem 0.125rem;gap:0.3125rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:999px;background:var(--ac-fill-4,rgba(118,118,128,.08));color:var(--ink,#1d1d1f);font-size:0.6875rem;font-weight:600}
        .tt-agent-avatar{flex:0 0 auto;border-style:double;border-width:3px}
        .tt-agent-avatar>span{display:contents}
        .tt-agent-avatar svg{width:0.8125rem;height:0.8125rem;fill:currentColor}
        .tt-agent-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .tt-save-state{position:fixed;right:calc(72px + var(--workspace-rail-inset,0px));bottom:calc(24px + var(--workspace-hints-height,0px));z-index:220;min-height:1rem;padding:0.3125rem 0.5625rem;border:1px solid color-mix(in srgb,var(--ink,#1d1d1f) 12%,transparent);border-radius:6px;background:var(--paper,#fff);color:var(--muted,#6e6e73);font-size:0.75rem;pointer-events:none}
        .tt-save-state:empty{display:none}.tt-save-state.is-error{color:#b42318}@media(prefers-color-scheme:dark){.tt-save-state.is-error{color:#ff8a80}}
        .tt-look-button{display:inline-flex;align-items:center;gap:0.3125rem}.tt-look-name{max-width:9rem;overflow:hidden;color:var(--muted,#6e6e73);font-weight:500;text-overflow:ellipsis;white-space:nowrap}
        .tt-editor-more{position:relative}.tt-editor-more>summary{display:grid;place-items:center;box-sizing:border-box;min-width:30px;height:1.875rem;padding:0 0.5rem;border:0;border-radius:6px;background:var(--ac-fill-4,rgba(118,118,128,.12));color:var(--ink,#1d1d1f);font:700 0.6875rem/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;letter-spacing:0.0625rem;cursor:pointer;list-style:none}.tt-editor-more>summary::-webkit-details-marker{display:none}.tt-editor-more[open]>summary{background:var(--ac-fill-3,rgba(118,118,128,.2))}
        .tt-editor-more-menu{position:absolute;z-index:420;top:calc(100% + 6px);right:0;min-width:160px;padding:0.3125rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:8px;background:color-mix(in srgb,var(--paper,#fff) 94%,transparent);box-shadow:0 12px 32px rgba(0,0,0,.16);backdrop-filter:blur(24px) saturate(150%)}.tt-editor-more-menu button{width:100%;padding:0.4375rem 0.5625rem;border:0;border-radius:5px;background:transparent;color:var(--ink,#1d1d1f);font:500 0.8125rem/1.25 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;text-align:left;cursor:pointer}.tt-editor-more-menu button:hover{background:color-mix(in srgb,currentColor 10%,transparent)}.tt-editor-more-menu button.tt-editor-more-destructive{color:var(--tt-destructive,#d70015)}
        .tt-field-row{display:flex;align-items:center;gap:0.625rem;margin:0.125rem 0;font-size:0.875rem;color:var(--ink,#1d1d1f)}
        .tt-field-row.is-richtext{align-items:flex-start}
        .tt-field-label{flex:0 0 8.5rem;color:var(--muted,#6e6e73);font-size:0.75rem;font-weight:600;letter-spacing:.01em}
        .tt-field-row.is-embedded{position:relative;display:grid;grid-template-columns:minmax(6.5rem,8.5rem) minmax(0,1fr);align-items:center;gap:0.75rem;width:100%;box-sizing:border-box;margin:0;padding:0.25rem 0.75rem}
        .tt-field-row.is-embedded>.tt-field-label{position:static;width:auto;height:auto;padding:0;margin:0;overflow:visible;clip:auto;white-space:normal;border:0}
        .tt-field-row.is-embedded>.tt-field-input,.tt-field-row.is-embedded>.tt-field-multienum,.tt-field-row.is-embedded>.tt-rows-editor,.tt-field-row.is-embedded>.tt-people-picker,.tt-field-row.is-embedded>.tt-status-workflow-control{width:100%}
        .tt-field-row.is-embedded>.tt-field-input.is-checkbox{width:1rem;justify-self:start}
        .tt-document-editor :is([data-tt-node="reader-notes"],[data-tt-node="reader-notes-narrow"]) .tt-field-row.is-embedded{grid-template-columns:minmax(0,1fr);gap:0.3125rem}
        .tt-field-row.is-image.is-embedded{justify-content:center;margin:1.2rem 0}
        .tt-field-row.is-image.is-embedded .tt-image-field-control.is-canvas{position:relative;display:block;width:100%;overflow:visible}
        .tt-field-row.is-image.is-embedded .tt-image-field-preview{display:block;width:100%;height:auto;max-height:min(62vh,42.5rem);border:0;border-radius:0;background:transparent;object-fit:cover}
        .tt-field-row.is-image.is-embedded .tt-image-field-actions{position:absolute;right:12px;bottom:12px;padding:0.25rem;border:1px solid color-mix(in srgb,#fff 26%,transparent);border-radius:8px;background:rgba(29,29,31,.72);box-shadow:0 4px 14px rgba(0,0,0,.16);opacity:0;backdrop-filter:blur(18px) saturate(140%);transition:opacity 140ms ease}
        .tt-field-row.is-image.is-embedded .tt-image-field-control:hover .tt-image-field-actions,.tt-field-row.is-image.is-embedded .tt-image-field-control:focus-within .tt-image-field-actions{opacity:1}
        .tt-field-row.is-image.is-embedded .tt-image-field-actions button,.tt-field-row.is-image.is-embedded .tt-image-field-picker>summary{background:transparent;color:#fff}
        .tt-field-row.is-image.is-embedded .tt-image-field-actions button{color:#ff6961}
        .tt-field-input{flex:1 1 auto;min-width:0;box-sizing:border-box;padding:0.3125rem 0.5rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:0.875rem}
        .tt-field-input:focus{outline:2px solid var(--tt-accent,#0071e3);outline-offset:1px;border-color:transparent}
        .tt-field-input.is-checkbox{flex:0 0 auto;width:1rem;height:1rem;accent-color:var(--tt-accent,#0071e3)}
        .tt-field-input.is-number{max-width:9rem}
        .tt-field-input.is-select{appearance:auto}
        .tt-status-workflow-control{flex:1 1 auto;min-width:0;display:grid;gap:0.25rem}
        .tt-status-workflow-control>small{color:var(--muted,#6e6e73);font-size:0.6875rem;line-height:1.3}
        .tt-people-picker{position:relative;flex:1 1 auto;min-width:0;display:grid;gap:0.4375rem}
        .tt-people-selection{display:flex;flex-wrap:wrap;gap:0.375rem}
        .tt-people-empty{color:var(--muted,#6e6e73);font-size:0.75rem}
        .tt-person-chip{display:inline-flex;align-items:center;gap:0.375rem;max-width:100%;padding:0.1875rem 0.3125rem 0.1875rem 0.1875rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:999px;background:color-mix(in srgb,var(--ink,#1d1d1f) 4%,transparent);font-size:0.75rem;font-weight:600}
        .tt-person-chip>span:nth-child(2){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .tt-person-chip>button{display:grid;width:1.125rem;height:1.125rem;place-items:center;padding:0;border:0;border-radius:50%;background:transparent;color:var(--muted,#6e6e73);font:inherit;cursor:pointer}
        .tt-person-chip>button:hover{background:color-mix(in srgb,var(--ink,#1d1d1f) 9%,transparent);color:var(--ink,#1d1d1f)}
        .tt-person-avatar{display:grid;flex:0 0 1.5rem;width:1.5rem;height:1.5rem;place-items:center;border-radius:50%;background:color-mix(in srgb,var(--tt-accent,#0071e3) 14%,var(--paper,#fff));color:var(--tt-accent,#0071e3);font-size:0.625rem;font-weight:750;letter-spacing:.02em}
        .tt-people-picker-menu{position:relative;width:100%;max-width:100%;font-size:0.75rem}
        .tt-people-manual{position:relative;width:max-content;max-width:100%;font-size:0.75rem}
        .tt-people-picker-menu>summary,.tt-people-manual>summary{width:max-content;max-width:100%;padding:0;border:0;color:var(--tt-accent,#0071e3);font-weight:650;cursor:pointer;list-style:none}
        .tt-people-picker-menu>summary::-webkit-details-marker,.tt-people-manual>summary::-webkit-details-marker{display:none}
        .tt-people-picker-menu>summary[aria-disabled=true],.tt-people-manual>summary[aria-disabled=true]{opacity:.45;cursor:default}
        .tt-people-picker-popover{position:absolute;left:0;z-index:40;width:min(320px,calc(100vw - 32px));margin-top:0.4375rem;padding:0.5rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:10px;background:var(--paper,#fff);box-shadow:0 16px 44px rgba(0,0,0,.16)}
        .tt-people-picker-popover>.tt-field-input{width:100%;margin-bottom:0.4375rem}
        .tt-people-options{display:grid;gap:0.125rem;max-height:15rem;overflow:auto}
        .tt-people-options>button{display:grid;grid-template-columns:1.5rem minmax(0,1fr) 1.125rem;align-items:center;gap:0.5rem;width:100%;padding:0.4375rem;border:0;border-radius:7px;background:transparent;color:var(--ink,#1d1d1f);text-align:left;cursor:pointer}
        .tt-people-options>button:hover,.tt-people-options>button.is-selected{background:color-mix(in srgb,var(--ink,#1d1d1f) 7%,transparent)}
        .tt-people-options>button>span:nth-child(2){display:grid;min-width:0}
        .tt-people-options strong{overflow:hidden;font-size:0.75rem;text-overflow:ellipsis;white-space:nowrap}
        .tt-people-options small{color:var(--muted,#6e6e73);font-size:0.625rem}
        .tt-people-options>p{margin:0.625rem;color:var(--muted,#6e6e73);text-align:center}
        .tt-people-manual[open]{width:100%}
        .tt-document-reference-input{display:grid;gap:.5rem;color:var(--ink,#1d1d1f)}
        .tt-reference-selected{display:flex;align-items:center;justify-content:space-between;gap:.75rem}
        .tt-document-reference-input details[open]{display:grid;gap:.375rem}
        .tt-document-reference-input input{width:100%;padding:.5rem;background:var(--paper,#fff);color:inherit;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:6px}
        .tt-document-reference-input button{display:block;padding:.375rem .5rem;text-align:left;font:inherit;color:inherit;background:transparent;border:0;border-radius:4px;cursor:pointer}
        .tt-document-reference-input button:hover{background:var(--ac-hover,rgba(128,128,128,.12))}
        .tt-document-reference-input button:disabled{opacity:.5;cursor:default}
        .tt-people-manual>div{display:flex;align-items:center;gap:0.375rem;margin-top:0.375rem}
        .tt-people-manual .tt-field-input{width:100%}
        .tt-people-manual button{padding:0.3125rem 0.625rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:6px;background:transparent;color:var(--ink,#1d1d1f);font:inherit;font-weight:650;cursor:pointer}
        .tt-field-details{max-width:44rem;margin:0 auto;padding:0 1.5rem 4rem}
        .tt-field-details-title{display:inline-flex;align-items:center;gap:0.4375rem;margin:0;padding:0.3125rem 0;color:var(--muted,#6e6e73);font-size:0.75rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;list-style:none}
        .tt-field-details-title::-webkit-details-marker{display:none}
        .tt-field-details-title::before{content:"›";display:inline-block;font-size:0.9375rem;line-height:1;transition:transform 140ms ease}
        .tt-field-details[open]>.tt-field-details-title::before{transform:rotate(90deg)}
        .tt-field-details-count{min-width:16px;padding:0.125rem 0.3125rem;border-radius:999px;background:color-mix(in srgb,currentColor 14%,transparent);font-size:0.625rem;letter-spacing:0;text-align:center}
        .tt-field-details-body{padding-top:.4rem}
        .tt-field-multienum{display:flex;flex-wrap:wrap;gap:0.375rem}
        .tt-field-choice{padding:0.1875rem 0.625rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:999px;background:transparent;color:var(--ink,#1d1d1f);font:inherit;font-size:0.75rem;font-weight:600;cursor:pointer}
        .tt-field-choice.is-active{background:var(--tt-accent,#0071e3);border-color:var(--tt-accent,#0071e3);color:#fff}
        .tt-image-field-control{display:flex;flex:1 1 auto;align-items:center;min-width:0;gap:0.625rem}.tt-image-field-preview,.tt-image-field-placeholder{display:grid;place-items:center;box-sizing:border-box;width:88px;height:3.5rem;flex:0 0 88px;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:6px;background:var(--ac-fill-4,rgba(118,118,128,.08));object-fit:cover;color:var(--muted,#6e6e73);font-size:0.6875rem}.tt-image-field-actions{display:flex;align-items:center;gap:0.375rem}.tt-image-field-actions button,.tt-image-field-picker>summary{padding:0.3125rem 0.5625rem;border:0;border-radius:6px;background:var(--ac-fill-4,rgba(118,118,128,.1));color:var(--ink,#1d1d1f);font:500 0.75rem/1.25 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;cursor:pointer;list-style:none}.tt-image-field-actions button{color:var(--tt-destructive,#d70015)}.tt-image-field-picker{position:relative}.tt-image-field-picker>summary::-webkit-details-marker{display:none}.tt-image-field-popover{position:absolute;z-index:360;top:calc(100% + 6px);left:0;box-sizing:border-box;width:min(320px,70vw);padding:0.75rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:8px;background:color-mix(in srgb,var(--paper,#fff) 94%,transparent);box-shadow:0 12px 32px rgba(0,0,0,.16);backdrop-filter:blur(24px) saturate(150%)}.tt-image-field-popover label{display:block;margin-bottom:0.375rem;color:var(--muted,#6e6e73);font-size:0.6875rem;font-weight:600}
        .tt-rows-editor{display:flex;flex:1 1 auto;flex-direction:column;gap:0.375rem;min-width:0}
        .tt-rows-editor-row{display:flex;align-items:center;gap:0.375rem;min-width:0}
        .tt-rows-editor-row .tt-field-input{flex:1 1 0;min-width:3rem}
        .tt-rows-editor-row .tt-field-input.is-checkbox{flex:0 0 auto}
        .tt-field-row:has(>.tt-rows-editor.is-checklist){display:block}
        .tt-field-row:has(>.tt-rows-editor.is-checklist)>.tt-field-label{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
        .tt-rows-editor.is-checklist .tt-rows-editor-row{padding:0.35rem 0;border-bottom:1px solid var(--ac-hairline,#d2d2d7)}
        .tt-rows-editor.is-checklist .tt-field-input:not(.is-checkbox){border:0;background:transparent;box-shadow:none}
        .tt-rows-editor-remove{flex:0 0 auto;width:1.375rem;height:1.375rem;border:0;border-radius:50%;background:transparent;color:var(--muted,#6e6e73);font-size:0.9375rem;line-height:1;cursor:pointer}
        .tt-rows-editor-remove:hover{background:color-mix(in srgb,var(--ink,#1d1d1f) 8%,transparent)}
        .tt-rows-editor-add{align-self:flex-start;padding:0.25rem 0.75rem;border:1px solid var(--ac-hairline,#d2d2d7);border-radius:6px;background:transparent;color:var(--tt-accent,#0071e3);font:inherit;font-size:0.75rem;font-weight:600;cursor:pointer}
        @media(max-width:700px){.tt-people-picker-popover{right:0;left:auto}}
        @media(prefers-color-scheme:dark){.tt-unified-editor{--paper:#1c1c1e;--ink:#f5f5f7;--muted:#a1a1a6}.tt-field-input,.tt-field-choice,.tt-rows-editor-add,.tt-person-chip,.tt-people-picker-popover,.tt-people-manual button{border-color:rgba(255,255,255,.18)}}
        @media(prefers-reduced-motion:reduce){.tt-unified-editor *{transition:none!important;animation:none!important}}
      `}</style>
    </section>
  );
}
