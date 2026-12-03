"use client";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { applyDocumentSnapshot } from "@/lib/collab/document";
import { HostedVaultEditor, VaultEditorSurfaceHost, VaultEditorSurfaceController, VaultEditorSurface } from "./editor-surface-host";
import { isLocalHandoffCapability } from "./local-handoff-capability";
import { handoffLocalToShared } from "./local-shared-handoff";
import { prepareHandoffUpdate } from "./handoff-update";
import { acquireVaultDocument, type VaultDocumentHandle } from "./document-session";
import { moveBoardCard } from "./board-move";
import { DecisionHistory, hasDecisionReplacement, type DecisionActions } from "./DecisionHistory";
import { isDecisionTemplate } from "@/lib/documents/decision-supersession";
import type { NativeHandoffScope, NativeHandoffDraftOwner } from "./native-handoff-draft";
import { NativeHandoffDraftOwner as HandoffDraftOwner, parseNativeHandoffDraft, decodeHandoffUpdate } from "./native-handoff-draft";
import { createVaultDocumentReferences, vaultReferenceChoices } from "./reference-choices";
import { FolderMoveDialog } from "./FolderMoveDialog";
import { reconcileFolderLocation } from "./folder-location";
import { newItemPack } from "./new-item-pack";
import { loadFolderItemDefault, folderStarter } from "./folder-item-default";
import { useShortcutLabel } from "@/components/accessibility/useShortcutLabel";
import { listingCapabilities, type CreatedVaultItem } from "./listing-capabilities";
import { workspaceIdFromWebRoot } from "./web-workspace-root";
import { DocumentRenderer } from "@/components/document/DocumentRenderer";
import { retryBootstrap, isTransientBootstrapError } from "./bootstrap-retry";
import { customTemplateStarterPack } from "./template-starter";
import { VaultNoteTemplatePicker } from "./VaultNoteTemplatePicker";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DocumentBoundary } from "./DocumentBoundary";
import type { EditorImagePasteRequest, EditorImagePasteResult } from "@/components/document/UnifiedDocumentEditor";
import { DocumentEngineStyles } from "@/components/document/DocumentEngineStyles";
import { validateTemplateDefinition, type CollectionRenderSpec, type TemplateDefinition } from "@/lib/presentation/schema";
import { noteIcon } from "@/lib/note-icons";
import { BUILTIN_TEMPLATES, templateExperience } from "@/lib/presentation/templates";
import { emptyDocumentSnapshot, type DocumentSnapshot } from "@/lib/documents/model";
import { reconcileDocumentSnapshots } from "@/lib/vault/reconcile";
import { VaultError, setNativeFinderSelection, vaultRequest, type VaultFile, type VaultItem, type VaultListing } from "./bridge";
import { asPost, localBlog, readDocument, readTemplate, writePayload, VaultRepresentationConflict, type VaultTemplateSelection } from "./model";
import { WorkspaceTypeLibrary as LocalTemplateLibrary } from "./LocalTemplateLibrary";
import { WorkspaceOverview } from "./WorkspaceOverview";
import { isUserNotebook, notebookForFolder } from "@/lib/vault/project-memory-path";
import { VaultGalleryLightbox } from "./VaultGalleryLightbox";
import { NativeConnection, type NativeWorkspaceName } from "./NativeConnection";
import { NativeAssistant, type NativeAssistantRequest } from "./NativeAssistant";
import type { WorkspaceSaveState } from "./native-sync-notice";
import { NotebookInstructions } from "./NotebookInstructions";
import { VaultActivity } from "./VaultActivity";
import { ParticipantsRow as LocalParticipantsRow } from "./LocalParticipants";
import { FolderNavigation } from "./FolderNavigation";
import { folderTree, folderPaths, folderForItem } from "./folders";
import { folderPageFor, folderPagePath, isFolderPage, readFolderPage } from "./folder-page";
import { validatePortableFolderPath } from "@/lib/vault/portable-folder-path";
import { ArticleReader } from "./ArticleReader";
import { toggleNoteTask, VaultNoteDisplay } from "./VaultNoteDisplay";
import { VaultCardLinkPicker } from "./VaultCardLinkPicker";
import { VaultStoryDisplay } from "./VaultStoryDisplay";
import { articleSource, usesArticleReader } from "@/lib/vault/article-capture";
import { readFeedSubscription } from "@/lib/vault/rss";
import { activeBodySelection } from "@/lib/document-history-events";
import { ArticleCapture, SavedArticleSource } from "./ArticleCapture";
import { ArticleEnrichmentWorker } from "./ArticleEnrichmentWorker";
import { queueArticleEnrichment } from "./article-enrichment";
import { CaptureDialog, captureInput } from "./CaptureDialog";
import { NativeCaptureHandoff } from "./native-capture";
import { NativeCaptureRecoveryAdmission, NativeCaptureRecoveryOwner, parseNativeCaptureRecoveryRecord, type NativeCaptureRecoveryRecord } from "./native-capture-recovery";
import { inspectCaptureRecovery } from "./capture-recovery-session";
import { CaptureRecoveryPicker } from "./CaptureRecoveryPicker";
import { FeedSubscribeDialog, FeedSubscriptionReader } from "./VaultFeeds";
import { PersonalReadingScope } from "./personal-reading";
import { RecoveryDialog } from "./RecoveryDialog";
import { CollaborativeVaultEditor, type HostedPagePromotionBase, type VaultCollaborationConfig, type VaultEditorProps } from "./CollaborativeVaultEditor";
import { flushDocumentSessions } from "./document-session";
import { currentVaultWindowActive } from "./window-activity";
import { fileCollaborationJournalKey, hasPendingFileCollaborationJournal } from "@/sync/engine/client";
import { applyStoryDetails, type StoryDetails } from "./story-details";
import { encodePack, openPack, packIdentity } from "./pack";
import { locateVaultItemOrResolve } from "./item-location";
import { prepareSharedNote } from "./new-note-promotion";
import { isWorkspaceMetadataDocument, readFolderView, resolveFolderView, type FolderViewMetadata } from "./folder-view";
import { VaultSearch, type VaultSearchAction } from "./VaultSearch";
import { sharedMemorySettingsHref } from "@/components/SharedProjectMemoryControls";
import { VaultShareDialog, type VaultShareScope } from "./VaultShareDialog";
import { VaultPublishDialog } from "./VaultPublishDialog";
import { VaultComments } from "./VaultComments";
import { vaultCommentCapabilities } from "./vault-comments";
import { watchWorkspaceAccess } from "./workspace-access";
import { canViewVaultFolder, sharedVaultLinkTarget, type VaultAccess } from "./shared-vaults";
import { prepareImagePack, encodeBase64, MAX_IMAGE_BYTES, IMAGE_ACCEPT } from "./image-import";
import { prepareEditorImagePaste } from "./editor-image-paste";
import { readVaultLocation, resolveVaultLocation, writeVaultLocation } from "./vault-location";
import { REQUEST_ADD_ITEM_AGENT_EVENT } from "./agent-task";
import "./style.css";
import { ExistingWindowFocused, readVaultFileForOpen } from "./shared-open";

const nativeCloseCaptureError = "Save or cancel the capture before closing TextText.";
const nativeCloseSaveError = "Some edits have not finished saving. Use the save or recovery controls in the open document, then try again.";
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const readForOpen = readVaultFileForOpen;
function focusedControl(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}
function restoreDialogFocus(...targets: (HTMLElement | null)[]) {
  requestAnimationFrame(() => { targets.find(target => target?.isConnected)?.focus(); });
}
function mapStrings<T>(value: T, substitutions: Map<string, string>): T {
  if (typeof value === "string") {
    let mapped = value as string;
    for (const [source, target] of substitutions) mapped = mapped.split(source).join(target);
    return mapped as T;
  }
  if (Array.isArray(value)) return value.map((entry) => mapStrings(entry, substitutions)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, mapStrings(entry, substitutions)])) as T;
  return value;
}

type LocalEditorHandoff = {
  capture(): { generation: number; document: DocumentSnapshot };
  recoveryDocument(): DocumentSnapshot;
  pauseAndDrain(): Promise<{ file: VaultFile; base: DocumentSnapshot }>;
  begin(scope: NativeHandoffScope, proof: import("./local-handoff-capability").LocalHandoffCapability): NativeHandoffDraftOwner;
  assertCurrent(): void;
};
function VaultEditor({ onPersistenceState, documentReferences, onOpenReference, referenceChoices, readOnly = false, initial, root, onChanged, onRemoved, onTitleChange, registerFlush, startEditing, focusNewNote, focusNewNoteTitle, focusNewNoteOrigin, focusNewNoteSelection, onNewNoteFocusHandled, registerHandoff }: VaultEditorProps & { registerHandoff?: (owner: LocalEditorHandoff | null) => void }) {
  const recoveryKey = `texttext:vault-item-draft:${JSON.stringify([root, packIdentity(initial.markdown)])}`;
  const legacyRecoveryKey = useRef(`texttext:vault-draft:${root}:${initial.path}`).current;
  const initialDocument = useMemo(() => readDocument(initial), [initial]);
  const initialTemplate = useMemo(() => readTemplate(initial, initialDocument), [initial, initialDocument]);
  const [templates, setTemplates] = useState(() => [initialTemplate, ...BUILTIN_TEMPLATES.filter((template) => template.id !== initialTemplate.id || template.version !== initialTemplate.version)]);
  const pendingLook = useRef<VaultTemplateSelection | null>(null);
  const file = useRef(initial);
  useEffect(() => {
    if (packIdentity(initial.markdown) === packIdentity(file.current.markdown)) file.current = { ...file.current, path: initial.path };
  }, [initial.path, initial.markdown]);
  const baseline = useRef(initialDocument);
  const current = useRef(initialDocument);
  const localGeneration = useRef(0), fileWriterPaused = useRef(false);
  const handoffDraft = useRef<NativeHandoffDraftOwner | null>(null);
  const handoffStorageFailed = useRef(false);
  const alive = useRef(true);
  const [localDocument] = useState(() => { const doc = new Y.Doc(); applyDocumentSnapshot(doc, initialDocument); return doc; });
  const [localAwareness] = useState(() => new Awareness(localDocument));
  useEffect(() => () => { alive.current = false; localAwareness.destroy(); localDocument.destroy(); }, [localAwareness, localDocument]);

  const running = useRef<Promise<boolean> | null>(null);
  const fileOperations = useRef(new Set<Promise<void>>());
  const captureFinish = useRef<(() => void) | null>(null);
  const capturePending = useCallback((pending: boolean) => {
    if (pending) {
      if (captureFinish.current) return;
      let finish!: () => void;
      const operation = new Promise<void>(resolve => { finish = resolve; });
      fileOperations.current.add(operation);
      captureFinish.current = () => { fileOperations.current.delete(operation); finish(); captureFinish.current = null; };
    } else captureFinish.current?.();
  }, []);

  const refreshing = useRef(false);
  const conflict = useRef(false);
  const missing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [external, setExternal] = useState(initialDocument);
  const [reading, setReading] = useState(() => !startEditing && Boolean(usesArticleReader(initialDocument) ||
    templateExperience(initialTemplate) === "note" && !focusNewNote && !focusNewNoteTitle &&
    (initialDocument.content.title.trim() || initialDocument.content.body.trim()) ||
    templateExperience(initialTemplate) === "article" && !focusNewNoteTitle &&
    (initialDocument.content.title.trim() || initialDocument.content.body.trim())));
  useEffect(() => {
    const editItem = () => {
      if (readOnly) return;
      setReading(false);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('[aria-label="Document body"], .tt-text-title[contenteditable="true"]')?.focus();
      }));
    };
    window.addEventListener("texttext:vault-edit-item", editItem);
    return () => window.removeEventListener("texttext:vault-edit-item", editItem);
  }, [readOnly]);
  const [notice, setNotice] = useState("");
  const [fileSaving, setFileSaving] = useState(false);
  const persistence = notice && (fileSaving || conflict.current || handoffStorageFailed.current) ? "Sync needs attention"
    : fileSaving ? "Saving" : "Saved";
  useEffect(() => { onPersistenceState?.(persistence); }, [onPersistenceState, persistence]);
  const [hasConflict, setHasConflict] = useState(false);
  const [copying, setCopying] = useState(false);
  const [openedFile, setOpenedFile] = useState(initial);
  const assets = useMemo(() => {
    const forward = new Map<string, string>(), backward = new Map<string, string>();
    for (const asset of openedFile.assets ?? []) {
      const bytes = Uint8Array.from(atob(asset.data), (character) => character.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: asset.contentType || "application/octet-stream" }));
      const reference = `assets/${asset.filename}`;
      forward.set(reference, url);
      if (asset.remoteURL) forward.set(asset.remoteURL, url);
      backward.set(url, asset.remoteURL ?? reference);
    }
    return { forward, backward };
  }, [openedFile.assets]);
  useEffect(() => () => { for (const url of assets.backward.keys()) URL.revokeObjectURL(url); }, [assets]);
  const remember = useCallback(() => {
    try {
      if (handoffDraft.current) {
        const captured = handoffDraft.current.capture();
        if (localGeneration.current > captured.generation) handoffDraft.current.remember(current.current, localGeneration.current);
        else handoffDraft.current.assertCurrent();
        return true;
      }
      if (equal(current.current, baseline.current) && !pendingLook.current) localStorage.removeItem(recoveryKey);
      else localStorage.setItem(recoveryKey, JSON.stringify({ base: baseline.current, document: current.current, look: pendingLook.current }));
      return true;
    } catch { handoffStorageFailed.current = true; setNotice("The recovery copy could not be saved. Keep this document open until its file saves."); return false; }
  }, [recoveryKey]);
  const acceptRemote = useCallback((remote: VaultFile): boolean => {
    if (remote.hash === file.current.hash) { file.current = { ...file.current, path: remote.path }; return true; }
    let remoteDocument: DocumentSnapshot;
    try { remoteDocument = readDocument(remote, file.current, baseline.current); }
    catch (error) {
      if (!(error instanceof VaultRepresentationConflict)) throw error;
      conflict.current = true; setHasConflict(true); setNotice(error.message);
      return false;
    }
    const result = reconcileDocumentSnapshots(baseline.current, current.current, remoteDocument, { concurrentInsertions: "remote-first" });
    const competingLook = pendingLook.current && file.current.templateJSON !== remote.templateJSON &&
      JSON.stringify(pendingLook.current.template) !== remote.templateJSON;
    if (result.status === "conflict" || competingLook) {
      conflict.current = true; setHasConflict(true);
      setNotice("This file also changed outside TextText. Your edits are kept here. Save a separate copy to keep both versions.");
      return false;
    }
    file.current = remote; baseline.current = remoteDocument; current.current = result.document;
    const remoteTemplate = pendingLook.current?.template ?? readTemplate(remote, result.document);
    // Normalize only an observed representation divergence, so a JSON-only
    // agent edit becomes coherent text.md/document.json on the next file save.
    if (!equal(readDocument(remote), remoteDocument) && !pendingLook.current) pendingLook.current = { template: remoteTemplate, sourceJSON: remote.templateAuthoringSourceJSON };
    setTemplates((values) => [remoteTemplate, ...values.filter((value) => value.id !== remoteTemplate.id || value.version !== remoteTemplate.version)]);
    setOpenedFile(remote); setExternal(result.document); remember();
    return true;
  }, [remember]);
  const flush = useCallback((): Promise<boolean> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (fileWriterPaused.current) return Promise.resolve(false);
    if (running.current) return running.current.then(saved => saved && !fileWriterPaused.current);
    if (conflict.current) return Promise.resolve(false);
    const save = async () => {
      let retries = 0;
      while (!equal(current.current, baseline.current) || pendingLook.current) {
        if (conflict.current) return false;
        if (fileWriterPaused.current) return true;
        const submitted = current.current;
        const submittedLook = pendingLook.current;
        try {
          const written = await vaultRequest<VaultFile>("write", writePayload(file.current, submitted, submittedLook));
          baseline.current = submitted;
          if (pendingLook.current === submittedLook) pendingLook.current = null;
          if (!equal(readDocument(written), submitted)) {
            if (!acceptRemote(written)) return false;
          } else file.current = written;
          remember(); onChanged(); setNotice(""); retries = 0;
        } catch (error) {
          if (error instanceof VaultError && error.code === "conflict" && error.current && retries++ < 3) {
            if (acceptRemote(error.current)) continue;
          } else setNotice(error instanceof Error ? error.message : "The file could not be saved. Your edits are kept here.");
          return false;
        }
      }
      return true;
    };
    if (!equal(current.current, baseline.current) || pendingLook.current) setFileSaving(true);
    running.current = save().finally(() => {
      running.current = null;
      if (alive.current) setFileSaving(!equal(current.current, baseline.current) || Boolean(pendingLook.current));
    });
    return running.current.then(saved => saved && !fileWriterPaused.current);
  }, [acceptRemote, onChanged, remember]);
  const retrySave = async () => {
    if (!await flush()) return;
    try {
      // A bridge timeout may occur after the file operation finishes. Verify
      // the pack before dismissing its warning, even if no edits remain.
      const latest = await vaultRequest<VaultFile>("read", { path: file.current.path });
      if (acceptRemote(latest) && await flush()) setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The file could not be checked. Your edits are kept here.");
    }
  };
  const change = useCallback((next: DocumentSnapshot) => {
    if (equal(next, current.current)) return;
    current.current = next; localGeneration.current++; setFileSaving(true); remember();
    onTitleChange?.(file.current.path, next.content.title);
    if (timer.current) clearTimeout(timer.current);
    if (!fileWriterPaused.current) timer.current = setTimeout(() => { void flush(); }, 350);
  }, [flush, onTitleChange, remember]);
  useEffect(() => {
    if (!registerHandoff) return;
    const assertCurrent = () => {
      if (!alive.current || conflict.current || handoffStorageFailed.current || pendingLook.current) throw Error("This editor has retained work that needs recovery before connecting.");
      handoffDraft.current?.assertCurrent();
    };
    registerHandoff({
      capture: () => { assertCurrent(); return { generation: localGeneration.current, document: structuredClone(current.current) }; },
      recoveryDocument: () => structuredClone(current.current),
      pauseAndDrain: async () => {
        assertCurrent(); fileWriterPaused.current = true;
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        const pending = running.current;
        if (pending && !await pending) throw Error("The pending file write could not be verified.");
        await Promise.all([...fileOperations.current]);
        assertCurrent();
        return { file: { ...file.current }, base: structuredClone(baseline.current) };
      },
      begin: (scope, proof) => {
        assertCurrent();
        if (!fileWriterPaused.current) throw Error("The file writer is still active.");
        if (!handoffDraft.current) handoffDraft.current = new HandoffDraftOwner(localStorage, recoveryKey,
          { generation: localGeneration.current, base: baseline.current, document: current.current }, scope, proof);
        return handoffDraft.current;
      }, assertCurrent,
    });
    return () => registerHandoff(null);
  }, [registerHandoff, recoveryKey]);
  useEffect(() => { applyDocumentSnapshot(localDocument, external, "external-file"); }, [localDocument, external]);
  const pasteImages = useCallback(async (request: EditorImagePasteRequest): Promise<EditorImagePasteResult> => {
    let finish!: () => void;
    const operation = new Promise<void>(resolve => { finish = resolve; });
    fileOperations.current.add(operation);
    try {
      if (fileWriterPaused.current) throw Error("Finish connecting this note before pasting an image. Your clipboard is unchanged.");
      if (conflict.current) throw new Error("Resolve the file conflict before pasting an image.");
      if (!await flush()) throw new Error("Save the current text before pasting an image.");
      const sourceDocument = current.current;
      if (sourceDocument.content.body !== request.document.content.body) throw new Error("The document changed. Paste the image again.");
      const edit = await prepareEditorImagePaste({
        document: sourceDocument,
        selection: request.selection,
        files: request.files,
        occupiedFilenames: file.current.assets?.map(asset => asset.filename),
      });
      if (fileWriterPaused.current) throw Error("The editor started connecting. Paste the image again after it connects.");
      if (!equal(sourceDocument, current.current)) throw new Error("The document changed. Paste the image again.");
      const written = await vaultRequest<VaultFile>("write", {
        ...writePayload(file.current, edit.document),
        addedAssets: edit.addedAssets,
      });
      // An already issued asset write is drained before native ownership.
      // Reconcile its reply with text accepted while it was in flight.
      if (!acceptRemote(written)) throw Error("The image file saved, but newer edits need recovery. Both versions are kept.");
      localGeneration.current++; remember();
      onChanged();
      setNotice("");
      return { caret: edit.caret };
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The image could not be pasted. Your text is still here.");
      return undefined;
    } finally { fileOperations.current.delete(operation); finish(); }
  }, [acceptRemote, flush, onChanged, remember]);
  const readCurrent = useCallback(() => current.current, []);
  const updateArticle = useCallback((transform: (document: DocumentSnapshot) => DocumentSnapshot) => {
    if (conflict.current) throw new Error("Resolve the file conflict before capturing the article.");
    const next = transform(current.current);
    change(next); setExternal(next);
  }, [change]);
  const saveCapture = useCallback(async () => await flush() ? readDocument(file.current) : null, [flush]);
  const publishFlush = useCallback(async () => {
    if (!await flush()) return false;
    const itemId = packIdentity(file.current.markdown);
    const saved = await vaultRequest<{ revision: string }>("publicationRead", { itemId });
    return saved.revision === file.current.hash ? saved.revision : false;
  }, [flush]);
  const saveStoryDetails = useCallback(async (details: StoryDetails) => {
    if (!await publishFlush() || fileWriterPaused.current) return false;
    updateArticle(document => applyStoryDetails(document, details));
    return publishFlush();
  }, [publishFlush, updateArticle]);
  useEffect(() => { registerFlush(flush, () => file.current, publishFlush, saveStoryDetails); }, [flush, publishFlush, registerFlush, saveStoryDetails]);
  useEffect(() => {
    try {
      let saved = localStorage.getItem(recoveryKey);
      if (!saved) {
        saved = localStorage.getItem(legacyRecoveryKey);
        if (saved) { localStorage.setItem(recoveryKey, saved); localStorage.removeItem(legacyRecoveryKey); }
      }
      if (saved) {
        const draft = JSON.parse(saved);
        if (Object.prototype.hasOwnProperty.call(draft, "version")) {
          conflict.current = true; setHasConflict(true);
          throw Error("This draft requires its verified shared recovery session before editing.");
        }
        if (draft.look) {
          const template = validateTemplateDefinition(draft.look.template);
          pendingLook.current = { template, sourceJSON: draft.look.sourceJSON };
          // Hydrate a persisted recovery record from browser storage once per opened file.
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setTemplates((values) => [template, ...values.filter((value) => value.id !== template.id || value.version !== template.version)]);
        }
        const result = reconcileDocumentSnapshots(draft.base, draft.document, baseline.current, { concurrentInsertions: "remote-first" });
        if (result.status === "merged") { current.current = result.document; setExternal(result.document); void flush(); }
        else { current.current = draft.document; setExternal(draft.document); conflict.current = true; setHasConflict(true); setNotice("A recovered draft and this file have different edits. Save a separate copy to keep both."); }
      }
    } catch (error) { handoffStorageFailed.current = true; setNotice(`Could not restore the draft: ${error instanceof Error ? error.message : "invalid recovery data"}`); }
    const changed = () => {
      if (fileWriterPaused.current || refreshing.current) return;
      refreshing.current = true;
      void (async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          if (running.current) await running.current;
          if (conflict.current) return;
          const observedHash = file.current.hash;
          const latest = await vaultRequest<VaultFile>("read", { path: file.current.path });
          if (running.current) await running.current;
          // A save may have completed while read was in flight. Its reply is
          // newer than this read; obtain a fresh snapshot before reconciling.
          if (file.current.hash !== observedHash) continue;
          if (acceptRemote(latest)) await flush();
          return;
        }
      })().catch(async (error: Error) => {
        // A missing path may be a remote delete or move. Confirm against the
        // listing so an offline/read error never closes a recoverable draft.
        try {
          const listing = await vaultRequest<VaultListing>("list");
          const relocated = await locateVaultItemOrResolve(packIdentity(file.current.markdown), file.current.path, listing, itemId => vaultRequest("resolveItemId", { itemId }));
          if (relocated && relocated.path !== file.current.path) {
            if (running.current) await running.current;
            const latest = await vaultRequest<VaultFile>("read", { path: relocated.path });
            if (packIdentity(latest.markdown) !== packIdentity(file.current.markdown)) throw new Error("The file location changed again. Your draft is kept.");
            if (acceptRemote(latest)) await flush();
            return;
          }
          if (!listing.items.some((item) => item.path === file.current.path)) {
            if (running.current) await running.current;
            if (equal(current.current, baseline.current) && !pendingLook.current) {
              onRemoved(); return;
            }
            missing.current = true; conflict.current = true; setHasConflict(true);
            remember();
            setNotice("This file was moved or deleted elsewhere. Your unsaved edits are kept here. Save them as a separate copy.");
            return;
          }
        } catch { /* Keep the editor when the listing is unavailable. */ }
        setNotice(error.message);
      }).finally(() => { refreshing.current = false; });
    };
    const blur = () => { void flush(); };
    window.addEventListener("texttext:vault-changed", changed);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("texttext:vault-changed", changed); window.removeEventListener("blur", blur); if (timer.current) clearTimeout(timer.current); };
    // One subscription and recovery pass per opened file; callbacks use refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const saveCopy = async () => {
    setCopying(true);
    try {
      const fresh = await vaultRequest<VaultFile>("create", { title: `${current.current.content.title || "Untitled"} (conflict copy)`, folder: file.current.path.split("/").slice(0, -1).join("/"), sourcePath: file.current.path, sourceHash: file.current.hash });
      await vaultRequest<VaultFile>("write", { ...writePayload({ ...file.current, path: fresh.path, hash: fresh.hash, markdown: fresh.markdown }, current.current, pendingLook.current) });
      if (missing.current) {
        localStorage.removeItem(recoveryKey); onChanged(); onRemoved(); return;
      }
      const latest = await vaultRequest<VaultFile>("read", { path: file.current.path });
      file.current = latest; baseline.current = readDocument(latest); current.current = baseline.current;
      pendingLook.current = null;
      setFileSaving(false);
      const latestTemplate = readTemplate(latest, current.current);
      setTemplates((values) => [latestTemplate, ...values.filter((value) => value.id !== latestTemplate.id || value.version !== latestTemplate.version)]);
      setOpenedFile(latest); setExternal(current.current); conflict.current = false; setHasConflict(false); remember(); onChanged(); setNotice("Your edits were saved in a conflict copy. This is the other version.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not save the copy. Your edits remain here."); }
    finally { setCopying(false); }
  };
  const display = useMemo(() => mapStrings(external, assets.forward), [external, assets]);
  // Keep object URLs in the display projection, outside the writable editor snapshot.
  const post = useMemo(() => asPost(external, initial.path), [external, initial.path]);
  const displayTemplate = templates.find((candidate) => candidate.id === external.presentation.template.id && candidate.version === external.presentation.template.version) ?? initialTemplate;
  const experience = templateExperience(displayTemplate);
  const decisionStatus = isDecisionTemplate(external.presentation.template.id, displayTemplate) &&
    hasDecisionReplacement(external.content.fields.supersededBy) && <p className="vault-superseded-decision">Superseded decision</p>;
  if (readOnly) return <section className="vault-document"><p className="vault-notice">Read only</p>{decisionStatus}{experience === "note" && <SavedArticleSource document={external} />}<DocumentRenderer document={display} template={displayTemplate} /></section>;
  return <section className="vault-document">{decisionStatus}{notice && <div className="vault-notice" role="status">{notice}{hasConflict ? <button disabled={copying} onClick={() => void saveCopy()}>{copying ? "Saving copy…" : "Save my edits as a copy"}</button> : <button onClick={() => void retrySave()}>Retry save</button>}</div>}<ArticleCapture allowLinkedPage={experience === "note"} document={external} readCurrent={readCurrent} update={updateArticle} beforeCapture={flush} saveCapture={saveCapture} onCapturePending={capturePending} onMediaPending={() => queueArticleEnrichment(root, file.current.path)} />{usesArticleReader(external) && <div className="vault-reading-switch"><button aria-pressed={reading} onClick={() => void flush().then((saved) => { if (saved) { setExternal(current.current); setReading(true); } })}>Read</button><button aria-pressed={!reading} onClick={() => setReading(false)}>Edit</button></div>}{reading ? usesArticleReader(external) ? <ArticleReader document={display} template={displayTemplate} update={updateArticle} /> : experience === "article" ? <VaultStoryDisplay document={display} template={displayTemplate} onEdit={() => setReading(false)} /> : <VaultNoteDisplay document={display} sourceBody={external.content.body} template={displayTemplate} itemId={packIdentity(openedFile.markdown)} onOpenCardPath={path => window.dispatchEvent(new CustomEvent("texttext:vault-open", { detail: { path } }))} onEdit={() => setReading(false)} onOpenCardId={async itemId => { const resolved = await vaultRequest<{ path: string }>("resolveItemId", { itemId }); window.dispatchEvent(new CustomEvent("texttext:vault-open", { detail: { path: resolved.path } })); }} onToggleTask={(index, body) => updateArticle(current => current.content.body !== body ? current : { ...current, content: { ...current.content, body: toggleNoteTask(body, index) ?? body } })} /> : <HostedVaultEditor localDocument={registerHandoff ? localDocument : undefined} localPresence={registerHandoff ? { awareness: localAwareness, peers: [] } : undefined} onOpenReference={onOpenReference} referenceChoices={referenceChoices} documentReferences={documentReferences} transport="local" renderNoteTemplatePicker={props => <VaultNoteTemplatePicker {...props} />} renderNoteCardLinkPicker={props => <VaultCardLinkPicker {...props} />} externalDocument={external} resolveDocumentAssets={(document) => mapStrings(document, assets.forward)} blog={localBlog} post={post} template={displayTemplate} availableTemplates={templates} onPasteImages={pasteImages} renderTemplateLibrary={(props) => <LocalTemplateLibrary currentTemplate={pendingLook.current?.template ?? readTemplate(file.current, current.current)} onClose={props.onClose} onApply={(template, sourceJSON) => {
    if (fileWriterPaused.current) { setNotice("Finish connecting this note before changing its look."); return; }
    pendingLook.current = { template, sourceJSON };
    setFileSaving(true);
    setTemplates((values) => [template, ...values.filter((value) => value.id !== template.id || value.version !== template.version)]);
    props.onApply(template); remember();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 350);
  }} />} focusNewNote={focusNewNote} focusNewNoteTitle={focusNewNoteTitle} focusNewNoteOrigin={focusNewNoteOrigin} focusNewNoteSelection={focusNewNoteSelection} onNewNoteFocusHandled={onNewNoteFocusHandled} collab={{ postId: initial.path, userName: "You", color: "#3970c5", canEdit: true }} onDocumentChange={change} onDone={async () => { if (await flush() && (experience === "note" || experience === "article")) { setExternal(current.current); setReading(true); } }} />}</section>;
}

export function OpenVaultEditor(props: VaultEditorProps & { awaitSharedMode?: boolean; onSharedMode?: () => void }) {
  const { root, initial, awaitSharedMode, onSharedMode, registerFlush } = props;
  const path = initial.path;
  const markdown = initial.markdown;
  const [mode, setMode] = useState<VaultCollaborationConfig | "local" | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (mode === "local" || error) window.dispatchEvent(new Event("texttext:initial-view-terminal"));
  }, [mode, error]);
  const [retry, setRetry] = useState(0);
  const [retryable, setRetryable] = useState(false);
  const [handoffRetry, setHandoffRetry] = useState(0);
  const [canRetryHandoff, setCanRetryHandoff] = useState(false);
  const [retryingHandoff, setRetryingHandoff] = useState(false);
  const retryingHandoffRef = useRef(false);
  const handoffScope = JSON.stringify([root, path, packIdentity(markdown)]);
  const handoffScopeRef = useRef(handoffScope); handoffScopeRef.current = handoffScope;
  const [localFallbackFile, setLocalFallbackFile] = useState<{ scope: string; file: VaultFile } | null>(null);
  const fallbackToLocal = useCallback((fresh?: VaultFile) => {
    if (fresh) {
      if (fresh.path !== path || packIdentity(fresh.markdown) !== packIdentity(markdown)) throw new Error("The local file no longer matches this document.");
      setLocalFallbackFile({ scope: handoffScope, file: fresh });
    }
    setMode("local");
  }, [handoffScope, path, markdown]);
  const [promoting, setPromoting] = useState(false);
  const [sharedInitial, setSharedInitial] = useState<VaultFile | null>(null);
  const [resumeEditor, setResumeEditor] = useState<{ target: "body" | "title"; selection: { anchor: number; head: number; direction?: "forward" | "backward" | "none" } | null; focused: boolean } | null>(null);
  const localRoot = useRef<HTMLDivElement>(null);
  const localFlush = useRef<(() => Promise<boolean>) | null>(null);
  const localOwner = useRef<LocalEditorHandoff | null>(null);
  const registerLocalOwner = useCallback((owner: LocalEditorHandoff | null) => { localOwner.current = owner; }, []);
  const [surfaceHost] = useState(() => new VaultEditorSurfaceHost());
  const [nativeHandoff, setNativeHandoff] = useState<{ config: VaultCollaborationConfig; file: VaultFile; committed: boolean; sharedReady: boolean } | null>(null);
  const nativeHandoffRef = useRef(nativeHandoff); nativeHandoffRef.current = nativeHandoff;
  const [localPersistence, setLocalPersistence] = useState<WorkspaceSaveState>("Saving");
  const [sharedPersistence, setSharedPersistence] = useState<WorkspaceSaveState>("Saving");
  const onPersistenceState = props.onPersistenceState;
  const persistence = error ? "Sync needs attention" : !mode || promoting ? "Saving"
    : mode === "local" && !nativeHandoff?.committed ? localPersistence : sharedPersistence;
  useEffect(() => { onPersistenceState?.(persistence); }, [onPersistenceState, persistence]);
  const retainedHandle = useRef<VaultDocumentHandle | null>(null);
  const startupHandle = useRef<VaultDocumentHandle | null>(null);
  const releaseStartupHandle = useCallback((handle: VaultDocumentHandle) => {
    const retained = startupHandle.current;
    if (retained && retained.session === handle.session) { startupHandle.current = null; void retained.release(); }
  }, []);

  const sharedFlush = useRef<Parameters<VaultEditorProps["registerFlush"]> | null>(null);
  const handoffAcknowledged = useRef(false);
  const publishSharedFlush = useCallback((value: Parameters<VaultEditorProps["registerFlush"]>) => {
    const [flush, currentFile, publish, details, durability] = value;
    registerFlush(async navigation => Boolean(await flush(navigation)) && handoffAcknowledged.current, currentFile,
      async () => handoffAcknowledged.current ? publish() : false,
      async change => handoffAcknowledged.current ? details(change) : false,
      durability ? async () => { const receipt = await durability(); return receipt && !handoffAcknowledged.current && receipt.outcome === "durable" ? { ...receipt, outcome: "pending" } : receipt; } : undefined);
  }, [registerFlush]);

  const registerBackgroundFlush = useCallback<VaultEditorProps["registerFlush"]>((...value) => {
    sharedFlush.current = value;
    if (nativeHandoffRef.current?.committed) publishSharedFlush(value);
  }, [publishSharedFlush]);

  const downloadHandoffRecovery = useCallback(() => {
    const key = `texttext:vault-item-draft:${JSON.stringify([root, packIdentity(markdown)])}`;
    const handle = retainedHandle.current ?? startupHandle.current;
    const raw = localStorage.getItem(key);
    let beforeHandoff: string | null = null;
    try {
      const hash: unknown = raw ? JSON.parse(raw).handoff?.legacyDraftSha256 : null;
      if (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)) beforeHandoff = localStorage.getItem(key + ":before-handoff-v2:" + hash);
    } catch { /* The original raw record is still exported for explicit recovery. */ }
    const value = { version: 1, document: localOwner.current?.recoveryDocument() ?? null,
      draft: raw, beforeHandoff,
      journal: handle?.session.hasClient ? handle.session.client.recoveryJournal : null };
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "TextText connecting editor recovery.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [root, markdown]);
  const onSharedModeRef = useRef(onSharedMode);
  useEffect(() => { onSharedModeRef.current = onSharedMode; }, [onSharedMode]);
  const registerLocalFlush = useCallback<VaultEditorProps["registerFlush"]>((flush, currentFile, publishFlush, saveStoryDetails, durabilityResult) => {
    localFlush.current = flush;
    if (!nativeHandoffRef.current?.committed) registerFlush(flush, currentFile, publishFlush, saveStoryDetails, durabilityResult, "local-file");
  }, [registerFlush]);
  const retryCertifiedHandoff = async () => {
    if (retryingHandoffRef.current) return;
    const startup = !retainedHandle.current && Boolean(startupHandle.current);
    const handle = startup ? startupHandle.current : retainedHandle.current, local = localOwner.current;
    const expected = handle?.session.identity;
    const scope = handoffScopeRef.current;
    const key = `texttext:vault-item-draft:${JSON.stringify([root, packIdentity(markdown)])}`;
    const retainedDraft = startup ? localStorage.getItem(key) : null;
    const assertCurrent = () => {
      if ((startup ? startupHandle.current !== handle || localStorage.getItem(key) !== retainedDraft : !local || localOwner.current !== local || retainedHandle.current !== handle) || handoffScopeRef.current !== scope)
        throw Error("This retained editor is no longer current. Its recovery copy is kept.");
      if (!startup) local!.assertCurrent();
    };
    if (!handle || !expected || !handle.session.canRetryUnpublishedOpen) return;
    retryingHandoffRef.current = true; setRetryingHandoff(true); setCanRetryHandoff(false);
    try {
      assertCurrent();
      const fresh = await vaultRequest<VaultCollaborationConfig | null>("collaborationConfig", { path });
      assertCurrent();
      if (!fresh || !isLocalHandoffCapability(fresh.localHandoff) || fresh.localFiles !== true ||
          fresh.namespace !== expected.namespace || fresh.accountId !== expected.accountId || fresh.workspaceId !== expected.workspaceId || fresh.itemId !== expected.itemId)
        throw Error("Return to the original account and workspace before retrying this retained note.");
      if (!handle.session.canRetryUnpublishedOpen) throw Error("The native owner could not confirm that this note never opened. Its recovery copy is kept.");
      const closed = await handle.closeExclusive(() => {
        assertCurrent();
        if (!handle.session.canRetryUnpublishedOpen) throw Error("The retained owner changed before retrying.");
      });
      assertCurrent();
      if (!closed) throw Error("The retained owner could not close safely. Keep this note open.");
      setError("");
      if (startup) { startupHandle.current = null; setRetry(value => value + 1); }
      else {
        retainedHandle.current = null; sharedFlush.current = null;
        nativeHandoffRef.current = null; setNativeHandoff(null); setHandoffRetry(value => value + 1);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The retained note could not retry safely.");
      // A failed account/config check does not consume the original no-open proof.
      // Every click must revalidate fresh authority before disposing this owner.
      try { assertCurrent(); setCanRetryHandoff(handle.session.canRetryUnpublishedOpen); }
      catch { setCanRetryHandoff(false); }
    }
    finally { retryingHandoffRef.current = false; setRetryingHandoff(false); }
  };
  useEffect(() => {
    if (nativeHandoffRef.current) return;
    let stopped = false;
    const controller = new AbortController();
    const cacheKey = `texttext:collaboration-config:${root}:${packIdentity(markdown)}`;
    const draftKey = `texttext:vault-item-draft:${JSON.stringify([root, packIdentity(markdown)])}`;
    // A new-format draft cannot enter the old snapshot-rediff/file writer.
    // Native compatibility and stable scope are verified before its bytes apply.
    const retainedDraft = localStorage.getItem(draftKey);
    let draftVersion: unknown;
    try { if (retainedDraft) draftVersion = JSON.parse(retainedDraft).version; }
    catch { draftVersion = "invalid"; }
    if (draftVersion !== undefined) {
      // No mounted file owner may acknowledge an unopened/future handoff.
      registerFlush(async () => false, () => initial, async () => false, async () => false);
      const assertStartup = () => { if (stopped || controller.signal.aborted || localStorage.getItem(draftKey) !== retainedDraft) throw Error("The retained handoff changed or is no longer current."); };
      void (async () => {
        if (draftVersion !== 2 || !retainedDraft) throw Error("This retained draft uses an unsupported recovery format.");
        const config = await retryBootstrap(signal => vaultRequest<VaultCollaborationConfig | null>("collaborationConfig", { path }, signal), controller.signal);
        assertStartup();
        if (!config?.localFiles || !config.accountId || !isLocalHandoffCapability(config.localHandoff)) throw Error("Open this retained draft with its supported native account session.");
        const handle = acquireVaultDocument({ ...config, requireLocalHandoff: true, assertHandoffCurrent: assertStartup }, initial, root);
        startupHandle.current = handle;
        await handle.ready; assertStartup();
        const native = handle.session.native, client = handle.session.client;
        if (!isLocalHandoffCapability(native?.localHandoff) || !client.epoch) throw Error("The native recovery format was not verified.");
        const scope = { origin: new URL(config.namespace).origin, accountId: config.accountId, workspaceId: config.workspaceId, itemId: config.itemId, epoch: client.epoch };
        const saved = parseNativeHandoffDraft(retainedDraft, scope);
        const draft = new HandoffDraftOwner(localStorage, draftKey, saved, scope, native.localHandoff);
        let target = client.localDurabilityTarget.generation;
        for (const intent of saved.handoff.intents) {
          assertStartup();
          const applied = client.applyLocalHandoffUpdate(decodeHandoffUpdate(intent.update), scope.epoch);
          if (applied === null) throw Error("The retained update could not be durably applied. Its original bytes are kept.");
          target = applied;
        }
        const prior = saved.handoff.intents.at(-1)?.sourceDocument ?? saved.base;
        if (!equal(prior, saved.document)) {
          const update = prepareHandoffUpdate(client.doc, prior, saved.document);
          if (!update) throw Error("The retained draft and shared document need separate recovery copies.");
          draft.record(update, saved.generation, crypto.randomUUID());
          const applied = client.applyLocalHandoffUpdate(update, scope.epoch);
          if (applied === null) throw Error("The retained update could not be durably applied.");
          target = applied;
        }
        const lifetime = client.localDurabilityTarget.lifecycle;
        const receipt = await client.flushLocalResult();
        if (stopped || controller.signal.aborted || receipt.outcome !== "durable" || receipt.generation < target || receipt.lifecycle !== lifetime || client.epoch !== scope.epoch)
          throw Error("The recovered handoff has not durably saved its original epoch.");
        draft.assertCurrent(); draft.acknowledge(saved.generation);
        if (stopped) return;
        setSharedInitial(handle.session.file); setMode(config); onSharedModeRef.current?.();
      })().catch(reason => { if (!stopped) { setRetryable(false); setCanRetryHandoff(Boolean(startupHandle.current?.session.canRetryUnpublishedOpen)); setError(reason instanceof Error ? reason.message : "The retained handoff needs recovery."); } });
      return () => { stopped = true; controller.abort(); };
    }
    // Finish an ordinary recoverable file draft through its existing owner.
    if (retainedDraft || localStorage.getItem(`texttext:vault-draft:${root}:${path}`)) {
      queueMicrotask(() => { if (!stopped) setMode("local"); });
      return () => { stopped = true; };
    }
    void retryBootstrap(signal => vaultRequest<VaultCollaborationConfig | null>("collaborationConfig", { path }, signal), controller.signal).then(async config => {
      if (stopped) return;
      setError(""); setRetryable(false);
      if (config) {
        if (awaitSharedMode) {
          const ready = await prepareSharedNote({ path, candidate: config,
            flush: async () => true, hasDraft: () => Boolean(localStorage.getItem(draftKey)),
            read: () => vaultRequest<VaultFile>("read", { path }),
            config: () => vaultRequest<VaultCollaborationConfig | null>("collaborationConfig", { path }) });
          if (stopped) return;
          if (!ready) { setMode("local"); return; }
          setSharedInitial(ready.file); onSharedModeRef.current?.();
        }
        localStorage.setItem(cacheKey, JSON.stringify(config)); setMode(config); return;
      }
      const stored = localStorage.getItem(cacheKey);
      if (stored) {
        const previous = JSON.parse(stored) as VaultCollaborationConfig;
        const key = fileCollaborationJournalKey({ server: previous.namespace, workspaceId: previous.workspaceId, itemId: previous.itemId, accountId: previous.accountId });
        try { if (await hasPendingFileCollaborationJournal(key)) { setMode(previous); return; } }
        catch {
          // Let the shared client expose an intact or unreadable IndexedDB
          // journal instead of silently opening another persistence path.
          setMode(previous); return;
        }
      }
      setMode("local");
    }).catch(reason => {
      if (stopped) return;
      if (awaitSharedMode) setMode("local");
      else { setRetryable(isTransientBootstrapError(reason)); setError(reason instanceof Error ? reason.message : "Could not open this document."); }
    });
    return () => { stopped = true; controller.abort(); };
  }, [root, path, markdown, retry, awaitSharedMode]);
  useEffect(() => {
    if (!retryable) return;
    const recover = () => { setRetryable(false); setError(""); setRetry(value => value + 1); };
    window.addEventListener("online", recover); window.addEventListener("focus", recover);
    return () => { window.removeEventListener("online", recover); window.removeEventListener("focus", recover); };
  }, [retryable]);
  useEffect(() => {
    // Files created outside the app also join live editing after sync acknowledges them.
    if (mode !== "local") return;
    let stopped = false, running = false, rerun = false;
    let handoffAbort: AbortController | null = null;
    const draftKey = `texttext:vault-item-draft:${JSON.stringify([root, packIdentity(markdown)])}`;
    const config = () => vaultRequest<VaultCollaborationConfig | null>("collaborationConfig", { path });
    const read = () => vaultRequest<VaultFile>("read", { path });
    const check = () => {
      if (stopped || nativeHandoffRef.current) return;
      if (running) { rerun = true; return; }
      running = true;
      void (async () => {
        do {
          rerun = false;
          const candidate = await config();
          if (!candidate || stopped || !localFlush.current) continue;
          if (candidate.localFiles === true && isLocalHandoffCapability(candidate.localHandoff) && localOwner.current) {
            if (!surfaceHost.hasLocalSurface() || localRoot.current?.closest("[inert]")) continue;
            const local = localOwner.current;
            let draft: NativeHandoffDraftOwner | null = null, acknowledgements = 0;
            const controller = new AbortController(); handoffAbort = controller;
            const assertCurrent = (handle?: VaultDocumentHandle) => {
              if (stopped || localOwner.current !== local) throw Error("The editor handoff is no longer current.");
              local.assertCurrent();
              if (handle && retainedHandle.current !== handle) throw Error("The shared owner changed.");
            };
            const result = await handoffLocalToShared({
              assertCurrent, capture: () => local.capture(), pauseAndDrain: () => local.pauseAndDrain(),
              beginOpen: saved => {
                assertCurrent();
                let handle!: VaultDocumentHandle;
                handle = acquireVaultDocument({ ...candidate, requireLocalHandoff: true, assertHandoffCurrent: () => assertCurrent(handle) }, saved.file, root);
                retainedHandle.current = handle;
                setNativeHandoff({ config: candidate, file: saved.file, committed: false, sharedReady: false });
                const ready = (async () => {
                  await handle.ready; assertCurrent(handle);
                  if (!isLocalHandoffCapability(handle.session.native?.localHandoff)) throw Error("The native recovery format was not verified.");
                  if (!handle.session.client.hasBaseline || !handle.session.client.canEdit) throw Error("The shared document is not ready for editing. The local draft is kept.");
                  setNativeHandoff(value => value ? { ...value, sharedReady: true } : value);
                  await surfaceHost.waitForSharedSurface(controller.signal); assertCurrent(handle);
                })();
                return { handle, ready };
              },
              scope: handle => handle.session.client.localDurabilityTarget,
              merge: (handle, base, localDocument) => {
                assertCurrent(handle);
                const client = handle.session.client, native = handle.session.native;
                if (!candidate.accountId || !client.epoch || !isLocalHandoffCapability(native?.localHandoff)) return null;
                draft ??= local.begin({ origin: new URL(candidate.namespace).origin, accountId: candidate.accountId,
                  workspaceId: candidate.workspaceId, itemId: candidate.itemId, epoch: client.epoch }, native.localHandoff);
                const update = prepareHandoffUpdate(client.doc, base, localDocument);
                if (!update) return null;
                const captured = local.capture();
                if (!equal(captured.document, localDocument)) return null;
                const previous = draft.retained().handoff.intents.at(-1);
                if (!previous || previous.sourceGeneration !== captured.generation || !equal(previous.sourceDocument, localDocument))
                  draft.record(update, captured.generation, crypto.randomUUID());
                return client.applyLocalHandoffUpdate(update, client.epoch);
              },
              durability: async handle => {
                const receipt = await handle.session.client.flushLocalResult();
                if (acknowledgements++ === 0) await surfaceHost.waitForComposition(controller.signal);
                return receipt;
              },
              atomicCommit: (handle, generation) => {
                assertCurrent(handle);
                if (local.capture().generation !== generation || !sharedFlush.current || !surfaceHost.commitShared()) return false;
                publishSharedFlush(sharedFlush.current);
                setNativeHandoff(value => value ? { ...value, committed: true } : value);
                onSharedModeRef.current?.(); return true;
              },
              acknowledgeDraft: async (handle, generation) => {
                assertCurrent(handle);
                if (local.capture().generation !== generation) throw Error("Newer local input remains in recovery.");
                draft?.acknowledge(generation);
                handoffAcknowledged.current = true;
                if (sharedFlush.current) publishSharedFlush(sharedFlush.current);
              },
              retain: reason => { setError(reason instanceof Error ? reason.message : "The connecting editor retained its recovery copy."); },
            });
            if (result.state === "shared") { retainedHandle.current = null; void result.handle.release(); }
            else setCanRetryHandoff(Boolean(result.handle?.session.canRetryUnpublishedOpen));
            // Unknown lease/durability outcomes keep the old view, paused file
            // owner and exact retained handle. Never fall through to legacy.
            return;
          }

          const body = localRoot.current?.querySelector<HTMLElement>('[aria-label="Document body"]');
          const editingBody = body?.isContentEditable === true;
          const title = localRoot.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Title"]');
          const titleFocused = Boolean(title && document.activeElement === title);
          const focused = titleFocused || editingBody && document.activeElement === body;
          const selection = titleFocused && title
            ? { anchor: title.selectionStart, head: title.selectionEnd, direction: title.selectionDirection }
            : focused ? activeBodySelection() : null;
          setPromoting(true);
          await new Promise<void>(resolve => {
            const frame = requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
            const timer = setTimeout(() => { cancelAnimationFrame(frame); resolve(); }, 100);
          });
          if (stopped) return;
          const ready = await prepareSharedNote({ path, candidate, flush: localFlush.current,
            hasDraft: () => Boolean(localStorage.getItem(draftKey)), read, config });
          if (!ready || stopped) { setPromoting(false); continue; }
          setSharedInitial(ready.file);
          if (editingBody || titleFocused) setResumeEditor({ target: titleFocused ? "title" : "body", selection, focused });
          localStorage.setItem(`texttext:collaboration-config:${root}:${packIdentity(ready.file.markdown)}`, JSON.stringify(ready.config));
          onSharedModeRef.current?.();
          setMode(ready.config);
          return;
        } while (rerun && !stopped);
      })().catch(() => { /* Local editing remains available until sync can acknowledge these bytes. */ })
        .finally(() => { running = false; if (!stopped) setPromoting(false); });
    };
    const sync = (event: Event) => { if ((event as CustomEvent<{ connected?: boolean }>).detail?.connected) check(); };
    window.addEventListener("texttext:vault-sync-status", sync);
    window.addEventListener("texttext:vault-changed", check);
    let localSurfaceReady = surfaceHost.hasLocalSurface();
    const unsubscribeSurface = surfaceHost.subscribe(() => {
      const ready = surfaceHost.hasLocalSurface();
      if (ready && !localSurfaceReady) check();
      localSurfaceReady = ready;
    });
    check();
    return () => { stopped = true; unsubscribeSurface(); handoffAbort?.abort(); window.removeEventListener("texttext:vault-sync-status", sync); window.removeEventListener("texttext:vault-changed", check); };
  }, [mode, path, root, handoffRetry]);
  if (mode === "local") return <><div ref={localRoot} inert={promoting} onCompositionStartCapture={() => surfaceHost.setComposing(true)} onCompositionEndCapture={() => surfaceHost.setComposing(false)}>
    <div hidden={nativeHandoff?.committed}><VaultEditorSurfaceController host={surfaceHost} owner="local"><VaultEditor {...props} onPersistenceState={setLocalPersistence} initial={localFallbackFile?.scope === handoffScope ? localFallbackFile.file : props.initial} registerFlush={registerLocalFlush} registerHandoff={registerLocalOwner} /></VaultEditorSurfaceController></div>
    {nativeHandoff?.sharedReady && <div hidden={!nativeHandoff.committed}><VaultEditorSurfaceController host={surfaceHost} owner="shared"><CollaborativeVaultEditor {...props} onPersistenceState={setSharedPersistence} initial={nativeHandoff.file} config={nativeHandoff.config} inactiveHandoff={!nativeHandoff.committed} registerFlush={registerBackgroundFlush} onTitleChange={(path, title) => { if (nativeHandoffRef.current?.committed) props.onTitleChange?.(path, title); }} startEditing /></VaultEditorSurfaceController></div>}
    <section className="vault-document"><VaultEditorSurface host={surfaceHost} /></section>
    </div>{(error || promoting || nativeHandoff && !nativeHandoff.committed) && <p className="vault-notice" role="status">{error || "Connecting this note…"}{error && <>{canRetryHandoff && <button disabled={retryingHandoff} onClick={() => void retryCertifiedHandoff()}>{retryingHandoff ? "Retrying…" : "Retry connecting"}</button>}<button onClick={downloadHandoffRecovery}>Download recovery</button></>}</p>}</>;
  if (mode) return <CollaborativeVaultEditor {...props} onPersistenceState={setSharedPersistence} onSessionAcquired={releaseStartupHandle} initial={sharedInitial ? { ...sharedInitial, path: props.initial.path } : props.initial} config={mode}
    startEditing={Boolean(resumeEditor) || props.startEditing}
    focusNewNote={Boolean(resumeEditor?.focused) || props.focusNewNote} focusNewNoteOrigin={resumeEditor ? null : props.focusNewNoteOrigin}
    focusNewNoteTitle={resumeEditor ? resumeEditor.target === "title" : props.focusNewNoteTitle}
    focusNewNoteSelection={resumeEditor?.selection} onNewNoteFocusHandled={() => { setResumeEditor(null); props.onNewNoteFocusHandled?.(); }}
    onLocalFallback={fallbackToLocal} />;
  return <div className="vault-notice" role="status">{error || "Opening document…"}{error && <>{startupHandle.current ? canRetryHandoff && <button disabled={retryingHandoff} onClick={() => void retryCertifiedHandoff()}>Retry connecting</button> : <button onClick={() => { setError(""); setRetry(value => value + 1); }}>Retry</button>}<button onClick={downloadHandoffRecovery}>Download recovery</button></>}</div>;
}

function selectedIdentity(file: VaultFile): string | null {
  try { return packIdentity(file.markdown); } catch { return null; }
}
export function VaultApp({ allowFolderPicker = true, accountMenu, templateIntent = null, webAssistant = false, inputDisabled = false, webAccountId }: { inputDisabled?: boolean; webAccountId?: string; allowFolderPicker?: boolean; webAssistant?: boolean; accountMenu?: ReactNode; templateIntent?: { query: string } | null }) {
  const shortcut = useShortcutLabel();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarReady, setSidebarReady] = useState(false);
  const sidebarReopenButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const saved = localStorage.getItem("texttext:vault-sidebar-open");
        setSidebarOpen(!window.matchMedia("(max-width: 700px)").matches && saved !== "false");
      } catch { setSidebarOpen(!window.matchMedia("(max-width: 700px)").matches); }
      setSidebarReady(true);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const setSidebarVisible = useCallback((open: boolean, restoreFocus = false) => {
    setSidebarOpen(open);
    try { localStorage.setItem("texttext:vault-sidebar-open", String(open)); } catch { /* Local storage can be disabled. */ }
    if (!open && restoreFocus) requestAnimationFrame(() => sidebarReopenButton.current?.focus());
  }, []);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 700px)");
    const syncForWidth = (event: MediaQueryListEvent) => {
      if (event.matches) { setSidebarOpen(false); return; }
      try { setSidebarOpen(localStorage.getItem("texttext:vault-sidebar-open") !== "false"); }
      catch { setSidebarOpen(true); }
    };
    narrow.addEventListener("change", syncForWidth);
    return () => narrow.removeEventListener("change", syncForWidth);
  }, []);
  useEffect(() => {
    if (!sidebarOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !window.matchMedia("(max-width: 700px)").matches ||
          document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return;
      event.preventDefault(); setSidebarVisible(false, true);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [sidebarOpen, setSidebarVisible]);
  const [listing, setListing] = useState<VaultListing | null>(null);
  const listingRef = useRef<VaultListing | null>(null);
  listingRef.current = listing;
  const [selected, setSelectedState] = useState<VaultFile | null>(null);
  const selectedPath = selected?.path ?? null;
  const selectionRoot = listing?.root ?? null;
  const finderSelectionItemId = selected ? packIdentity(selected.markdown) || null : null;
  useEffect(() => {
    if (allowFolderPicker) setNativeFinderSelection(selectedPath, selectionRoot, finderSelectionItemId);
  }, [allowFolderPicker, selectedPath, selectionRoot, finderSelectionItemId]);
  const [liveTitle, setLiveTitle] = useState<{ path: string; title: string } | null>(null);
  const updateSelectedTitle = useCallback((path: string, title: string) => {
    setLiveTitle(current => current?.path === path && current.title === title ? current : { path, title });
  }, []);
  const selectedRef = useRef<VaultFile | null>(null);
  const navigationFolderRef = useRef("");
  const previousSelectionRef = useRef<{ file: VaultFile | null; folder: string }>({ file: null, folder: "" });
  const navigationGeneration = useRef(0);
  const setSelected = useCallback((file: VaultFile | null) => {
    if (file && packIdentity(file.markdown) !== (selectedRef.current ? packIdentity(selectedRef.current.markdown) : null))
      previousSelectionRef.current = { file: selectedRef.current, folder: navigationFolderRef.current };
    navigationGeneration.current++;
    selectedRef.current = file;
    setLiveTitle(null);
    setSelectedState(file);
  }, []);
  const restoredLocationRoot = useRef("");
  const [locationReadyRoot, setLocationReadyRoot] = useState("");
  const [newNoteFocus, setNewNoteFocus] = useState<{ file: VaultFile; root: string; itemId: string; origin: HTMLElement | null; focusPending: boolean; focusTitle?: boolean; awaitSharedMode: boolean } | null>(null);
  // The store already accepted this item. Keep it editable while a busy native
  // inventory scan delays its listing row; the listing answers once it names it.
  const [createdItem, setCreatedItem] = useState<CreatedVaultItem | null>(null);
  const rememberCreated = useCallback((file: VaultFile, root: string | undefined) => {
    const itemId = selectedIdentity(file);
    setCreatedItem(root && itemId ? { root, itemId, path: file.path } : null);
  }, []);
  const noteDraftActive = useRef(false);
  const [noteEditPath, setNoteEditPath] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [listingError, setListingError] = useState("");
  const [accessError, setAccessError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingNativeOpen, setPendingNativeOpen] = useState<{ path: string; mode?: "read" | "edit"; manageAccess?: boolean; itemId?: string } | null>(null);
  const nativeOpenRequested = useRef(false);
  const [destinationFolder, setDestinationFolder] = useState("");
  navigationFolderRef.current = destinationFolder;
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState<{ key: string; available: boolean; agentPanel?: boolean } | null>(null);
  const [assistantRequest, setAssistantRequest] = useState<NativeAssistantRequest | null>(null);
  const [assistantTargetPath, setAssistantTargetPath] = useState<string | null>(null);
  const assistantRequestId = useRef(0);
  useEffect(() => {
    if (!assistantOpen) return;
    const narrow = window.matchMedia("(max-width: 700px)");
    const closeForAssistant = () => { if (narrow.matches) setSidebarVisible(false); };
    const frame = requestAnimationFrame(closeForAssistant);
    narrow.addEventListener("change", closeForAssistant);
    return () => { cancelAnimationFrame(frame); narrow.removeEventListener("change", closeForAssistant); };
  }, [assistantOpen, setSidebarVisible]);
  const [templatePicker, setTemplatePicker] = useState(false);
  const [templateQuery, setTemplateQuery] = useState("");
  const consumedTemplateIntent = useRef<{ query: string } | null>(null);
  const [captureMode, setCaptureMode] = useState<"bookmark" | "mixed" | null>(null);
  const [captureInitialText, setCaptureInitialText] = useState("");
  const [captureInitialTitle, setCaptureInitialTitle] = useState("");
  const nativeCaptureRecoveryEnabled = allowFolderPicker && typeof window !== "undefined" && Boolean(
    (window as unknown as { webkit?: { messageHandlers?: { localVault?: unknown } } }).webkit?.messageHandlers?.localVault);
  const [captureRecoveryStatus, setCaptureRecoveryStatus] = useState("");
  const [captureRecoveryRecords, setCaptureRecoveryRecords] = useState<NativeCaptureRecoveryRecord[] | null>(null);
  const captureContext = useRef<{ root: string; accountId?: string; owner: NativeCaptureRecoveryOwner; unsubscribe: () => void } | null>(null);
  const captureOpenRef = useRef(false);
  captureOpenRef.current = captureMode !== null;
  const autoCaptureRecoveryRoot = useRef("");
  const captureRecoveryAdmission = useRef(new NativeCaptureRecoveryAdmission());
  const captureRecoveryTicket = useRef<ReturnType<NativeCaptureRecoveryAdmission["begin"]> | null>(null);
  const nativeCaptureHandoff = useRef(new NativeCaptureHandoff());
  useEffect(() => { if (captureMode === null) nativeCaptureHandoff.current.release(); }, [captureMode]);
  const [pendingCreationLook, setPendingCreationLook] = useState<{ kind: "bookmark" | "gallery"; template: TemplateDefinition; source: VaultFile } | null>(null);
  const [preferredBookmarkPath, setPreferredBookmarkPath] = useState("");
  const [importedGalleryPath, setImportedGalleryPath] = useState<string | null>(null);
  const [imageCaptureOpen, setImageCaptureOpen] = useState(false);
  const [feedSubscribeOpen, setFeedSubscribeOpen] = useState(false);
  const [folderDesignOpen, setFolderDesignOpen] = useState(false);
  const [movingFolder, setMovingFolder] = useState<string | null>(null);
  const [activityFolder, setActivityFolder] = useState<{ root: string; path: string } | null>(null);
  const [trashingFolder, setTrashingFolder] = useState<{ root: string; relativePath: string; folderId: string; baseManifestRevision: string; itemCount: number; operationId: string } | null>(null);
  const [creatingFolder, setCreatingFolder] = useState<{ root: string; parent: string; name: string; operationId: string } | null>(null);
  const [moveToFolder, setMoveToFolder] = useState<{ path: string; destination: string } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [recovery, setRecovery] = useState<{ path?: string; scope: string } | null>(null);
  const [sharing, setSharing] = useState<VaultShareScope | null>(null);
  const [publishing, setPublishing] = useState<{ workspaceId: string; itemId: string; label: string } | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [fileAction, setFileAction] = useState<"rename" | "move" | "delete" | "promote" | null>(null);
  const [promotion, setPromotion] = useState<{ root: string; path: string; name: string; operationId: string; addChild: boolean; submitted?: true } | null>(null);
  const submittedPromotion = useRef<{ itemId: string; operationId: string; folder: string; basePath: string; baseRevision: string } | null>(null);
  const fileRenameOwner = useRef<{ path: string; rename: (newPath: string) => Promise<VaultFile> } | null>(null);
  const registerFileRename = useCallback<NonNullable<VaultEditorProps["registerFileRename"]>>((path, rename) => {
    const owner = { path, rename }; fileRenameOwner.current = owner;
    return () => { if (fileRenameOwner.current === owner) fileRenameOwner.current = null; };
  }, []);
  const hostedPagePromotion = useRef<(() => Promise<HostedPagePromotionBase | null>) | null>(null);
  const registerHostedPagePromotion = useCallback<NonNullable<VaultEditorProps["registerHostedPagePromotion"]>>(prepare => {
    hostedPagePromotion.current = prepare;
    return () => { if (hostedPagePromotion.current === prepare) hostedPagePromotion.current = null; };
  }, []);
  const introductionOperation = useRef<{ root: string; relativePath: string; folderId: string; operationId: string } | null>(null);
  const [newPath, setNewPath] = useState("");
  const imageInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const feedSubscribeButton = useRef<HTMLButtonElement>(null);
  const moreActions = useRef<HTMLDetailsElement>(null);
  const moreActionsSummary = useRef<HTMLElement>(null);
  const searchReturnFocus = useRef<HTMLElement | null>(null);
  const feedSubscribeReturnFocus = useRef<HTMLElement | null>(null);
  const commentsButton = useRef<HTMLButtonElement>(null);
  const assistantReturnFocus = useRef<HTMLElement | null>(null);
  const importing = useRef(false);
  const [importStatus, setImportStatus] = useState("");
  useEffect(() => { queueMicrotask(() => setImportStatus("")); }, [listing?.root, selected?.path, destinationFolder]);
  const [nativeConnection, setNativeConnection] = useState<{ root: string; workspaceId: string; webURL?: string; accountId?: string } | null>(null);
  const nativeExitChecks = useRef(0);
  const nativeConnectionRef = useRef(nativeConnection);
  nativeConnectionRef.current = nativeConnection;
  useEffect(() => {
    if (!nativeConnection?.accountId || nativeConnection.root !== listing?.root || inputDisabled) return;
    const scope = nativeConnection;
    const controller = new AbortController();
    let running = false;
    let requested = false;
    const current = () => !controller.signal.aborted && nativeExitChecks.current === 0 &&
      nativeConnectionRef.current === scope && listingRef.current?.root === scope.root && currentVaultWindowActive();
    const replay = async () => {
      requested = true;
      if (running || !current()) return;
      running = true;
      try {
        while (requested && current()) {
          requested = false;
          const candidates = await vaultRequest<{ paths: string[]; namespace: string; workspaceId: string; accountId: string }>(
            "collaborationPendingReplay", {}, controller.signal,
          );
          if (candidates.accountId !== scope.accountId || candidates.workspaceId !== scope.workspaceId) return;
          for (const path of candidates.paths) {
            if (!current()) break;
            if (selectedRef.current?.path === path) continue;
            try {
              const file = await vaultRequest<VaultFile>("read", { path }, controller.signal);
              const itemId = packIdentity(file.markdown);
              if (!itemId || !current() || selectedRef.current?.path === path) continue;
              const { namespace, workspaceId, accountId } = candidates;
              const handle = acquireVaultDocument({ namespace, workspaceId, accountId, itemId, localFiles: true, backgroundReplay: true }, file, scope.root);
              // Releasing the last view drains the existing journal. If an
              // editor attached in the meantime, it retains the same owner.
              try { await handle.ready; } finally { await handle.release(); }
            } catch { /* The verified native journal remains available. */ }
          }
        }
      } catch { /* Another connection event can retry discovery. */ }
      finally { running = false; }
    };
    let windowActive = currentVaultWindowActive();
    const activityChanged = () => {
      const active = currentVaultWindowActive();
      if (active && !windowActive) void replay();
      windowActive = active;
    };
    const activityEvents = ["online", "offline", "focus", "blur"];
    for (const event of activityEvents) window.addEventListener(event, activityChanged);
    document.addEventListener("visibilitychange", activityChanged);
    window.addEventListener("texttext:vault-sync-status", replayOnMirrorStatus);
    let onlineReady: boolean | undefined;
    function replayOnMirrorStatus(event: Event) {
      const detail = (event as CustomEvent<{ onlineReady?: boolean; movedPendingReplay?: boolean }>).detail;
      const ready = detail?.onlineReady;
      // A mirror move can make a retained journal eligible after startup discovery.
      if (detail?.movedPendingReplay === true || (ready === true && onlineReady !== true)) void replay();
      if (typeof ready === "boolean") onlineReady = ready;
    }
    void replay();
    return () => {
      controller.abort();
      for (const event of activityEvents) window.removeEventListener(event, activityChanged);
      document.removeEventListener("visibilitychange", activityChanged);
      window.removeEventListener("texttext:vault-sync-status", replayOnMirrorStatus);
    };
  }, [nativeConnection, listing?.root, inputDisabled]);
  const [nativeWorkspaceName, setNativeWorkspaceName] = useState<NativeWorkspaceName | null>(null);
  const [nativePublishAccess, setNativePublishAccess] = useState<{ workspaceId: string; itemId: string; canPublish: boolean } | null>(null);
  const [nativePublishRefresh, setNativePublishRefresh] = useState(0);
  const currentFileRef = useRef<(() => VaultFile) | null>(null);
  const webWorkspaceId = !allowFolderPicker ? workspaceIdFromWebRoot(listing?.root) : null;
  const nativeWorkspaceId = allowFolderPicker && nativeConnection?.root === listing?.root ? nativeConnection?.workspaceId ?? null : null;
  const sharingWorkspaceId = webWorkspaceId ?? nativeWorkspaceId;
  const readingAccountId = webWorkspaceId ? webAccountId : nativeConnection?.accountId;
  const personalReadingScope = !inputDisabled && readingAccountId && sharingWorkspaceId
    ? JSON.stringify([readingAccountId, sharingWorkspaceId]) : null;
  const accessScope = useMemo(() => sharingWorkspaceId && listing?.root
    ? { root: listing.root, workspaceId: sharingWorkspaceId, connection: allowFolderPicker ? nativeConnection : null } : null,
    [sharingWorkspaceId, listing?.root, allowFolderPicker, nativeConnection]);
  const recoveryScope = JSON.stringify([listing?.root ?? "", nativeConnection?.workspaceId ?? "", nativeConnection?.accountId ?? ""]);
  const [editorPersistence, setEditorPersistence] = useState<{ scope: string; state: WorkspaceSaveState }>();
  const editorScope = selected ? JSON.stringify([recoveryScope, selected.path]) : "";
  const editorState = editorPersistence?.scope === editorScope ? editorPersistence.state : undefined;
  const reportEditorPersistence = useCallback((state: WorkspaceSaveState) => {
    setEditorPersistence(current => current?.scope === editorScope && current.state === state ? current : { scope: editorScope, state });
  }, [editorScope]);
  const recoveryScopeRef = useRef(recoveryScope);
  recoveryScopeRef.current = recoveryScope;
  const [workspaceAccess, setWorkspaceAccess] = useState<{ scope: NonNullable<typeof accessScope>; value: VaultAccess } | null>(null);
  const access = accessScope && workspaceAccess?.scope === accessScope ? workspaceAccess.value : null;
  useEffect(() => { queueMicrotask(() => setSharing(null)); }, [accessScope]);
  const visibleListing = useMemo(() => {
    if (!listing || !access || access.fullAccess) return listing;
    const folders = access.grants.filter(grant => grant.scopeType === "folder").map(grant => grant.scopeKey);
    return { ...listing, folders: [...new Set([...(listing.folders ?? []), ...folders])] };
  }, [listing, access]);
  const browseListing = visibleListing;
  const tree = useMemo(() => {
    const items = browseListing?.items ?? [];
    const pending = createdItem && createdItem.root === browseListing?.root && createdItem.path === selected?.path &&
      !items.some(item => item.path === createdItem.path || item.itemId === createdItem.itemId);
    return folderTree(pending ? [...items, createdItem] : items, browseListing?.folders);
  }, [browseListing, createdItem, selected?.path]);
  const folders = useMemo(() => folderPaths(tree), [tree]);
  useEffect(() => {
    if (!visibleListing?.root || (!allowFolderPicker && !access) || restoredLocationRoot.current === visibleListing.root) return;
    const root = visibleListing.root;
    const restoringGeneration = navigationGeneration.current;
    restoredLocationRoot.current = root;
    void Promise.resolve().then(() => {
      if (nativeOpenRequested.current || selectedRef.current || navigationGeneration.current !== restoringGeneration) {
        setLocationReadyRoot(root);
        return;
      }
      const query = new URLSearchParams(webWorkspaceId ? window.location.search : "");
      if (query.has("item") || query.has("folder")) {
        if (!sharedVaultLinkTarget(window.location.search, window.location.hash, visibleListing.items, folders, visibleListing.folderIdentities)) {
          setSelected(null);
          setError(query.has("item") ? "This file is unavailable or you no longer have access." : "This folder is unavailable or you no longer have access.");
        }
        setLocationReadyRoot(root);
        return;
      }
      if (webWorkspaceId && sharedVaultLinkTarget(window.location.search, window.location.hash, visibleListing.items, folders)) {
        setLocationReadyRoot(root);
        return;
      }
      const saved = allowFolderPicker && (window as Window & { texttextFreshWindow?: boolean }).texttextFreshWindow
        ? null : readVaultLocation(localStorage, root);
      const location = resolveVaultLocation(saved, visibleListing.items.map(item => item.path), folders, visibleListing.folderIdentities);
      setDestinationFolder(location.folder);
      if (!location.path) {
        setSelected(null);
        setLocationReadyRoot(root);
        return;
      }
      void readForOpen(location.path, !allowFolderPicker).then(file => {
        if (restoredLocationRoot.current === root && navigationGeneration.current === restoringGeneration) setSelected(file);
      }).catch(reason => {
        if (restoredLocationRoot.current === root && navigationGeneration.current === restoringGeneration) {
          setSelected(null);
          if (reason instanceof ExistingWindowFocused) return;
          setError(reason instanceof Error ? `Could not reopen ${location.path}: ${reason.message}` : `Could not reopen ${location.path}.`);
        }
      }).finally(() => {
        if (restoredLocationRoot.current === root) setLocationReadyRoot(root);
      });
    });
  }, [access, allowFolderPicker, folders, setSelected, visibleListing, webWorkspaceId]);
  useEffect(() => {
    if (!listing?.root || locationReadyRoot !== listing.root) return;
    if (allowFolderPicker && (window as Window & { texttextSkipLocationHistory?: boolean }).texttextSkipLocationHistory) return;
    try {
      const folder = destinationFolder.trim();
      const folderId = listing.folderIdentities?.find(entry => entry.relativePath === folder)?.itemId;
      writeVaultLocation(localStorage, listing.root, selected
        ? { folder: folderForItem(selected.path), path: selected.path }
        : { folder, folderId });
    } catch { /* Browsing still works when local storage is disabled. */ }
  }, [allowFolderPicker, destinationFolder, listing?.root, listing?.folderIdentities, locationReadyRoot, selected]);
  const flushRef = useRef<(navigation?: boolean, refreshAfterSave?: boolean) => Promise<boolean>>(async () => true);
  const durabilityResultRef = useRef<() => Promise<import("@/sync/engine/client").FileCollaborationDurabilityResult | null>>(async () => null);
  const localFileModeRef = useRef(false);
  const idleAfterRefusedOpenRef = useRef<(() => boolean) | undefined>(undefined);
  useEffect(() => {
    type NativeFlushHooks = {
      texttextFlushForSignOut?: () => Promise<boolean>;
      texttextFlushForNativeExport?: NonNullable<NativeFlushHooks["texttextFlushForNativeClose"]>;
      texttextFlushForNativeClose?: (preserveCapture?: boolean) => Promise<{ ok: boolean; idle: boolean; refusal?: "selected-note" | "document-sessions" | "capture"; durability: import("@/sync/engine/client").FileCollaborationDurabilityResult | { outcome: "durable" | "pending" } | { outcome: "local-file-durable"; workspaceId: string; itemId: string; lifecycle: string; fileHash: string } | null }>;
    };
    const nativeWindow = window as Window & NativeFlushHooks;
    const showCloseSaveRefusal = () => setError(current => current || nativeCloseSaveError);
    nativeWindow.addEventListener("texttext:vault-close-save-refused", showCloseSaveRefusal);
    const applicationRefusal = async (preserveCapture = false) => {
      nativeExitChecks.current++;
      try { return await flushApplication(preserveCapture); }
      finally { nativeExitChecks.current--; }
    };
    const flushApplication = async (preserveCapture: boolean) => {
      const captureReady = async () => {
        if (nativeCaptureHandoff.current.mayClose()) return true;
        const context = captureContext.current;
        if (!preserveCapture || !context || !context.owner.rawSnapshot) return false;
        try {
          await context.owner.flushRaw();
          return captureContext.current === context && listingRef.current?.root === context.root &&
            nativeConnectionRef.current?.accountId === context.accountId;
        } catch {
          return false;
        }
      };
      if (!await captureReady()) {
        setError(nativeCloseCaptureError);
        return "capture" as const;
      }
      // Exit only needs the save. Refreshing the listing can remount the editor mid-check.
      const refusal = !await flushRef.current(true, false) ? "selected-note"
        : !await flushDocumentSessions() ? "document-sessions"
        : !await captureReady() ? "capture" : undefined;
      if (refusal) setError(refusal === "capture" ? nativeCloseCaptureError : nativeCloseSaveError);
      return refusal;
    };
    nativeWindow.texttextFlushForSignOut = async () => !await applicationRefusal();
    const flushSelected = async (flush: () => Promise<"selected-note" | "document-sessions" | "capture" | undefined>): ReturnType<NonNullable<NativeFlushHooks["texttextFlushForNativeClose"]>> => {
      const refusal = await flush();
      const ok = refusal === undefined;
      const durability = await durabilityResultRef.current();
      const selectedFile = selectedRef.current;
      const currentFile = currentFileRef.current?.();
      const localFile = ok && localFileModeRef.current && durability === null && selectedFile && currentFile?.path === selectedFile.path ? currentFile : null;
      return { ok, refusal, idle: ok && durability === null && (selectedFile === null ||
          currentFile?.path === selectedFile.path && idleAfterRefusedOpenRef.current?.() === true),
        durability: durability ?? (localFile ? { outcome: "local-file-durable", workspaceId: listingRef.current?.root ?? "",
          itemId: packIdentity(localFile.markdown), lifecycle: `local-file:${localFile.path}`, fileHash: localFile.hash }
          : { outcome: ok ? "durable" : "pending" }) };
    };
    nativeWindow.texttextFlushForNativeClose = preserveCapture => flushSelected(() => applicationRefusal(preserveCapture === true));
    nativeWindow.texttextFlushForNativeExport = () => flushSelected(async () => await flushRef.current(true) ? undefined : "selected-note");
    return () => {
      nativeWindow.removeEventListener("texttext:vault-close-save-refused", showCloseSaveRefusal);
      delete nativeWindow.texttextFlushForSignOut;
      delete nativeWindow.texttextFlushForNativeClose;
      delete nativeWindow.texttextFlushForNativeExport;
    };
  }, []);
  const publishFlushRef = useRef<() => Promise<string | false>>(async () => false);
  const saveStoryDetailsRef = useRef<(details: StoryDetails) => Promise<string | false>>(async () => false);
  const registerFlush = useCallback<VaultEditorProps["registerFlush"]>((flush, currentFile, publishFlush, saveStoryDetails, durabilityResult, mode, idleAfterRefusedOpen) => {
    flushRef.current = flush; publishFlushRef.current = publishFlush; saveStoryDetailsRef.current = saveStoryDetails; currentFileRef.current = currentFile;
    durabilityResultRef.current = durabilityResult ?? (async () => null);
    localFileModeRef.current = mode === "local-file";
    idleAfterRefusedOpenRef.current = idleAfterRefusedOpen;
  }, []);
  const capabilities = listingCapabilities(listing, access, allowFolderPicker, createdItem);
  const canCreate = capabilities.create(destinationFolder.trim());
  const canEditSelected = Boolean(selected && capabilities.editItem(selectedIdentity(selected), selected.path));
  useEffect(() => {
    if (templateIntent === null || consumedTemplateIntent.current === templateIntent || !listing || !canCreate) return;
    consumedTemplateIntent.current = templateIntent;
    setTemplateQuery(templateIntent.query);
    setTemplatePicker(true);
  }, [templateIntent, listing, canCreate]);
  const canManageFiles = capabilities.manageFiles;
  const canOpenActivity = Boolean(sharingWorkspaceId && access?.isOwner && !listing?.localOnly);
  const canOpenRecovery = canManageFiles && (allowFolderPicker || Boolean(access?.isOwner));
  const localRecovery = listing?.localOnly === true;
  const recoveryLabel = localRecovery ? "Local recovery" : "Trash and recovery";
  const canManageHostedFolders = Boolean(sharingWorkspaceId && access?.isOwner && canManageFiles);
  const canReadFeeds = Boolean(capabilities.fullAccess && (webWorkspaceId || nativeWorkspaceId));
  const canSubscribeFeed = canCreate && canReadFeeds && capabilities.create(destinationFolder.trim());
  const canShare = Boolean(access?.canManageShares);
  const selectedItemId = useMemo(() => selected ? selectedIdentity(selected) : null, [selected]);
  const selectedFolderPage = Boolean(selected && selectedItemId && isFolderPage({ path: selected.path, itemId: selectedItemId }));
  const canPromotePage = Boolean((canManageFiles && sharingWorkspaceId || allowFolderPicker && listing?.localOnly === true) && selected && selectedItemId &&
    !selectedFolderPage && !isWorkspaceMetadataDocument(selected.documentJSON));
  const canAddSubpage = canPromotePage || Boolean(selected && selectedFolderPage && capabilities.create(folderForItem(selected.path)));
  const documentReferences = useMemo(() => createVaultDocumentReferences(selectedItemId ?? undefined, selected?.path), [selectedItemId, listing?.root, selected?.path]);
  const selectedFeed = useMemo(() => {
    if (!selected) return { subscription: null, error: "" };
    try { return { subscription: readFeedSubscription(selected), error: "" }; }
    catch (reason) { return { subscription: null, error: reason instanceof Error ? reason.message : "This feed subscription could not be opened." }; }
  }, [selected]);
  useEffect(() => {
    if (listingError || (listing?.root && locationReadyRoot === listing.root &&
        (!selected || selectedFeed.subscription || selectedFeed.error))) {
      window.dispatchEvent(new Event("texttext:initial-view-terminal"));
    }
  }, [listingError, listing?.root, locationReadyRoot, selected, selectedFeed]);
  const canKeepFeed = canReadFeeds && Boolean(access?.canEditContent ?? canCreate);
  useEffect(() => {
    if (!selected || (!selectedFeed.subscription && !selectedFeed.error)) return;
    currentFileRef.current = () => selected;
    flushRef.current = async () => true;
    durabilityResultRef.current = async () => null;
    localFileModeRef.current = false;
    publishFlushRef.current = async () => {
      const itemId = packIdentity(selected.markdown);
      const saved = await vaultRequest<{ revision: string }>("publicationRead", { itemId });
      return saved.revision === selected.hash ? saved.revision : false;
    };
  }, [selected, selectedFeed]);
  const canPublish = Boolean(webWorkspaceId ? access?.canManageShares : nativeWorkspaceId && selectedItemId &&
    nativePublishAccess?.workspaceId === nativeWorkspaceId && nativePublishAccess.itemId === selectedItemId && nativePublishAccess.canPublish);
  const canOpenComments = Boolean(selected && selectedItemId && sharingWorkspaceId && (access || commentsOpen));
  const commentCapabilities = vaultCommentCapabilities(access, selectedItemId ?? "", selected?.path ?? "");
  const galleryCommentsAccess = sharingWorkspaceId
    ? (itemId: string, path: string) => vaultCommentCapabilities(access, itemId, path)
    : undefined;
  const listingRequest = useRef(0);
  const refresh = useCallback(() => {
    const request = ++listingRequest.current;
    return vaultRequest<VaultListing>("list")
      .then(async value => {
        if (request !== listingRequest.current) return;
        const previous = listingRef.current;
        const opened = selectedRef.current;
        let relocated: VaultItem | null = null;
        if (opened && previous?.root === value.root) {
          // Otherwise the open file sits at a path the listing no longer has,
          // flips read-only and unmounts the editor until the manifest catches up.
          relocated = await locateVaultItemOrResolve(selectedIdentity(opened), opened.path, value, itemId => vaultRequest("resolveItemId", { itemId }));
          if (request !== listingRequest.current) return;
          if (selectedRef.current !== opened) relocated = null;
        }
        setDestinationFolder(folder => reconcileFolderLocation(folder, previous, value));
        setCreatedItem(created => created && (created.root !== value.root || value.items.some(item => item.itemId === created.itemId || item.path === created.path)) ? null : created);
        if (opened && relocated && relocated.path !== opened.path) {
          const next = { ...opened, path: relocated.path };
          selectedRef.current = next; setSelectedState(next);
          setLiveTitle(title => title?.path === opened.path ? { ...title, path: next.path } : title);
        }
        setListing(value);
        setListingError("");
      })
      .catch((error: Error) => { if (request === listingRequest.current) setListingError(error.message); });
  }, []);
  useEffect(() => { refresh(); window.addEventListener("texttext:vault-changed", refresh); return () => window.removeEventListener("texttext:vault-changed", refresh); }, [refresh]);
  useEffect(() => {
    setAccessError("");
    if (!accessScope) return;
    return watchWorkspaceAccess({ events: window,
      read: signal => vaultRequest("workspaceAccess", {}, signal),
      changed: value => { setWorkspaceAccess(value ? { scope: accessScope, value } : null); if (value) setAccessError(""); },
      failed: reason => setAccessError(reason instanceof Error ? reason.message : "Workspace permissions could not be loaded."),
    });
  }, [accessScope]);
  useEffect(() => {
    if (!allowFolderPicker || !listing?.root) return;
    const root = listing.root;
    let active = true;
    const accept = (value: { connected?: unknown; workspaceId?: unknown; webURL?: unknown; accountId?: unknown } | null | undefined) => {
      const workspaceId = value?.workspaceId;
      if (!active) return;
      const next = value?.connected === true && typeof workspaceId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)
        ? { root, workspaceId, webURL: typeof value?.webURL === "string" ? value.webURL : undefined,
          accountId: typeof value?.accountId === "string" ? value.accountId : undefined } : null;
      setNativeConnection(previous => previous?.root === next?.root && previous?.workspaceId === next?.workspaceId &&
        previous?.webURL === next?.webURL && previous?.accountId === next?.accountId ? previous : next);
    };
    let statusGeneration = 0;
    const status = () => {
      const generation = ++statusGeneration;
      void vaultRequest<{ connected?: boolean; workspaceId?: string; webURL?: string; accountId?: string }>("connection")
        .then(value => { if (generation === statusGeneration) accept(value); })
        .catch(() => { if (generation === statusGeneration) accept(null); });
    };
    window.addEventListener("texttext:vault-sync-status", status);
    status();
    return () => { active = false; window.removeEventListener("texttext:vault-sync-status", status); };
  }, [allowFolderPicker, listing?.root]);
  useEffect(() => {
    if (!allowFolderPicker || !nativeWorkspaceId || !selectedItemId) return;
    const controller = new AbortController();
    void vaultRequest<{ canPublish?: boolean }>("publicationRead", { itemId: selectedItemId }, controller.signal)
      .then(value => { if (!controller.signal.aborted) setNativePublishAccess({ workspaceId: nativeWorkspaceId, itemId: selectedItemId, canPublish: value.canPublish === true }); })
      .catch(() => { if (!controller.signal.aborted) setNativePublishAccess({ workspaceId: nativeWorkspaceId, itemId: selectedItemId, canPublish: false }); });
    return () => controller.abort();
  }, [allowFolderPicker, nativeWorkspaceId, selectedItemId, nativePublishRefresh]);
  const [hashRevision, setHashRevision] = useState(0);
  useEffect(() => {
    const changed = () => setHashRevision(value => value + 1);
    window.addEventListener("hashchange", changed);
    window.addEventListener("popstate", changed);
    return () => {
      window.removeEventListener("hashchange", changed);
      window.removeEventListener("popstate", changed);
    };
  }, []);
  const openedLink = useRef<{ key: string; path: string; opened: boolean } | null>(null);
  useEffect(() => {
    if (!webWorkspaceId || !listing) return;
    const target = sharedVaultLinkTarget(window.location.search, window.location.hash, listing.items, folders, listing.folderIdentities);
    if (!target) { openedLink.current = null; return; }
    const targetId = new URLSearchParams(window.location.search).get(target.type === "file" ? "item" : "folder");
    const key = JSON.stringify([listing.root, target.type, targetId ?? target.path]);
    const previous = openedLink.current;
    // Refreshing an already-followed ID link must not take focus back after
    // promotion or ordinary navigation. An initial read can still follow a move.
    if (previous?.key === key && (previous.opened || previous.path === target.path)) return;
    const attempt = { key, path: target.path, opened: false };
    openedLink.current = attempt;
    if (target.type === "file") {
      void readForOpen(target.path, true).then(value => {
        if (openedLink.current !== attempt) return;
        attempt.opened = true;
        setSelected(value); setDestinationFolder(folderForItem(target.path));
      }).catch(reason => {
        if (openedLink.current === attempt) setError(reason instanceof Error ? reason.message : "The shared file could not be opened.");
      });
    } else {
      void Promise.resolve().then(() => {
        if (openedLink.current !== attempt) return;
        attempt.opened = true;
        setSelected(null); setCommentsOpen(false); setDestinationFolder(target.path);
      });
    }
  }, [webWorkspaceId, listing, folders, hashRevision, setSelected]);
  const closeRemoved = useCallback((removedPath?: string) => {
    if (removedPath && selectedRef.current?.path !== removedPath) return;
    setError(current => current === nativeCloseSaveError ? "" : current);
    setImportedGalleryPath(null);
    setSelected(null); setFileAction(null); setCommentsOpen(false); setPublishing(null); currentFileRef.current = null; localFileModeRef.current = false;
    flushRef.current = async () => true; publishFlushRef.current = async () => false; saveStoryDetailsRef.current = async () => false;
    durabilityResultRef.current = async () => null;
  }, [setSelected]);
  const operate = async (action: () => Promise<void>, navigation = false) => {
    if (busy) return;
    setBusy(true); setError("");
    try { if (await flushRef.current(navigation)) { await action(); setFileAction(null); } }
    catch (error) { if (!(error instanceof ExistingWindowFocused)) setError(error instanceof Error ? error.message : "The file operation failed."); }
    finally { setBusy(false); }
  };
  const createNote = (origin: HTMLElement | null, firstText = "") => operate(async () => {
    const folder = destinationFolder.trim();
    const chosen = await loadFolderItemDefault(folder, listing);
    let created: VaultFile;
    if (chosen) {
      const document = emptyDocumentSnapshot({ id: chosen.template.id, version: chosen.template.version });
      document.content = { ...document.content, ...folderStarter(chosen.template, firstText ? { title: firstText } : {}) };
      created = await vaultRequest<VaultFile>("importPack", { title: document.content.title || "Untitled", folder, data: encodeBase64(newItemPack(document, { template: chosen.template, sourceJSON: chosen.authoringSource ? JSON.stringify(chosen.authoringSource) : null })) });
    } else created = await vaultRequest<VaultFile>("create", { title: firstText, folder });
    setNewNoteFocus({ file: created, root: listing?.root ?? "", itemId: packIdentity(created.markdown), origin,
      focusPending: true, focusTitle: true, awaitSharedMode: allowFolderPicker });
    rememberCreated(created, listing?.root);
    setSelected(created);
    refresh();
  });
  const templateImportRetry = useRef<{ key: string; itemId: string; bytes: Uint8Array; title: string } | null>(null);
  const importFromTemplate = async (folder: string, source: VaultFile, key: string, prepare: () => { title: string; bytes: Uint8Array }) => {
    const sourceItemId = packIdentity(source.markdown);
    if (!sourceItemId || !/^[a-f0-9]{64}$/.test(source.hash)) throw new Error("Choose the saved template again.");
    const requestKey = JSON.stringify([listing?.root, folder, sourceItemId, source.hash, key]);
    let pending = templateImportRetry.current;
    if (pending?.key !== requestKey) {
      const prepared = prepare();
      pending = { key: requestKey, itemId: crypto.randomUUID(), bytes: prepared.bytes, title: prepared.title };
      templateImportRetry.current = pending;
    }
    const created = await vaultRequest<VaultFile>("importPack", { title: pending.title, folder, data: encodeBase64(pending.bytes),
      templateImport: { itemId: pending.itemId, sourceItemId, sourceRevision: source.hash, sourcePath: source.path } });
    if (templateImportRetry.current === pending) templateImportRetry.current = null;
    return created;
  };
  const importImages = async (files: File[]) => {
    if (!files.length || importing.current || busy || !listing?.root || !canCreate) return;
    if (files.length > 20) { setError("Choose up to 20 images at a time."); return; }
    importing.current = true;
    try {
      await operate(async () => {
        let completed = 0;
        let imported: VaultFile | null = null;
        const folder = destinationFolder.trim();
        try {
          for (const file of files) {
            setImportStatus(`Importing image ${completed + 1} of ${files.length}…`);
            if (file.size > MAX_IMAGE_BYTES) throw new Error(`${file.name}: choose an image no larger than 20 MiB.`);
            const pack = await prepareImagePack(new Uint8Array(await file.arrayBuffer()), file.name);
            const look = pendingCreationLook?.kind === "gallery" ? pendingCreationLook : undefined;
            imported = look ? await importFromTemplate(folder, look.source, JSON.stringify([file.name, file.size, file.lastModified]), () => {
              const source = openPack(pack.bytes, "Image.textpack", "");
              const document = readDocument(source.file);
              document.presentation.template = { id: look.template.id, version: look.template.version };
              return { title: pack.title, bytes: encodePack(source, writePayload(source.file, document,
                { template: look.template, sourceJSON: look.source.templateAuthoringSourceJSON })) };
            }) : await vaultRequest<VaultFile>("importPack", { title: pack.title, data: encodeBase64(pack.bytes), folder });
            completed++;
          }
          closeRemoved();
          setImageCaptureOpen(false);
          if (completed === 1 && imported) {
            setImportedGalleryPath(imported.path);
            setDestinationFolder(folder);
            setImportStatus("");
          } else setImportStatus(`Imported ${completed} ${completed === 1 ? "image" : "images"}.`);
        } catch (error) {
          setImportStatus(completed ? `Imported ${completed} of ${files.length} images. Earlier imports are saved.` : "");
          throw error;
        } finally { setPendingCreationLook(null); refresh(); }
      });
    } finally { importing.current = false; }
  };
  const closeImageCapture = () => { setImageCaptureOpen(false); setPendingCreationLook(null); };
  const closeMoreActions = () => { moreActions.current?.removeAttribute("open"); };
  const openWorkspaceFolder = () => {
    closeMoreActions();
    void operate(async () => {
      const opened = await vaultRequest<VaultListing>("open");
      restoredLocationRoot.current = ""; setLocationReadyRoot("");
      listingRequest.current++;
      setListing(opened); setSelected(null); setCommentsOpen(false); setDestinationFolder(""); flushRef.current = async () => true; durabilityResultRef.current = async () => null; localFileModeRef.current = false;
    });
  };
  const openTemplateLibrary = () => { closeMoreActions(); void operate(async () => { setTemplateQuery(""); setTemplatePicker(true); }); };
  const createForFolder = (folder: string, initialTitle: string | undefined = undefined, builtinTemplate?: TemplateDefinition, initialBody: string | undefined = undefined, stayInList = false, onCreated?: () => void, initialTags: string[] = [], initialImages: File[] = [], initialColor = "default", initialIcon = "", initialParents: string[] = []) => operate(async () => {
    const chosen = builtinTemplate ? null : await loadFolderItemDefault(folder, listing);
    let imageEdit: Awaited<ReturnType<typeof prepareEditorImagePaste>> | null = null;
    if (initialImages.length) {
      const draft = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
      draft.content.body = initialBody ?? "";
      imageEdit = await prepareEditorImagePaste({ document: draft, selection: { from: (initialBody ?? "").length, to: (initialBody ?? "").length }, files: initialImages });
    }
    const example = emptyDocumentSnapshot();
    const fallback = builtinTemplate ?? chosen?.template ?? BUILTIN_TEMPLATES.find(template => template.id === "texttext.note");
    const starter = folderStarter(fallback, { title: initialTitle, body: initialBody, fields: { ...(initialColor === "default" ? {} : { texttextNoteColor: initialColor }), ...(noteIcon(initialIcon) ? { texttextNoteIcon: noteIcon(initialIcon) } : {}) } });
    const blank: DocumentSnapshot = { ...example, content: { ...example.content, title: starter.title, subtitle: "", body: imageEdit?.document.content.body ?? starter.body, fields: { ...starter.fields, ...(initialParents.length ? { parents: [...new Set(initialParents)] } : {}) }, tags: initialTags, assets: imageEdit?.document.content.assets ?? [] },
      presentation: fallback ? { ...example.presentation, template: { id: fallback.id, version: fallback.version } } : example.presentation };
    if (!fallback) throw new Error("Choose an available template.");
    const created = await vaultRequest<VaultFile>("importPack", { title: blank.content.title || "Untitled", folder, data: encodeBase64(newItemPack(blank, { template: fallback, sourceJSON: chosen?.authoringSource ? JSON.stringify(chosen.authoringSource) : null }, imageEdit?.addedAssets.map(asset => ({ ...asset, data: Uint8Array.from(atob(asset.data), character => character.charCodeAt(0)) })))) });
    if (stayInList) onCreated?.();
    else {
      setNewNoteFocus({ file: created, root: listing?.root ?? "", itemId: packIdentity(created.markdown), origin: focusedControl(), focusPending: true, focusTitle: !initialBody, awaitSharedMode: allowFolderPicker });
      rememberCreated(created, listing?.root);
      setSelected(created); setDestinationFolder(folder);
    }
    refresh();
  });
  const currentFolder = destinationFolder.trim();
  const currentFolderId = browseListing?.folderIdentities?.find(folder => folder.relativePath === currentFolder)?.itemId;
  const localIntroductionRoot = listing?.localOnly && browseListing?.folders?.includes(currentFolder) ? listing.root : null;
  const [localIntroductionFolder, setLocalIntroductionFolder] = useState<{ root: string; path: string; id: string } | null>(null);
  useEffect(() => {
    if (!localIntroductionRoot) return;
    let active = true;
    void vaultRequest<{ folderId: string }>("localFolderIntroductionIdentity", { relativePath: currentFolder }).then(({ folderId }) => {
      if (active) setLocalIntroductionFolder({ root: localIntroductionRoot, path: currentFolder, id: folderId });
    }).catch(() => {
      if (active) setLocalIntroductionFolder(null);
    });
    return () => { active = false; };
  }, [localIntroductionRoot, currentFolder]);
  const localIntroductionId = localIntroductionRoot && localIntroductionFolder?.root === localIntroductionRoot &&
    localIntroductionFolder.path === currentFolder ? localIntroductionFolder.id : null;
  const introductionFolderId = sharingWorkspaceId ? currentFolderId : localIntroductionId;
  const canAddIntroduction = Boolean(!selected && canManageFiles && introductionFolderId &&
    !folderPageFor(browseListing?.items ?? [], currentFolder));
  const [folderSurface, setFolderSurface] = useState<{ root: string; folder: string; surface: CollectionRenderSpec["surface"] }>();
  const onFolderSurface = useCallback((surface: CollectionRenderSpec["surface"]) => {
    if (browseListing?.root) setFolderSurface({ root: browseListing.root, folder: currentFolder, surface });
  }, [browseListing?.root, currentFolder]);
  const currentSurface = !folderDesignOpen && (capabilities.fullAccess || canViewVaultFolder(access, currentFolder)) &&
    folderSurface?.root === browseListing?.root && folderSurface?.folder === currentFolder
    ? folderSurface?.surface : undefined;
  const connectHref = webAssistant ? "/connect" : allowFolderPicker ? "https://texttext.app/connect" : undefined;
  const projectScope = JSON.stringify([listing?.root, sharingWorkspaceId, nativeConnection?.accountId]);
  const [projectNotebooks, setProjectNotebooks] = useState<{ scope: string; paths: string[] }>();
  const canReadProjectNotebooks = Boolean(sharingWorkspaceId && access?.isOwner);
  useEffect(() => {
    if (!canReadProjectNotebooks) return;
    const controller = new AbortController();
    void vaultRequest<{ paths?: string[] }>("notebookList", {}, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setProjectNotebooks({ scope: projectScope,
          paths: Array.isArray(result.paths) ? result.paths : [] });
      })
      .catch(() => {
        if (!controller.signal.aborted) setProjectNotebooks({ scope: projectScope, paths: [] });
      });
    return () => controller.abort();
  }, [projectScope, currentFolder, canReadProjectNotebooks]);
  const notebookPaths = canReadProjectNotebooks && projectNotebooks?.scope === projectScope ? projectNotebooks.paths : [];
  const sharedSettingsOrigin = webWorkspaceId ? window.location.href : nativeConnection?.webURL;
  const sharedSettingsLink = !selected && access?.sharedMemoryControls && sharingWorkspaceId &&
    currentFolderId && sharedSettingsOrigin ? sharedMemorySettingsHref(sharedSettingsOrigin, sharingWorkspaceId, currentFolderId, readingAccountId) : null;
  const notebookOpen = !selected && (notebookPaths.includes(currentFolder) || isUserNotebook(currentFolder));
  const sourceFolder = selected ? folderForItem(selected.path) : currentFolder;
  const instructionsFolder = notebookPaths.filter(path => sourceFolder === path || sourceFolder.startsWith(path + "/"))
    .sort((left, right) => right.length - left.length)[0] ?? notebookForFolder(sourceFolder);
  const instructionsAvailable = !inputDisabled && Boolean(sharingWorkspaceId && access?.isOwner);
  const instructionsVisible = !inputDisabled && (instructionsAvailable || Boolean(allowFolderPicker && !sharingWorkspaceId));
  const instructionContext = JSON.stringify([listing?.root, sharingWorkspaceId, nativeConnection?.accountId, instructionsFolder]);
  const openInstructions = () => { closeMoreActions(); setInstructionsOpen({ key: instructionContext, available: instructionsAvailable }); };
  const rootTitle = (access && !access.fullAccess) ? "Shared files" : capabilities.fullAccess && canCreate ? "Workspace home" : "All files";
  const primaryAction = () => { createNote(focusedControl()); };
  const captureScopeCurrent = (root: string, accountId?: string) => {
    if (listingRef.current?.root !== root || accountId && nativeConnectionRef.current?.accountId !== accountId)
      throw new Error("This capture belongs to the original workspace and account. Its recovery copy is kept there.");
  };
  const attachCaptureOwner = (root: string, record?: NativeCaptureRecoveryRecord) => {
    const accountId = nativeConnectionRef.current?.accountId;
    const owner = new NativeCaptureRecoveryOwner(async (method, params) => {
      captureScopeCurrent(root, accountId);
      const response = await vaultRequest(method, params);
      captureScopeCurrent(root, accountId);
      return response;
    }, { record });
    captureContext.current?.unsubscribe();
    const context = { root, accountId, owner, unsubscribe: () => {} };
    captureContext.current = context;
    context.unsubscribe = owner.subscribe(() => { if (captureContext.current === context) setCaptureRecoveryStatus(owner.status.message); });
    setCaptureRecoveryStatus(owner.status.message);
    return context;
  };
  const updateRawCapture = (raw: { text: string; title: string }) => {
    if (!nativeCaptureRecoveryEnabled || !listing?.root || !captureMode) return;
    try {
      const context = captureContext.current ?? attachCaptureOwner(listing.root);
      captureScopeCurrent(context.root, context.accountId);
      const previous = context.owner.rawSnapshot;
      const look = pendingCreationLook?.kind === "bookmark" ? pendingCreationLook.source : undefined;
      context.owner.update({ ...raw, mode: captureMode, folder: previous?.folder ?? destinationFolder.trim(),
        ...(look ? { look: { path: look.path, hash: look.hash } } : previous?.look ? { look: previous.look } : {}) });
    } catch (reason) { setCaptureRecoveryStatus(reason instanceof Error ? reason.message : "Recovery copy unavailable. Your input is still here."); }
  };
  const closeCapture = () => {
    captureContext.current?.unsubscribe(); captureContext.current = null;
    captureOpenRef.current = false;
    setError(current => current === nativeCloseCaptureError ? "" : current);
    nativeCaptureHandoff.current.release(); setCaptureInitialText(""); setCaptureInitialTitle(""); setCaptureRecoveryStatus("");
    setCaptureMode(null); setPendingCreationLook(null);
  };
  const restoreCapture = async (original: NativeCaptureRecoveryRecord, claim: boolean) => {
    if (captureOpenRef.current) throw new Error("Save or cancel the current capture before restoring another draft.");
    const root = listingRef.current?.root;
    if (!nativeCaptureRecoveryEnabled || !root) throw new Error("Open this workspace in the Mac app to recover captures.");
    const accountId = nativeConnectionRef.current?.accountId;
    const assertCurrent = () => captureScopeCurrent(root, accountId);
    const response = claim ? await vaultRequest<{ records: unknown[] }>("captureRecoveryRead", { id: original.id,
      claim: { sequence: original.sequence, hash: original.hash } }) : null;
    assertCurrent();
    const record = response ? parseNativeCaptureRecoveryRecord(response.records.find(value => (value as { id?: string })?.id === original.id)) : original;
    let recoveryWarning = "";
    let inspected: Awaited<ReturnType<typeof inspectCaptureRecovery>>;
    try {
      inspected = await inspectCaptureRecovery(record, { assertCurrent,
        resolve: itemId => vaultRequest("resolveItemId", { itemId }), read: path => vaultRequest<VaultFile>("read", { path }) });
    } catch (reason) {
      assertCurrent();
      if (record.created) throw reason;
      // Missing presentation or destination must not hide the retained input.
      // Save still validates the original destination and pinned look below.
      recoveryWarning = reason instanceof Error ? reason.message : "The saved capture settings need review. Your raw input is restored.";
      inspected = { kind: "draft", look: undefined };
    }
    assertCurrent();
    if (inspected.kind === "created") {
      if (!await flushRef.current(true) || !await flushDocumentSessions()) throw new Error("Save or resolve the open document before recovering this captured item.");
      assertCurrent();
      setSelected(inspected.file); setDestinationFolder(folderForItem(inspected.file.path)); rememberCreated(inspected.file, root);
      await vaultRequest("captureRecoveryDiscard", { id: record.id, sequence: record.sequence, hash: record.hash });
      assertCurrent(); setCaptureRecoveryRecords(null); void refresh();
      const ticket = captureRecoveryTicket.current;
      if (ticket?.root === root) captureRecoveryAdmission.current.complete(ticket);
      return;
    }
    if (record.snapshot.folder && !listingRef.current?.folders?.includes(record.snapshot.folder))
      recoveryWarning = "The capture's destination folder is unavailable. Your input is restored. Restore that folder before saving.";
    attachCaptureOwner(root, record);
    setCaptureInitialText(record.snapshot.text); setCaptureInitialTitle(record.snapshot.title);
    setPendingCreationLook(inspected.look ?? null); setDestinationFolder(record.snapshot.folder);
    nativeCaptureHandoff.current.setDirty(record.snapshot.text.length > 0 || record.snapshot.title.length > 0);
    if (recoveryWarning) setCaptureRecoveryStatus(recoveryWarning);
    captureOpenRef.current = true; setCaptureMode(record.snapshot.mode); setCaptureRecoveryRecords(null);
    const ticket = captureRecoveryTicket.current;
    if (ticket?.root === root) captureRecoveryAdmission.current.complete(ticket);
  };
  const showCaptureRecovery = async () => {
    closeMoreActions();
    if (captureOpenRef.current) throw new Error("Save or cancel the current capture before reviewing other recovery copies.");
    const root = listingRef.current?.root;
    if (!nativeCaptureRecoveryEnabled || !root) return;
    const accountId = nativeConnectionRef.current?.accountId;
    const own = await vaultRequest<{ records: unknown[] }>("captureRecoveryRead", {});
    captureScopeCurrent(root, accountId);
    if (!own.records.length) {
      const ticket = captureRecoveryTicket.current;
      if (ticket?.root === root) captureRecoveryAdmission.current.complete(ticket);
    }
    const response = await vaultRequest<{ records: unknown[] }>("captureRecoveryRead", { allWindows: true });
    captureScopeCurrent(root, accountId);
    setCaptureRecoveryRecords(response.records.map(parseNativeCaptureRecoveryRecord));
  };
  useEffect(() => {
    if (!nativeCaptureRecoveryEnabled || !listing?.root || autoCaptureRecoveryRoot.current === listing.root) return;
    const root = listing.root; autoCaptureRecoveryRoot.current = root;
    const ticket = captureRecoveryAdmission.current.begin(root);
    captureRecoveryTicket.current = ticket;
    let active = true;
    void vaultRequest<{ records: unknown[] }>("captureRecoveryRead", {}).then(async response => {
      if (!active || listingRef.current?.root !== root || captureOpenRef.current) return;
      const records = response.records.map(parseNativeCaptureRecoveryRecord);
      if (records.length === 1) await restoreCapture(records[0], false);
      else if (records.length) setCaptureRecoveryRecords(records);
      if (active && !records.length) captureRecoveryAdmission.current.complete(ticket);
    }).catch(reason => { if (active && listingRef.current?.root === root) setError(reason instanceof Error ? reason.message : "Capture recovery copies could not be read."); });
    return () => { active = false; };
  // Restore once per native root lifetime; inventory refreshes do not reopen drafts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeCaptureRecoveryEnabled, listing?.root]);
  useEffect(() => {
    const recover = () => { void showCaptureRecovery().catch(reason => setError(reason instanceof Error ? reason.message : "Capture recovery copies could not be read.")); };
    window.addEventListener("texttext:vault-recover-captures", recover);
    return () => window.removeEventListener("texttext:vault-recover-captures", recover);
  });
  useEffect(() => () => { captureContext.current?.unsubscribe(); }, []);
  const openCapture = (mode?: "bookmark" | "mixed") => {
    closeMoreActions();
    if (nativeCaptureRecoveryEnabled && !captureRecoveryAdmission.current.ready(listing?.root)) {
      setError("Review capture recovery before starting another capture. Choose Recover captures to retry."); return;
    }
    void operate(async () => { captureOpenRef.current = true; setCaptureMode(mode || "mixed"); });
  };
  useEffect(() => {
    const nativeWindow = window as Window & { texttextCapture?: (request: unknown) => boolean };
    const capture = (request: unknown) => {
      if (nativeCaptureRecoveryEnabled && !captureRecoveryAdmission.current.ready(listing?.root)) return false;
      return nativeCaptureHandoff.current.accept(request,
        { busy, hasDraft: captureOpenRef.current, root: listing?.root }, launch => {
          captureOpenRef.current = true;
          closeMoreActions(); setCaptureInitialText(launch.text); setCaptureMode(launch.mode);
        });
    };
    nativeWindow.texttextCapture = capture;
    return () => { if (nativeWindow.texttextCapture === capture) delete nativeWindow.texttextCapture; };
  }, [busy, captureMode, listing?.root, nativeCaptureRecoveryEnabled]);
  const quickSaveBookmark = async (address: string) => {
    if (!await flushRef.current()) throw new Error("Save or resolve the current document before capturing another item.");
    const input = captureInput(address, "");
    if (!input.sourceURL) throw new Error("Enter a web address to save it.");
    const folder = destinationFolder.trim();
    const created = await vaultRequest<VaultFile>("create", { ...input, folder });
    if (listing?.root) queueArticleEnrichment(listing.root, created.path);
    rememberCreated(created, listing?.root);
    setPreferredBookmarkPath(created.path);
    setSelected(currentSurface === "bookmarks" ? null : created);
    await refresh();
  };
  const saveDroppedBookmark = (address: string) => {
    void quickSaveBookmark(address).catch(reason => setError(reason instanceof Error ? reason.message : "Could not save this link."));
  };
  const openFeedSubscribe = (returnFocus: HTMLElement | null) => {
    feedSubscribeReturnFocus.current = returnFocus;
    closeMoreActions();
    void operate(async () => setFeedSubscribeOpen(true));
  };
  const importFile = () => {
    closeMoreActions();
    void operate(async () => {
      const result = await vaultRequest<{ file?: VaultFile }>("import", { folder: destinationFolder.trim() });
      if (result.file) { setSelected(result.file); refresh(); }
    });
  };
  const openRecovery = (path?: string) => { closeMoreActions(); setRecovery({ path, scope: recoveryScope }); };
  const openFolderTrash = () => {
    const root = listing?.root;
    const relativePath = destinationFolder.trim();
    if (!canManageHostedFolders || !root || !relativePath) return;
    closeMoreActions();
    void operate(async () => {
      const preview = await vaultRequest<{ relativePath: string; folderId: string; baseManifestRevision: string; itemCount: number }>("folderTrashPreview", { relativePath });
      if (listingRef.current?.root === root) setTrashingFolder({ ...preview, root, operationId: crypto.randomUUID() });
    }, true);
  };
  const openFolderDesign = () => { closeMoreActions(); setFolderDesignOpen(true); };
  const openCreateFolder = () => {
    if (!canManageFiles || !listing?.root) return;
    closeMoreActions();
    const parent = selected ? folderForItem(selected.path) : destinationFolder.trim();
    setCreatingFolder({ root: listing.root, parent, name: "", operationId: crypto.randomUUID() });
  };
  const openMoveToFolder = () => {
    if (!selected || !canManageFiles) return;
    closeMoreActions();
    setMoveToFolder({ path: selected.path, destination: folderForItem(selected.path) });
    setFileAction("move");
  };
  const openPagePromotion = (addChild = false) => {
    if (!canPromotePage || !selected || !listing?.root) return;
    closeMoreActions();
    submittedPromotion.current = null;
    const name = contextTitle.replace(/[\/\\:*?"<>|]/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 180);
    setPromotion({ root: listing.root, path: selected.path, name, operationId: crypto.randomUUID(), addChild });
    setFileAction("promote");
  };
  const openSubpage = () => {
    if (!canAddSubpage || !selected) return;
    if (!selectedFolderPage) { openPagePromotion(true); return; }
    closeMoreActions();
    const folder = folderForItem(selected.path);
    void operate(async () => {
      closeRemoved();
      setDestinationFolder(folder);
      setTemplateQuery("");
      setTemplatePicker(true);
    }, true);
  };
  const openFolderIntroduction = () => {
    if (!canAddIntroduction || !introductionFolderId || !listing?.root) return;
    closeMoreActions();
    const { root } = listing;
    void operate(async () => {
      const previous = introductionOperation.current;
      const command = previous?.root === root && previous.relativePath === currentFolder && previous.folderId === introductionFolderId
        ? previous : { root, relativePath: currentFolder, folderId: introductionFolderId, operationId: crypto.randomUUID() };
      introductionOperation.current = command;
      const { relativePath, folderId, operationId } = command;
      const receipt = await vaultRequest<{ status: string; itemId: string; relativePath: string }>("createFolderIntroduction", { relativePath, folderId, operationId });
      if (receipt.status !== "written" || receipt.relativePath !== folderPagePath(relativePath, receipt.itemId)) throw new Error("The folder introduction could not be confirmed.");
      if (listingRef.current?.root !== root) return;
      await refresh();
      try {
        const file = await readFolderPage(receipt.relativePath, allowFolderPicker, undefined, !allowFolderPicker);
        if (listingRef.current?.root !== root || packIdentity(file.markdown) !== receipt.itemId) return;
        introductionOperation.current = null;
        rememberCreated(file, root);
        setSelected(file);
        setNoteEditPath(file.path);
      } catch {
        if (listingRef.current?.root === root) setError("The introduction was saved. Open it when it appears in the folder.");
      }
    }, true);
  };
  const finishPagePromotion = async () => {
    if (!promotion || listingRef.current?.root !== promotion.root) return;
    let command = submittedPromotion.current;
    if (!command) {
      const observed = currentFileRef.current?.();
      if (!selectedItemId || selected?.path !== promotion.path || !observed || observed.path !== promotion.path) throw new Error("Wait for this file to finish opening.");
      const name = promotion.name.trim();
      if (!name || name.includes("/")) throw new Error("Enter a name for the new folder.");
      const folder = [folderForItem(promotion.path), name].filter(Boolean).join("/");
      validatePortableFolderPath(folder);
      let baseRevision = observed.hash;
      if (nativeWorkspaceId) {
        baseRevision = (await vaultRequest<{ baseRevision: string }>("cleanHostedRevision", { itemId: selectedItemId, path: observed.path, localHash: observed.hash })).baseRevision;
      } else if (hostedPagePromotion.current) {
        const prepare = hostedPagePromotion.current;
        const ready = await prepare();
        if (hostedPagePromotion.current !== prepare || !ready || ready.itemId !== selectedItemId || ready.path !== observed.path) {
          throw new Error("Wait for this page to finish syncing, then try again.");
        }
        baseRevision = ready.revision;
      }
      if (listingRef.current?.root !== promotion.root) return;
      command = { itemId: selectedItemId, operationId: promotion.operationId, folder, basePath: observed.path, baseRevision };
      submittedPromotion.current = command;
      setPromotion(current => current?.operationId === promotion.operationId ? { ...current, submitted: true } : current);
    }
    const receipt = await vaultRequest<{ status: string; itemId: string; relativePath: string }>("promotePage", command);
    if (receipt.status !== "moved" || receipt.itemId !== command.itemId || receipt.relativePath !== folderPagePath(command.folder, command.itemId)) {
      throw new Error("The folder page could not be confirmed.");
    }
    if (listingRef.current?.root !== promotion.root) return;
    closeRemoved();
    submittedPromotion.current = null;
    setPromotion(null);
    setDestinationFolder(command.folder);
    await refresh();
    if (promotion.addChild && listingRef.current?.root === promotion.root) {
      setTemplateQuery("");
      setTemplatePicker(true);
    }
  };
  const renameOrMove = async (newPath: string) => {
    const observed = currentFileRef.current?.();
    if (!observed || observed.path !== selected?.path) throw new Error("Wait for this file to finish opening.");
    const owner = fileRenameOwner.current;
    const renamed = owner?.path === observed.path
      ? await owner.rename(newPath)
      : await vaultRequest<VaultFile>("rename", { path: observed.path, hash: observed.hash, newPath });
    setSelected(renamed);
    setDestinationFolder(folderForItem(renamed.path));
    refresh();
  };
  const openSearch = useCallback(() => {
    if (searchOpen || document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return;
    searchReturnFocus.current = focusedControl();
    setSearchOpen(true);
  }, [searchOpen]);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    restoreDialogFocus(searchReturnFocus.current, searchButton.current);
    searchReturnFocus.current = null;
  }, []);
  const closeFeedSubscribe = useCallback(() => {
    setFeedSubscribeOpen(false);
    restoreDialogFocus(feedSubscribeReturnFocus.current, feedSubscribeButton.current, searchButton.current);
    feedSubscribeReturnFocus.current = null;
  }, []);
  const [folderAssistantTarget, setFolderAssistantTarget] = useState<{ path: string; folder: string; root: string; requestId: number; taskId: string } | null>(null);
  const beginCustomize = useCallback((path: string) => {
    setAssistantTargetPath(null);
    const requestId = ++assistantRequestId.current, taskId = crypto.randomUUID();
    setFolderAssistantTarget(selected ? null : { path, folder: destinationFolder, root: listing?.root ?? "", requestId, taskId });
    assistantReturnFocus.current = focusedControl();
    if (window.matchMedia("(max-width: 700px)").matches) setSidebarVisible(false);
    setAssistantRequest({ type: "customize", requestId, taskId, root: listing?.root ?? "", path });
    setAssistantOpen(true);
  }, [setSidebarVisible, selected, destinationFolder, listing?.root]);
  const folderTargetMatches = !!folderAssistantTarget && !selected && folderAssistantTarget.folder === destinationFolder && folderAssistantTarget.root === listing?.root && folderAssistantTarget.requestId === assistantRequest?.requestId && assistantRequest.type === "customize" && folderAssistantTarget.taskId === assistantRequest.taskId;
  useEffect(() => {
    if (!folderAssistantTarget || folderTargetMatches) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setFolderAssistantTarget(null);
      setAssistantRequest(current => current?.requestId === folderAssistantTarget.requestId ? null : current);
    });
    return () => { active = false; };
  }, [folderAssistantTarget, folderTargetMatches]);
  const closeAssistant = useCallback(() => {
    setAssistantOpen(false);
    setFolderAssistantTarget(null);
    setAssistantRequest(null);
    setAssistantTargetPath(null);
    restoreDialogFocus(assistantReturnFocus.current, searchButton.current);
    assistantReturnFocus.current = null;
  }, []);
  const activeWorkspaceRoot = listing?.root ?? "";
  useEffect(() => { setMovingFolder(null); }, [activeWorkspaceRoot, destinationFolder, selected?.path]);
  const activeItemPath = selected?.path ?? "";
  const beginAddAgent = useCallback(() => {
    if (!activeWorkspaceRoot || !activeItemPath) return;
    setAssistantTargetPath(null);
    assistantReturnFocus.current = focusedControl();
    if (window.matchMedia("(max-width: 700px)").matches) setSidebarVisible(false);
    setAssistantRequest({ type: "agent", requestId: ++assistantRequestId.current, root: activeWorkspaceRoot, target: activeItemPath });
    setAssistantOpen(true);
  }, [activeItemPath, activeWorkspaceRoot, setSidebarVisible]);
  const beginFolderAgent = useCallback(() => {
    const folder = destinationFolder.trim();
    if ((!allowFolderPicker && !webAssistant) || !activeWorkspaceRoot || selected || !canCreate || (folder && !folders.includes(folder))) return;
    setFolderAssistantTarget(null);
    setAssistantTargetPath(null);
    assistantReturnFocus.current = focusedControl();
    if (window.matchMedia("(max-width: 700px)").matches) setSidebarVisible(false);
    setAssistantRequest({ type: "agent", scope: "folder", requestId: ++assistantRequestId.current, root: activeWorkspaceRoot, target: folder });
    setAssistantOpen(true);
  }, [allowFolderPicker, webAssistant, activeWorkspaceRoot, selected, canCreate, folders, destinationFolder, setSidebarVisible]);
  const askItemAgent = useCallback((path: string, question: string, imageAssetId?: string) => {
    if (!activeWorkspaceRoot || !listing?.items.some(item => item.path === path)) return;
    assistantReturnFocus.current = focusedControl();
    if (window.matchMedia("(max-width: 700px)").matches) setSidebarVisible(false);
    setAssistantTargetPath(path);
    setAssistantRequest({ type: "agent", requestId: ++assistantRequestId.current, root: activeWorkspaceRoot, target: path,
      suggestedPrompt: question, ...(imageAssetId ? { imageAssetId } : {}) });
    setAssistantOpen(true);
  }, [activeWorkspaceRoot, listing?.items, setSidebarVisible]);
  useEffect(() => {
    window.addEventListener(REQUEST_ADD_ITEM_AGENT_EVENT, beginAddAgent);
    return () => window.removeEventListener(REQUEST_ADD_ITEM_AGENT_EVENT, beginAddAgent);
  }, [beginAddAgent]);
  const customizeCurrent = useCallback(async () => {
    let path = selected?.path;
    if (!path) {
      const folder = destinationFolder.trim();
      const definitions = await vaultRequest<{ files: FolderViewMetadata[] }>("folderViews", { folder });
      const view = resolveFolderView(definitions.files, folder);
      if (!view) throw new Error("Choose a folder design first, then customize this folder.");
      path = view.path;
    }
    beginCustomize(path);
  }, [beginCustomize, destinationFolder, selected?.path]);
  const shareCurrent = () => {
    if (!canShare || !sharingWorkspaceId) return;
    if (selected) setSharing({ workspaceId: sharingWorkspaceId, scopeType: "item", scopeKey: packIdentity(selected.markdown), label: selected.path.split("/").at(-1)?.replace(/\.textpack$/i, "") || "file" });
    else if (destinationFolder.trim()) {
      const folder = destinationFolder.trim();
      const folderId = listing?.folderIdentities?.find(entry => entry.relativePath === folder)?.itemId;
      setSharing({ workspaceId: sharingWorkspaceId, scopeType: "folder", scopeKey: folder, folderId, label: folder.split("/").at(-1) || folder });
    }
  };
  useEffect(() => {
    const nativeWindow = window as Window & {
      texttextOpenFile?: (path: string) => Promise<string>;
      texttextPendingNativeOpen?: NonNullable<typeof pendingNativeOpen>;
    };
    const enqueueOpen = (request: NonNullable<typeof pendingNativeOpen> | undefined) => {
      if (typeof request?.path === "string" && request.path) {
        if (nativeWindow.texttextPendingNativeOpen === request) delete nativeWindow.texttextPendingNativeOpen;
        // A Finder request made during startup takes precedence over restoring
        // the previous location, including a restore read already in flight.
        nativeOpenRequested.current = true;
        navigationGeneration.current++;
        setPendingNativeOpen(request);
      }
    };
    const openFile = (event: Event) => enqueueOpen((event as CustomEvent<NonNullable<typeof pendingNativeOpen>>).detail);
    const unavailable = () => setError("This item is unavailable in the open workspace.");
    const newFile = () => { if (canCreate) createNote(focusedControl()); };
    nativeWindow.texttextOpenFile = async path => {
      if (busy) return "busy";
      nativeOpenRequested.current = true;
      navigationGeneration.current++;
      let opened = false;
      await operate(async () => { setSelected(await readForOpen(path, !allowFolderPicker)); setDestinationFolder(folderForItem(path)); opened = true; }, true);
      nativeOpenRequested.current = false;
      return opened ? "opened" : "blocked";
    };
    window.addEventListener("texttext:vault-open", openFile);
    enqueueOpen(nativeWindow.texttextPendingNativeOpen);
    window.addEventListener("texttext:vault-new", newFile);
    window.addEventListener("texttext:vault-item-unavailable", unavailable);
    return () => { delete nativeWindow.texttextOpenFile; window.removeEventListener("texttext:vault-open", openFile); window.removeEventListener("texttext:vault-new", newFile); window.removeEventListener("texttext:vault-item-unavailable", unavailable); };
  });
  useEffect(() => {
    if (!pendingNativeOpen || busy || !visibleListing?.root) return;
    const { path, mode, manageAccess, itemId: expectedItemId } = pendingNativeOpen;
    setPendingNativeOpen(null);
    void operate(async () => {
      const file = await readForOpen(path, !allowFolderPicker);
      const itemId = packIdentity(file.markdown);
      if (expectedItemId && itemId !== expectedItemId) throw new Error("This item moved. Open its link again.");
      setSelected(file);
      setDestinationFolder(folderForItem(path));
      if (mode) setNoteEditPath(mode === "edit" ? path : null);
      if (manageAccess && canShare && sharingWorkspaceId && itemId) {
        setSharing({ workspaceId: sharingWorkspaceId, scopeType: "item", scopeKey: itemId, label: path.split("/").at(-1)?.replace(/\.textpack$/i, "") || "file" });
      }
    }, true)
      .finally(() => { nativeOpenRequested.current = false; });
  // The native file request remains queued while an earlier navigation finishes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingNativeOpen, busy, visibleListing?.root]);
  const commandActions: VaultSearchAction[] = [];
  const commandFolder = destinationFolder.trim();
  const commandLocation = commandFolder || "the workspace root";
  if (canCreate) {
    commandActions.push({ id: "new-note", label: "New note", description: `Write a note in ${commandLocation}.`, shortcut: "N" });
    commandActions.push({ id: "write-story", label: "Write a story", description: `Start a draft in ${commandLocation}.`, shortcut: "C", keywords: ["medium"], aliases: ["New blog post", "Write article"] });
    commandActions.push({ id: "save-bookmark", label: "Save bookmark", description: `Capture a link in ${commandLocation}.`, shortcut: "B", keywords: ["shiori"], aliases: ["Read later", "Save link"] });
    commandActions.push({ id: "capture", label: "Capture", description: "Save a link or note.", shortcut: "L", keywords: ["save", "link"] });
    commandActions.push(
      { id: "new-from-template", label: "New from template", description: `Create from a saved template in ${commandLocation}.`, shortcut: "T", keywords: ["starter", "look"] },
      { id: "import-images", label: "Add images", description: `Collect images in ${commandLocation}.`, shortcut: "I", keywords: ["visual", "gallery", "photo", "gif"] },
    );
  }
  if (canManageFiles) commandActions.push({ id: "new-folder", label: "New folder", description: `Create a folder in ${commandLocation}.`, keywords: ["nest", "organize"] });
  if (canSubscribeFeed) commandActions.push({ id: "subscribe-feed", label: "Add source", description: "Follow a site in this folder.", shortcut: "F", keywords: ["rss", "atom", "news", "feed"] });
  if (allowFolderPicker && listing?.root) commandActions.push({ id: "import-file", label: "Import file", description: `Add a file to ${commandLocation}.`, shortcut: "P", keywords: ["textpack", "document"] });
  if (nativeCaptureRecoveryEnabled && listing?.root) commandActions.push({ id: "recover-captures", label: "Recover captures", description: "Review this workspace's capture recovery copies.", keywords: ["draft", "recovery", "capture"] });
  if (!selected && canCreate) commandActions.push({ id: "folder-design", label: "Choose folder design", description: `Change how ${commandLocation} is presented.`, shortcut: "V", keywords: ["view", "layout", "gallery", "table"] });
  if (canAddIntroduction) commandActions.push({ id: "add-folder-introduction", label: "Add folder introduction", description: "Write an introduction for the current folder.", keywords: ["page", "body", "overview"] });
  if ((allowFolderPicker || webAssistant) && listing?.root && (selected ? canEditSelected : canCreate)) commandActions.push({
    id: "customize",
    label: selected ? "Customize this item" : "Customize this folder",
    description: selected ? "Change how the open item looks." : `Change how ${commandLocation} looks.`,
    shortcut: "U",
    keywords: ["design", "look", "template"],
  });
  if ((allowFolderPicker || webAssistant) && selected?.path) commandActions.push({
    id: "add-agent",
    label: "Ask assistant about this item",
    description: webAssistant ? "Ask about this item or review a proposed change." : "Give Codex a task for the open item.",
    shortcut: "A",
    keywords: ["agent", "collaborate", "edit"],
  });
  const contextualActions: VaultSearchAction[] = [];
  if (selected && !selectedFeed.subscription && canEditSelected) contextualActions.push({ id: "edit-current", label: "Edit this item", description: "Open the editor for this item.", shortcut: "E", keywords: ["write", "change"] });
  if (canAddSubpage) contextualActions.push({ id: "add-subpage", label: "Add subpage", description: "Create a document inside this page.", keywords: ["nest", "child", "folder"] });
  if (canShare && sharingWorkspaceId && (selected || commandFolder)) contextualActions.push({ id: "share-current", label: selected ? "Share this item" : "Share this folder", description: "Manage access to the current location.", keywords: ["collaborate", "invite", "permissions"] });
  if (canOpenComments) contextualActions.push({ id: "show-comments", label: "Show comments", description: "Discuss the open item.", keywords: ["discussion", "replies"] });
  if (selected && canPublish) contextualActions.push({ id: "publish-current", label: "Publish this item", description: "Review public access before publishing.", keywords: ["public", "website"] });
  if (selected && canOpenRecovery) contextualActions.push({ id: "version-history", label: "Version history", description: "Inspect saved versions of this item.", aliases: ["Restore version"], keywords: ["restore", "revisions"] });
  if (selected && canManageFiles) contextualActions.push(
    { id: "move-current", label: "Move to folder", description: "Choose the destination for the open item.", keywords: ["file", "folder"] },
    { id: "rename-current", label: "Rename or move this item", description: "Change the file path of the open item.", aliases: ["Move this item"], keywords: ["file", "folder", "path"] },
    { id: "delete-current", label: "Delete this item", description: localRecovery
      ? "Remove the open file and keep a local recovery copy." : "Move the open item to Trash after confirmation.",
      aliases: localRecovery ? [] : ["Trash this item"], keywords: ["remove", "file"] },
  );
  if (selected) commandActions.unshift(...contextualActions);
  else {
    commandActions.splice(1, 0, ...contextualActions);
  }
  const openActivity = () => void operate(async () => {
    if (listing?.root) setActivityFolder({ root: listing.root, path: currentFolder });
  }, true);
  if (canOpenActivity) commandActions.push({ id: "activity", label: "Activity", description: "Review agent edits and decisions.", keywords: ["agent", "undo", "history"] });
  if (selected || commandFolder) commandActions.push({ id: "go-home", label: "Go home", description: "Open the root of this workspace.", shortcut: "H", keywords: ["workspace", "home"] });
  if (canOpenRecovery) commandActions.push({ id: "trash-recovery", label: recoveryLabel, description: localRecovery
    ? "Inspect local versions and recover a retained copy as a separate file." : "Recover deleted items or inspect saved versions.",
    shortcut: "R", keywords: ["restore", "history", "deleted"] });
  if (allowFolderPicker && listing?.root) commandActions.push({ id: "open-folder", label: "Open another folder", description: "Choose a different workspace folder on this device.", shortcut: "O", keywords: ["workspace", "switch"] });
  for (const folder of folders) commandActions.push({
    id: `go-to-folder:${folder}`, label: `Go to ${folder}`,
    description: "Open this workspace folder.", keywords: ["navigate", "folder", folder],
  });
  const runCommandAction = (id: string) => {
    if (id === "activity") { openActivity(); return; }
    if (id === "go-home") return operate(async () => { closeRemoved(); setDestinationFolder(""); setFolderDesignOpen(false); }, true);
    if (id === "edit-current") { window.dispatchEvent(new Event("texttext:vault-edit-item")); return; }
    if (id === "add-subpage") { openSubpage(); return; }
    if (id === "add-folder-introduction") { openFolderIntroduction(); return; }
    if (id.startsWith("go-to-folder:")) return operate(async () => {
      closeRemoved(); setDestinationFolder(id.slice("go-to-folder:".length)); setFolderDesignOpen(false);
    }, true);
    if (id === "new-note") return createNote(focusedControl());
    if (id === "write-story") return createForFolder(commandFolder, undefined, BUILTIN_TEMPLATES.find(template => template.id === "texttext.article"));
    if (id === "new-folder") { openCreateFolder(); return; }
    if (id === "save-bookmark") { openCapture("bookmark"); return; }
    if (id === "capture") { openCapture("mixed"); return; }
    if (id === "recover-captures") { void showCaptureRecovery().catch(reason => setError(reason instanceof Error ? reason.message : "Capture recovery copies could not be read.")); return; }
    if (id === "new-from-template") { openTemplateLibrary(); return; }
    if (id === "subscribe-feed") { openFeedSubscribe(searchButton.current); return; }
    if (id === "import-images") { setImageCaptureOpen(true); return; }
    if (id === "import-file") { importFile(); return; }
    if (id === "folder-design") { openFolderDesign(); return; }
    if (id === "customize") return customizeCurrent();
    if (id === "add-agent") { beginAddAgent(); return; }
    if (id === "share-current") { shareCurrent(); return; }
    if (id === "show-comments") { setCommentsOpen(true); return; }
    if (id === "publish-current") { openPublish(); return; }
    if (id === "version-history" && selected) { openRecovery(selected.path); return; }
    if (id === "move-current") { openMoveToFolder(); return; }
    if (id === "rename-current" && selected) { setNewPath(selected.path); setFileAction("rename"); return; }
    if (id === "delete-current" && selected) { setFileAction("delete"); return; }
    if (id === "trash-recovery") { openRecovery(); return; }
    if (id === "open-folder") { openWorkspaceFolder(); return; }
  };
  useEffect(() => {
    if (currentSurface !== "notes" || selected) noteDraftActive.current = false;
  }, [destinationFolder, selected]);
  useEffect(() => {
    const startDraft = () => { noteDraftActive.current = true; };
    const endDraft = () => { noteDraftActive.current = false; };
    window.addEventListener("texttext:note-draft-started", startDraft);
    window.addEventListener("texttext:note-draft-ended", endDraft);
    return () => { window.removeEventListener("texttext:note-draft-started", startDraft); window.removeEventListener("texttext:note-draft-ended", endDraft); };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (inputDisabled) return;
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const dialogOpen = Boolean(document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]'));
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (searchOpen) { event.preventDefault(); closeSearch(); return; }
        if (!dialogOpen) { event.preventDefault(); openSearch(); }
        return;
      }
      if (dialogOpen || event.metaKey || event.ctrlKey || event.altKey || busy) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return;
      if (!selected && currentSurface === "notes" && noteDraftActive.current && event.key === "Backspace") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("texttext:note-type", { detail: "\b" }));
        return;
      }
      if (!selected && currentSurface === "notes" && canCreate && event.key.length === 1 && (noteDraftActive.current || /\S/u.test(event.key) && event.key !== "/" && event.key.toLowerCase() !== "n")) {
        event.preventDefault();
        noteDraftActive.current = true;
        window.dispatchEvent(new CustomEvent("texttext:note-type", { detail: event.key }));
        return;
      }
      if (event.shiftKey) return;
      if (event.key === "/") {
        event.preventDefault();
        const bookmarkSearch = !selected && currentSurface === "bookmarks" ? document.querySelector<HTMLInputElement>('.vault-bookmark-toolbar input[type="search"]:not(:disabled)') : null;
        if (bookmarkSearch) bookmarkSearch.focus(); else openSearch();
        return;
      }
      const action = commandActions.find(item => item.shortcut?.toLowerCase() === event.key.toLowerCase());
      if (action) { event.preventDefault(); void runCommandAction(action.id); }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("texttext:vault-search", openSearch);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("texttext:vault-search", openSearch); };
  });
  const selectedExperience = (() => {
    if (!selected) return null;
    try { return templateExperience(readTemplate(selected, readDocument(selected))); }
    catch { return null; }
  })();
  const selectedStory = selectedExperience === "article";
  const selectedNote = selectedExperience === "note";
  const selectedFolder = selected ? folderForItem(selected.path) : "";
  const selectedFolderName = selectedFolder ? selectedFolder : "Workspace";
  const selectedDecision = (() => {
    if (!selected) return false;
    try {
      const document = readDocument(selected);
      return isDecisionTemplate(document.presentation.template.id, readTemplate(selected, document));
    }
    catch { return false; }
  })();
  const openReference = (itemId: string) => void operate(async () => {
    const resolved = await vaultRequest<{ path: string }>("resolveItemId", { itemId });
    const opened = await readForOpen(resolved.path, !allowFolderPicker);
    if (packIdentity(opened.markdown) !== itemId) throw new Error("This item moved. Choose it again.");
    setNoteEditPath(null); setSelected(opened); setDestinationFolder(folderForItem(opened.path));
  }, true);
  const decisionActions: DecisionActions | undefined = sharingWorkspaceId && (webWorkspaceId || nativeConnection?.accountId)
    ? { open: openReference, saved: () => { void refresh(); } } : undefined;
  const rootName = listing?.root.split("/").filter(Boolean).at(-1);
  const connectedName = nativeWorkspaceName?.root === listing?.root && nativeWorkspaceName?.workspaceId === nativeWorkspaceId &&
    nativeWorkspaceName?.accountId === nativeConnection?.accountId ? nativeWorkspaceName?.name : undefined;
  const workspaceName = listing?.name || (nativeWorkspaceId && rootName === nativeWorkspaceId ? connectedName || "Workspace" : rootName);
  const contextTitle = selected
    ? (liveTitle?.path === selected.path ? liveTitle.title.trim() || (selectedStory ? "New story" : "Untitled") : (() => {
        try { return readDocument(selected).content.title.trim() || (selectedStory ? "New story" : "Untitled"); }
        catch { return selected.path.split("/").at(-1)?.replace(/\.textpack$/i, "") || "Untitled"; }
      })())
    : currentFolder || rootTitle;
  const contextParent = selected
    ? folderForItem(selected.path) || "All files"
    : workspaceName || "TextText";
  function openPublish() {
    if (!selected || !sharingWorkspaceId || !selectedItemId || !canPublish) return;
    let label = selected.path.split("/").at(-1)?.replace(/\.textpack$/i, "") || "file";
    try { label = readDocument(selected).content.title || label; } catch { /* The file label remains usable. */ }
    setPublishing({ workspaceId: sharingWorkspaceId, itemId: selectedItemId, label });
  }
  return <PersonalReadingScope.Provider value={personalReadingScope}><div inert={inputDisabled} className={`vault-app${assistantOpen ? " has-assistant" : ""}${commentsOpen && canOpenComments ? " has-comments" : ""}${selectedStory ? " has-story" : ""}${sidebarOpen ? "" : " sidebar-collapsed"}${sidebarReady ? " sidebar-ready" : ""}`}
    onDragOver={(event) => { if (!selected && (event.dataTransfer.types.includes("Files") || currentSurface === "bookmarks" && event.dataTransfer.types.includes("text/uri-list"))) event.preventDefault(); }}
    onDrop={(event) => { if (selected) return; if (event.dataTransfer.files.length) { event.preventDefault(); if (canCreate) void importImages(Array.from(event.dataTransfer.files)); } else if (currentSurface === "bookmarks" && event.dataTransfer.types.includes("text/uri-list")) { event.preventDefault(); if (canCreate) saveDroppedBookmark(event.dataTransfer.getData("text/uri-list").split("\n").find(line => line.trim() && !line.startsWith("#")) || ""); } }}
    onPaste={(event) => {
      const target = event.target as HTMLElement;
      if (selected && !imageCaptureOpen || target.closest("input,textarea,[contenteditable=true]")) return;
      const files = Array.from(event.clipboardData.files);
      if (files.length) { event.preventDefault(); if (canCreate) void importImages(files); }
    }}>
    <DocumentEngineStyles />
    <aside id="vault-sidebar" className="vault-sidebar" aria-hidden={!sidebarOpen}
      onClickCapture={(event) => {
        if (window.matchMedia("(max-width: 700px)").matches &&
            !(event.target as HTMLElement).closest(".vault-connection,[data-sidebar-disclosure]") &&
            (event.target as HTMLElement).closest("button,a,summary")) setSidebarVisible(false);
      }}>
      <div className="vault-sidebar-header"><h1><button type="button" className="vault-home-button" onClick={() => void operate(async () => { closeRemoved(); setDestinationFolder(""); setFolderDesignOpen(false); }, true)}>TextText</button></h1>
        <button type="button" aria-label="Hide folders" aria-controls="vault-sidebar" aria-expanded={sidebarOpen}
          onClick={() => setSidebarVisible(false, true)}>Hide</button></div>
      {!allowFolderPicker && <nav className="vault-other-workspaces" aria-label="Shared workspaces"><a href="/shared">Shared with me</a></nav>}
      {allowFolderPicker && !listing?.root && <button disabled={busy} onClick={openWorkspaceFolder}>Open folder</button>}
      {listing?.root && <>
        <p className="vault-root" title={listing.root}>{workspaceName}</p>
        <button type="button" className="vault-workspace-home" disabled={busy} onClick={() => void operate(async () => { closeRemoved(); setDestinationFolder(""); setFolderDesignOpen(false); }, true)}>Workspace home</button>
        <button ref={searchButton} className="vault-search-trigger" disabled={busy} onClick={openSearch}><span>Search and actions</span><kbd>{shortcut("⌘K")}</kbd></button>
        <nav aria-label="Folders"><FolderNavigation key={listing.root} tree={tree} listing={browseListing} visible={sidebarOpen} busy={busy}
          selectedFolder={selected ? folderForItem(selected.path) : destinationFolder.trim()} selectedPath={selected?.path}
          selectedTitle={selected ? contextTitle : undefined}
          onFolder={(path) => void operate(async () => { closeRemoved(); setDestinationFolder(path); setFolderDesignOpen(false); }, true)}
          onItem={(path) => { if (selected?.path !== path) void operate(async () => {
            setNoteEditPath(null); setSelected(await readForOpen(path, !allowFolderPicker)); setDestinationFolder(folderForItem(path)); setFolderDesignOpen(false);
          }, true); }} /></nav>
      </>}
      {allowFolderPicker && listing?.root ? <NativeConnection key={listing.root} root={listing.root} editorState={editorState} editorPath={selected?.path} onReview={openRecovery} onWorkspaceName={setNativeWorkspaceName} /> : accountMenu}
    </aside>
    {sidebarOpen && <button type="button" className="vault-sidebar-backdrop" aria-label="Close folders"
      onClick={() => setSidebarVisible(false, true)} />}
    <main>
      {listing?.root && <header className="vault-context-header">
        <div className="vault-context-location">
          {(selectedStory || selectedNote) && <button type="button" className={selectedStory ? "vault-story-back" : "vault-note-back"} aria-label={`Back to ${selectedFolderName}`}
            onClick={() => void operate(async () => { closeRemoved(); setDestinationFolder(selectedFolder); setFolderDesignOpen(false); }, true)}>← {selectedFolderName}</button>}
          {!sidebarOpen && <button ref={sidebarReopenButton} type="button" className="vault-sidebar-open"
            aria-controls="vault-sidebar" aria-expanded={false} onClick={() => setSidebarVisible(true)}>Show folders</button>}
          <div><p>{!selected && notebookPaths.includes(currentFolder) ? "Project notebook" : contextParent}</p><h2 title={selected?.path || destinationFolder.trim() || contextTitle}>{contextTitle}</h2></div>
        </div>
        <div className="vault-context-actions">
          {selectedStory ? <button className="vault-primary-action" disabled={busy || !canPublish} title={canPublish ? "Review public access for this story" : "Connect your workspace to publish this story"} onClick={openPublish}>Publish</button>
            : canCreate && <button className="vault-primary-action" disabled={busy} onClick={primaryAction}>New note</button>}
          {notebookOpen && canCreate && <button disabled={busy} onClick={openFolderDesign}>Choose project layout</button>}
          {instructionsAvailable && !selected && notebookPaths.includes(currentFolder) &&
            <button disabled={busy} onClick={() => setInstructionsOpen({ key: instructionContext, available: true, agentPanel: true })}>Agents</button>}
          {notebookOpen && connectHref && (access?.isOwner || allowFolderPicker && !sharingWorkspaceId) &&
            !notebookPaths.includes(currentFolder) &&
            <a className="vault-connect-agent" href={connectHref + "#connect-native-cli"}>Connect your agent</a>}
          {!allowFolderPicker && editorState && <small role="status">{editorState}</small>}
          {selected && <div className="vault-editor-actions workspace-action-bar-host">
            <div className="workspace-action-bar-slot is-right" />
          </div>}
          {selected && (allowFolderPicker || webAssistant) && <LocalParticipantsRow postId={selected.path} />}
          {selected && !selectedStory && canOpenComments && <button ref={commentsButton} type="button" aria-expanded={commentsOpen} aria-controls="vault-comments-panel"
            disabled={busy} onClick={() => setCommentsOpen(value => !value)}>Comments</button>}
          {canShare && sharingWorkspaceId && (selected || destinationFolder.trim()) && !selectedStory && <button disabled={busy} onClick={shareCurrent}>Share</button>}
          <details ref={moreActions} className="vault-context-menu" onKeyDown={(event) => {
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false; moreActionsSummary.current?.focus();
          }}>
            <summary ref={moreActionsSummary} aria-label={selected ? "File actions" : "More actions"} title={selected ? "File actions" : undefined}>{selected ? "File" : "More"}</summary>
            <div className="vault-context-menu-items">
              {canOpenActivity && <button disabled={busy} onClick={() => { closeMoreActions(); openActivity(); }}>Activity</button>}
              {sharedSettingsLink && <a href={sharedSettingsLink} target={allowFolderPicker ? "_blank" : undefined} rel="noreferrer">Shared memory settings</a>}
              {instructionsVisible && (instructionsFolder || !selected && !currentFolder) && <button disabled={busy} onClick={openInstructions}>Agent instructions</button>}
              {selected ? <>
                {selectedStory && canOpenComments && <button disabled={busy} onClick={() => { closeMoreActions(); setCommentsOpen(value => !value); }}>{commentsOpen ? "Hide comments" : "Comments"}</button>}
                {selectedStory && canShare && sharingWorkspaceId && <button disabled={busy} onClick={() => { closeMoreActions(); shareCurrent(); }}>Share</button>}
                {canPublish && sharingWorkspaceId && selectedItemId && !selectedStory && <button disabled={busy} onClick={() => { closeMoreActions(); openPublish(); }}>Publish</button>}
                {selectedStory && canCreate && <button disabled={busy} onClick={() => { closeMoreActions(); void createForFolder(folderForItem(selected.path), undefined, BUILTIN_TEMPLATES.find(template => template.id === "texttext.article")); }}>Write another story</button>}
                {canManageFiles && <button disabled={busy} onClick={openMoveToFolder}>Move to folder</button>}
                {canAddSubpage && <button disabled={busy} onClick={openSubpage}>Add subpage</button>}
                {canPromotePage && <button disabled={busy} onClick={() => openPagePromotion()}>Turn into folder</button>}
                {canManageFiles && <button disabled={busy} onClick={() => { closeMoreActions(); setNewPath(selected.path); setFileAction("rename"); }}>Rename or move</button>}
                {canManageFiles && <button disabled={busy} onClick={() => { closeMoreActions(); setFileAction("delete"); }}>Delete</button>}
                {(allowFolderPicker || webAssistant) && <button disabled={busy} onClick={() => { closeMoreActions(); beginCustomize(selected.path); }}>Customize</button>}
                {canOpenRecovery && <button disabled={busy} onClick={() => openRecovery(selected.path)}>Version history</button>}
              </> : <>
                {canCreate && <button disabled={busy} onClick={() => openCapture()}>Capture a link or note</button>}
                {canCreate && <button disabled={busy} onClick={openTemplateLibrary}>New from template</button>}
                {canManageFiles && <button disabled={busy} onClick={openCreateFolder}>New folder</button>}
                {canSubscribeFeed && <button ref={feedSubscribeButton} disabled={busy} onClick={() => openFeedSubscribe(moreActionsSummary.current)}>Subscribe to a feed</button>}
                {canCreate && <button disabled={busy} onClick={() => { closeMoreActions(); setImageCaptureOpen(true); }}>Import images…</button>}
                {allowFolderPicker && <button disabled={busy} onClick={importFile}>Import file…</button>}
                {canCreate && <label className="vault-folder-destination">Current folder
                  <input list="vault-folders" aria-label="Current folder" value={destinationFolder} placeholder="Workspace root"
                    onChange={(event) => { setDestinationFolder(event.target.value); setFolderDesignOpen(false); }} />
                </label>}
                {canManageHostedFolders && destinationFolder.trim() && <button disabled={busy} onClick={() => { closeMoreActions(); void operate(async () => setMovingFolder(destinationFolder.trim())); }}>Rename or move folder</button>}
                {canManageHostedFolders && destinationFolder.trim() && <button disabled={busy} onClick={openFolderTrash}>Move folder to Trash</button>}
                {canAddIntroduction && <button disabled={busy} onClick={openFolderIntroduction}>Add folder introduction</button>}
                {canCreate && <button disabled={busy} onClick={openFolderDesign}>Choose folder design</button>}
                {(allowFolderPicker || webAssistant) && canCreate && <button disabled={busy} onClick={() => { closeMoreActions(); void operate(customizeCurrent); }}>Customize folder</button>}
                {(allowFolderPicker || webAssistant) && canCreate && <button disabled={busy} onClick={() => { closeMoreActions(); beginFolderAgent(); }}>Add agent</button>}
                {canOpenRecovery && <button disabled={busy} onClick={() => openRecovery()}>{recoveryLabel}</button>}
                {allowFolderPicker && <button disabled={busy} onClick={openWorkspaceFolder}>Open another folder…</button>}
              </>}
            </div>
          </details>
        </div>
      </header>}
      {!listing?.root && !sidebarOpen && <button ref={sidebarReopenButton} type="button" className="vault-sidebar-open"
        aria-controls="vault-sidebar" aria-expanded={false} onClick={() => setSidebarVisible(true)}>Show folders</button>}
      <datalist id="vault-folders">{folders.map((folder) => <option key={folder} value={folder} />)}</datalist>
      <input ref={imageInput} type="file" accept={IMAGE_ACCEPT} multiple hidden aria-label="Choose images" onChange={(event) => {
        const files = Array.from(event.target.files ?? []); event.target.value = ""; void importImages(files);
      }} />
      {imageCaptureOpen && <div className="vault-image-capture-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) closeImageCapture(); }}>
        <div className="vault-image-capture" role="dialog" aria-modal="true" aria-label="Add images" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); closeImageCapture(); } }}
          onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
          onDrop={event => { if (!event.dataTransfer.files.length) return; event.preventDefault(); event.stopPropagation(); void importImages(Array.from(event.dataTransfer.files)); }}>
          <header><div><h2>Add images</h2><p>{currentFolder ? `Save images in ${currentFolder}.` : "Save images at the workspace root."}</p></div><button type="button" aria-label="Close image capture" onClick={closeImageCapture}>✕</button></header>
          <div className="vault-image-capture-target"><span aria-hidden="true">＋</span><strong>Drop images here</strong><p>Paste an image with {shortcut("⌘V")}, or choose files from your device.</p><button type="button" autoFocus disabled={busy} onClick={() => imageInput.current?.click()}>Choose images</button></div>
        </div>
      </div>}
      {importStatus && <p role="status">{importStatus}</p>}
      {selected && canManageFiles && fileAction === "rename" && <div className="vault-file-operation"><form onSubmit={(event) => { event.preventDefault(); void operate(async () => {
          await renameOrMove(newPath.trim());
        }); }}>
          <label>File path<input aria-label="New file path" value={newPath} onChange={(event) => setNewPath(event.target.value)} /></label>
          <button disabled={busy || !newPath.trim()} type="submit">Save path</button>
          <button type="button" onClick={() => setFileAction(null)}>Cancel</button>
        </form></div>}
      {promotion && promotion.root === listing?.root && (promotion.submitted || canPromotePage && fileAction === "promote" && promotion.path === selected?.path) && <div className="vault-file-operation">
        <form aria-label={promotion.addChild ? "Add subpage" : "Turn into folder"} onSubmit={(event) => { event.preventDefault(); void operate(finishPagePromotion, true); }}>
          {promotion.addChild && <p>This page becomes the folder introduction.</p>}
          <label>Folder name<input autoFocus maxLength={180} disabled={busy || selected?.path !== promotion.path} value={promotion.name} onChange={event => {
            submittedPromotion.current = null;
            setPromotion({ ...promotion, name: event.target.value, operationId: crypto.randomUUID(), submitted: undefined });
          }} /></label>
          <button disabled={busy || !promotion.name.trim()} type="submit">{promotion.addChild ? "Continue" : "Create folder from page"}</button>
          <button disabled={busy} type="button" onClick={() => {
            submittedPromotion.current = null; setPromotion(null); setFileAction(null);
          }}>Cancel</button>
        </form>
      </div>}
      {selected && canManageFiles && fileAction === "move" && moveToFolder?.path === selected.path && <div className="vault-file-operation"><form aria-label="Move to folder" onSubmit={(event) => {
        event.preventDefault();
        const filename = selected.path.split("/").at(-1)!;
        void operate(() => renameOrMove(moveToFolder.destination ? `${moveToFolder.destination}/${filename}` : filename));
      }}>
        <label>Destination folder<select autoFocus value={moveToFolder.destination} onChange={(event) => setMoveToFolder({ ...moveToFolder, destination: event.target.value })}>
          <option value="">Workspace root</option>
          {folders.map(folder => <option key={folder} value={folder}>{folder}</option>)}
        </select></label>
        <button disabled={busy || moveToFolder.destination === folderForItem(selected.path)} type="submit">Move item</button>
        <button type="button" onClick={() => setFileAction(null)}>Cancel</button>
      </form></div>}
      {creatingFolder && creatingFolder.root === listing?.root && canManageFiles && <div className="vault-file-operation"><form aria-label="New folder" onSubmit={(event) => {
        event.preventDefault();
        const name = creatingFolder.name.trim();
        if (!name || /[\\/\x00-\x1f:*?"<>|]/.test(name) || name.startsWith(".") || name.endsWith(".") || /\.textpack$/i.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)) {
          setError("Choose a valid folder name."); return;
        }
        const path = creatingFolder.parent ? `${creatingFolder.parent}/${name}` : name;
        void operate(async () => {
          const receipt = await vaultRequest<{ status: string; relativePath: string }>("createFolder", { relativePath: path, operationId: creatingFolder.operationId });
          if (receipt.status !== "folder_created" || receipt.relativePath !== path) throw new Error("Folder creation could not be confirmed.");
          closeRemoved();
          setFolderDesignOpen(false);
          setDestinationFolder(path);
          setCreatingFolder(null);
          await refresh();
        }, true);
      }}>
        <label>Folder name<input autoFocus maxLength={180} value={creatingFolder.name} onChange={(event) =>
          setCreatingFolder({ ...creatingFolder, name: event.target.value, operationId: crypto.randomUUID() })} /></label>
        <label>Location<select value={creatingFolder.parent} onChange={(event) =>
          setCreatingFolder({ ...creatingFolder, parent: event.target.value, operationId: crypto.randomUUID() })}>
          <option value="">Workspace root</option>
          {folders.map(folder => <option key={folder} value={folder}>{folder}</option>)}
        </select></label>
        <button disabled={busy || !creatingFolder.name.trim()} type="submit">Create folder</button>
        <button type="button" onClick={() => setCreatingFolder(null)}>Cancel</button>
      </form></div>}
      {trashingFolder && trashingFolder.root === listing?.root && canManageHostedFolders && <div className="vault-file-operation" role="group" aria-label="Confirm folder deletion">
        <p>Move <strong>{trashingFolder.relativePath}</strong> and its contents to Trash? The folder contains {trashingFolder.itemCount} {trashingFolder.itemCount === 1 ? "file" : "files"}. You can restore the whole folder.</p>
        <button disabled={busy} onClick={() => void operate(async () => {
          const { relativePath, folderId, baseManifestRevision, operationId } = trashingFolder;
          const receipt = await vaultRequest<{ status: string; folderId: string }>("folderTrash", { relativePath, folderId, baseManifestRevision, operationId });
          if (receipt.status !== "folder_trashed" || receipt.folderId !== folderId) throw new Error("Folder Trash could not be confirmed.");
          if (listingRef.current?.root !== trashingFolder.root) return;
          closeRemoved();
          setFolderDesignOpen(false);
          setDestinationFolder(folderForItem(relativePath));
          setTrashingFolder(null);
          await refresh();
        }, true)}>Move folder to Trash</button>
        <button disabled={busy} onClick={() => setTrashingFolder(null)}>Cancel</button>
      </div>}
      {selected && canManageFiles && fileAction === "delete" && <div className="vault-file-operation" role="group" aria-label="Confirm file deletion">
          <p>Delete <strong>{selected.path}</strong>?</p>
          <button disabled={busy} onClick={() => void operate(async () => {
            const observed = currentFileRef.current?.();
            if (!observed || observed.path !== selected.path) throw new Error("Wait for this file to finish opening.");
            await vaultRequest("delete", { path: observed.path, hash: observed.hash });
            setSelected(null); setFileAction(null); setCommentsOpen(false); currentFileRef.current = null; flushRef.current = async () => true; durabilityResultRef.current = async () => null; localFileModeRef.current = false; refresh();
          })}>Delete file</button>
          <button onClick={() => setFileAction(null)}>Cancel</button>
        </div>}
      {commentsOpen && canOpenComments && selected && selectedItemId && <div id="vault-comments-panel"><VaultComments
        key={`${sharingWorkspaceId}:${selectedItemId}`} itemId={selectedItemId} path={selected.path}
        canComment={commentCapabilities.canComment} canResolve={commentCapabilities.canResolve}
        onClose={() => { setCommentsOpen(false); commentsButton.current?.focus(); }} /></div>}
      {recovery && recovery.scope === recoveryScope && <RecoveryDialog key={`recovery:${recoveryScope}:${recovery.path ?? "trash"}`} workspaceRoot={listing?.root ?? ""} path={recovery.path} localOnly={listing?.localOnly} canArchiveConflicts={Boolean(allowFolderPicker && access?.isOwner && nativeConnection?.accountId)} onOpenConflict={openRecovery} onClose={() => setRecovery(null)} onRestoreDeleted={async (request) => {
        if (!await flushRef.current()) throw new Error("Save the current document before restoring an item.");
        const assertScope = () => { if (recovery.scope !== recoveryScopeRef.current) throw new Error("The workspace changed. Reopen recovery to continue."); };
        assertScope();
        const { itemId, operationId, basePath, baseRevision, relativePath } = request;
        const restored = await vaultRequest<{ status: string; relativePath: string; revision: string }>("trashRestore", { itemId, operationId, basePath, baseRevision, relativePath });
        assertScope();
        if (restored.status !== "restored") throw new Error("The original location is occupied. Refresh Trash before trying again.");
        await vaultRequest("trashReconcile", { itemId, operationId, basePath, baseRevision, relativePath: restored.relativePath, revision: restored.revision });
        assertScope();
        const file = await vaultRequest<VaultFile>("read", { path: restored.relativePath });
        assertScope();
        if (packIdentity(file.markdown) !== itemId) throw new Error("The restored item is still arriving. Try Restore item again.");
        closeRemoved(); setSelected(file); setDestinationFolder(folderForItem(file.path)); refresh();
      }} onRestoreFolder={async ({ relativePath, folderId, trashId, operationId }) => {
        if (!await flushRef.current()) throw new Error("Save the current document before restoring a folder.");
        const assertScope = () => { if (recovery.scope !== recoveryScopeRef.current) throw new Error("The workspace changed. Reopen recovery to continue."); };
        assertScope();
        const receipt = await vaultRequest<{ status: string; folderId: string }>("folderTrashRestore", { relativePath, folderId, trashId, operationId });
        assertScope();
        if (receipt.status !== "folder_restored" || receipt.folderId !== folderId) throw new Error("The restored folder could not be confirmed.");
        closeRemoved(); setDestinationFolder(relativePath); await refresh();
      }} onRestore={async (file, folder) => {
        if (!await flushRef.current()) throw new Error("Save or resolve the current document before restoring a copy.");
        const assertScope = () => { if (recovery.scope !== recoveryScopeRef.current) throw new Error("The workspace changed. Reopen recovery to continue."); };
        assertScope();
        if (readFolderView(file)) {
          const definitions = await vaultRequest<{ files: VaultFile[] }>("folderViews", { folder });
          assertScope();
          if (definitions.files.length) throw new Error("That folder already has a design. Choose another folder for this recovered design copy.");
        }
        const title = `${readDocument(file).content.title || "Untitled"} (recovered)`;
        const restored = await vaultRequest<VaultFile>("importPack", { title, data: file.data, folder });
        assertScope();
        closeRemoved(); setSelected(restored); setDestinationFolder(folderForItem(restored.path)); refresh();
      }} />}
      {sharing && canShare && sharing.workspaceId === sharingWorkspaceId && <VaultShareDialog key={`${sharing.workspaceId}:${sharing.scopeType}:${sharing.scopeKey}`} scope={sharing} workspaceURL={allowFolderPicker
        ? nativeConnection?.root === listing?.root && nativeConnection?.workspaceId === sharing.workspaceId ? nativeConnection.webURL ?? null : null
        : window.location.href} sharedMemory={access?.sharedMemoryControls} native={allowFolderPicker}
        accountId={readingAccountId} onClose={() => setSharing(null)} />}
      {publishing && canPublish && selectedItemId === publishing.itemId && <VaultPublishDialog
        key={`${publishing.workspaceId}:${publishing.itemId}`} {...publishing}
        beforeChange={() => publishFlushRef.current()}
        readStoryFile={selectedStory ? async () => {
          const revision = await publishFlushRef.current();
          const current = currentFileRef.current?.();
          if (!revision || !current || packIdentity(current.markdown) !== publishing.itemId) throw new Error("Save or resolve this story before reviewing it for publication.");
          const saved = await vaultRequest<VaultFile>("read", { path: current.path });
          if (saved.hash !== revision || packIdentity(saved.markdown) !== publishing.itemId) throw new Error("The saved story changed. Close and reopen Publish to review it.");
          return saved;
        } : undefined}
        onSaveStoryDetails={selectedStory ? details => saveStoryDetailsRef.current(details) : undefined}
        onClose={() => setPublishing(null)} />}
      {movingFolder && <FolderMoveDialog source={movingFolder} native={allowFolderPicker} onClose={() => setMovingFolder(null)} />}
      {captureRecoveryRecords && <CaptureRecoveryPicker records={captureRecoveryRecords} onClose={() => setCaptureRecoveryRecords(null)} onRestore={record => restoreCapture(record, true)} />}
      {captureMode && <CaptureDialog initialText={captureInitialText} initialTitle={captureInitialTitle}
        onRawChange={updateRawCapture} recoveryStatus={captureRecoveryStatus}
        beforeSave={async raw => {
          updateRawCapture(raw);
          const context = captureContext.current;
          if (nativeCaptureRecoveryEnabled && listing?.root && !context) throw new Error("The capture recovery copy is not ready. Your input is still here.");
          if (context) { captureScopeCurrent(context.root, context.accountId); await context.owner.flushRaw(); }
        }}
        onDirtyChange={dirty => nativeCaptureHandoff.current.setDirty(dirty)} bookmarkOnly={captureMode === "bookmark"}
        onClose={closeCapture} onCancel={async () => {
          const context = captureContext.current;
          if (context) { captureScopeCurrent(context.root, context.accountId); await context.owner.discard(); }
          closeCapture();
        }} onSave={async (submittedInput) => {
        if (!await flushRef.current()) throw new Error("Save or resolve the current document before capturing another item.");
        const context = captureContext.current;
        if (context) captureScopeCurrent(context.root, context.accountId);
        const record = context ? await context.owner.flushRaw() : null;
        const input = record ? captureInput(record.snapshot.text, record.snapshot.title) : submittedInput;
        if (record?.snapshot.mode === "bookmark" && !input.sourceURL) throw new Error("Enter the web address of the page to save.");
        const folder = record?.snapshot.folder ?? destinationFolder.trim();
        validatePortableFolderPath(folder);
        if (record && folder && !listingRef.current?.folders?.includes(folder))
          throw new Error("The capture's destination folder is unavailable. Restore that folder before saving. Your input is still here.");
        const look = pendingCreationLook?.kind === "bookmark" ? pendingCreationLook : undefined;
        if (record?.snapshot.look && (!look || look.source.path !== record.snapshot.look.path || look.source.hash !== record.snapshot.look.hash))
          throw new Error("The capture's saved template is unavailable. Its recovery copy is kept.");
        const captureRecovery = record ? { id: record.id, sequence: record.sequence, hash: record.hash } : undefined;
        const created = input.sourceURL && look
          ? nativeCaptureRecoveryEnabled ? await (() => {
            const document = emptyDocumentSnapshot({ id: look.template.id, version: look.template.version });
            document.content.title = input.title; document.content.body = input.body;
            document.content.fields = { sourceUrl: input.sourceURL!, captureStatus: "pending" };
            return vaultRequest<VaultFile>("create", { ...input, folder, sourcePath: look.source.path, sourceHash: look.source.hash,
              documentJSON: JSON.stringify(document), templateJSON: JSON.stringify(look.template),
              templateAuthoringSourceJSON: look.source.templateAuthoringSourceJSON ?? null, captureRecovery });
          })() : await importFromTemplate(folder, look.source, JSON.stringify(input), () => {
            const document = emptyDocumentSnapshot({ id: look.template.id, version: look.template.version });
            document.content.title = input.title;
            document.content.body = input.body;
            document.content.fields = { sourceUrl: input.sourceURL!, captureStatus: "pending" };
            return { title: input.title, bytes: newItemPack(document,
              { template: look.template, sourceJSON: look.source.templateAuthoringSourceJSON }) };
          })
          : await vaultRequest<VaultFile>("create", { ...input, folder, ...(captureRecovery ? { captureRecovery } : {}) });
        if (context) {
          captureScopeCurrent(context.root, context.accountId);
          if (!packIdentity(created.markdown) || !created.hash) throw new Error("The captured item needs verification. Its recovery copy is kept.");
          // Native create has recorded its exact item receipt before replying.
          // Discard is safe only after that successful creation response.
          await context.owner.discard();
          captureScopeCurrent(context.root, context.accountId);
        }
        if (input.sourceURL && listing?.root) queueArticleEnrichment(listing.root, created.path);
        rememberCreated(created, listing?.root);
        if (input.sourceURL) setPreferredBookmarkPath(created.path);
        setSelected(input.sourceURL && currentSurface === "bookmarks" ? null : created);
        refresh();
      }} />}
      {feedSubscribeOpen && <FeedSubscribeDialog folder={destinationFolder.trim()} folders={folders} onClose={closeFeedSubscribe}
        canManageOpml={canReadFeeds && access?.isOwner === true} onImported={refresh} onSaved={file => {
        closeRemoved(); setSelected(file); setDestinationFolder(folderForItem(file.path)); refresh();
      }} />}
      {searchOpen && <VaultSearch actions={commandActions} namesOnly={!allowFolderPicker} onClose={closeSearch} onAction={(action) => runCommandAction(action.id)} onOpen={async (path) => {
        if (!await flushRef.current(true)) throw new Error("Save or resolve the current document before opening another file.");
        setSelected(await readForOpen(path, !allowFolderPicker)); setDestinationFolder(folderForItem(path));
      }} />}
      {canOpenActivity && activityFolder && activityFolder.root === listing?.root && <VaultActivity initialFolder={activityFolder.path}
        onClose={() => setActivityFolder(null)} onChanged={refresh}
        onOpen={path => { setActivityFolder(null); void operate(async () => {
          setNoteEditPath(null); setSelected(await readForOpen(path, !allowFolderPicker)); setDestinationFolder(folderForItem(path));
        }, true); }} />}
      {templatePicker && <LocalTemplateLibrary initialQuery={templateQuery} onClose={() => setTemplatePicker(false)} onApply={() => {}} onCreateFeed={canSubscribeFeed ? () => {
        setTemplatePicker(false); openFeedSubscribe(searchButton.current);
      } : undefined} onCreateFromBuiltIn={(template) => {
        setTemplatePicker(false);
        setPendingCreationLook(null);
        if (template.id === "texttext.bookmark") { openCapture("bookmark"); return; }
        if (template.id === "texttext.gallery") { setImageCaptureOpen(true); return; }
        void createForFolder(currentFolder, undefined, template);
      }} onCreateFromFile={(path, revision) => void operate(async () => {
        const source = await vaultRequest<VaultFile>("read", { path });
        if (source.hash !== revision) throw new Error("The template changed. Reopen the template picker and choose it again.");
        const sourceDocument = readDocument(source);
        const selectedTemplate = source.templateJSON ? validateTemplateDefinition(JSON.parse(source.templateJSON)) : readTemplate(source, sourceDocument);
        const experience = templateExperience(selectedTemplate);
        if (experience === "bookmark") {
          if (nativeCaptureRecoveryEnabled && !captureRecoveryAdmission.current.ready(listing?.root))
            throw new Error("Review capture recovery before starting another capture. Choose Recover captures to retry.");
          captureOpenRef.current = true;
          setPendingCreationLook({ kind: "bookmark", template: selectedTemplate, source }); setTemplatePicker(false); setCaptureMode("bookmark"); return;
        }
        if (experience === "gallery") { setPendingCreationLook({ kind: "gallery", template: selectedTemplate, source }); setTemplatePicker(false); setImageCaptureOpen(true); return; }
        const folder = destinationFolder.trim();
        const created = await importFromTemplate(folder, source, "starter", () => customTemplateStarterPack(source, selectedTemplate));
        setNewNoteFocus({ file: created, root: listing?.root ?? "", itemId: packIdentity(created.markdown), origin: focusedControl(), focusPending: true, focusTitle: experience === "article" || experience === "note", awaitSharedMode: allowFolderPicker });
        rememberCreated(created, listing?.root);
        setSelected(created); setDestinationFolder(folder); setTemplatePicker(false); refresh();
      })} />}
      {error && <div className="vault-notice" role="alert">{error}</div>}
      {listingError && <div className="vault-notice" role="alert">{listingError}</div>}
      {accessError && <div className="vault-notice" role="alert">{accessError}</div>}
      {listing && <ArticleEnrichmentWorker listing={listing} enabled={canManageFiles} skipPath={selected?.path} onChanged={refresh} />}
      {selected && listing ? <DocumentBoundary key={`${listing.root}:${selectedItemId ?? selected.path}`} revision={selected.hash}
        reload={async signal => {
          const opened = selectedRef.current;
          if (!opened || listingRef.current?.root !== listing.root) return;
          const latest = await vaultRequest<VaultFile>("read", { path: opened.path });
          if (signal.aborted || selectedRef.current !== opened || listingRef.current?.root !== listing.root) return;
          if (latest.hash !== opened.hash) setSelected(latest);
        }}>
        {selectedFeed.error ? <div className="vault-notice" role="alert">{selectedFeed.error}</div> : selectedFeed.subscription && selectedItemId
          ? <FeedSubscriptionReader key={`${listing.root}:${selected.path}:${selected.hash}:${canReadFeeds}`} subscription={selectedFeed.subscription}
              subscriptionId={selectedItemId} canRead={canReadFeeds} canKeep={canKeepFeed} onOpenEntry={openReference} onChanged={() => { void refresh(); }} />
          : <div inert={busy}>{selectedDecision && selectedItemId && decisionActions && <div className="vault-open-decision-history">
            <DecisionHistory key={`${listing.root}:${selectedItemId}`} itemId={selectedItemId} actions={decisionActions} disabled={busy} />
          </div>}<OpenVaultEditor onPersistenceState={reportEditorPersistence} documentReferences={documentReferences} onEditPassage={(webAssistant || allowFolderPicker && sharingWorkspaceId) && canEditSelected ? passage => {
            assistantReturnFocus.current = focusedControl();
            if (window.matchMedia("(max-width: 700px)").matches) setSidebarVisible(false);
            setAssistantTargetPath(selected.path); setFolderAssistantTarget(null);
            setAssistantRequest({ type: "agent", requestId: ++assistantRequestId.current, root: listing.root, target: selected.path, passage });
            setAssistantOpen(true);
          } : undefined} onOpenReference={openReference} referenceChoices={vaultReferenceChoices(visibleListing?.items ?? [], selectedItemId ?? undefined)} readOnly={!canEditSelected} initial={selected} root={listing.root} registerFlush={registerFlush} registerFileRename={registerFileRename} registerHostedPagePromotion={registerHostedPagePromotion} onChanged={refresh} onTitleChange={updateSelectedTitle} onRemoved={() => closeRemoved(selected.path)}
              onFocusedElsewhere={itemId => {
                if (!selectedRef.current || packIdentity(selectedRef.current.markdown) !== itemId) return;
                const previous = previousSelectionRef.current;
                flushRef.current = async () => previous.file === null;
                durabilityResultRef.current = async () => null;
                currentFileRef.current = previous.file ? () => previous.file! : null;
                idleAfterRefusedOpenRef.current = undefined;
                setSelected(previous.file); setDestinationFolder(previous.folder); setNoteEditPath(null); setError("");
              }}
              startEditing={noteEditPath === selected.path}
              focusNewNote={!busy && (newNoteFocus?.file === selected && newNoteFocus.focusPending || noteEditPath === selected.path)}
              focusNewNoteTitle={Boolean(newNoteFocus?.file === selected && newNoteFocus.focusTitle)}
              focusNewNoteOrigin={newNoteFocus?.file === selected ? newNoteFocus.origin : undefined}
              onNewNoteFocusHandled={() => setNewNoteFocus(current => {
                if (current?.file !== selected) return current;
                return current.awaitSharedMode ? { ...current, focusPending: false } : null;
              })}
              awaitSharedMode={Boolean(allowFolderPicker && newNoteFocus?.awaitSharedMode && newNoteFocus.root === listing.root && newNoteFocus.itemId === selectedItemId)}
              onSharedMode={() => {
                setNewNoteFocus(current => {
                  if (!current || current.root !== listing.root || current.itemId !== selectedItemId) return current;
                  return current.focusPending ? { ...current, awaitSharedMode: false } : null;
                });
                setNativePublishRefresh(value => value + 1);
              }} /></div>}
      </DocumentBoundary> : visibleListing?.root && !allowFolderPicker && !access ? <div className="vault-empty" role="status">Loading workspace permissions…</div>
      : browseListing?.root ? <div aria-hidden={templatePicker || Boolean(captureMode) || searchOpen || undefined}><WorkspaceOverview listing={browseListing} folders={folders} folder={currentFolder} busy={busy} native={allowFolderPicker} canCreate={canCreate} sharedView={!capabilities.fullAccess} canReadFolderDesign={canViewVaultFolder(access, destinationFolder.trim())} canSaveRecordView={Boolean(access?.isOwner && sharingWorkspaceId)} preferredBookmarkPath={preferredBookmarkPath} galleryCommentsAccess={galleryCommentsAccess} decisionActions={decisionActions}
        onMoveBoardCard={sharingWorkspaceId && (webWorkspaceId || nativeConnection?.accountId) ? async move => {
          if (!capabilities.edit(move.path)) throw new Error("Editing permission is required.");
          const nativeScope = nativeConnection?.accountId && nativeWorkspaceId ? {
            accountId: nativeConnection.accountId,
            assertCurrent: () => {
              if (recoveryScopeRef.current !== recoveryScope) throw new Error("The current account or folder changed.");
            },
          } : undefined;
          try { return await moveBoardCard(sharingWorkspaceId, browseListing.root, move, nativeScope); }
          finally { await refresh(); }
        } : undefined}
        onCreateCard={(title, body, tags, images, color, onCreated, icon, parents) => { void createForFolder(currentFolder, title, undefined, body, true, onCreated, tags, images, color, icon, parents); }}
        onEditNote={(path) => { if (!capabilities.edit(path)) return; void operate(async () => { setNoteEditPath(path); setSelected(await readForOpen(path, !allowFolderPicker)); setDestinationFolder(folderForItem(path)); }, true); }}
        onCreateNote={(pastedText) => { if (pastedText) { const [firstLine, ...rest] = pastedText.trim().split(/\r?\n/); const title = firstLine.slice(0, 120) || "New card"; void createForFolder(currentFolder, title, undefined, rest.join("\n").replace(/^\n+/, "")); } else void createNote(focusedControl()); }}
        onOpenFolder={(path) => void operate(async () => { closeRemoved(); setDestinationFolder(path); setFolderDesignOpen(false); }, true)}
        onCreateDecision={canCreate ? template => { void createForFolder(currentFolder, undefined, template); } : undefined}
        onSurface={onFolderSurface}
        onQuickSaveBookmark={canCreate ? quickSaveBookmark : undefined}
        onAskBookmarkAgent={allowFolderPicker || webAssistant ? askItemAgent : undefined}
        onAskGalleryAgent={allowFolderPicker || webAssistant ? askItemAgent : undefined}
        designOpen={folderDesignOpen}
        onCustomize={(allowFolderPicker || webAssistant) && canCreate ? beginCustomize : undefined}
        onCloseDesign={() => setFolderDesignOpen(false)}
        runFolderDefaultSave={operate}
        onOpen={(path) => void operate(async () => { setNoteEditPath(null); setSelected(await readForOpen(path, !allowFolderPicker)); setDestinationFolder(folderForItem(path)); }, true)} /></div> : <div className="vault-empty">
        <h2>{listing?.root ? "Your workspace" : allowFolderPicker ? "Open a workspace folder" : "Opening workspace"}</h2>
        <p>{listing?.root ? "Choose a TextPack or create a note." : allowFolderPicker ? "Choose a folder on your computer. Your documents and templates live there as TextPack files." : "Your files will appear here."}</p>
      </div>}
    </main>
    {importedGalleryPath && !selected && <VaultGalleryLightbox key={importedGalleryPath} entries={[{ path: importedGalleryPath, index: 0 }]} initialSelection={0} commentsAccess={galleryCommentsAccess} onAskAgent={allowFolderPicker || webAssistant ? askItemAgent : undefined}
      onClose={() => { setImportedGalleryPath(null); refresh(); }}
      onEdit={(path) => void operate(async () => { setImportedGalleryPath(null); setSelected(await readForOpen(path, !allowFolderPicker)); setDestinationFolder(folderForItem(path)); }, true)} />}
    {instructionsOpen?.key === instructionContext && !inputDisabled && <NotebookInstructions key={instructionContext}
      folder={instructionsFolder} notebookLabel={instructionsFolder || undefined}
      available={instructionsOpen.available} agentPanel={instructionsOpen.agentPanel} onClose={() => {
        setInstructionsOpen(null);
        if (!instructionsOpen.agentPanel) moreActionsSummary.current?.focus();
      }} />}
    {(allowFolderPicker || webAssistant) && <NativeAssistant instructionContext={!inputDisabled ? {
      key: instructionContext, folder: instructionsFolder,
      label: instructionsFolder || undefined,
      available: instructionsAvailable, canTeach: instructionsVisible,
    } : undefined} folder={!selected ? destinationFolder.trim() : undefined} targetTitle={selected ? { path: selected.path, title: contextTitle } : undefined} webAssistant={webAssistant} key={listing?.root || "no-workspace"} open={assistantOpen} root={listing?.root ?? ""} path={assistantTargetPath ?? selected?.path ?? (folderTargetMatches ? folderAssistantTarget?.path : undefined)} request={folderAssistantTarget && !folderTargetMatches ? null : assistantRequest} onClose={closeAssistant} beforeSend={() => flushRef.current()} />}
  </div></PersonalReadingScope.Provider>;
}
