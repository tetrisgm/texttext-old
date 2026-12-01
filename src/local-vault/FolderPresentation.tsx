import { FOLDER_RECORD_QUERY_FIELD, readFolderRecordQuery } from "@/lib/documents/folder-record-query";
import { defaultAgentFolderView, isStandardAgentBoard } from "@/lib/presentation/agent-folder-view";
import { safeTemplateFilename } from "@/lib/presentation/template-library";
import { isDecisionTemplate } from "@/lib/documents/decision-supersession";
import type { DecisionActions } from "./DecisionHistory";
import type { BoardMove, BoardMoveOutcome } from "./board-move";
import { useEffect, useRef, useState } from "react";
import { vaultRequest, type VaultFile, type VaultListing } from "./bridge";
import { boardItemDefault, createFolderViewPack, resolveFolderView, folderCollectionTemplate, explicitFolderDesignPayload, exportFolderDesign, parsePortableFolderDesign, folderDefaultPayload, folderItemDefaultValue, readFolderItemDefault, FOLDER_DEFAULT_FIELD, FOLDER_STANDARD_LAYOUT_FIELD, type FolderView, type FolderViewMetadata } from "./folder-view";
import { FOLDER_PRESETS } from "./folder-presets";
import { folderForItem } from "./folders";
import { encodeBase64 } from "./image-import";
import { prepareTemplateProposal } from "./template-proposal";
import type { CollectionRenderSpec, TemplateDefinition } from "@/lib/presentation/schema";
import { RecordViewForm } from "./RecordViewForm";
import { VaultDocumentGrid } from "./VaultDocumentGrid";
import type { NoteColor } from "@/lib/note-colors";
import type { GalleryCommentsAccess } from "./VaultGalleryLightbox";
import { getBuiltinTemplate, requireBuiltinTemplate, TEMPLATE_CATALOG } from "@/lib/presentation/templates";
import { encodePack, openPack } from "./pack";
import { writePayload } from "./model";
import { useVaultTemplates } from "./LocalTemplateLibrary";
import { latestTemplateVersions } from "./template-versions";

export function FolderPresentation({ listing, folder, childFolders, onOpenFolder, busy, editable = true, canSaveRecordView = false, designOpen = false, onOpen, onEditNote, onCreateNote, onCreateCard, onQuickSaveBookmark, onAskBookmarkAgent, onAskGalleryAgent, onCustomize, onCloseDesign, runFolderDefaultSave, preferredBookmarkPath, galleryCommentsAccess, onMoveBoardCard, decisionActions, onCreateDecision, onSurface }: {
  listing: VaultListing; folder: string; busy: boolean; editable?: boolean; onOpen: (path: string) => void; onEditNote?: (path: string) => void; onCreateNote?: (pastedText?: string) => void; onCreateCard?: (title: string, body: string, tags: string[], images: File[], color: NoteColor, onCreated: () => void, icon?: string) => void; onQuickSaveBookmark?: (address: string) => Promise<void>; onAskBookmarkAgent?: (path: string, question: string) => void; onAskGalleryAgent?: (path: string, task: string, imageAssetId?: string) => void; onCustomize?: (path: string) => void;
  onMoveBoardCard?: (move: BoardMove) => Promise<BoardMoveOutcome>;
  childFolders?: readonly string[];
  onOpenFolder?: (path: string) => void;
  decisionActions?: DecisionActions;
  onSurface?: (surface: CollectionRenderSpec["surface"]) => void;
  onCreateDecision?: (template: TemplateDefinition) => void;
  runFolderDefaultSave?: (save: () => Promise<void>) => Promise<void>;
  canSaveRecordView?: boolean; designOpen?: boolean; onCloseDesign?: () => void; preferredBookmarkPath?: string; galleryCommentsAccess?: GalleryCommentsAccess;
}) {
  const [recordEditor, setRecordEditor] = useState<{ folderId: string | null; base: FolderView | null } | null>(null);
  const [view, setView] = useState<FolderView | null>(null);
  type QueryProjection = { itemIds: string[]; incomplete: boolean; viewHash?: string };
  const [queryView, setQueryView] = useState<(QueryProjection & { folder: string }) | null>(null);
  const [draft, setDraft] = useState<TemplateDefinition | null>(null);
  const draftBase = useRef<FolderView | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [defaultChoice, setDefaultChoice] = useState<string | null>(null);
  const [error, setError] = useState("");
  const importSequence = useRef(0);
  const { looks: savedLooks, loading: looksLoading } = useVaultTemplates(listing.root, editable && designOpen);
  const portableInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void vaultRequest<{ files: FolderViewMetadata[]; query?: QueryProjection }>("folderViews", { folder }, controller.signal).then(async ({ files, query }) => {
      const found = resolveFolderView(files, folder);
      if (controller.signal.aborted) return;
      setView(found); setQueryView(query ? { folder, ...query } : null); setError("");
      if (!query && found && !listing.localOnly && Object.hasOwn(found.document.content.fields, FOLDER_RECORD_QUERY_FIELD)) {
        // The native mirror's folder definition must agree with the hosted
        // query before its ranked IDs are allowed to drive a local view.
        const remote = await vaultRequest<{ query: QueryProjection | null }>("folderQuery", { folder }, controller.signal)
          .catch(() => null);
        if (!controller.signal.aborted && remote?.query?.viewHash === found.hash) {
          setQueryView({ folder, ...remote.query });
        }
      }
    }).catch((error: Error) => { if (!controller.signal.aborted) { setView(null); setQueryView(null); setError(error.message); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [listing, folder]);
  const destinationId = listing.folderIdentities?.find(entry => entry.relativePath === folder)?.itemId ?? null;
  const closeRecordEditor = () => { setRecordEditor(null); onCloseDesign?.(); };
  const keep = async () => {
    if (!editable || !draft || saving || loading || busy) return;
    setSaving(true); setError("");
    try {
      const fresh = await vaultRequest<{ files: FolderViewMetadata[] }>("folderViews", { folder });
      const current = resolveFolderView(fresh.files, folder);
      const base = draftBase.current;
      if (current?.path !== base?.path || current?.hash !== base?.hash) throw new Error("The folder design changed. Cancel this preview and choose a design again.");
      if (base) {
        const file = await vaultRequest<VaultFile>("read", { path: base.path });
        const { payload } = prepareTemplateProposal(file, { path: base.path, hash: base.hash, templateJSON: JSON.stringify(draft), templateAuthoringSourceJSON: null });
        const saved = await vaultRequest<VaultFile>("write", explicitFolderDesignPayload(payload));
        if (saved.templateJSON !== payload.templateJSON) throw new Error("The saved folder design differs from the preview. Open its file to inspect it.");
      } else {
        const candidate = createFolderViewPack(folder, draft, listing.items);
        await vaultRequest("importPack", { title: "Folder view", folder, exactPath: candidate.path, data: encodeBase64(candidate.bytes) });
      }
      setDraft(null);
      window.dispatchEvent(new Event("texttext:vault-changed"));
    } catch (error) { setError(error instanceof Error ? error.message : "This folder design could not be saved."); }
    finally { setSaving(false); }
  };
  const openPortableDesign = async (file: File) => {
    const attempt = ++importSequence.current;
    try {
      if (file.size > 256 * 1024) throw new Error("Folder designs can be up to 256 KB.");
      const template = parsePortableFolderDesign(await file.text());
      if (attempt !== importSequence.current) return;
      draftBase.current = view;
      setDraft(template);
      setError("");
    } catch (reason) {
      if (attempt === importSequence.current) setError(reason instanceof Error ? reason.message : "Could not open this folder design.");
    }
  };
  const downloadDesign = (definition: TemplateDefinition) => {
    try {
      const archive = exportFolderDesign(definition);
      const url = URL.createObjectURL(new Blob([archive], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = safeTemplateFilename(definition.name).replace(/\.texttext-look\.json$/, ".folder-design.json");
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not export the folder design.");
    }
  };
  let currentDefault: ReturnType<typeof readFolderItemDefault> = null;
  let defaultError = "";
  try { currentDefault = readFolderItemDefault(view); }
  catch (cause) { defaultError = cause instanceof Error ? cause.message : "This folder's default could not be read."; }
  const savedTemplate = folderCollectionTemplate(view);
  const hasQuery = view && folderForItem(view.path) === folder && Object.hasOwn(view.document.content.fields, FOLDER_RECORD_QUERY_FIELD);
  const query = queryView?.folder === folder ? queryView : null;
  const displayTemplate = editable ? draft ?? savedTemplate : savedTemplate;
  useEffect(() => { onSurface?.(savedTemplate?.collection.surface); }, [onSurface, savedTemplate]);
  const collectionDefault = boardItemDefault(savedTemplate);
  const collectionDefaultKey = collectionDefault ? `${collectionDefault.id}@${collectionDefault.version}` : "";
  const newDecision = collectionDefault && isDecisionTemplate(collectionDefault.id, collectionDefault) ? collectionDefault : null;
  const currentDefaultKey = currentDefault ? `${currentDefault.template.id}@${currentDefault.template.version}` : "";
  const choice = defaultChoice ?? currentDefaultKey;
  const customLookChoices = latestTemplateVersions(savedLooks).filter(({ template }) =>
    !TEMPLATE_CATALOG.some(({ id }) => id === template.id) && `${template.id}@${template.version}` !== collectionDefaultKey);
  const saveDefault = async (choice: string) => {
    setSaving(true); setError("");
    try {
      const fresh = await vaultRequest<{ files: FolderViewMetadata[] }>("folderViews", { folder });
      const current = resolveFolderView(fresh.files, folder);
      if (current?.path !== view?.path || current?.hash !== view?.hash) throw new Error("The folder view changed. Reload it before saving a default.");
      const [templateId, templateVersion] = choice.split("@");
      const savedLook = customLookChoices.find(({ template }) => `${template.id}@${template.version}` === choice);
      const selected = choice === "" ? null : choice === collectionDefaultKey
        ? collectionDefault : savedLook?.template ?? getBuiltinTemplate(templateId, Number(templateVersion));
      if (choice && !selected) throw new Error("Choose an available template for new items.");
      if (current) {
        const file = await vaultRequest<VaultFile>("read", { path: current.path });
        const saved = await vaultRequest<VaultFile>("write", folderDefaultPayload(file, current, selected, savedLook?.sourceJSON));
        const updated = resolveFolderView([saved], folder);
        const stored = readFolderItemDefault(updated);
        if (!updated || stored?.template.id !== selected?.id || stored?.template.version !== selected?.version) throw new Error("The saved folder default differs from your selection. Open its file to inspect it.");
        setView(updated);
      } else {
        const candidate = createFolderViewPack(folder, requireBuiltinTemplate("texttext.note"), listing.items);
        const pack = openPack(candidate.bytes, candidate.path, "");
        const document = JSON.parse(pack.file.documentJSON!);
        document.content.fields[FOLDER_STANDARD_LAYOUT_FIELD] = "v1";
        if (selected) document.content.fields[FOLDER_DEFAULT_FIELD] = folderItemDefaultValue(selected, savedLook?.sourceJSON);
        const bytes = encodePack(pack, writePayload(pack.file, document));
        await vaultRequest("importPack", { title: "Folder view", folder, exactPath: candidate.path, data: encodeBase64(bytes) });
        const updated = await vaultRequest<{ files: FolderViewMetadata[] }>("folderViews", { folder });
        setView(resolveFolderView(updated.files, folder));
      }
      setDefaultChoice(null);
      window.dispatchEvent(new Event("texttext:vault-changed"));
    } catch (error) { setError(error instanceof Error ? error.message : "The folder default could not be saved."); }
    finally { setSaving(false); }
  };
  const keepDefault = () => {
    if (!editable || defaultChoice === null || saving || loading || busy || defaultError) return;
    const save = () => saveDefault(defaultChoice);
    return runFolderDefaultSave ? runFolderDefaultSave(save) : save();
  };
  return <section aria-label="Folder presentation">
    {designOpen && canSaveRecordView && (!folder || destinationId) && !recordEditor &&
      <div className="vault-folder-design-controls"><button type="button" disabled={busy || loading || saving} onClick={() => {
        setDraft(null);
        setRecordEditor({ folderId: destinationId, base: view });
      }}>{hasQuery ? "Edit record query" : "New from records"}</button></div>}
    {designOpen && canSaveRecordView && recordEditor && <RecordViewForm
      destination={folder} folderId={recordEditor.folderId} folders={listing.folderIdentities ?? []}
      revision={recordEditor.base?.hash ?? null}
      initial={initialRecordView(recordEditor.base)}
      onClose={() => setRecordEditor(null)}
      onSaved={() => {
        closeRecordEditor();
        window.dispatchEvent(new Event("texttext:vault-changed"));
      }} />}
    {designOpen && !recordEditor && <div className="vault-folder-design-controls">
      {editable && <label>Default for new items <select aria-label="Default for new items" disabled={busy || loading || saving || Boolean(defaultError)} value={choice} onChange={(event) => setDefaultChoice(event.target.value)}>
        <option value="">No folder default</option>
        {collectionDefault && <option value={collectionDefaultKey}>{collectionDefault.name} (folder design)</option>}
        {currentDefault && currentDefaultKey !== collectionDefaultKey &&
          !TEMPLATE_CATALOG.some(({ id }) => id === currentDefault.template.id && getBuiltinTemplate(id)?.version === currentDefault.template.version) &&
          !customLookChoices.some(({ template }) => `${template.id}@${template.version}` === currentDefaultKey) &&
          <option value={currentDefaultKey}>{currentDefault.template.name} (pinned)</option>}
        {customLookChoices.map(({ template }) => <option key={template.id} value={`${template.id}@${template.version}`}>{template.name}</option>)}
        {looksLoading && <option disabled>Reading saved looks…</option>}
        {TEMPLATE_CATALOG.map(({ id }) => {
          const template = getBuiltinTemplate(id);
          if (!template) return null;
          const key = `${template.id}@${template.version}`;
          return key !== collectionDefaultKey ? <option key={id} value={key}>{template.name}</option> : null;
        })}
      </select></label>}
      {editable && defaultChoice !== null && defaultChoice !== currentDefaultKey && <><button disabled={busy || saving || Boolean(defaultError)} onClick={() => void keepDefault()}>{saving ? "Saving…" : "Keep default"}</button><button disabled={saving} onClick={() => setDefaultChoice(null)}>Cancel default</button></>}
      {editable && <label>Folder design <select aria-label="Folder design" disabled={busy || loading || saving} value={draft?.id ?? ""} onChange={(event) => { draftBase.current = view; setDraft(FOLDER_PRESETS.find((template) => template.id === event.target.value) ?? null); }}>
        <option value="">{folderCollectionTemplate(view)?.name || "Standard view"}</option>
        {draft && !FOLDER_PRESETS.some(template => template.id === draft.id) && <option value={draft.id}>{draft.name}</option>}
        {FOLDER_PRESETS.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
      </select></label>}
      {editable && <><input type="file" ref={portableInput} accept=".json,application/json" hidden onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void openPortableDesign(file);
      }} /><button type="button" disabled={busy || loading || saving} onClick={() => portableInput.current?.click()}>Import design</button></>}
      {!draft && view && <button type="button" disabled={busy || loading || saving} onClick={() => downloadDesign(view.template)}>Export design</button>}
      {editable && draft && <><button disabled={busy || saving} onClick={() => void keep()}>{saving ? "Saving…" : "Keep folder design"}</button><button disabled={saving} onClick={() => setDraft(null)}>Cancel preview</button></>}
      {!draft && view && <><button disabled={busy || saving} onClick={() => onOpen(view.path)}>Open design file</button>{onCustomize && <button disabled={busy || saving} onClick={() => onCustomize(view.path)}>Customize folder</button>}</>}
      {!draft && onCloseDesign && <button disabled={saving} onClick={onCloseDesign}>Done</button>}
    </div>}
    {designOpen && view && !draft && <p>Exported designs include the names, labels, choices, and help text you wrote. Review these before sharing.</p>}
    {designOpen && editable && draft && <p role="status">Previewing {draft.name}. Keeping this design changes only the folder’s design file.</p>}
    {(error || defaultError) && <p role="alert">{error || defaultError} Your files remain available below.</p>}
    {!draft && editable && newDecision && onCreateDecision && <button className="vault-new-decision"
      type="button" disabled={busy || saving || loading} onClick={() => onCreateDecision(newDecision)}>New decision</button>}
    {displayTemplate && onOpenFolder && Boolean(childFolders?.length) && <section aria-label="Child folders">
      <ul className="vault-child-folders">{childFolders?.map(path => <li key={path}>
        <button type="button" disabled={busy || saving} onClick={() => onOpenFolder(path)}>
          <span aria-hidden="true" className="vault-tree-folder-icon" />{path.split("/").at(-1)}
        </button>
      </li>)}</ul>
    </section>}
    {hasQuery && !query && <p role="status">{loading ? "Reading matching records…" : "Connect or open this query in the web workspace to see matching records."}</p>}
    {query?.incomplete && <p role="status">Showing some matching records.</p>}
    <VaultDocumentGrid standardBoard={view && !draft && isStandardAgentBoard(savedTemplate) ? {
      ...(!hasQuery ? { adoptViewHash: view.hash } : query?.viewHash === view.hash && (!folder || destinationId) ? {
        adoptViewHash: view.hash, queryBoard: { folderPath: folder, folderId: destinationId },
      } : {}),
    } : undefined} queryItemIds={hasQuery ? query?.itemIds ?? [] : undefined} readOnly={!editable} key={`${listing.root}:${folder}`} listing={listing} folder={folder} childFolders={childFolders} onOpenFolder={onOpenFolder} busy={busy || saving} onOpen={onOpen} onEditNote={editable ? onEditNote : undefined} onCreateNote={editable ? onCreateNote : undefined} onCreateCard={editable ? onCreateCard : undefined} onQuickSaveBookmark={editable ? onQuickSaveBookmark : undefined} onAskBookmarkAgent={onAskBookmarkAgent} onAskGalleryAgent={onAskGalleryAgent} preferredBookmarkPath={preferredBookmarkPath} folderTemplate={displayTemplate} excludedPath={view?.path} galleryCommentsAccess={galleryCommentsAccess} onMoveBoardCard={draft ? undefined : onMoveBoardCard} decisionActions={draft ? undefined : decisionActions}
      emptyMessage={hasQuery ? query ? "No matching records." : "" : editable ? "This folder has no documents yet." : "No shared files in this folder."} />
  </section>;
}

function initialRecordView(view: FolderView | null) {
  try {
    const query = readFolderRecordQuery(view?.document.content.fields[FOLDER_RECORD_QUERY_FIELD]);
    const collection = view?.template.collection;
    const renderLayout = collection?.views.find(item => item.id === collection.defaultView)?.layout ?? collection?.layout;
    const layout = view?.template.id === defaultAgentFolderView("gallery").id ? "gallery"
      : view?.template.id === defaultAgentFolderView("reader").id ? "reader" : renderLayout === "board" ? "board" : "list";
    return query ? { query, layout } as const : undefined;
  } catch { return undefined; }
}
