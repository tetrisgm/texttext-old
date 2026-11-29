import type { TemplateDefinition } from "@/lib/presentation/schema";
import type { DecisionActions } from "./DecisionHistory";
import type { BoardMove, BoardMoveOutcome } from "./board-move";
import { FolderPresentation } from "./FolderPresentation";
import type { VaultListing } from "./bridge";
import { VaultDocumentGrid } from "./VaultDocumentGrid";
import type { NoteColor } from "@/lib/note-colors";
import type { GalleryCommentsAccess } from "./VaultGalleryLightbox";
import { WorkspaceStart } from "./WorkspaceStart";
export function WorkspaceOverview({ listing, folder, busy, canCreate = true, sharedView = false, canReadFolderDesign = false, designOpen = false, onOpen, onEditNote, onRevealBookmark, onCreateNote, onCreateCard, onQuickSaveBookmark, onAskBookmarkAgent, onAskGalleryAgent, onCustomize, onCloseDesign, runFolderDefaultSave, preferredBookmarkPath, galleryCommentsAccess, onMoveBoardCard, decisionActions, onCreateDecision, onOpenFolder, onCreateNotebook, connectHref, onNotebookLabels }: {
  listing: VaultListing; folder: string; busy: boolean; canCreate?: boolean; sharedView?: boolean; canReadFolderDesign?: boolean;
  designOpen?: boolean; preferredBookmarkPath?: string; galleryCommentsAccess?: GalleryCommentsAccess;
  onMoveBoardCard?: (move: BoardMove) => Promise<BoardMoveOutcome>;
  decisionActions?: DecisionActions;
  onCreateDecision?: (template: TemplateDefinition) => void;
  onOpen: (path: string) => void;
  onEditNote?: (path: string) => void;
  onRevealBookmark?: (path: string) => void;
  onCreateNote?: (pastedText?: string) => void;
  onOpenFolder?: (folder: string) => void;
  onCreateNotebook?: (folder: string, title: string) => Promise<void>;
  connectHref?: string;
  onNotebookLabels?: (root: string, labels: Record<string, string>) => void;
  onCreateCard?: (title: string, body: string, tags: string[], images: File[], color: NoteColor, onCreated: () => void, icon?: string, parents?: string[]) => void;
  onQuickSaveBookmark?: (address: string) => Promise<void>;
  onAskBookmarkAgent?: (path: string, question: string) => void; onAskGalleryAgent?: (path: string, task: string, imageAssetId?: string) => void;
  onCustomize?: (path: string) => void;
  onCloseDesign?: () => void;
  runFolderDefaultSave?: (save: () => Promise<void>) => Promise<void>;
}) {
  const showStart = !folder.trim() && !sharedView && !designOpen && canCreate && onCreateNote && onOpenFolder && onCreateNotebook;
  const emptyStart = showStart && !listing.items.length && !listing.folders?.length;
  return <div className={`vault-overview${folder === "Gallery" ? " vault-gallery-overview" : ""}`}>
    {showStart && <WorkspaceStart listing={listing} busy={busy} onNote={() => onCreateNote()} onCreateNotebook={onCreateNotebook} onOpenFolder={onOpenFolder} onOpen={onOpen} connectHref={connectHref} onNotebookLabels={onNotebookLabels} />}
    {emptyStart ? null : sharedView && !canReadFolderDesign ? <VaultDocumentGrid key={`${listing.root}:${folder}`} listing={listing} folder={folder} busy={busy} onOpen={onOpen} onEditNote={onEditNote} canUsePersonalBookmarks={false} onCreateNote={canCreate ? onCreateNote : undefined} onCreateCard={canCreate ? onCreateCard : undefined} onQuickSaveBookmark={canCreate ? onQuickSaveBookmark : undefined} onAskBookmarkAgent={onAskBookmarkAgent} onAskGalleryAgent={onAskGalleryAgent} preferredBookmarkPath={preferredBookmarkPath} galleryCommentsAccess={galleryCommentsAccess} emptyMessage="No shared files in this folder." /> :
      <FolderPresentation key={`${listing.root}:${folder}`} listing={listing} folder={folder} busy={busy} editable={canCreate}
        designOpen={designOpen} canUsePersonalBookmarks={!sharedView} onOpen={onOpen} onEditNote={onEditNote} onRevealBookmark={onRevealBookmark} onCreateNote={canCreate ? onCreateNote : undefined} onCreateCard={canCreate ? onCreateCard : undefined} onQuickSaveBookmark={canCreate ? onQuickSaveBookmark : undefined} onAskBookmarkAgent={onAskBookmarkAgent} onAskGalleryAgent={onAskGalleryAgent} onCustomize={onCustomize} onCloseDesign={onCloseDesign} runFolderDefaultSave={runFolderDefaultSave} preferredBookmarkPath={preferredBookmarkPath} galleryCommentsAccess={galleryCommentsAccess} onMoveBoardCard={!sharedView || canCreate ? onMoveBoardCard : undefined} decisionActions={decisionActions} onCreateDecision={onCreateDecision} />}
  </div>;
}
