import { useMemo } from "react";
import type { CollectionRenderSpec, TemplateDefinition } from "@/lib/presentation/schema";
import type { DecisionActions } from "./DecisionHistory";
import type { BoardMove, BoardMoveOutcome } from "./board-move";
import { FolderPresentation } from "./FolderPresentation";
import type { VaultListing } from "./bridge";
import { VaultDocumentGrid } from "./VaultDocumentGrid";
import type { NoteColor } from "@/lib/note-colors";
import type { GalleryCommentsAccess } from "./VaultGalleryLightbox";
import { folderForItem } from "./folders";
import { folderPageFor } from "./folder-page";
import { FolderPageIntroduction } from "./FolderPageIntroduction";
export function WorkspaceOverview({ listing, folder, busy, canCreate = true, sharedView = false, canReadFolderDesign = false, designOpen = false, onOpen, onEditNote, onCreateNote, onCreateCard, onQuickSaveBookmark, onAskBookmarkAgent, onAskGalleryAgent, onCustomize, onCloseDesign, runFolderDefaultSave, preferredBookmarkPath, galleryCommentsAccess, onMoveBoardCard, decisionActions, onCreateDecision, onOpenFolder, folders, onSurface }: {
  listing: VaultListing; folder: string; busy: boolean; canCreate?: boolean; sharedView?: boolean; canReadFolderDesign?: boolean;
  designOpen?: boolean; preferredBookmarkPath?: string; galleryCommentsAccess?: GalleryCommentsAccess;
  onMoveBoardCard?: (move: BoardMove) => Promise<BoardMoveOutcome>;
  decisionActions?: DecisionActions;
  onCreateDecision?: (template: TemplateDefinition) => void;
  onOpen: (path: string) => void;
  onEditNote?: (path: string) => void;

  onCreateNote?: (pastedText?: string) => void;
  onOpenFolder?: (folder: string) => void;
  folders: readonly string[];
  onSurface?: (surface: CollectionRenderSpec["surface"]) => void;
  onCreateCard?: (title: string, body: string, tags: string[], images: File[], color: NoteColor, onCreated: () => void, icon?: string, parents?: string[]) => void;
  onQuickSaveBookmark?: (address: string) => Promise<void>;
  onAskBookmarkAgent?: (path: string, question: string) => void; onAskGalleryAgent?: (path: string, task: string, imageAssetId?: string) => void;
  onCustomize?: (path: string) => void;
  onCloseDesign?: () => void;
  runFolderDefaultSave?: (save: () => Promise<void>) => Promise<void>;
}) {
  const children = folders.filter(path => folderForItem(path) === folder);
  const page = useMemo(() => folderPageFor(listing.items, folder), [listing.items, folder]);
  const childrenListing = useMemo(() => page ? { ...listing, items: listing.items.filter(item => item.path !== page.path) } : listing,
    [listing, page]);
  return <div className="vault-overview">
    {page && <FolderPageIntroduction key={JSON.stringify([listing.root, page.path, page.metadataRevision])} page={page} busy={busy} onOpen={onOpen} />}
    {onOpenFolder && children.length > 0 && <section aria-label="Child folders">
      <ul className="vault-child-folders">{children.map(path => <li key={path}>
        <button type="button" disabled={busy} onClick={() => onOpenFolder(path)}>
          <span aria-hidden="true" className="vault-tree-folder-icon" />{path.split("/").at(-1)}
        </button>
      </li>)}</ul>
    </section>}
    {sharedView && !canReadFolderDesign ? <VaultDocumentGrid key={`${listing.root}:${folder}`} listing={childrenListing} folder={folder} busy={busy} onOpen={onOpen} onEditNote={onEditNote} onCreateNote={canCreate ? onCreateNote : undefined} onCreateCard={canCreate ? onCreateCard : undefined} onQuickSaveBookmark={canCreate ? onQuickSaveBookmark : undefined} onAskBookmarkAgent={onAskBookmarkAgent} onAskGalleryAgent={onAskGalleryAgent} preferredBookmarkPath={preferredBookmarkPath} galleryCommentsAccess={galleryCommentsAccess} emptyMessage="No shared files in this folder." /> :
      <FolderPresentation onSurface={onSurface} key={`${listing.root}:${folder}`} listing={childrenListing} folder={folder} busy={busy} editable={canCreate}
        designOpen={designOpen} onOpen={onOpen} onEditNote={onEditNote} onCreateNote={canCreate ? onCreateNote : undefined} onCreateCard={canCreate ? onCreateCard : undefined} onQuickSaveBookmark={canCreate ? onQuickSaveBookmark : undefined} onAskBookmarkAgent={onAskBookmarkAgent} onAskGalleryAgent={onAskGalleryAgent} onCustomize={onCustomize} onCloseDesign={onCloseDesign} runFolderDefaultSave={runFolderDefaultSave} preferredBookmarkPath={preferredBookmarkPath} galleryCommentsAccess={galleryCommentsAccess} onMoveBoardCard={!sharedView || canCreate ? onMoveBoardCard : undefined} decisionActions={decisionActions} onCreateDecision={onCreateDecision} />}
  </div>;
}
