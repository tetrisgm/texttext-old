import Foundation

/// Closed wire-operation inventory. Routing is selected before initializing a
/// handler; its existing account, root, revision and cancellation guards remain
/// authoritative inside that handler.
enum LocalVaultBridgeOperation: String, CaseIterable {
    case accountRead
    case acknowledgeConflictArchive
    case activityChange
    case activityList
    case adoptBoardStatus
    case agentCancel
    case agentConnect
    case agentDisconnect
    case agentProposalResult
    case agentSend
    case agentStatus
    case binaryManifest
    case binaryPatch
    case binaryRead
    case cancelUncapturedDeletion
    case captureRecoveryBegin
    case captureRecoveryCheckpoint
    case captureRecoveryRead
    case captureRecoveryDiscard
    case cleanHostedRevision
    case collaborationCancel
    case collaborationCheckpoint
    case collaborationClose
    case collaborationConfig
    case collaborationPendingReplay
    case collaborationOpen
    case collaborationPush
    case collaborationRead
    case collaborationRecover
    case commentsAdd
    case commentsRead
    case commentsResolve
    case connect
    case connection
    case create
    case createFolder
    case createFolderIntroduction
    case decisionHistory
    case delete
    case extractArticle
    case feedChildren
    case feedDiscover
    case feedDismiss
    case feedEntry
    case feedKeep
    case feedOpmlExport
    case feedOpmlImport
    case feedRead
    case finderSelection
    case folderMoveReview
    case folderQuery
    case folderRenameRead
    case folderSyncMoveRead
    case folderTrash
    case folderTrashPreview
    case folderTrashRestore
    case folderViews
    case `import`
    case importPack
    case keepSavedFileMoveNames
    case keptFeedEntries
    case list
    case localFolderIntroductionIdentity
    case notebookInstructionsRead
    case notebookInstructionsSave
    case notebookList
    case notebookMemorySave
    case open
    case openWeb
    case personalReadList
    case personalReadSet
    case presenceJoin
    case presenceLeave
    case presenceRead
    case presenceUpdate
    case preview
    case promotePage
    case publicationRead
    case publicationSet
    case read
    case readFeedEntries
    case recovery
    case recoveryAssetRead
    case recoveryList
    case recoveryRead
    case rename
    case replacementRead
    case resolveFolderRename
    case resolveFolderSyncMove
    case resolveItemId
    case resolveMove
    case resolveReplacement
    case retrySavedFileMove
    case reviewConflictArchive
    case saveRecordView
    case savedFileMoveRead
    case search
    case settings
    case shareInvite
    case shareList
    case shareRevoke
    case shareRole
    case sidebarTitles
    case signIn
    case signOut
    case stopAgentPassage
    case supersedeDecision
    case sync
    case template
    case trashList
    case trashReconcile
    case trashRestore
    case workspaceAccess
    case workspaceOpen
    case workspacesList
    case write

    enum Route: String { case native, hosted, agent, file, syncRecovery }

    func route(connected: Bool, hasRecoveryEngine: Bool) -> Route {
        switch self {
        case .captureRecoveryBegin, .captureRecoveryCheckpoint, .captureRecoveryRead, .captureRecoveryDiscard, .connect, .connection, .extractArticle, .finderSelection, .`import`, .open, .openWeb, .recovery, .settings, .signIn, .signOut, .sync, .trashReconcile, .workspaceOpen, .workspacesList: return .native
        case .accountRead, .activityChange, .activityList, .adoptBoardStatus, .binaryManifest, .binaryPatch, .binaryRead, .cleanHostedRevision, .collaborationCancel, .collaborationCheckpoint, .collaborationClose, .collaborationConfig, .collaborationOpen, .collaborationPendingReplay, .collaborationPush, .collaborationRead, .collaborationRecover, .commentsAdd, .commentsRead, .commentsResolve, .decisionHistory, .feedChildren, .feedDiscover, .feedDismiss, .feedEntry, .feedKeep, .feedOpmlExport, .feedOpmlImport, .feedRead, .folderMoveReview, .folderQuery, .folderTrash, .folderTrashPreview, .folderTrashRestore, .notebookInstructionsRead, .notebookInstructionsSave, .notebookList, .notebookMemorySave, .personalReadList, .personalReadSet, .presenceJoin, .presenceLeave, .presenceRead, .presenceUpdate, .publicationRead, .publicationSet, .saveRecordView, .shareInvite, .shareList, .shareRevoke, .shareRole, .stopAgentPassage, .supersedeDecision, .trashList, .trashRestore, .workspaceAccess: return .hosted
        case .agentCancel, .agentConnect, .agentDisconnect, .agentProposalResult, .agentSend, .agentStatus: return .agent
        case .acknowledgeConflictArchive, .folderSyncMoveRead, .keepSavedFileMoveNames, .resolveFolderSyncMove, .retrySavedFileMove, .reviewConflictArchive, .savedFileMoveRead: return .syncRecovery
        case .cancelUncapturedDeletion, .create, .delete, .folderRenameRead, .folderViews, .importPack, .keptFeedEntries, .list, .localFolderIntroductionIdentity, .preview, .read, .readFeedEntries, .recoveryAssetRead, .recoveryRead, .rename, .replacementRead, .resolveFolderRename, .resolveItemId, .resolveMove, .resolveReplacement, .search, .sidebarTitles, .template, .write: return .file
        case .createFolder, .createFolderIntroduction, .promotePage: return connected ? .hosted : .file
        case .recoveryList: return hasRecoveryEngine ? .syncRecovery : .file
        }
    }
}
