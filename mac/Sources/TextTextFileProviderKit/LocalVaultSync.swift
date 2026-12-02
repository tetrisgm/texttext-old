import Foundation
import ZIPFoundation
import TextTextWorkspaceCore

private func writeVaultSyncJournal(_ data: Data, to url: URL) throws {
    try data.write(to: url, options: .atomic)
    let handle = try FileHandle(forWritingTo: url)
    try handle.synchronize()
    try handle.close()
}

private func writeVaultRecovery(_ data: Data, to url: URL) throws {
    guard url.standardizedFileURL.resolvingSymlinksInPath() == url.standardizedFileURL else {
        throw LocalVaultSyncFailure.invalidResponse
    }
    if FileManager.default.fileExists(atPath: url.path) {
        guard try StableFileSnapshot.read(url) == data else { throw LocalVaultSyncFailure.invalidResponse }
    } else {
        // Recovery is immutable. A partial or externally changed copy must be
        // reviewed rather than silently overwritten on a later retry.
        try data.write(to: url, options: .withoutOverwriting)
    }
    let handle = try FileHandle(forWritingTo: url)
    try handle.synchronize(); try handle.close()
}

public struct LocalVaultSyncBinding: Codable, Sendable, Equatable {
    public let origin: URL
    public let workspaceId: String
    public init(origin: URL, workspaceId: String) throws {
        try Self.validate(origin: origin, workspaceId: workspaceId)
        self.origin = origin; self.workspaceId = workspaceId
    }
    static func validate(origin: URL, workspaceId: String) throws {
        let loopback = ["localhost", "127.0.0.1", "::1"].contains(origin.host ?? "")
        guard origin.scheme == "https" || (origin.scheme == "http" && loopback),
              origin.host != nil, origin.user == nil, origin.password == nil,
              origin.query == nil, origin.fragment == nil,
              origin.path.isEmpty || origin.path == "/",
              !workspaceId.isEmpty, workspaceId.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil
        else { throw LocalVaultSyncFailure.invalidBinding }
    }
}

public struct LocalVaultCatalogIssue: Sendable, Equatable {
    public let path: String
    public let reason: String
    public init(path: String, reason: String = "nonportable-name") { self.path = path; self.reason = reason }
}

public struct LocalVaultSyncReport: Sendable {
    public var catalogIssues: [LocalVaultCatalogIssue] = []
    public var uploaded = 0
    public var downloaded = 0
    public var movedPendingReplay = false
    public var conflicts: [String] = []
    public var attentionPaths: Set<String> = []
    public var errors: [String] = []
    public var failureOutcomes: [LocalVaultMirrorScheduleOutcome] = []
    public var hasMore = false
    /// Number of identities beyond the completed page, excluding retry debt.
    public var unvisitedItemCount = 0
    mutating func failed(_ error: Error, message: String, path: String? = nil) throws {
        try Task.checkCancellation()
        let outcome = LocalVaultMirrorScheduleOutcome.failure(error)
        if outcome == .authRequired { throw error }
        if error is CancellationError { throw error }
        failureOutcomes.append(outcome); errors.append(message)
        if let path { attentionPaths.insert(path) }
    }
    public init() {}
}

public struct LocalVaultSavedFileMoveEntry: Codable, Sendable {
    public let id: String, itemId: String, sourcePath: String, destinationPath: String
    public let requestHash: String?, state: String, localPath: String?, remotePath: String?, inspection: String?
    public let retryAllowed: Bool, keepNamesAllowed: Bool
    public let blockedReason: String?
    private enum CodingKeys: String, CodingKey { case id, itemId, sourcePath, destinationPath, requestHash, state, localPath, remotePath, inspection, retryAllowed, keepNamesAllowed, blockedReason }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id); try c.encode(itemId, forKey: .itemId)
        try c.encode(sourcePath, forKey: .sourcePath); try c.encode(destinationPath, forKey: .destinationPath)
        try c.encode(state, forKey: .state); try c.encode(retryAllowed, forKey: .retryAllowed); try c.encode(keepNamesAllowed, forKey: .keepNamesAllowed)
        if let requestHash { try c.encode(requestHash, forKey: .requestHash) } else { try c.encodeNil(forKey: .requestHash) }
        if let localPath { try c.encode(localPath, forKey: .localPath) } else { try c.encodeNil(forKey: .localPath) }
        if let remotePath { try c.encode(remotePath, forKey: .remotePath) } else { try c.encodeNil(forKey: .remotePath) }
        if let inspection { try c.encode(inspection, forKey: .inspection) } else { try c.encodeNil(forKey: .inspection) }
        if let blockedReason { try c.encode(blockedReason, forKey: .blockedReason) } else { try c.encodeNil(forKey: .blockedReason) }
    }
}
public struct LocalVaultSavedFileMoveList: Codable, Sendable {
    public let entries: [LocalVaultSavedFileMoveEntry]
    public let truncated: Bool
}

/// Each pass is sequential and bounded. A journal entry and its exact bytes are
/// durable before upload, so an interrupted request reuses its operation ID.
public actor LocalVaultSync {
    private struct Baseline: Codable, Equatable {
        var path: String
        var revision: String
        var localHash: String
    }
    private struct Pending: Codable, Equatable {
        var itemId: String
        var path: String
        var hash: String
        var baseRevision: String?
        var operationId: String
        var action: String? = nil
        var newPath: String? = nil
        var nativeEditor: Bool? = nil
        var lifecycle: String? = nil
        var originMarkerHash: String? = nil
    }
    private struct Conflict: Codable, Equatable {
        var localHash: String
        var remoteRevision: String
        var paths: [String]
        var remotePath: String? = nil
    }
    private struct ArchivedConflict: Codable, Equatable {
        let id: String
        let path: String
        let hash: String
        let baselineHash: String
        let remoteRevision: String
        let remoteLifecycle: String?
        var formerDeletionRevision: String? = nil
        let location: String
        let fingerprints: [StableFileSnapshot.Fingerprint]
    }
    public struct ConflictArchiveReview: Codable, Sendable {
        public let revision: String
        public let paths: [String]
        public let ineligible: Int
        public let individualPaths: [String]
        public let reDeletedPaths: [String]
    }
    private struct BinaryPending: Codable, Equatable {
        var itemId: String
        var path: String
        var entryPath: String
        var expectedHash: String?
        var lifecycle: String?
        var payloadHash: String?
        var operationId: String
        var conflicted: Bool = false
    }
    private struct State: Codable {
        var version: Int? = 1
        var binding: LocalVaultSyncBinding
        var accountId: String? = nil
        var baselines: [String: Baseline] = [:]
        var outbox: [String: Pending] = [:]
        var conflicts: [String: Conflict] = [:]
        var archivedConflicts: [String: ArchivedConflict]? = nil
        var cursor = 0
        var identities: [String: String]? = nil
        var sharedDownloads: [String: Bool]? = nil
        var lifecycles: [String: String]? = nil
        var managedFolders: [String]? = nil
        var folderCaseBaseline: LocalVaultFolderCaseSync.Baseline? = nil
        var folderCaseCommand: LocalVaultFolderCaseSync.Command? = nil
        // Optional for journals written by earlier app versions.
        var binaryBaselines: [String: [String: String]]? = nil
        // A collaboration checkpoint may advance the document revision before
        // its binary entries have been fetched on this device.
        var binaryRevisions: [String: String]? = nil
        var binaryOutbox: [String: BinaryPending]? = nil
        var sharedRenames: [String: LocalVaultSharedRename.Record]? = nil
    }
    public nonisolated let accountId: String?
    private let root: URL
    private let accountWriterLease: LocalVaultAccountWriterLease
    private let directory: URL
    private let transport: any LocalVaultSyncTransport
    private let mirrorPolicy: LocalVaultMirrorPolicy?
    private let editOrigins: LocalVaultEditOriginJournal
    private var state: State
    // Per-pass observations only. Raw server authority and durable journals are never filtered.
    private var catalogHeldPrefixes: Set<String> = []
    private var catalogHeldIDs: Set<String> = []
    private var catalogObservedFolders: Set<String> = []
    private func readSyncManifest() async throws -> [LocalVaultRemoteItem] {
        let manifest = try await transport.manifest()
        if !catalogHeldPrefixes.isEmpty {
            let folders = await transport.folders()
            let authoritative = await transport.authoritativeFolders()
            guard Set(folders + (authoritative ?? [])) == catalogObservedFolders else { throw LocalVaultSyncFailure.changed }
            var ids = Set<String>(), paths = Set<String>()
            for item in manifest {
                guard ids.insert(item.itemId).inserted else { throw LocalVaultSyncFailure.invalidResponse }
                if !item.isDeleted, !paths.insert(item.relativePath).inserted { throw LocalVaultSyncFailure.invalidResponse }
                // A newly affected identity requires a new complete scope observation.
                if catalogHolds(item.relativePath), !catalogHeldIDs.contains(item.itemId) { throw LocalVaultSyncFailure.changed }
                if !catalogHeldIDs.contains(item.itemId) { _ = try LocalVaultDocumentStore(root: root).url(for: item.relativePath) }
            }
        }
        return manifest
    }
    private static func portableCatalogKey(_ path: String) -> String {
        path.split(separator: "/", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " ")).precomposedStringWithCanonicalMapping.lowercased() }.joined(separator: "/")
    }
    private func catalogHolds(_ path: String) -> Bool {
        let key = Self.portableCatalogKey(path)
        return catalogHeldPrefixes.contains { key == $0 || key.hasPrefix($0 + "/") }
    }
    private func observeCatalog(_ manifest: [LocalVaultRemoteItem], report: inout LocalVaultSyncReport) async throws -> [String] {
        let folders = await transport.folders()
        let authoritative = await transport.authoritativeFolders()
        let raw = Array(Set(folders + (authoritative ?? []))).sorted()
        guard folders.count <= 20_000, (authoritative?.count ?? 0) <= 20_000 else { throw LocalVaultSyncFailure.invalidResponse }
        catalogObservedFolders = Set(raw)
        let store = LocalVaultDocumentStore(root: root)
        var valid: [String] = []
        for path in raw {
            let parts = path.split(separator: "/", omittingEmptySubsequences: false)
            if parts.contains(where: { $0.hasSuffix(" ") }) {
                // Only a structurally ordinary suffix-space name is localizable. Traversal,
                // hidden/recovery paths, reserved package ancestors and other errors still stop.
                guard !parts.isEmpty, path.utf8.count <= 1024,
                    parts.allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") && !$0.contains("\\") && !$0.contains(":") && !$0.hasSuffix(".") && !$0.lowercased().hasSuffix(".textpack") }) else { throw LocalVaultDocumentStore.Failure.invalidPath }
                let key = Self.portableCatalogKey(path)
                try store.validateFolderCatalog([key])
                let firstInvalid = parts.firstIndex(where: { $0.hasSuffix(" ") })!
                catalogHeldPrefixes.insert(key.split(separator: "/").prefix(firstInvalid + 1).joined(separator: "/"))
                let warning = "Folder \(String(reflecting: path)) has a nonportable name. Its files are held; unrelated files continue syncing."
                if !report.errors.contains(warning) { report.errors.append(warning) }
                let issue = LocalVaultCatalogIssue(path: path)
                if !report.catalogIssues.contains(issue) { report.catalogIssues.append(issue) }
            } else { valid.append(path) }
        }
        try store.validateFolderCatalog(valid)
        var ids = Set<String>(), paths = Set<String>()
        for item in manifest {
            guard ids.insert(item.itemId).inserted else { throw LocalVaultSyncFailure.invalidResponse }
            if !item.isDeleted, !paths.insert(item.relativePath).inserted { throw LocalVaultSyncFailure.invalidResponse }
            if catalogHolds(item.relativePath) { catalogHeldIDs.insert(item.itemId) }
            else { _ = try store.url(for: item.relativePath) }
        }
        if !catalogHeldPrefixes.isEmpty {
            // A deferred topology command still owns every item in its transaction.
            // Also fence locally changed folder identities until the complete catalog
            // can safely authorize their propagation; do not turn them into item moves.
            if state.folderCaseBaseline != nil || state.folderCaseCommand != nil { try verifyFolderCaseOwner() }
            for item in state.folderCaseCommand?.request.items ?? [] { catalogHeldIDs.insert(item.itemId) }
            for identity in state.folderCaseBaseline?.identities ?? [] {
                if let destination = try LocalVaultFolderCaseSync.changed(root: root, identity: identity) {
                    catalogHeldPrefixes.insert(Self.portableCatalogKey(identity.path))
                    catalogHeldPrefixes.insert(Self.portableCatalogKey(destination))
                }
            }
            for item in manifest where catalogHolds(item.relativePath) { catalogHeldIDs.insert(item.itemId) }
            func hold(_ id: String, _ paths: [String]) { if paths.contains(where: catalogHolds) { catalogHeldIDs.insert(id) } }
            for (id, value) in state.baselines { hold(id, [value.path]) }
            for (id, value) in state.outbox { hold(id, [value.path] + (value.newPath.map { [$0] } ?? [])) }
            for (id, value) in state.binaryOutbox ?? [:] { hold(id, [value.path]) }
            for (id, value) in state.conflicts { hold(id, value.paths + (value.remotePath.map { [$0] } ?? [])) }
            for (path, id) in state.identities ?? [:] { hold(id, [path]) }
            for (id, value) in state.sharedRenames ?? [:] {
                hold(id, [value.request.source, value.request.destination] + (value.resolution.map { [$0.localPath, $0.remotePath] } ?? []))
            }
            // Unknown local identity cannot be guessed from an old path cache. The
            // metadata reader does not recover work; invalid/unreadable paths refuse.
            for path in try store.generationPaths() where catalogHolds(path) {
                let document = try store.generationMetadata(path: path)
                guard let id = MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId else { throw LocalVaultSyncFailure.invalidResponse }
                catalogHeldIDs.insert(id)
            }
        }
        generationHeldIDs.formUnion(catalogHeldIDs)
        return folders.filter { !catalogHolds($0) }
    }
    private var running = false
    private var deferredQueuedUploads: Set<String> = []
    private var generationReadonlyIDs: Set<String> = []
    private var generationHeldIDs: Set<String> = []
    private enum QueuedUploadPathFailure: Error { case changedDurableState }
    private weak var workspaceWriter: LocalVaultDocumentLease?
    private struct SharedSession { var token: String; var path: String; var hash: String; let lease: LocalVaultDocumentLease; let workspaceLease: LocalVaultDocumentLease; var retired = false }
    private var sharedSessions: [String: SharedSession] = [:]
    private struct SavedMoveInspection {
        let operationId: String, requestHash: String, stateHash: String
        let localPath: String?, localHash: String?, checkpointHash: String?, liveHash: String?, deletion: Data?
        let remote: LocalVaultRemoteItem?
        let permission: Bool
        let protection: LocalVaultSharedEditingStore.ProtectionSnapshot
    }
    private var savedMoveInspections: [String: SavedMoveInspection] = [:]
    private var sharedStore: LocalVaultSharedEditingStore { LocalVaultSharedEditingStore(root: root, accountId: accountId) }

    public init(root: URL, binding: LocalVaultSyncBinding, transport: any LocalVaultSyncTransport, accountId: String? = nil, mirrorPolicy: LocalVaultMirrorPolicy? = nil) throws {
        if let accountId { _ = try LocalVaultAccountIdentity.validate(accountId) }
        self.accountId = accountId
        let canonicalRoot = root.standardizedFileURL.resolvingSymlinksInPath()
        accountWriterLease = try LocalVaultAccountWriterLease(root: canonicalRoot)
        try LocalVaultAccountRootOwnership.requireNoAdoption(root: canonicalRoot)
        try LocalVaultDeviceState.migrate(root: canonicalRoot)
        self.root = canonicalRoot
        self.directory = LocalVaultDeviceState.directory(root: canonicalRoot).appendingPathComponent("sync", isDirectory: true)
        self.transport = transport
        self.mirrorPolicy = mirrorPolicy
        self.editOrigins = LocalVaultEditOriginJournal(root: self.root)
        guard directory.resolvingSymlinksInPath().path == directory.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
        let stateURL = directory.appendingPathComponent("state.json")
        guard stateURL.resolvingSymlinksInPath().path == stateURL.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
        if FileManager.default.fileExists(atPath: stateURL.path) {
            state = try Self.decodeState(Data(contentsOf: stateURL), root: self.root, binding: binding)
            guard state.accountId == accountId else { throw LocalVaultSharedFailure.account }
        } else {
            let lease = try LocalVaultDocumentLease.workspace(root: canonicalRoot); defer { withExtendedLifetime(lease) {} }
            if FileManager.default.fileExists(atPath: stateURL.path) {
                state = try Self.decodeState(Data(contentsOf: stateURL), root: self.root, binding: binding)
                guard state.accountId == accountId else { throw LocalVaultSharedFailure.account }
            } else {
                state = State(binding: binding, accountId: accountId)
                try FileManager.default.createDirectory(at: directory.appendingPathComponent("outbox"), withIntermediateDirectories: true)
                try writeVaultSyncJournal(JSONEncoder().encode(state), to: stateURL)
            }
        }
    }

    private static func sharedRenameContext(root: URL, binding: LocalVaultSyncBinding, accountId: String?) throws -> LocalVaultSharedRename.Context {
        guard let accountId, try LocalVaultDeviceState.supportsLocalHandoff(root: root) else { throw LocalVaultSharedFailure.account }
        let normalized = try PortableWorkspaceBinding.normalized(binding)
        try LocalVaultAccountRootOwnership.open(root: root, binding: normalized, accountId: accountId)
        return .init(rootHash: TextTextStableDigest.sha256Hex(Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8)),
            scope: .init(origin: normalized.origin.absoluteString, workspaceId: normalized.workspaceId, accountId: accountId))
    }
    private static func validateSharedRenames(_ state: State, root: URL) throws {
        guard let records = state.sharedRenames else { return }
        let context = try sharedRenameContext(root: root, binding: state.binding, accountId: state.accountId)
        let device = LocalVaultDeviceState.directory(root: root)
        let owner = try JSONDecoder().decode(LocalVaultAccountRootOwnership.Owner.self,
            from: StableFileSnapshot.read(device.appendingPathComponent(LocalVaultAccountRootOwnership.fileName), maximumBytes: 4096))
        try RetainedReplacementProfile.verify(root: root, owner: owner) {
            struct Version: Decodable { let version: Int }
            let marker = try JSONDecoder().decode(Version.self, from: StableFileSnapshot.read(device.appendingPathComponent("retained-replacement-profile/profile.json"), maximumBytes: 4096))
            guard (5...6).contains(marker.version), records.values.allSatisfy({ $0.version == 1 || marker.version == 6 }) else { throw LocalVaultSharedRename.Failure.invalid }
            try LocalVaultSharedRename.validateMap(records, rootHash: context.rootHash, scope: context.scope)
        }
    }
    private static func decodeState(_ data: Data, root: URL, binding: LocalVaultSyncBinding) throws -> State {
        try LocalVaultSharedRename.validateStateBytes(data)
        try LocalVaultFolderCaseSync.validateSerializedState(data)
        let state = try JSONDecoder().decode(State.self, from: data)
        try validateSharedRenames(state, root: root)
        guard state.version == nil || state.version == 1 else { throw LocalVaultSyncFailure.invalidResponse }
        guard state.binding == binding else { throw LocalVaultSyncFailure.invalidBinding }
        for pending in state.outbox.values {
            guard UUID(uuidString: pending.operationId) != nil,
                  pending.hash.count == 64, pending.hash.allSatisfy({ $0.isHexDigit }) else {
                throw LocalVaultSyncFailure.invalidResponse
            }
            _ = try LocalVaultDocumentStore(root: root).url(for: pending.path)
            if let newPath = pending.newPath { _ = try LocalVaultDocumentStore(root: root).url(for: newPath) }
        }
        for pending in state.binaryOutbox?.values ?? Dictionary<String, BinaryPending>().values {
            guard UUID(uuidString: pending.operationId) != nil,
                  pending.entryPath.hasPrefix("assets/"),
                  pending.entryPath.utf8.count <= 512,
                  pending.payloadHash == nil || pending.payloadHash!.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                throw LocalVaultSyncFailure.invalidResponse
            }
            _ = try LocalVaultDocumentStore(root: root).url(for: pending.path)
        }
        try LocalVaultFolderCaseSync.validate(root: root, accountId: state.accountId, baseline: state.folderCaseBaseline, command: state.folderCaseCommand)
        return state
    }
    static func validateStateForAdoption(_ data: Data, root: URL, binding: LocalVaultSyncBinding) throws {
        try LocalVaultSharedRename.validateStateBytes(data)
        let saved = try JSONDecoder().decode(State.self, from: data)
        guard try PortableWorkspaceBinding.normalized(saved.binding) == PortableWorkspaceBinding.normalized(binding) else { throw LocalVaultSyncFailure.invalidBinding }
        _ = try decodeState(data, root: root, binding: saved.binding)
    }

    private func workspaceOwnership() throws -> LocalVaultDocumentLease {
        if let workspaceWriter { return workspaceWriter }
        let lease = try LocalVaultDocumentLease.workspace(root: root)
        // Another actor may have advanced the shared cursor while this actor
        // was idle. Reload only after taking ownership and before any mutation.
        let fresh = try Self.decodeState(Data(contentsOf: directory.appendingPathComponent("state.json")), root: root, binding: state.binding)
        guard fresh.accountId == accountId else { throw LocalVaultSharedFailure.account }
        state = fresh; workspaceWriter = lease
        return lease
    }
    public func pendingSharedReplayPaths() throws -> [String] {
        guard let accountId else { return [] }
        try LocalVaultAccountRootOwnership.open(root: root, binding: state.binding, accountId: accountId, existingOnly: true)
        try requireNoFolderCaseTransition()
        return try sharedStore.pendingReplayCheckpoints().compactMap { checkpoint in
            guard sharedSessions[checkpoint.itemId] == nil, canCheckpointText(itemId: checkpoint.itemId, path: checkpoint.path),
                  let file = try? LocalVaultDocumentStore(root: root).generationMetadata(path: checkpoint.path),
                  file.hash == checkpoint.projectedHash,
                  MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId == checkpoint.itemId else { return nil }
            return checkpoint.path
        }
    }

    public func readSharedCheckpoint(itemId: String) throws -> LocalVaultSharedCheckpoint? {
        if requiresGenerationInspection(itemId) { return try generationInspection(itemId).checkpoint }
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        do { return try sharedStore.checkpoint(itemId: itemId) }
        catch LocalVaultSyncFailure.changed { return try sharedStore.checkpoint(itemId: itemId) }
    }
    /// The native relay may attribute only the exact durable local Yjs batch
    /// produced by an active shared editor. A direct file edit has no batch.
    public func isNativeSharedPush(itemId: String, operationId: String, epoch: Int, updates: [String]) throws -> Bool {
        guard let session = sharedSessions[itemId], !session.retired,
              let checkpoint = try readSharedCheckpoint(itemId: itemId), checkpoint.pending,
              checkpoint.retiredReason == nil, checkpoint.path == session.path,
              checkpoint.projectedHash == session.hash, checkpoint.epoch == epoch,
              let journal = try JSONSerialization.jsonObject(with: Data(checkpoint.journal.utf8)) as? [String: Any],
              let batch = journal["batch"] as? [String: Any],
              batch["operationId"] as? String == operationId,
              batch["updates"] as? [String] == updates,
              let current = try? LocalVaultDocumentStore(root: root).readMetadata(path: session.path),
              current.hash == checkpoint.projectedHash,
              MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId else { return false }
        return true
    }
    private func canCheckpointText(itemId: String, path: String) -> Bool {
        guard state.outbox[itemId] == nil else { return false }
        guard let conflict = state.conflicts[itemId] else { return true }
        // A same-entry binary loser is retained under .texttext/conflicts.
        // Its unresolved asset must not fence unrelated Yjs text checkpoints.
        // Full-pack, moved, or restored-item conflicts still block editing.
        guard let pending = state.binaryOutbox?[itemId], pending.conflicted,
              pending.path == path, pending.lifecycle == state.lifecycles?[itemId] else { return false }
        if conflict.remotePath == path { return true }
        guard let record = state.sharedRenames?[itemId], let remotePath = conflict.remotePath,
              let context = try? Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId),
              record.scope == context.scope, record.rootHash == context.rootHash,
              LocalVaultSharedRename.matchesStoppedFacts(record, localPath: path, remotePath: remotePath,
                  localLifecycle: state.lifecycles?[itemId], remoteLifecycle: pending.lifecycle, unique: true) else { return false }
        return true
    }
    public func beginSharedEditing(itemId: String, path: String, expectedHash: String, pendingReplay: Bool = false) throws -> LocalVaultSharedSession {
        do {
            return try openSharedEditing(itemId: itemId, path: path, expectedHash: expectedHash, pendingReplay: pendingReplay)
        } catch RetainedFileReplacement.Failure.unresolved(let lease) where sharedStore.isCaptureLease(lease) {
            // A capture or mirror read temporarily owns the retained files.
            // Shared editing has not published a session, so opening can retry.
            throw LocalVaultSyncFailure.busy
        }
    }

    private func openSharedEditing(itemId: String, path: String, expectedHash: String, pendingReplay: Bool) throws -> LocalVaultSharedSession {
        guard sharedSessions[itemId] == nil else { throw LocalVaultSyncFailure.busy }
        let workspaceLease = try workspaceOwnership()
        try requireNoFolderCaseTransition()
        let lease = try LocalVaultDocumentLease(root: root, itemId: itemId)
        if pendingReplay {
            guard let saved = try sharedStore.checkpoint(itemId: itemId, recoverIntents: false),
                  saved.pending, saved.retiredReason == nil, saved.path == path,
                  saved.projectedHash == expectedHash else { throw LocalVaultSyncFailure.changed }
        }
        try sharedStore.prepareAccount(itemId: itemId, path: path, expectedHash: expectedHash)
        let replayBeforeHash = try sharedStore.pendingIntentBeforeHash(itemId: itemId)
        var checkpoint = try readSharedCheckpoint(itemId: itemId)
        let document = try LocalVaultDocumentStore(root: root).read(path: path)
        let replayedOwnWrite = replayBeforeHash == expectedHash && checkpoint?.projectedHash == document.hash && checkpoint?.path == path && checkpoint?.retiredReason == nil
        guard document.hash == expectedHash || replayedOwnWrite,
              MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId == itemId else { throw LocalVaultSyncFailure.changed }
        if let saved = checkpoint, saved.retiredReason == nil,
           (saved.pending || saved.projectedHash == document.hash), saved.path != path,
           try !RetainedFileMove.exactRelativeExists(root: root, path: saved.path),
           try uniqueSameIdentityPath(itemId: itemId, excluding: saved.path) == path {
            // Reopen may race the separate filename announcement after a
            // clean native rename. An exact clean projection can follow its
            // unique file too; keep the old sync baseline path as naming debt.
            // Pending journals also retain their existing external-edit merge.
            _ = try sharedStore.rebase(itemId: itemId, newPath: path, adoptingExternalChange: saved.projectedHash != document.hash)
            if state.identities == nil { state.identities = [:] }
            state.identities?.removeValue(forKey: saved.path)
            state.identities?[path] = itemId
            try persist()
            checkpoint = try readSharedCheckpoint(itemId: itemId)
        }
        if let saved = checkpoint {
            if saved.retiredReason == nil && (saved.path != path || saved.projectedHash != document.hash) {
                if !saved.pending {
                    if saved.path == path, state.baselines[itemId]?.localHash != document.hash {
                        try retainCleanSharedBaseline(itemId: itemId, checkpoint: saved)
                    }
                    try sharedStore.archive(itemId: itemId); checkpoint = nil
                } else if saved.path != path { throw LocalVaultSyncFailure.changed }
            }
        }
        if checkpoint == nil {
            guard let baseline = state.baselines[itemId], baseline.path == path, baseline.localHash == document.hash else {
                _ = try? stageKnownLocalReplacement(itemId: itemId, path: path, expectedHash: document.hash)
                throw LocalVaultSyncFailure.changed
            }
        }
        if checkpoint?.retiredReason == nil {
            guard canCheckpointText(itemId: itemId, path: path) else { throw LocalVaultSyncFailure.busy }
        }
        let session = SharedSession(token: UUID().uuidString, path: path, hash: document.hash, lease: lease, workspaceLease: workspaceLease)
        if state.binaryBaselines?[itemId] == nil,
           state.baselines[itemId]?.path == path,
           state.baselines[itemId]?.localHash == document.hash {
            if state.binaryBaselines == nil { state.binaryBaselines = [:] }
            state.binaryBaselines?[itemId] = try binaryAssets(path: path).mapValues { TextTextStableDigest.sha256Hex($0) }
            let revision = state.baselines[itemId]?.revision
            if state.binaryRevisions == nil { state.binaryRevisions = [:] }
            state.binaryRevisions?[itemId] = revision
            try persist()
        }
        sharedSessions[itemId] = session
        return LocalVaultSharedSession(sessionToken: session.token, acknowledgedRevision: checkpoint?.acknowledgedRevision ?? state.baselines[itemId]!.revision, document: document, checkpoint: checkpoint)
    }
    public func materializeSharedEditing(sessionToken: String, itemId: String, expectedHash: String, epoch: Int, seq: Int,
        acknowledgedRevision: String, journalGeneration: UInt64, journal: String, pending: Bool,
        markdown: String, documentJSON: String) throws -> LocalVaultSharedMaterialization {
        try requireNoFolderCaseTransition()
        guard var session = sharedSessions[itemId], session.token == sessionToken else { throw LocalVaultSharedFailure.staleSession }
        guard !session.retired else { throw LocalVaultSyncFailure.changed }
        if try followLocalSharedMove(itemId: itemId) { session = sharedSessions[itemId]! }
        if session.hash != expectedHash {
            // A live editor may have reconciled a fresh external file revision.
            // Accept only that exact same-item revision; materialization repeats
            // the CAS before writing its durable intent.
            let fresh = try LocalVaultDocumentStore(root: root).readMetadata(path: session.path)
            guard fresh.hash == expectedHash,
                  MarkdownIdentityCodec.extract(from: fresh.contents.markdown)?.itemId == itemId else { throw LocalVaultSyncFailure.changed }
        }
        guard canCheckpointText(itemId: itemId, path: session.path) else { throw LocalVaultSyncFailure.busy }
        guard var journalObject = try JSONSerialization.jsonObject(with: Data(journal.utf8)) as? [String: Any] else { throw LocalVaultSharedFailure.invalid }
        // The actor owns file location. A browser checkpoint may have been
        // prepared immediately before a remote rename was reconciled.
        let pathChanged = journalObject["relativePath"] as? String != session.path
        journalObject["relativePath"] = session.path
        let rebasedJournal = pathChanged ? String(decoding: try JSONSerialization.data(withJSONObject: journalObject), as: UTF8.self) : journal
        let retirement = journalObject["retired"] as? String
        let checkpoint = LocalVaultSharedCheckpoint(itemId: itemId, path: session.path, projectedHash: expectedHash,
            acknowledgedRevision: acknowledgedRevision, epoch: epoch, seq: seq, journalGeneration: journalGeneration,
            journal: rebasedJournal, pending: pending, retiredReason: retirement)
        do {
            let result = try sharedStore.materialize(checkpoint: checkpoint, expectedHash: expectedHash, markdown: markdown, documentJSON: documentJSON)
            sharedSessions[itemId]?.hash = result.document.hash
            if result.checkpoint.retiredReason != nil { sharedSessions[itemId]?.retired = true }
            return result
        } catch RetainedFileReplacement.Failure.unresolved(let lease) where sharedStore.isCaptureLease(lease) {
            throw LocalVaultSyncFailure.busy
        } catch LocalVaultSyncFailure.changed {
            // Keep the lease for a serialized read/merge/CAS retry. An interrupted
            // durable intent may already have retired its own checkpoint; that
            // protection remains intact in the shared store.
            throw LocalVaultSyncFailure.changed
        }
    }
    public func endSharedEditing(sessionToken: String, itemId: String, retiredReason: String? = nil) throws {
        guard let session = sharedSessions[itemId], session.token == sessionToken else { throw LocalVaultSharedFailure.staleSession }
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        if let retiredReason { _ = try sharedStore.retire(itemId: itemId, reason: retiredReason) }
        sharedSessions.removeValue(forKey: itemId)
        let protected = try sharedProtection(itemId: itemId)
        if !protected, !session.retired, retiredReason == nil {
            _ = try? stageKnownLocalReplacement(itemId: itemId, path: session.path)
        }
    }

    /// An observed same-path replacement can wait in the ordinary outbox before
    /// the next paged scan reaches this item. Only the mirror may send it.
    @discardableResult
    public func queueObservedLocalReplacement(itemId: String, path: String, expectedHash: String) throws -> Bool {
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        return try stageKnownLocalReplacement(itemId: itemId, path: path, expectedHash: expectedHash)
    }

    private func stageKnownLocalReplacement(itemId: String, path: String, expectedHash: String? = nil) throws -> Bool {
        guard sharedSessions[itemId] == nil,
              let baseline = state.baselines[itemId], baseline.path == path,
              state.outbox[itemId] == nil, state.binaryOutbox?[itemId] == nil, state.conflicts[itemId] == nil,
              state.sharedRenames?[itemId] == nil, state.folderCaseCommand == nil,
              try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: itemId) == nil else { return false }
        let store = LocalVaultDocumentStore(root: root)
        guard let current = try? store.generationMetadata(path: path), current.hash != baseline.localHash,
              expectedHash == nil || current.hash == expectedHash,
              MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId,
              try uniqueSameIdentityPath(itemId: itemId, excluding: "") == path,
              try !namingProtection(itemId).protected, try namingCheckpoint(itemId) == nil else { return false }
        try assertReplacementReadable(itemId: itemId)
        try editOrigins.withLock {
            let bytes = try StableFileSnapshot.read(store.url(for: path), maximumBytes: 64 * 1024 * 1024)
            guard TextTextStableDigest.sha256Hex(bytes) == current.hash else { throw LocalVaultSyncFailure.changed }
            let origin = try editOrigins.nativeSaveHash(path: path)
            _ = try stage(itemId: itemId, path: path, hash: current.hash, base: baseline.revision,
                bytes: bytes, originMarkerHash: origin, replacingSharedProjection: true)
        }
        return true
    }

    public func finishSharedRecovery(sessionToken: String, itemId: String, recoveryPath: String, recoveryHash: String) throws {
        guard let session = sharedSessions[itemId], session.token == sessionToken, recoveryPath != session.path else { throw LocalVaultSharedFailure.staleSession }
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        let store = LocalVaultDocumentStore(root: root), recovered = try store.read(path: recoveryPath)
        guard recovered.hash == recoveryHash, let identity = MarkdownIdentityCodec.extract(from: recovered.contents.markdown)?.itemId,
              identity != itemId else { throw LocalVaultSyncFailure.changed }
        let checkpoint = try readSharedCheckpoint(itemId: itemId)
        let primary = try? store.read(path: session.path)
        if let checkpoint, let primary, primary.hash == checkpoint.projectedHash, primary.path == checkpoint.path {
            state.baselines[itemId] = Baseline(path: primary.path, revision: checkpoint.acknowledgedRevision, localHash: primary.hash)
            if state.sharedDownloads == nil { state.sharedDownloads = [:] }
            state.sharedDownloads?[itemId] = true
            try persist()
        }
        try sharedStore.archive(itemId: itemId)
        sharedSessions.removeValue(forKey: itemId)
        if state.sharedDownloads?[itemId] == true, let checkpoint, let primary,
           let acknowledged = try? store.readRevision(path: primary.path, hash: checkpoint.acknowledgedRevision) {
            let bytes = try Data(contentsOf: root.appendingPathComponent(".texttext/history/" + acknowledged.hash + ".textpack"))
            try install(LocalVaultRemotePack(data: bytes, relativePath: primary.path, revision: acknowledged.hash), itemId: itemId, path: primary.path, expectedLocal: primary.hash)
            state.baselines[itemId] = Baseline(path: primary.path, revision: acknowledged.hash, localHash: acknowledged.hash)
            // Keep the marker: a newer remote epoch must still be fetched when connectivity returns.
            try persist()
        }
    }
    /// The path a live session currently writes to, so an editor whose
    /// checkpoint was refused as changed can read the file where it now lives.
    public func sharedSessionPath(sessionToken: String, itemId: String) -> String? {
        guard let session = sharedSessions[itemId], session.token == sessionToken, !session.retired else { return nil }
        return session.path
    }
#if TEXTTEXT_STRESS_ACTOR
    public struct StressSessionObservation: Equatable, Sendable {
        public let engine: LocalVaultSync
        public let token: String
        public let path: String
        public let accountId: String
        public let fingerprints: [String: String]
        public static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.engine === rhs.engine && lhs.token == rhs.token && lhs.path == rhs.path &&
                lhs.accountId == rhs.accountId && lhs.fingerprints == rhs.fingerprints
        }
    }
    /// Fixed-file readonly inspection. No open, follow, recovery, or directory creation.
    public func stressSessionObservation(sessionToken: String, itemId: String) throws -> StressSessionObservation {
        guard let accountId, let session = sharedSessions[itemId], session.token == sessionToken,
              !session.retired else { throw LocalVaultSharedFailure.invalid }
        try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
        let ownerURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent(LocalVaultAccountRootOwnership.fileName)
        let expected = LocalVaultAccountRootOwnership.Owner(version: 1, binding: try PortableWorkspaceBinding.normalized(state.binding),
            accountId: accountId, rootHash: TextTextStableDigest.sha256Hex(Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8)))
        let owner = try StableFileSnapshot.read(ownerURL, maximumBytes: 4096)
        guard let fields = try JSONSerialization.jsonObject(with: owner) as? [String: Any],
              Set(fields.keys) == ["version", "binding", "accountId", "rootHash"],
              let rawBinding = fields["binding"] as? [String: Any], Set(rawBinding.keys) == ["origin", "workspaceId"] else { throw LocalVaultSharedFailure.invalid }
        var actual = try JSONDecoder().decode(LocalVaultAccountRootOwnership.Owner.self, from: owner)
        let profile = try RetainedReplacementProfile.stressObservation(stateDirectory: ownerURL.deletingLastPathComponent(), owner: actual, expectedRootHash: expected.rootHash)
        guard actual.version == 1 || actual.version == 2 else { throw LocalVaultSharedFailure.invalid }
        actual.version = 1
        guard actual == expected else { throw LocalVaultSharedFailure.account }
        let protection = try sharedStore.stressProtectionSnapshot(itemId: itemId, principalHash: try RetainedReplacementProfile.principalHash(actual))
        guard !protection.protected,
              try StableFileSnapshot.read(ownerURL, maximumBytes: 4096) == owner,
              try RetainedReplacementProfile.stressObservation(stateDirectory: ownerURL.deletingLastPathComponent(), owner: JSONDecoder().decode(LocalVaultAccountRootOwnership.Owner.self, from: owner), expectedRootHash: expected.rootHash) == profile else { throw LocalVaultSharedFailure.invalid }
        var fingerprints = protection.fingerprints
        fingerprints["account-owner.json"] = TextTextStableDigest.sha256Hex(owner)
        for (key, value) in profile { fingerprints["profile/" + key] = value }
        return StressSessionObservation(engine: self, token: session.token, path: session.path, accountId: accountId,
                                        fingerprints: fingerprints)
    }
#endif
    /// The single TextPack, other than `source`, that carries `itemId`. The
    /// index is not consulted: an outside copy or move can leave a path indexed
    /// under another item while its bytes now carry this one, so every listed
    /// file is read on disk. Two or more such files are ambiguous: nil, nothing
    /// is guessed.
    private func uniqueSameIdentityPath(itemId: String, excluding source: String) throws -> String? {
        let store = LocalVaultDocumentStore(root: root)
        func identity(_ path: String) -> String? {
            (try? store.generationMetadata(path: path)).flatMap { MarkdownIdentityCodec.extract(from: $0.contents.markdown)?.itemId }
        }
        var candidates = Set<String>()
        // An external overwrite can change an indexed file's identity. Verify
        // every candidate on disk before assigning ownership of a moved session.
        for path in try store.generationPaths() where path != source && identity(path) == itemId {
            candidates.insert(path)
        }
        guard candidates.count == 1 else { return nil }
        return candidates.first
    }
    /// A shared session whose file was renamed or moved outside TextText
    /// follows the file when exactly one same-identity TextPack exists in the
    /// vault. Unchanged content keeps checkpointing directly; changed content
    /// leaves the retained projection as the base so the editor merges the
    /// external edit in place, exactly as it does without a rename. A closed
    /// session with a pending journal follows the same way so the app can
    /// reopen the file where it now lives; a clean closed checkpoint takes the
    /// existing archive path instead. The old path stays in the sync baseline
    /// so the next cycle uploads the rename. Several same-identity files are
    /// ambiguous: nothing is guessed, the caller keeps the existing
    /// retire-for-recovery protection. Returns true when the session moved.
    private func followLocalSharedMove(itemId: String) throws -> Bool {
        let live = sharedSessions[itemId]
        if live?.retired == true { return false }
        let checkpoint = try readSharedCheckpoint(itemId: itemId)
        guard checkpoint?.retiredReason == nil, live != nil || checkpoint?.pending == true else { return false }
        let source = checkpoint?.path ?? live!.path, expected = checkpoint?.projectedHash ?? live!.hash
        let store = LocalVaultDocumentStore(root: root)
        _ = try store.url(for: source)
        guard try !RetainedFileMove.exactRelativeExists(root: root, path: source) else { return false }
        guard let destination = try uniqueSameIdentityPath(itemId: itemId, excluding: source),
              let moved = try? store.read(path: destination),
              MarkdownIdentityCodec.extract(from: moved.contents.markdown)?.itemId == itemId else { return false }
        if checkpoint != nil {
            _ = try sharedStore.rebase(itemId: itemId, newPath: destination, adoptingExternalChange: moved.hash != expected)
        }
        if live != nil { sharedSessions[itemId]?.path = destination }
        if state.identities == nil { state.identities = [:] }
        state.identities?.removeValue(forKey: source)
        state.identities?[destination] = itemId
        try persist()
        return true
    }
    /// Where a non-retired session writes and the bytes it expects there: the
    /// live session, or a closed session's pending checkpoint.
    /// Host decisions attest facts only. Re-read all local ownership facts and
    /// the authoritative remote item after its await before a path mutation.
    /// The packaged owner decides eligibility; this actor owns immutable state,
    /// authority revalidation and the existing whole-State durability boundary.
    private func savedMoveStateHash() throws -> String {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        return TextTextStableDigest.sha256Hex(try encoder.encode(state))
    }
    private func savedMoveRequestHash(_ record: LocalVaultSharedRename.Record) throws -> String {
        if record.version == 2 {
            struct TypedIdentity: Encodable {
                let version: Int, rootHash: String, scope: LocalVaultProtectedRenameScope, request: LocalVaultProtectedRenameRequest
                let generation: LocalVaultGeneration, baselineHash: String
            }
            let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
            return TextTextStableDigest.sha256Hex(try encoder.encode(TypedIdentity(version: 2, rootHash: record.rootHash, scope: record.scope,
                request: record.request, generation: record.generation, baselineHash: record.baselineHash)))
        }
        struct Identity: Encodable {
            let rootHash: String, scope: LocalVaultProtectedRenameScope, request: LocalVaultProtectedRenameRequest
            let lifecycle: String?, baselineHash: String
        }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        return TextTextStableDigest.sha256Hex(try encoder.encode(Identity(rootHash: record.rootHash, scope: record.scope,
            request: record.request, lifecycle: record.lifecycle, baselineHash: record.baselineHash)))
    }
    private func requiresGenerationInspection(_ id: String) -> Bool {
        generationReadonlyIDs.contains(id) || state.sharedRenames?[id]?.version == 2
    }
    private func generationStructuralInspection() throws -> (principal: String, fingerprints: [String: String]) {
        guard let accountId else { throw LocalVaultSharedFailure.account }
        try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
        let stateDirectory = LocalVaultDeviceState.directory(root: root)
        let ownerURL = stateDirectory.appendingPathComponent(LocalVaultAccountRootOwnership.fileName)
        let bytes = try StableFileSnapshot.read(ownerURL, maximumBytes: 4096)
        try LocalVaultSharedRename.validateStateBytes(bytes)
        let owner = try JSONDecoder().decode(LocalVaultAccountRootOwnership.Owner.self, from: bytes)
        let expectedRoot = TextTextStableDigest.sha256Hex(Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8))
        guard owner.accountId == accountId, owner.rootHash == expectedRoot,
              try PortableWorkspaceBinding.normalized(owner.binding) == PortableWorkspaceBinding.normalized(state.binding) else { throw LocalVaultSharedFailure.account }
        let principal = try RetainedReplacementProfile.principalHash(owner)
        let profile = try RetainedReplacementProfile.readonlyObservation(stateDirectory: stateDirectory, owner: owner, expectedRootHash: expectedRoot)
        let folders = try FolderCaseRename(root: root).completedHistoryInspection(principalHash: principal)
        guard try StableFileSnapshot.read(ownerURL, maximumBytes: 4096) == bytes else { throw LocalVaultSyncFailure.changed }
        var fingerprints = ["owner": TextTextStableDigest.sha256Hex(bytes)]
        for (key, hash) in profile { fingerprints["profile/" + key] = hash }
        for (key, hash) in folders { fingerprints["global-folder/" + key] = hash }
        return (principal, fingerprints)
    }
    private func generationInspection(_ id: String) throws -> (protection: LocalVaultSharedEditingStore.ProtectionSnapshot, checkpoint: LocalVaultSharedCheckpoint?) {
        let structural = try generationStructuralInspection()
        let result = try sharedStore.generationInspection(itemId: id, principalHash: structural.principal)
        guard try generationStructuralInspection().fingerprints == structural.fingerprints else { throw LocalVaultSyncFailure.changed }
        var fingerprints = result.protection.fingerprints
        for (key, hash) in structural.fingerprints { fingerprints["authority/" + key] = hash }
        return (.init(fingerprints: fingerprints, protected: result.protection.protected), result.checkpoint)
    }
    private func namingProtection(_ id: String) throws -> LocalVaultSharedEditingStore.ProtectionSnapshot {
        if requiresGenerationInspection(id) { return try generationInspection(id).protection }
        return try sharedStore.protectionSnapshot(itemId: id)
    }
    private func namingCheckpoint(_ id: String) throws -> LocalVaultSharedCheckpoint? {
        if requiresGenerationInspection(id) { return try generationInspection(id).checkpoint }
        return try sharedStore.checkpoint(itemId: id, recoverIntents: false)
    }
    private func namingMetadata(_ path: String, itemId: String) throws -> LocalVaultDocumentStore.Document {
        let store = LocalVaultDocumentStore(root: root)
        return try requiresGenerationInspection(itemId) ? store.generationMetadata(path: path) : store.readMetadata(path: path)
    }
    private func namingDocument(_ path: String, itemId: String) throws -> LocalVaultDocumentStore.Document {
        let store = LocalVaultDocumentStore(root: root)
        return try requiresGenerationInspection(itemId) ? store.generationDocument(path: path) : store.read(path: path)
    }
    private func savedMoveLiveHash(_ id: String) throws -> String? {
        guard let live = sharedSessions[id] else { return nil }
        return TextTextStableDigest.sha256Hex(try JSONEncoder().encode([live.token, live.path, live.hash, String(live.retired)]))
    }
    private func savedMoveCheckpointHash(_ id: String) throws -> String? {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        return try namingCheckpoint(id).map { TextTextStableDigest.sha256Hex(try encoder.encode($0)) }
    }
    private func requireSavedMoveLocalInspection(_ value: SavedMoveInspection, record: LocalVaultSharedRename.Record) throws {
            try Task.checkCancellation()
            guard try savedMoveStateHash() == value.stateHash,
                  try uniqueSameIdentityPath(itemId: record.request.itemId, excluding: "") == value.localPath,
                  try savedMoveCheckpointHash(record.request.itemId) == value.checkpointHash,
                  try savedMoveLiveHash(record.request.itemId) == value.liveHash,
                  try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: record.request.itemId) == value.deletion,
                  try namingProtection(record.request.itemId) == value.protection else { throw LocalVaultSyncFailure.changed }
            if let path = value.localPath {
                guard try namingMetadata(path, itemId: record.request.itemId).hash == value.localHash else { throw LocalVaultSyncFailure.changed }
        }
            let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
            guard context.scope == record.scope, context.rootHash == record.rootHash, transport.protectedRenameBinding == context.scope else { throw LocalVaultSharedFailure.account }
        }

    private func requireSavedMoveInspection(_ value: SavedMoveInspection) async throws -> LocalVaultSharedRename.Record {
        guard let record = state.sharedRenames?.values.first(where: { $0.request.operationId == value.operationId }),
              try savedMoveRequestHash(record) == value.requestHash else { throw LocalVaultSyncFailure.changed }
        let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
        guard context.scope == record.scope, context.rootHash == record.rootHash, transport.protectedRenameBinding == context.scope else { throw LocalVaultSharedFailure.account }
        func current() throws { try requireSavedMoveLocalInspection(value, record: record) }
        try current()
        let items = try await readSyncManifest().filter { $0.itemId == record.request.itemId }; try current()
        guard items.count <= 1, items.first == value.remote else { throw LocalVaultSyncFailure.changed }
        let permission = await transport.canOrganize(); try current()
        guard permission == value.permission else { throw LocalVaultSyncFailure.changed }
        return record
    }
    public func savedFileMoveList(path: String? = nil) async throws -> LocalVaultSavedFileMoveList {
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        let records = (state.sharedRenames ?? [:]).values.filter { record in
            path == nil || record.request.source == path || record.request.destination == path || record.resolution?.localPath == path || record.resolution?.remotePath == path || (try? uniqueSameIdentityPath(itemId: record.request.itemId, excluding: "")) == path
        }.sorted { $0.request.operationId < $1.request.operationId }
        // Bootstrap lists never perform network requests or offer actions.
        // Explicit inspection owns fresh authenticated policy evidence.
        let entries = try records.prefix(100).map { record in
            LocalVaultSavedFileMoveEntry(id: record.request.operationId, itemId: record.request.itemId,
                sourcePath: record.request.source, destinationPath: record.request.destination,
                requestHash: try savedMoveRequestHash(record), state: record.phase.rawValue,
                localPath: try uniqueSameIdentityPath(itemId: record.request.itemId, excluding: ""),
                remotePath: record.resolution?.remotePath ?? record.receipt?.relativePath,
                inspection: nil, retryAllowed: false, keepNamesAllowed: false, blockedReason: nil)
        }
        return .init(entries: entries, truncated: records.count > 100)
    }
    public func savedFileMoveRead(id: String) async throws -> LocalVaultSavedFileMoveEntry {
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        guard let record = state.sharedRenames?.values.first(where: { $0.request.operationId == id }), let mirrorPolicy else { throw LocalVaultSyncFailure.changed }
        let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
        let hash = try savedMoveRequestHash(record), stateHash = try savedMoveStateHash()
        let path = try uniqueSameIdentityPath(itemId: record.request.itemId, excluding: "")
        let metadata = try path.map { try namingMetadata($0, itemId: record.request.itemId) }
        let checkpointHash = try savedMoveCheckpointHash(record.request.itemId)
        let liveHash = try savedMoveLiveHash(record.request.itemId)
        let deletion = try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: record.request.itemId)
        let protection = try namingProtection(record.request.itemId)
        let checkpoint = try namingCheckpoint(record.request.itemId)
        let manifest: [LocalVaultRemoteItem]
        do { manifest = try await readSyncManifest().filter { $0.itemId == record.request.itemId } }
        catch {
            try Task.checkCancellation()
            if error is CancellationError { throw error }
            return .init(id: id, itemId: record.request.itemId, sourcePath: record.request.source, destinationPath: record.request.destination,
                requestHash: hash, state: "review", localPath: path, remotePath: nil, inspection: nil,
                retryAllowed: false, keepNamesAllowed: false, blockedReason: "unavailable")
        }
        guard manifest.count <= 1 else { throw LocalVaultSyncFailure.invalidResponse }
        let remote = manifest.first, permission = await transport.canOrganize()
        let inspected = SavedMoveInspection(operationId: id, requestHash: hash, stateHash: stateHash,
            localPath: path, localHash: metadata?.hash, checkpointHash: checkpointHash, liveHash: liveHash, deletion: deletion, remote: remote, permission: permission, protection: protection)
        _ = try await requireSavedMoveInspection(inspected)
        let item = record.request.itemId, lifecycle = state.lifecycles?[item]
        let generations = try await generationFacts(itemId: item, remote: remote, baseline: state.baselines[item], path: path,
            checkpoint: checkpoint, retained: record.generation, current: { try requireSavedMoveLocalInspection(inspected, record: record) })
        _ = try await requireSavedMoveInspection(inspected)
        let owned = context.scope == record.scope && context.rootHash == record.rootHash && transport.protectedRenameBinding == context.scope
        let blocked = state.outbox[item] != nil || state.conflicts[item] != nil || state.binaryOutbox?[item] != nil || state.folderCaseCommand != nil || deletion != nil || protection.fingerprints.keys.contains(where: { $0.hasSuffix("intent.json") })
        let retired = checkpoint?.retiredReason != nil || sharedSessions[item]?.retired == true
        let observation = LocalVaultMirrorSavedRenameObservation(phase: record.phase.rawValue, savedSource: record.request.source,
            savedDestination: record.request.destination, savedLifecycle: record.lifecycle, stoppedLocalPath: record.resolution?.localPath,
            stoppedRemotePath: record.resolution?.remotePath, stoppedLocalLifecycle: record.resolution?.localLifecycle,
            stoppedRemoteLifecycle: record.resolution?.remoteLifecycle, localPath: path, remotePath: remote?.relativePath,
            baselinePath: state.baselines[item]?.path, checkpointPath: checkpoint?.path, localLifecycle: lifecycle,
            remoteLifecycle: remote?.lifecycle, remoteDeleted: remote?.isDeleted ?? false, localUnique: path != nil,
            checkpointReady: checkpoint != nil && checkpoint?.projectedHash == metadata?.hash, retired: retired, scopeVerified: owned, canOrganize: permission,
            recoveryBlocked: blocked, terminalProofValid: record.receipt != nil, remoteAuthoritative: remote != nil,
            generations: .init(local: generations.local, remote: generations.remote, saved: record.generation,
                stoppedLocal: record.resolution?.localGeneration ?? .unknown, stoppedRemote: record.resolution?.remoteGeneration ?? .unknown))
        let decision = try await mirrorPolicy.savedRename(observation)
        _ = try await requireSavedMoveInspection(inspected)
        let retry = decision.action == "replay-saved"
        let keep = record.phase == .terminalRejected && owned && permission && !blocked && !retired && path != nil && checkpoint != nil && checkpoint?.projectedHash == metadata?.hash &&
            generations.local.matches(record.generation) && generations.remote.matches(record.generation) && remote?.isDeleted == false &&
            remote?.relativePath == record.receipt?.relativePath && record.receipt?.deleted == false && record.receipt?.revision != nil
        let reason: String? = retry || keep || decision.action == "suppress-stopped" ? nil : !owned ? "ownership" : remote == nil ? "unavailable" :
            !generations.local.matches(record.generation) || !generations.remote.matches(record.generation) || remote?.isDeleted == true ? "lifecycle" :
            !permission ? "permission" : blocked ? "recovery" : checkpoint == nil || retired ? "checkpoint" : "ambiguous"
        let token = TextTextStableDigest.sha256Hex(Data((UUID().uuidString + stateHash + hash).utf8))
        if savedMoveInspections.count >= 200 { savedMoveInspections.removeAll() }
        savedMoveInspections[token] = inspected
        return .init(id: id, itemId: item, sourcePath: record.request.source, destinationPath: record.request.destination,
            requestHash: hash, state: keep ? "terminal-rejected" : decision.action == "review" || record.phase == .pending && !retry ? "review" : record.phase.rawValue,
            localPath: path, remotePath: remote?.relativePath, inspection: token, retryAllowed: retry, keepNamesAllowed: keep, blockedReason: reason)
    }
    public func retrySavedFileMove(id: String, requestHash: String, inspection: String, consent: Bool,
        beforeAcknowledge: @Sendable () async throws -> Void = {}) async throws {
        guard consent, !running, let captured = savedMoveInspections[inspection], captured.operationId == id, captured.requestHash == requestHash else { throw LocalVaultSyncFailure.changed }
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        running = true; defer { running = false }
        let record = try await requireSavedMoveInspection(captured)
        guard record.phase == .pending else { throw LocalVaultSyncFailure.changed }
        try await beforeAcknowledge()
        _ = try await requireSavedMoveInspection(captured)
        var report = LocalVaultSyncReport()
        _ = try await reconcileSavedRename(itemId: record.request.itemId, remote: captured.remote, allowStage: false, report: &report)
        guard state.sharedRenames?[record.request.itemId] != record else { throw LocalVaultSyncFailure.changed }
        savedMoveInspections.removeValue(forKey: inspection)
    }
    public func keepSavedFileMoveNames(id: String, requestHash: String, inspection: String, consent: Bool,
        beforeAcknowledge: @Sendable () async throws -> Void = {}) async throws {
        guard consent, !running, let captured = savedMoveInspections[inspection], captured.operationId == id, captured.requestHash == requestHash else { throw LocalVaultSyncFailure.changed }
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        running = true; defer { running = false }
        let record = try await requireSavedMoveInspection(captured)
        let fresh = try await savedFileMoveRead(id: id)
        guard fresh.keepNamesAllowed, fresh.requestHash == requestHash else { throw LocalVaultSyncFailure.changed }
        try await beforeAcknowledge()
        _ = try await requireSavedMoveInspection(captured)
        guard let local = captured.localPath, let remote = captured.remote else { throw LocalVaultSyncFailure.changed }
        let generations = try await generationFacts(itemId: record.request.itemId, remote: remote, baseline: state.baselines[record.request.itemId], path: local,
            checkpoint: try namingCheckpoint(record.request.itemId), retained: record.generation,
            current: { try requireSavedMoveLocalInspection(captured, record: record) })
        _ = try await requireSavedMoveInspection(captured)
        guard generations.local.matches(record.generation), generations.remote.matches(record.generation) else { throw LocalVaultSyncFailure.changed }
        let resolution: LocalVaultSharedRename.Resolution
        if record.version == 1, let localLifecycle = generations.local.lifecycle, let remoteLifecycle = generations.remote.lifecycle {
            resolution = .init(localPath: local, remotePath: remote.relativePath, localLifecycle: localLifecycle, remoteLifecycle: remoteLifecycle)
        } else { resolution = .init(localPath: local, remotePath: remote.relativePath, localGeneration: generations.local, remoteGeneration: generations.remote) }
        let stopped = try LocalVaultSharedRename.stopped(record, resolution: resolution)
        let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
        _ = try LocalVaultSharedRename.commit(context: context, current: state.sharedRenames ?? [:], itemId: record.request.itemId,
            expected: record, replacement: stopped, writeState: { map in
                let previous = self.state; self.state.sharedRenames = map
                if var baseline = self.state.baselines[record.request.itemId] {
                    baseline.path = local; self.state.baselines[record.request.itemId] = baseline
                }
                try self.persist(restoring: previous)
            })
        savedMoveInspections.removeValue(forKey: inspection)
    }

    private func reconcileSavedRename(itemId id: String, remote: LocalVaultRemoteItem?, allowStage: Bool, report: inout LocalVaultSyncReport) async throws -> String? {
        let saved = state.sharedRenames?[id]
        guard saved != nil || allowStage else { return nil }
        guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
        if requiresGenerationInspection(id) { _ = try generationInspection(id) }
        let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
        guard transport.protectedRenameBinding == context.scope else { throw LocalVaultSharedFailure.account }
        let baseline = state.baselines[id], lifecycle = state.lifecycles?[id]
        let outbox = state.outbox[id], conflict = state.conflicts[id], binary = state.binaryOutbox?[id]
        var protection = try namingProtection(id)
        let deletion = try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id)
        let checkpoint = try namingCheckpoint(id), live = sharedSessions[id]
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let checkpointBytes = try checkpoint.map { try encoder.encode($0) }
        let path = try uniqueSameIdentityPath(itemId: id, excluding: "")
        let metadata = try path.map { try namingMetadata($0, itemId: id) }
        func current(_ expected: LocalVaultSharedRename.Record?) throws {
            try Task.checkCancellation()
            let freshContext = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
            guard freshContext.rootHash == context.rootHash, freshContext.scope == context.scope,
                  transport.protectedRenameBinding == context.scope,
                  state.sharedRenames?[id] == expected, state.baselines[id] == baseline, state.lifecycles?[id] == lifecycle,
                  state.outbox[id] == outbox, state.conflicts[id] == conflict, state.binaryOutbox?[id] == binary,
                  try namingProtection(id) == protection,
                  try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id) == deletion,
                  sharedSessions[id]?.token == live?.token, sharedSessions[id]?.path == live?.path,
                  sharedSessions[id]?.hash == live?.hash, sharedSessions[id]?.retired == live?.retired,
                  try namingCheckpoint(id).map({ try encoder.encode($0) }) == checkpointBytes,
                  try uniqueSameIdentityPath(itemId: id, excluding: "") == path else { throw LocalVaultSyncFailure.changed }
            if let path, let metadata {
                let fresh = try namingMetadata(path, itemId: id)
                guard fresh.hash == metadata.hash, MarkdownIdentityCodec.extract(from: fresh.contents.markdown)?.itemId == id else { throw LocalVaultSyncFailure.changed }
            }
            try assertReplacementReadable(itemId: id)
        }
        let permitted = await transport.canOrganize(); try current(saved)
        var generations = try await generationFacts(itemId: id, remote: remote, baseline: baseline, path: path,
            checkpoint: checkpoint, retained: saved?.generation, current: { try current(saved) })
        var binaryContinuationOnly = false
        if generations.local == .unknown, generations.remote == .unknown,
           let saved, saved.version == 2, saved.phase == .stopped, saved.generation == .observedAbsent,
           path == saved.resolution?.localPath, remote?.relativePath == saved.resolution?.remotePath, checkpoint?.pending == true {
            let binaryFacts = try await generationFacts(itemId: id, remote: remote, baseline: baseline, path: path,
                checkpoint: checkpoint, retained: saved.generation, pendingBinaryRecord: saved, current: { try current(saved) })
            if binaryFacts.local.matches(saved.generation), binaryFacts.remote.matches(saved.generation) {
                generations = binaryFacts; binaryContinuationOnly = true
            }
        }
        let ownsStoppedBinary: Bool
        if let saved, let binary, !binary.conflicted, let path, let remote,
           binary.path == path, binary.lifecycle == saved.lifecycle {
            ownsStoppedBinary = (try? requireStoppedBinaryBinding(saved, itemId: id, path: path, remote: remote, generations: .init(local: generations.local, remote: generations.remote))) != nil
        } else { ownsStoppedBinary = false }
        let observation = LocalVaultMirrorSavedRenameObservation(phase: saved?.phase.rawValue ?? "none",
            savedSource: saved?.request.source, savedDestination: saved?.request.destination, savedLifecycle: saved?.lifecycle,
            stoppedLocalPath: saved?.resolution?.localPath, stoppedRemotePath: saved?.resolution?.remotePath,
            stoppedLocalLifecycle: saved?.resolution?.localLifecycle, stoppedRemoteLifecycle: saved?.resolution?.remoteLifecycle,
            localPath: path, remotePath: remote?.relativePath, baselinePath: baseline?.path, checkpointPath: checkpoint?.path,
            localLifecycle: lifecycle, remoteLifecycle: remote?.lifecycle, remoteDeleted: remote?.isDeleted ?? false,
            localUnique: path != nil, checkpointReady: !binaryContinuationOnly && checkpoint != nil && checkpoint?.projectedHash == metadata?.hash,
            retired: checkpoint?.retiredReason != nil || live?.retired == true,
            scopeVerified: true, canOrganize: permitted,
            recoveryBlocked: outbox != nil || conflict != nil || (binary != nil && !ownsStoppedBinary) || deletion != nil || state.folderCaseCommand != nil || protection.fingerprints.keys.contains(where: { $0.hasSuffix("intent.json") }),
            terminalProofValid: saved?.receipt != nil, remoteAuthoritative: remote != nil,
            generations: .init(local: generations.local, remote: generations.remote, saved: saved?.generation ?? .unknown,
                stoppedLocal: saved?.resolution?.localGeneration ?? .unknown, stoppedRemote: saved?.resolution?.remoteGeneration ?? .unknown))
        let decision = try await mirrorPolicy.savedRename(observation); try current(saved)
        // Pending text may only preserve already chosen stopped names so the
        // independently fenced asset CAS can run. It never admits a rename.
        if binaryContinuationOnly && decision.action != "suppress-stopped" { return "review" }
        if decision.action == "suppress-stopped" {
            let fresh = try await readSyncManifest().filter { $0.itemId == id }; try current(saved)
            guard fresh.count == 1, fresh.first == remote else { throw LocalVaultSyncFailure.changed }
            return decision.action
        }
        guard decision.action == "stage-new" || decision.action == "replay-saved" else {
            if decision.action == "review" { report.errors.append("A saved file move needs review. The file and editing journal are retained.") }
            return saved == nil ? nil : decision.action
        }
        let fresh = try await readSyncManifest().filter { $0.itemId == id }; try current(saved)
        guard fresh.count == 1, fresh.first == remote else { throw LocalVaultSyncFailure.changed }
        let freshPermitted = await transport.canOrganize(); try current(saved)
        guard freshPermitted == permitted, freshPermitted else { throw LocalVaultSyncFailure.changed }
        var command: LocalVaultSharedRename.Record
        if decision.action == "stage-new" {
            guard let path, let remote, let baseline, generations.local.matches(generations.remote) else { throw LocalVaultSyncFailure.changed }
            command = .init(rootHash: context.rootHash, request: .init(operationId: UUID().uuidString.lowercased(), itemId: id,
                source: remote.relativePath, destination: path, baseRevision: remote.revision), scope: context.scope,
                baselineHash: baseline.localHash, lifecycle: lifecycle, generation: generations.local == .observedAbsent ? generations.local : nil)
            try LocalVaultSharedRename.validate(command, rootHash: context.rootHash, scope: context.scope)
            if generations.local == .observedAbsent {
                let principal = try generationStructuralInspection().principal
                let publication = try RetainedReplacementProfile.prepareObservedAbsenceRenames(root: root)
                let refreshed = try namingProtection(id)
                func nonPublication(_ value: LocalVaultSharedEditingStore.ProtectionSnapshot) -> [String: String] {
                    value.fingerprints.filter { $0.key != "authority/owner" && !$0.key.hasPrefix("authority/profile/") }
                }
                let oldOwner = protection.fingerprints["authority/owner"]
                let oldMarker = protection.fingerprints["authority/profile/profile.json"]
                let oldProfilePreserved = protection.fingerprints.filter { $0.key.hasPrefix("authority/profile/") && $0.key != "authority/profile/profile.json" }
                guard publication.principal == principal, refreshed.protected == protection.protected,
                      oldOwner == publication.ownerHash || oldOwner == publication.preserved["owner-v1.json"],
                      oldMarker == nil || oldMarker == publication.markerHash || publication.preserved.contains(where: { $0.key.hasPrefix("profile-v") && $0.value == oldMarker }),
                      oldProfilePreserved.allSatisfy({ refreshed.fingerprints[$0.key] == $0.value }),
                      nonPublication(refreshed) == nonPublication(protection),
                      refreshed.fingerprints["authority/owner"] == publication.ownerHash,
                      refreshed.fingerprints["authority/profile/profile.json"] == publication.markerHash,
                      publication.preserved.allSatisfy({ refreshed.fingerprints["authority/profile/" + $0.key] == $0.value }) else { throw LocalVaultSyncFailure.changed }
                protection = refreshed
            } else { try RetainedReplacementProfile.prepareSharedRenames(root: root) }
            try current(saved)
            let replacementObservation = LocalVaultSharedRename.ReplacementObservation(rootHash: context.rootHash, scope: context.scope,
                localPath: path, remotePath: remote.relativePath, localLifecycle: lifecycle, remoteLifecycle: remote.lifecycle,
                remoteRevision: remote.revision, checkpointPath: checkpoint?.path ?? "", checkpointReady: checkpoint != nil,
                localUnique: true, organizePermitted: permitted, localGeneration: generations.local, remoteGeneration: generations.remote)
            _ = try LocalVaultSharedRename.commit(context: context, current: state.sharedRenames ?? [:], itemId: id, expected: saved,
                replacement: command, observation: replacementObservation, archive: { old, bytes in
                    let folder = self.directory.appendingPathComponent("saved-file-moves", isDirectory: true)
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                    try writeVaultRecovery(bytes, to: folder.appendingPathComponent(old.request.operationId + ".json"))
                    try RetainedFileReplacement.flushDirectory(folder)
                    try RetainedFileReplacement.flushDirectory(self.directory)
                    return .init(operationId: old.request.operationId, rootHash: context.rootHash, scope: context.scope,
                        recordHash: TextTextStableDigest.sha256Hex(bytes), durable: true)
                }, writeState: { map in
                    let previous = self.state; self.state.sharedRenames = map; try self.persist(restoring: previous)
                })
        } else {
            guard let saved else { throw LocalVaultSyncFailure.changed }; command = saved
        }
        try current(command)
        // Any exception, including an untyped 409 or lost reply, leaves this
        // exact request durable. It cannot be retargeted to a newer local path.
        let receipt = try await transport.protectedRename(command.request)
        try current(command)
        // A receipt proves its historical command, not the current content or
        // current name. A later peer path is allowed only in the same known
        // generation; deletion/reincarnation leaves the exact request retained.
        let after = try await readSyncManifest().filter { $0.itemId == id }; try current(command)
        guard after.count == 1, !after[0].isDeleted else { throw LocalVaultSyncFailure.changed }
        let afterGenerations = try await generationFacts(itemId: id, remote: after[0], baseline: baseline, path: path,
            checkpoint: checkpoint, retained: command.generation, current: { try current(command) })
        guard afterGenerations.local.matches(command.generation), afterGenerations.remote.matches(command.generation) else { throw LocalVaultSyncFailure.changed }
        let afterPermission = await transport.canOrganize(); try current(command)
        guard afterPermission else { throw LocalVaultSyncFailure.changed }
        switch try LocalVaultSharedRename.consume(receipt, for: command) {
        case .rejected(let rejected):
            _ = try LocalVaultSharedRename.commit(context: context, current: state.sharedRenames ?? [:], itemId: id,
                expected: command, replacement: rejected, writeState: { map in
                    let previous = self.state; self.state.sharedRenames = map; try self.persist(restoring: previous)
                })
            report.errors.append("A saved file move was rejected. Review the retained move before choosing its names.")
        case .moved:
            let previous = state
            do {
                _ = try LocalVaultSharedRename.commit(context: context, current: state.sharedRenames ?? [:], itemId: id,
                    expected: command, replacement: nil, completion: receipt, writeState: { map in
                        self.state.sharedRenames = map
                        if var acknowledged = self.state.baselines[id] {
                            acknowledged.path = command.request.destination
                            self.state.baselines[id] = acknowledged
                        }
                        try self.persist()
                    })
            } catch { state = previous; throw error }
            report.uploaded += 1; report.hasMore = true
        }
        return "completed"
    }

    /// No absence cache is persisted. Every use must again prove authenticated
    /// complete-manifest omission, actual remote bytes and native incorporation.
    /// A nil legacy lifecycle supplies none of these facts.
    private func generationFacts(itemId: String, remote: LocalVaultRemoteItem?, baseline: Baseline?, path: String?,
        checkpoint: LocalVaultSharedCheckpoint?, retained: LocalVaultGeneration? = nil, pendingBinaryRecord: LocalVaultSharedRename.Record? = nil,
        current: () throws -> Void) async throws -> (local: LocalVaultGeneration, remote: LocalVaultGeneration) {
        let local: LocalVaultGeneration = state.lifecycles?[itemId].map(LocalVaultGeneration.present) ?? .unknown
        let remoteGeneration: LocalVaultGeneration = remote?.lifecycle.map(LocalVaultGeneration.present) ?? .unknown
        if local.known || remoteGeneration.known { return (local, remoteGeneration) }
        if checkpoint?.pending == true && pendingBinaryRecord == nil { return (.unknown, .unknown) }
        guard let remote, !remote.isDeleted, remote.restoreFromRevision == nil, let baseline, let path,
              let scope = transport.protectedRenameBinding, scope.accountId == accountId, accountId != nil else { return (.unknown, .unknown) }
        // Ordinary same-path protected polling needs no new naming authority.
        // Preserve the old unknown/hold result without downloading whole packs.
        if retained == nil, pendingBinaryRecord == nil, baseline.path == path, remote.relativePath == path { return (.unknown, .unknown) }
        func verifyCurrent() throws {
            try current()
            let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
            guard context.scope == scope, transport.protectedRenameBinding == scope else { throw LocalVaultSyncFailure.changed }
        }
        try verifyCurrent()
        let store = LocalVaultDocumentStore(root: root)
        _ = try store.url(for: baseline.path)
        let before = try store.generationMetadata(path: path)
        guard MarkdownIdentityCodec.extract(from: before.contents.markdown)?.itemId == itemId else { throw LocalVaultSyncFailure.changed }
        let checkpointMatches = checkpoint.map { $0.itemId == itemId && $0.retiredReason == nil && $0.path == path && $0.projectedHash == before.hash && $0.acknowledgedRevision == baseline.revision } == true
        let pendingBinaryContinuity: Bool
        if let record = pendingBinaryRecord {
            let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
            try LocalVaultSharedRename.validate(record, rootHash: context.rootHash, scope: context.scope)
            pendingBinaryContinuity = record.version == 2 && record.phase == .stopped && record.generation == .observedAbsent &&
                state.sharedRenames?[itemId] == record && record.request.itemId == itemId &&
                record.resolution?.localPath == path && record.resolution?.remotePath == remote.relativePath &&
                checkpointMatches && checkpoint?.pending == true
        } else { pendingBinaryContinuity = false }
        // Pending text is permitted only for the independent asset CAS of an
        // already stopped v2 request, never rename or recovery admission.
        let incorporated = before.hash == baseline.localHash && before.hash == baseline.revision ||
            checkpointMatches && checkpoint?.pending == false || pendingBinaryContinuity
        guard incorporated, baseline.revision == remote.revision || retained == .observedAbsent else { return (.unknown, .unknown) }
        let bytes = try StableFileSnapshot.read(store.url(for: path), maximumBytes: 64 * 1024 * 1024)
        guard TextTextStableDigest.sha256Hex(bytes) == before.hash,
              try Archive(data: bytes, accessMode: .read)["texttext-lifecycle.json"] == nil else { return (.unknown, .unknown) }
        guard let first = try await transport.generationEvidence(itemId: itemId) else { try verifyCurrent(); return (.unknown, .unknown) }
        try verifyCurrent()
        guard first.scope == scope, first.item == remote, first.generation == .observedAbsent else { throw LocalVaultSyncFailure.changed }
        let pack = try await transport.download(itemId: itemId); try verifyCurrent()
        guard pack.relativePath == remote.relativePath, pack.revision == remote.revision else { throw LocalVaultSyncFailure.changed }
        try validate(pack, itemId: itemId, path: remote.relativePath)
        guard try Archive(data: pack.data, accessMode: .read)["texttext-lifecycle.json"] == nil else { throw LocalVaultSyncFailure.changed }
        guard let second = try await transport.generationEvidence(itemId: itemId) else { try verifyCurrent(); return (.unknown, .unknown) }
        try verifyCurrent()
        guard second == first, transport.protectedRenameBinding == scope else { throw LocalVaultSyncFailure.changed }
        let permitted = await transport.canOrganize(); try verifyCurrent()
        guard permitted, try store.generationMetadata(path: path).hash == before.hash else { throw LocalVaultSyncFailure.changed }
        return (.observedAbsent, .observedAbsent)
    }

    private struct LiveProjectionAdvanced: Error {}

    private func protectedPathDecision(itemId id: String, localPaths: [String], remote: LocalVaultRemoteItem?) async throws -> LocalVaultMirrorSharedPathDecision {
        guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
        let baseline = state.baselines[id], lifecycle = state.lifecycles?[id], pending = state.outbox[id], conflict = state.conflicts[id], savedRename = state.sharedRenames?[id]
        let checkpoint = try readSharedCheckpoint(itemId: id)
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let checkpointBytes = try checkpoint.map { try encoder.encode($0) }
        let live = sharedSessions[id]
        let path = localPaths.count == 1 ? localPaths[0] : nil
        let metadata = try path.map { try namingMetadata($0, itemId: id) }
        func current() throws {
            try Task.checkCancellation()
            guard state.baselines[id] == baseline, state.lifecycles?[id] == lifecycle, state.outbox[id] == pending, state.conflicts[id] == conflict, state.sharedRenames?[id] == savedRename,
                  sharedSessions[id]?.token == live?.token, sharedSessions[id]?.path == live?.path,
                  sharedSessions[id]?.retired == live?.retired else { throw LocalVaultSyncFailure.changed }
            let currentCheckpoint = try readSharedCheckpoint(itemId: id)
            let currentCheckpointBytes = try currentCheckpoint.map { try encoder.encode($0) }
            if sharedSessions[id]?.hash != live?.hash || currentCheckpointBytes != checkpointBytes {
                if let live, !live.retired, path == live.path, baseline?.path == live.path,
                   remote?.relativePath == live.path, currentCheckpoint?.path == live.path,
                   currentCheckpoint?.retiredReason == nil {
                    throw LiveProjectionAdvanced()
                }
                throw LocalVaultSyncFailure.changed
            }
            if let path, let metadata {
                guard try uniqueSameIdentityPath(itemId: id, excluding: "") == path,
                      try namingMetadata(path, itemId: id).hash == metadata.hash else { throw LocalVaultSyncFailure.changed }
            }
            try assertReplacementReadable(itemId: id)
        }
        let permitted = await transport.canOrganize(); try current()
        let generations = try await generationFacts(itemId: id, remote: remote, baseline: baseline, path: path,
            checkpoint: checkpoint, retained: savedRename?.generation, current: current)
        let observed = LocalVaultMirrorSharedPathObservation(protectedProjection: true, baselinePath: baseline?.path, localPath: path,
            remotePath: remote?.relativePath, checkpointPath: checkpoint?.path, checkpointReady: checkpoint != nil,
            checkpointRetired: checkpoint?.retiredReason != nil || live?.retired == true, localUnique: localPaths.count == 1,
            remoteDeleted: remote?.isDeleted ?? false, localLifecycle: lifecycle, remoteLifecycle: remote?.lifecycle,
            blocked: pending != nil || conflict != nil, organizePermitted: permitted, pendingRename: "none", generations: .init(local: generations.local, remote: generations.remote))
        let decision = try await mirrorPolicy.sharedPath(observed); try current()
        if !["hold", "unchanged"].contains(decision.action) {
            let fresh = try await readSyncManifest().filter { $0.itemId == id }
            try current()
            guard fresh.count == 1, let before = remote, fresh[0].relativePath == before.relativePath,
                  fresh[0].revision == before.revision, fresh[0].lifecycle == before.lifecycle, fresh[0].isDeleted == before.isDeleted else { throw LocalVaultSyncFailure.changed }
            let freshPermitted = await transport.canOrganize(); try current()
            guard freshPermitted == permitted else { throw LocalVaultSyncFailure.changed }
        }
        return decision
    }
    private func tombstoneDecision(itemId id: String, localPaths: [String], remote: LocalVaultRemoteItem) async throws -> LocalVaultMirrorTombstoneDecision {
        guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
        let baseline = state.baselines[id], lifecycle = state.lifecycles?[id], pending = state.outbox[id], conflict = state.conflicts[id]
        let intent = try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id)
        let protection = try namingProtection(id), live = sharedSessions[id]
        let path = localPaths.first
        let metadata = try path.map { try LocalVaultDocumentStore(root: root).readMetadata(path: $0) }
        let protected = live != nil || protection.protected
        func current() throws {
            try Task.checkCancellation()
            try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
            if let accountId { try LocalVaultAccountRootOwnership.open(root: root, binding: state.binding, accountId: accountId) }
            guard state.baselines[id] == baseline, state.lifecycles?[id] == lifecycle, state.outbox[id] == pending, state.conflicts[id] == conflict,
                  try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id) == intent,
                  sharedSessions[id]?.token == live?.token, sharedSessions[id]?.path == live?.path, sharedSessions[id]?.hash == live?.hash,
                  try namingProtection(id) == protection else { throw LocalVaultSyncFailure.changed }
            let freshPath = try uniqueSameIdentityPath(itemId: id, excluding: "")
            guard freshPath == path else { throw LocalVaultSyncFailure.changed }
            if let path, let metadata {
                let fresh = try LocalVaultDocumentStore(root: root).readMetadata(path: path)
                guard fresh.hash == metadata.hash, MarkdownIdentityCodec.extract(from: fresh.contents.markdown)?.itemId == id else { throw LocalVaultSyncFailure.changed }
            }
            try assertReplacementReadable(itemId: id)
        }
        let observation = LocalVaultMirrorTombstoneObservation(remotePresent: true, remoteDeleted: remote.isDeleted, remoteAuthoritative: true,
            editorOwned: protected, recoveryBlocked: pending != nil || conflict != nil || intent != nil, localPresent: path != nil,
            localUnique: localPaths.count == 1, localIdentityVerified: metadata.flatMap { MarkdownIdentityCodec.extract(from: $0.contents.markdown)?.itemId } == id,
            localHash: metadata?.hash, baselineHash: baseline?.localHash, localPath: path, baselinePath: baseline?.path, remotePath: remote.relativePath,
            baselineRevision: baseline?.revision, remoteRevision: remote.revision, localLifecycle: baseline == nil ? nil : lifecycle, remoteLifecycle: remote.lifecycle)
        let decision = try await mirrorPolicy.tombstone(observation); try current()
        if decision.action == "remove-local" || decision.action == "retain-conflict" {
            let fresh = try await readSyncManifest().filter { $0.itemId == id }; try current()
            guard fresh.count == 1, fresh[0] == remote else { throw LocalVaultSyncFailure.changed }
        }
        return decision
    }

    // A clean content checkpoint is not a receipt for its local filename.
    // Keep only an exact retained projection under the shared path owner until
    // its separate naming decision is acknowledged or held for review.
    private func cleanSharedNamingDebt(itemId: String, checkpoint: LocalVaultSharedCheckpoint) throws -> Bool {
        guard !checkpoint.pending, checkpoint.retiredReason == nil,
              sharedSessions[itemId]?.retired != true,
              let baseline = state.baselines[itemId], baseline.path != checkpoint.path else { return false }
        _ = try namingProtection(itemId)
        guard try uniqueSameIdentityPath(itemId: itemId, excluding: "") == checkpoint.path else { return false }
        let current = try namingMetadata(checkpoint.path, itemId: itemId)
        return current.hash == checkpoint.projectedHash && MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId
    }
    private func followedSharedPath(itemId: String) throws -> (path: String, hash: String)? {
        let live = sharedSessions[itemId]
        if live?.retired == true { return nil }
        let saved = try readSharedCheckpoint(itemId: itemId)
        if saved?.retiredReason != nil { return nil }
        if let live {
            guard saved == nil || saved?.path == live.path else { return nil }
            return (live.path, live.hash)
        }
        guard let saved else { return nil }
        let namingDebt = try cleanSharedNamingDebt(itemId: itemId, checkpoint: saved)
        guard saved.pending || namingDebt else { return nil }
        return (saved.path, saved.projectedHash)
    }
    /// Rechecked immediately before local install/staging as actor reentrancy can activate editing during network awaits.
    private func assertReplacementReadable(itemId: String) throws {
        if catalogHeldIDs.contains(itemId) { throw LocalVaultSharedFailure.protected }
        if requiresGenerationInspection(itemId) { _ = try generationInspection(itemId); return }
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: itemId)
    }
    private func retainCleanSharedBaseline(itemId: String, checkpoint: LocalVaultSharedCheckpoint) throws {
        let previous = state
        state.baselines[itemId] = Baseline(path: state.baselines[itemId]?.path ?? checkpoint.path,
            revision: checkpoint.acknowledgedRevision, localHash: checkpoint.projectedHash)
        if state.sharedDownloads == nil { state.sharedDownloads = [:] }
        state.sharedDownloads?[itemId] = true
        try persist(restoring: previous)
    }

    private func sharedProtection(itemId: String) throws -> Bool {
        if requiresGenerationInspection(itemId) {
            let value = try generationInspection(itemId)
            return value.checkpoint != nil || sharedSessions[itemId] != nil
        }
        try assertReplacementReadable(itemId: itemId)
        let checkpoint = try readSharedCheckpoint(itemId: itemId)
        let live = sharedSessions[itemId]
        guard checkpoint != nil || live != nil else { return false }
        if checkpoint == nil, live?.retired == true { return false }
        var path = checkpoint?.path ?? live!.path, expected = checkpoint?.projectedHash ?? live!.hash
        var current = try? LocalVaultDocumentStore(root: root).readMetadata(path: path)
        if current == nil, try followLocalSharedMove(itemId: itemId) {
            // The file was renamed or moved outside TextText, while open or
            // while the app was closed with a pending journal. The session
            // follows it; a changed projection there takes the same in-place
            // external-edit branches below instead of retiring.
            let checkpoint = try readSharedCheckpoint(itemId: itemId), live = sharedSessions[itemId]
            path = checkpoint?.path ?? live!.path; expected = checkpoint?.projectedHash ?? live!.hash
            current = try? LocalVaultDocumentStore(root: root).readMetadata(path: path)
        }
        if current == nil, try RetainedFileMove.exactRelativeExists(root: root, path: path) {
            // A coordinated read can fail while the file is still present.
            // Keep protection in place until the projection can be read again.
            return true
        }
        if let checkpoint, checkpoint.pending, checkpoint.retiredReason == nil, let current, current.hash != checkpoint.projectedHash,
           MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId {
            // Reopening reconciles this file against the retained projection.
            // Background sync must not upload it as a separate revision first.
            return true
        }
        if let current, let live, !live.retired, checkpoint?.retiredReason == nil,
           MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId {
            // The active editor imports external text into Yjs. A parallel file
            // upload would independently import it and could duplicate the edit.
            return true
        }
        guard let current, current.hash == expected, MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId else {
            if let checkpoint, !checkpoint.pending {
                // The shared journal is clean: its acknowledged revision is the
                // real common ancestor for a subsequent Finder or agent edit.
                // The older sync baseline predates shared editing and would
                // otherwise manufacture a conflict with the already advanced server.
                try retainCleanSharedBaseline(itemId: itemId, checkpoint: checkpoint)
                try sharedStore.archive(itemId: itemId)
                sharedSessions[itemId]?.retired = true
                return false
            }
            _ = try sharedStore.retire(itemId: itemId, reason: "The file was changed, moved, or deleted outside shared editing. The retained journal is available for recovery.")
            sharedSessions[itemId]?.retired = true
            // A retired pending journal protects the item from this cycle on,
            // the same rule the next cycle applies below. Otherwise the ordinary
            // path could announce a rename or upload from a stale index while
            // the move is still ambiguous.
            return checkpoint?.pending == true
        }
        if checkpoint?.retiredReason != nil || live?.retired == true {
            // Retired shared bytes still need recovery; external file changes took the branch above.
            if checkpoint?.pending == true { return true }
            sharedSessions[itemId]?.retired = true
            if let checkpoint {
                state.baselines[itemId] = Baseline(path: state.baselines[itemId]?.path ?? checkpoint.path, revision: checkpoint.acknowledgedRevision, localHash: checkpoint.projectedHash)
                if state.sharedDownloads == nil { state.sharedDownloads = [:] }
                state.sharedDownloads?[itemId] = true
                try persist()
                try sharedStore.archive(itemId: itemId)
            }
            return false
        }
        if live != nil || checkpoint?.pending == true { return true }
        if let checkpoint, state.baselines[itemId]?.path != checkpoint.path || state.baselines[itemId]?.revision != checkpoint.acknowledgedRevision || state.baselines[itemId]?.localHash != checkpoint.projectedHash {
            state.baselines[itemId] = Baseline(path: state.baselines[itemId]?.path ?? checkpoint.path, revision: checkpoint.acknowledgedRevision, localHash: checkpoint.projectedHash)
            try persist()
        }
        if let checkpoint { return try cleanSharedNamingDebt(itemId: itemId, checkpoint: checkpoint) }
        return false
    }

    public static func binding(root: URL) throws -> LocalVaultSyncBinding? {
        let canonicalRoot = root.standardizedFileURL.resolvingSymlinksInPath()
        try LocalVaultDeviceState.migrate(root: canonicalRoot)
        let url = LocalVaultDeviceState.directory(root: canonicalRoot).appendingPathComponent("sync/state.json")
        guard url.resolvingSymlinksInPath().path == url.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
        let portable = try PortableWorkspaceBinding.read(root: canonicalRoot)
        guard FileManager.default.fileExists(atPath: url.path) else { return portable }
        let bytes = try Data(contentsOf: url)
        try LocalVaultSharedRename.validateStateBytes(bytes)
        let saved = try JSONDecoder().decode(State.self, from: bytes)
        try validateSharedRenames(saved, root: canonicalRoot)
        let local = saved.binding
        if let portable, portable != (try PortableWorkspaceBinding.normalized(local)) { throw LocalVaultSyncFailure.invalidBinding }
        return local
    }

    /// Keep the complete previous journal on this Mac before starting a fresh
    /// cursor; localhost revisions and queued operations cannot be sent to a
    /// different server. TextPack files in the selected folder are untouched.
    public static func archiveAndRebind(root: URL, to binding: LocalVaultSyncBinding) throws {
        let lease = try LocalVaultDocumentLease.workspace(root: root); defer { withExtendedLifetime(lease) {} }
        let canonicalRoot = root.standardizedFileURL.resolvingSymlinksInPath()
        try LocalVaultDeviceState.migrate(root: canonicalRoot)
        let device = LocalVaultDeviceState.directory(root: canonicalRoot)
        let directory = device.appendingPathComponent("sync", isDirectory: true)
        let stateURL = directory.appendingPathComponent("state.json")
        guard directory.resolvingSymlinksInPath().path == directory.path,
              stateURL.resolvingSymlinksInPath().path == stateURL.path else {
            throw LocalVaultDocumentStore.Failure.invalidPath
        }
        let bytes = try Data(contentsOf: stateURL)
        try LocalVaultSharedRename.validateStateBytes(bytes)
        let previous = try JSONDecoder().decode(State.self, from: bytes)
        try validateSharedRenames(previous, root: canonicalRoot)
        guard previous.binding != binding else { return }
        // The legacy directory copy is not the durable terminal archive for a
        // protected move. Keep its exact scope and request until reviewed.
        guard previous.sharedRenames?.isEmpty != false else { throw LocalVaultSyncFailure.busy }
        let archives = device.appendingPathComponent("sync-archives", isDirectory: true)
        try FileManager.default.createDirectory(at: archives, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let archive = archives.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.copyItem(at: directory, to: archive)
        try writeVaultSyncJournal(JSONEncoder().encode(State(binding: binding)), to: stateURL)
    }

    /// Collaboration may take over only after these exact local bytes have an acknowledged remote baseline.
    public static func collaborationReady(root: URL, path: String, itemId: String, localHash: String) throws -> Bool {
        let canonicalRoot = root.standardizedFileURL.resolvingSymlinksInPath()
        try LocalVaultDeviceState.migrate(root: canonicalRoot)
        let url = LocalVaultDeviceState.directory(root: canonicalRoot).appendingPathComponent("sync/state.json")
        guard url.resolvingSymlinksInPath().path == url.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
        guard FileManager.default.fileExists(atPath: url.path) else { return false }
        guard (try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) <= 16 * 1024 * 1024 else { throw LocalVaultDocumentStore.Failure.tooLarge }
        let bytes = try Data(contentsOf: url)
        try LocalVaultSharedRename.validateStateBytes(bytes)
        let state = try JSONDecoder().decode(State.self, from: bytes)
        try validateSharedRenames(state, root: canonicalRoot)
        if state.outbox[itemId] == nil, state.conflicts[itemId] == nil,
           let checkpoint = try LocalVaultSharedEditingStore(root: canonicalRoot).checkpoint(itemId: itemId, recoverIntents: false),
           checkpoint.pending, checkpoint.retiredReason == nil {
            let store = LocalVaultDocumentStore(root: canonicalRoot)
            // A pending journal also reopens a file renamed while the app was
            // closed; `beginSharedEditing` enforces that it is the unique same-identity file.
            let sourceURL = try store.url(for: checkpoint.path)
            if checkpoint.path == path || !FileManager.default.fileExists(atPath: sourceURL.path) {
                let current = try store.readMetadata(path: path)
                if current.hash == localHash, MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId { return true }
            }
        }
        // Reopen exact retained clean content at a locally chosen name without
        // treating that content checkpoint as a server naming receipt.
        if state.outbox[itemId] == nil, state.conflicts[itemId] == nil,
           let baseline = state.baselines[itemId], baseline.path != path,
           let accountId = state.accountId {
            try LocalVaultDeviceState.requireLocalHandoffPrincipal(root: canonicalRoot, binding: state.binding, accountId: accountId)
            let shared = LocalVaultSharedEditingStore(root: canonicalRoot, accountId: accountId)
            if let checkpoint = try shared.checkpoint(itemId: itemId, recoverIntents: false),
               !checkpoint.pending, checkpoint.retiredReason == nil,
               checkpoint.path == path, checkpoint.projectedHash == localHash,
               !(try shared.protectionSnapshot(itemId: itemId)).protected {
                let store = LocalVaultDocumentStore(root: canonicalRoot)
                let current = try store.readMetadata(path: path)
                let matches = try store.list().filter { candidate in
                    (try? store.readMetadata(path: candidate)).flatMap { MarkdownIdentityCodec.extract(from: $0.contents.markdown)?.itemId } == itemId
                }
                if current.hash == localHash, MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId,
                   matches == [path] { return true }
            }
        }
        guard let baseline = state.baselines[itemId], baseline.path == path,
              baseline.localHash == localHash, baseline.revision.count == 64,
              baseline.revision.allSatisfy({ $0.isHexDigit }),
              state.outbox[itemId] == nil, state.conflicts[itemId] == nil else { return false }
        return true
    }

    private func persist() throws {
        guard directory.resolvingSymlinksInPath().path == directory.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
        try writeVaultSyncJournal(JSONEncoder().encode(state), to: directory.appendingPathComponent("state.json"))
    }
    // Capture immediately before synchronous journal mutations, after awaits.
    private func persist(restoring previous: State) throws {
        do { try persist() } catch { state = previous; throw error }
    }
    private func payload(_ pending: Pending) -> URL {
        directory.appendingPathComponent("outbox/\(pending.operationId).textpack")
    }
    private func hash(at url: URL) throws -> String {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= 64 * 1024 * 1024 else { throw LocalVaultDocumentStore.Failure.tooLarge }
        return TextTextStableDigest.sha256Hex(try Data(contentsOf: url))
    }
    private func binaryAssets(path: String) throws -> [String: Data] {
        let url = try LocalVaultDocumentStore(root: root).url(for: path)
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= 64 * 1024 * 1024 else { throw LocalVaultSyncFailure.invalidResponse }
        return try binaryAssets(data: Data(contentsOf: url))
    }
    private func binaryAssets(data: Data) throws -> [String: Data] {
        guard data.count <= 64 * 1024 * 1024 else { throw LocalVaultSyncFailure.invalidResponse }
        let archive = try Archive(data: data, accessMode: .read)
        var result: [String: Data] = [:], expanded: UInt64 = 0, count = 0
        for entry in archive {
            count += 1; expanded += entry.uncompressedSize
            guard count <= 10_000, expanded <= 64 * 1024 * 1024 else { throw LocalVaultSyncFailure.invalidResponse }
            let components = entry.path.split(separator: "/")
            guard !components.contains(where: { $0 == ".." || $0 == "." }) else { throw LocalVaultSyncFailure.invalidResponse }
            guard let assetsIndex = components.firstIndex(of: "assets"), assetsIndex < components.count - 1 else { continue }
            let entryPath = components[assetsIndex...].joined(separator: "/")
            guard entryPath.utf8.count <= 512, result[entryPath] == nil,
                  entry.uncompressedSize <= 16 * 1024 * 1024 else { throw LocalVaultSyncFailure.invalidResponse }
            var bytes = Data()
            _ = try archive.extract(entry) { bytes.append($0) }
            guard bytes.count <= 16 * 1024 * 1024 else { throw LocalVaultSyncFailure.invalidResponse }
            result[entryPath] = bytes
        }
        return result
    }
    private func binaryPayload(_ operationId: String) -> URL {
        directory.appendingPathComponent("outbox/\(operationId).asset")
    }
    private func stagedBinaryBytes(_ pending: BinaryPending) throws -> Data? {
        guard let expected = pending.payloadHash else { return nil }
        let url = binaryPayload(pending.operationId)
        let bytes = try StableFileSnapshot.read(url, maximumBytes: 16 * 1024 * 1024)
        guard TextTextStableDigest.sha256Hex(bytes) == expected else { throw LocalVaultSyncFailure.invalidResponse }
        return bytes
    }

    private func preserveBinaryConflict(_ pending: BinaryPending, stopped: LocalVaultSharedRename.Record? = nil, expectedRemote: LocalVaultRemoteItem? = nil) async throws -> LocalVaultRemotePack {
        try assertReplacementReadable(itemId: pending.itemId)
        let remote = try await transport.download(itemId: pending.itemId)
        try assertReplacementReadable(itemId: pending.itemId)
        try validate(remote, itemId: pending.itemId, path: remote.relativePath)
        if let stopped {
            guard let expectedRemote, remote.relativePath == expectedRemote.relativePath else { throw LocalVaultSyncFailure.changed }
            try await revalidateStoppedBinaryBinding(stopped, itemId: pending.itemId, path: pending.path)
            let fresh = try await readSyncManifest().filter { $0.itemId == pending.itemId }
            guard fresh.count == 1, fresh[0].relativePath == remote.relativePath, fresh[0].revision == remote.revision else { throw LocalVaultSyncFailure.changed }
            try await revalidateStoppedBinaryBinding(stopped, itemId: pending.itemId, path: pending.path)
        }
        let staged = try stagedBinaryBytes(pending)
        let local = try StableFileSnapshot.read(LocalVaultDocumentStore(root: root).url(for: pending.path))
        let localHash = TextTextStableDigest.sha256Hex(local)
        let folder = ".texttext/conflicts/\(pending.operationId)"
        let destination = root.appendingPathComponent(folder)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        let localPath = "\(folder)/local.textpack", remotePath = "\(folder)/remote.textpack"
        try writeVaultRecovery(local, to: root.appendingPathComponent(localPath))
        try writeVaultRecovery(remote.data, to: root.appendingPathComponent(remotePath))
        var paths = [localPath, remotePath]
        if let bytes = staged {
            let assetPath = "\(folder)/local-asset.bin"
            try writeVaultRecovery(bytes, to: root.appendingPathComponent(assetPath))
            struct Provenance: Encodable {
                let version: Int
                let operationId: String
                let itemId: String
                let path: String
                let entryPath: String
                let payloadHash: String
                let expectedHash: String?
                let lifecycle: String?
                let rawFilename: String
                let rawHash: String
            }
            let hash = TextTextStableDigest.sha256Hex(bytes)
            let provenance = Provenance(version: 1, operationId: pending.operationId, itemId: pending.itemId,
                path: pending.path, entryPath: pending.entryPath, payloadHash: hash, expectedHash: pending.expectedHash,
                lifecycle: pending.lifecycle, rawFilename: "local-asset.bin", rawHash: hash)
            let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
            try writeVaultRecovery(encoder.encode(provenance), to: destination.appendingPathComponent("asset-provenance.json"))
            paths.append(assetPath)
        }
        state.conflicts[pending.itemId] = Conflict(localHash: localHash, remoteRevision: remote.revision,
                                                  paths: paths, remotePath: remote.relativePath)
        return remote
    }

    private func adoptBinaryWinner(_ pending: BinaryPending, winner: LocalVaultRemotePack) throws -> Bool {
        try assertReplacementReadable(itemId: pending.itemId)
        let path = pending.path, itemId = pending.itemId
        let baseline = state.baselines[itemId]
        let winnerAsset = try binaryAssets(data: winner.data)[pending.entryPath]
        let winnerHash = winnerAsset.map(TextTextStableDigest.sha256Hex)
        let localHash = try binaryAssets(path: path)[pending.entryPath].map(TextTextStableDigest.sha256Hex)
        let current = try namingDocument(path, itemId: itemId)
        let updated: LocalVaultDocumentStore.Document
        if localHash == pending.payloadHash {
            updated = try sharedStore.applyRemoteBinary(itemId: itemId, path: path,
                expectedHash: current.hash, entryPath: pending.entryPath,
                expectedAssetHash: pending.payloadHash, bytes: winnerAsset)
        } else if localHash == winnerHash {
            // A previous process installed the winner, then stopped before
            // recording its receipt. The binary intent recovers on read.
            updated = current
        } else { return false }
        sharedSessions[itemId]?.hash = updated.hash
        let previous = state
        if let winnerHash { state.binaryBaselines?[itemId, default: [:]][pending.entryPath] = winnerHash }
        else { state.binaryBaselines?[itemId]?.removeValue(forKey: pending.entryPath) }
        if state.baselines[itemId] == baseline, baseline?.path == path, baseline?.localHash == current.hash, updated.hash != current.hash {
            state.baselines[itemId]?.localHash = updated.hash
        }
        if state.baselines[itemId]?.revision == baseline?.revision, baseline?.path == path, updated.hash == winner.revision {
            // Exact complete pack equality, unlike an asset map, proves text too.
            state.baselines[itemId]?.localHash = updated.hash
            state.baselines[itemId]?.revision = winner.revision
        }
        state.binaryRevisions?.removeValue(forKey: itemId)
        state.binaryOutbox?.removeValue(forKey: itemId)
        state.conflicts.removeValue(forKey: itemId)
        try persist(restoring: previous)
        if pending.payloadHash != nil { try? FileManager.default.removeItem(at: binaryPayload(pending.operationId)) }
        return true
    }

    private func requireStoppedBinaryNativeBinding(_ record: LocalVaultSharedRename.Record, itemId: String, path: String) throws {
        let context = try Self.sharedRenameContext(root: root, binding: state.binding, accountId: accountId)
        try LocalVaultSharedRename.validate(record, rootHash: context.rootHash, scope: context.scope)
        guard state.sharedRenames?[itemId] == record, record.phase == .stopped,
              record.scope == context.scope, record.rootHash == context.rootHash,
              transport.protectedRenameBinding == context.scope, record.request.itemId == itemId,
              state.lifecycles?[itemId] == record.lifecycle, record.resolution?.localPath == path,
              try uniqueSameIdentityPath(itemId: itemId, excluding: "") == path,
              state.outbox[itemId] == nil, state.folderCaseCommand == nil,
              try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: itemId) == nil else { throw LocalVaultSyncFailure.changed }
        let protection = try namingProtection(itemId)
        guard !protection.fingerprints.keys.contains(where: { $0.hasSuffix("intent.json") }) else { throw LocalVaultSyncFailure.changed }
        let checkpoint = try namingCheckpoint(itemId)
        let current = try namingMetadata(path, itemId: itemId)
        guard checkpoint?.itemId == itemId, checkpoint?.path == path, checkpoint?.retiredReason == nil, checkpoint?.projectedHash == current.hash,
              MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId,
              sharedSessions[itemId]?.retired != true else { throw LocalVaultSyncFailure.changed }
    }
    private func requireStoppedBinaryBinding(_ record: LocalVaultSharedRename.Record, itemId: String, path: String, remote: LocalVaultRemoteItem,
        generations: LocalVaultMirrorPathGenerations? = nil) throws {
        try requireStoppedBinaryNativeBinding(record, itemId: itemId, path: path)
        guard !remote.isDeleted,
              LocalVaultSharedRename.matchesStoppedFacts(record, localPath: path, remotePath: remote.relativePath,
                  localLifecycle: state.lifecycles?[itemId], remoteLifecycle: remote.lifecycle, unique: true,
                  localGeneration: generations?.local, remoteGeneration: generations?.remote) else { throw LocalVaultSyncFailure.changed }
    }
    private func revalidateStoppedBinaryBinding(_ record: LocalVaultSharedRename.Record, itemId: String, path: String) async throws {
        try requireStoppedBinaryNativeBinding(record, itemId: itemId, path: path)
        let baseline = state.baselines[itemId], pending = state.binaryOutbox?[itemId], conflict = state.conflicts[itemId]
        let checkpoint = try namingCheckpoint(itemId)
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let checkpointBytes = try checkpoint.map { try encoder.encode($0) }
        let metadata = try namingMetadata(path, itemId: itemId)
        func current() throws {
            try requireStoppedBinaryNativeBinding(record, itemId: itemId, path: path)
            guard state.baselines[itemId] == baseline, state.binaryOutbox?[itemId] == pending, state.conflicts[itemId] == conflict,
                  try namingCheckpoint(itemId).map({ try encoder.encode($0) }) == checkpointBytes,
                  try namingMetadata(path, itemId: itemId).hash == metadata.hash else { throw LocalVaultSyncFailure.changed }
        }
        let items = try await readSyncManifest().filter { $0.itemId == itemId }; try current()
        guard items.count == 1, let fresh = items.first else { throw LocalVaultSyncFailure.changed }
        let facts = try await generationFacts(itemId: itemId, remote: fresh, baseline: baseline, path: path, checkpoint: checkpoint,
            retained: record.generation, pendingBinaryRecord: record, current: current)
        try requireStoppedBinaryBinding(record, itemId: itemId, path: path, remote: fresh, generations: .init(local: facts.local, remote: facts.remote))
        let permitted = await transport.canWrite(itemId: itemId, path: fresh.relativePath, existing: true); try current()
        guard permitted else { throw LocalVaultSyncFailure.changed }
        try requireStoppedBinaryBinding(record, itemId: itemId, path: path, remote: fresh, generations: .init(local: facts.local, remote: facts.remote))
    }
    private func syncOpenBinary(itemId: String, path: String, remote: LocalVaultRemoteItem, stopped: LocalVaultSharedRename.Record? = nil) async throws -> Bool {
        try assertReplacementReadable(itemId: itemId)
        if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
        let authorityPath = stopped == nil ? path : remote.relativePath
        if let pending = state.binaryOutbox?[itemId], !pending.conflicted,
           !remote.isDeleted, (pending.lifecycle != remote.lifecycle || stopped == nil && pending.path != remote.relativePath) {
            _ = try await preserveBinaryConflict(pending, stopped: stopped, expectedRemote: remote)
            let previous = state
            state.binaryOutbox?[itemId]?.conflicted = true
            try persist(restoring: previous)
            return false
        }
        guard !remote.isDeleted, remote.relativePath == path || stopped != nil,
              let baseline = state.baselines[itemId], baseline.path == path,
              state.lifecycles?[itemId] == remote.lifecycle,
              await transport.canWrite(itemId: itemId, path: authorityPath, existing: true) else { return false }
        try assertReplacementReadable(itemId: itemId)
        if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
        var pending = state.binaryOutbox?[itemId]
        if let pending, pending.conflicted {
            guard let conflict = state.conflicts[itemId], conflict.remotePath == (stopped == nil ? path : remote.relativePath),
                  conflict.paths.allSatisfy({ FileManager.default.fileExists(atPath: root.appendingPathComponent($0).path) })
            else { return false }
            let winner = try await transport.download(itemId: itemId)
            try assertReplacementReadable(itemId: itemId)
            if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
            guard winner.revision == conflict.remoteRevision else { return false }
            try validate(winner, itemId: itemId, path: stopped == nil ? path : remote.relativePath)
            if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
            return try adoptBinaryWinner(pending, winner: winner)
        }
        if pending == nil {
            guard let hashes = state.binaryBaselines?[itemId] else { return false }
            let url = try LocalVaultDocumentStore(root: root).url(for: path)
            guard FileManager.default.fileExists(atPath: url.path) else { return false }
            let assets = try binaryAssets(path: path)
            let changed = Set(hashes.keys).union(assets.keys).sorted().first {
                hashes[$0] != assets[$0].map { TextTextStableDigest.sha256Hex($0) }
            }
            guard let entry = changed else { return false }
            guard try sharedStore.projectionContentMatches(itemId: itemId, path: path) else { return false }
            let operationId = UUID().uuidString.lowercased()
            let bytes = assets[entry]
            if let bytes { try writeVaultSyncJournal(bytes, to: binaryPayload(operationId)) }
            pending = BinaryPending(itemId: itemId, path: path, entryPath: entry,
                                    expectedHash: hashes[entry], lifecycle: remote.lifecycle,
                                    payloadHash: bytes.map { TextTextStableDigest.sha256Hex($0) }, operationId: operationId)
            let previous = state
            if state.binaryOutbox == nil { state.binaryOutbox = [:] }
            state.binaryOutbox?[itemId] = pending
            try persist(restoring: previous) // Exact bytes and operation ID precede the request.
        }
        guard let pending, pending.lifecycle == remote.lifecycle, pending.path == path else {
            if state.binaryOutbox?[itemId] != nil {
                let previous = state
                state.binaryOutbox?[itemId]?.conflicted = true; try persist(restoring: previous)
            }
            return false
        }
        guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
        // The binary CAS lane permits assets beside a text lease; ownership is
        // still reported truthfully rather than hidden from the shared owner.
        let editorOwned = try sharedProtection(itemId: itemId)
        let permitted = await transport.canWrite(itemId: itemId, path: authorityPath, existing: true)
        if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
        guard state.binaryOutbox?[itemId] == pending, state.baselines[itemId] == baseline else { return false }
        let selected = try await mirrorPolicy.queue(.init(candidates: [.init(operationId: pending.operationId,
            conflicted: pending.conflicted, editorOwned: editorOwned, recoveryBlocked: false, permitted: permitted)],
            budget: 1, lane: "binary"))
        guard selected.operationIds == [pending.operationId],
              await transport.canWrite(itemId: itemId, path: authorityPath, existing: true),
              state.binaryOutbox?[itemId] == pending, state.baselines[itemId] == baseline,
              state.lifecycles?[itemId] == remote.lifecycle else { return false }
        try Task.checkCancellation()
        if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
        try assertReplacementReadable(itemId: itemId)
        do {
            let bytes = try stagedBinaryBytes(pending)
            let receiptRevision = try await transport.binaryPatch(itemId: itemId, operationId: pending.operationId,
                entryPath: pending.entryPath, expectedHash: pending.expectedHash,
                expectedLifecycle: pending.lifecycle, bytes: bytes)
            try assertReplacementReadable(itemId: itemId)
            if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
            guard state.binaryOutbox?[itemId] == pending, state.baselines[itemId] == baseline,
                  state.lifecycles?[itemId] == remote.lifecycle else { return false }
            let previous = state
            if state.binaryBaselines == nil { state.binaryBaselines = [:] }
            if bytes == nil { state.binaryBaselines?[itemId]?.removeValue(forKey: pending.entryPath) }
            else { state.binaryBaselines?[itemId, default: [:]][pending.entryPath] = TextTextStableDigest.sha256Hex(bytes!) }
            // This receipt covers one asset, not unrelated text or the
            // complete asset manifest at its opaque full-pack revision.
            state.binaryRevisions?.removeValue(forKey: itemId)
            if let complete = try? namingDocument(path, itemId: itemId), complete.hash == receiptRevision {
                state.baselines[itemId]?.localHash = complete.hash
                state.baselines[itemId]?.revision = receiptRevision
            }
            state.binaryOutbox?.removeValue(forKey: itemId)
            try persist(restoring: previous)
            if pending.payloadHash != nil { try? FileManager.default.removeItem(at: binaryPayload(pending.operationId)) }
            return true
        } catch LocalVaultSyncFailure.conflict {
            let winner = try await preserveBinaryConflict(pending, stopped: stopped, expectedRemote: remote)
            let previous = state
            state.binaryOutbox?[itemId]?.conflicted = true
            try persist(restoring: previous) // Both packs and the exact unsent asset are durable before suppressing retries.
            // The server's CAS winner owns the main path; the losing full pack
            // remains durable. A racing local edit leaves the conflict fenced.
            if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
            return try adoptBinaryWinner(pending, winner: winner)
        }
    }
    private func receiveOpenBinary(itemId: String, path: String, remote: LocalVaultRemoteItem, stopped: LocalVaultSharedRename.Record? = nil) async throws -> Bool {
        try assertReplacementReadable(itemId: itemId)
        if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
        guard !remote.isDeleted, remote.relativePath == path || stopped != nil,
              let baseline = state.baselines[itemId], baseline.path == path,
              state.binaryRevisions?[itemId] != remote.revision,
              let known = state.binaryBaselines?[itemId],
              state.outbox[itemId] == nil, state.binaryOutbox?[itemId] == nil,
              state.conflicts[itemId] == nil,
              state.lifecycles?[itemId] == remote.lifecycle else { return false }
        let manifest = try await transport.binaryManifest(itemId: itemId)
        try assertReplacementReadable(itemId: itemId)
        if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
        guard manifest.revision == remote.revision, state.baselines[itemId] == baseline else { throw LocalVaultSyncFailure.changed }
        var incoming: [String: LocalVaultBinaryManifest.Entry] = [:]
        for entry in manifest.entries {
            guard entry.path.hasPrefix("assets/"), entry.path.utf8.count <= 512,
                  !entry.path.contains("\\"), entry.size >= 0, entry.size <= 16 * 1024 * 1024,
                  entry.sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  incoming[entry.path] == nil else { throw LocalVaultSyncFailure.invalidResponse }
            incoming[entry.path] = entry
        }
        var didChange = false
        var incorporatedHash: String? = baseline.localHash
        for entryPath in Set(known.keys).union(incoming.keys).sorted() where known[entryPath] != incoming[entryPath]?.sha256 {
            let local = try binaryAssets(path: path)[entryPath].map(TextTextStableDigest.sha256Hex)
            let old = known[entryPath]
            let target = incoming[entryPath]?.sha256
            guard local == old || local == target else { throw LocalVaultSyncFailure.conflict }
            if local != target {
                let bytes: Data?
                if incoming[entryPath] != nil { bytes = try await transport.binaryRead(itemId: itemId, entryPath: entryPath) }
                else { bytes = nil }
                try assertReplacementReadable(itemId: itemId)
                if let stopped { try await revalidateStoppedBinaryBinding(stopped, itemId: itemId, path: path) }
                guard state.baselines[itemId] == baseline else { throw LocalVaultSyncFailure.changed }
                guard bytes == nil || (bytes!.count == incoming[entryPath]!.size && TextTextStableDigest.sha256Hex(bytes!) == target) else { throw LocalVaultSyncFailure.invalidResponse }
                let current = try namingDocument(path, itemId: itemId)
                if current.hash != incorporatedHash { incorporatedHash = nil }
                let updated = try sharedStore.applyRemoteBinary(itemId: itemId, path: path,
                    expectedHash: current.hash, entryPath: entryPath, expectedAssetHash: old, bytes: bytes)
                sharedSessions[itemId]?.hash = updated.hash
                if incorporatedHash != nil { incorporatedHash = updated.hash }
                didChange = true
            }
            if target == nil { state.binaryBaselines?[itemId]?.removeValue(forKey: entryPath) }
            else { state.binaryBaselines?[itemId, default: [:]][entryPath] = target }
            try persist()
        }
        if didChange, let incorporatedHash, state.baselines[itemId] == baseline {
            // Asset application proves only these bytes, not incorporation of
            // unrelated peer text in the full remote revision.
            state.baselines[itemId]?.localHash = incorporatedHash
        }
        let complete = try namingDocument(path, itemId: itemId)
        if state.baselines[itemId]?.revision == baseline.revision, complete.hash == remote.revision {
            state.baselines[itemId]?.localHash = complete.hash
            state.baselines[itemId]?.revision = remote.revision
        }
        if state.binaryRevisions == nil { state.binaryRevisions = [:] }
        state.binaryRevisions?[itemId] = remote.revision
        try persist()
        return didChange
    }
    private func validate(_ pack: LocalVaultRemotePack, itemId: String, path: String) throws {
        guard pack.relativePath == path, pack.data.count <= 64 * 1024 * 1024,
              TextTextStableDigest.sha256Hex(pack.data) == pack.revision else { throw LocalVaultSyncFailure.invalidResponse }
        _ = try LocalVaultDocumentStore(root: root).url(for: path)
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let url = scratch.appendingPathComponent("remote.textpack")
        try pack.data.write(to: url)
        let contents = try TextTextTextBundlePackage.read(from: url, in: scratch)
        guard MarkdownIdentityCodec.extract(from: contents.markdown)?.itemId == itemId else {
            throw LocalVaultSyncFailure.invalidResponse
        }
    }

    /// expectedLocal nil means create-only. File coordination and a final byte
    /// check prevent a download from replacing an intervening editor save.
    private func install(_ pack: LocalVaultRemotePack, itemId: String, path: String, expectedLocal: String?) throws {
        try assertReplacementReadable(itemId: itemId)
        guard try !sharedProtection(itemId: itemId) else { throw LocalVaultSharedFailure.protected }
        try validate(pack, itemId: itemId, path: path)
        // Bind the installed bytes, not an earlier manifest snapshot, to their
        // lifecycle. A concurrent restore can change generation during download.
        var installedLifecycle: String?
        let archive = try Archive(data: pack.data, accessMode: .read)
        if let entry = archive["texttext-lifecycle.json"] {
            guard entry.uncompressedSize <= 4096 else { throw LocalVaultSyncFailure.invalidResponse }
            var data = Data(); _ = try archive.extract(entry) { data.append($0) }
            struct Marker: Decodable { let version: Int; let generation: String }
            let marker = try JSONDecoder().decode(Marker.self, from: data)
            guard marker.version == 1, !marker.generation.isEmpty else { throw LocalVaultSyncFailure.invalidResponse }
            installedLifecycle = marker.generation
        }
        let store = LocalVaultDocumentStore(root: root)
        if let expectedLocal {
            // One replacement primitive owns editor and downloaded projections.
            // In particular, a final-check race must retain the displaced inode.
            _ = try store.replaceExact(path: path, expectedHash: expectedLocal, bytes: pack.data)
        } else {
            let target = try store.url(for: path)
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            var error: NSError?
            var result: Result<Void, Error>?
            NSFileCoordinator().coordinate(writingItemAt: target, options: .forReplacing, error: &error) { target in
                result = Result {
                    try assertReplacementReadable(itemId: itemId)
                    guard !FileManager.default.fileExists(atPath: target.path) else { throw LocalVaultSyncFailure.changed }
                    let staging = target.deletingLastPathComponent().appendingPathComponent(".texttext-download-\(UUID().uuidString)")
                    try pack.data.write(to: staging, options: .atomic)
                    defer { try? FileManager.default.removeItem(at: staging) }
                    try FileManager.default.moveItem(at: staging, to: target)
                }
            }
            if let error { throw error }
            guard let result else { throw LocalVaultSyncFailure.changed }
            try result.get()
        }
        if let installedLifecycle {
            if state.lifecycles == nil { state.lifecycles = [:] }
            state.lifecycles?[itemId] = installedLifecycle
        }
    }

    private func pendingRecoveryBytes(_ pending: Pending) throws -> Data? {
        let source = payload(pending)
        // Legacy deletion intents did not promise a staged history copy.
        if pending.action == "delete", !FileManager.default.fileExists(atPath: source.path) { return nil }
        let bytes = try StableFileSnapshot.read(source)
        guard TextTextStableDigest.sha256Hex(bytes) == pending.hash else { throw LocalVaultSyncFailure.invalidResponse }
        return bytes
    }

    private func preserveConflict(_ pending: Pending, remote: LocalVaultRemotePack, verifiedLocal: Data? = nil) throws -> [String] {
        try validate(remote, itemId: pending.itemId, path: remote.relativePath)
        let local = try verifiedLocal ?? pendingRecoveryBytes(pending)
        if let local { guard TextTextStableDigest.sha256Hex(local) == pending.hash else { throw LocalVaultSyncFailure.invalidResponse } }
        let folder = ".texttext/conflicts/\(pending.operationId)"
        let destination = root.appendingPathComponent(folder)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        var paths: [String] = []
        if let local {
            let path = "\(folder)/local-\((pending.path as NSString).lastPathComponent)"
            try writeVaultRecovery(local, to: root.appendingPathComponent(path))
            paths.append(path)
        }
        let remotePath = "\(folder)/remote-\((remote.relativePath as NSString).lastPathComponent)"
        try writeVaultRecovery(remote.data, to: root.appendingPathComponent(remotePath))
        paths.append(remotePath)
        state.conflicts[pending.itemId] = Conflict(localHash: pending.hash, remoteRevision: remote.revision,
                                                 paths: paths, remotePath: remote.relativePath)
        return paths
    }

    private func preserveDeletedConflict(_ pending: Pending, tombstone: LocalVaultRemoteItem) throws -> [String] {
        let local = try pendingRecoveryBytes(pending)
        let folder = ".texttext/conflicts/\(pending.operationId)"
        let destination = root.appendingPathComponent(folder)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        var paths: [String] = []
        if let local {
            let path = "\(folder)/local-\((pending.path as NSString).lastPathComponent)"
            try writeVaultRecovery(local, to: root.appendingPathComponent(path))
            paths.append(path)
        }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        try writeVaultRecovery(encoder.encode(tombstone), to: destination.appendingPathComponent("remote-deletion.json"))
        state.conflicts[pending.itemId] = Conflict(localHash: pending.hash, remoteRevision: tombstone.revision,
                                                 paths: paths, remotePath: tombstone.relativePath)
        return paths
    }

    private func stage(itemId: String, path: String, hash: String, base: String?,
                       bytes: Data?, action: String? = nil, newPath: String? = nil,
                       originMarkerHash: String? = nil, replacingSharedProjection: Bool = false) throws -> Pending {
        guard try !sharedProtection(itemId: itemId) else { throw LocalVaultSharedFailure.protected }
        let pending = Pending(itemId: itemId, path: path, hash: hash, baseRevision: base,
                              operationId: UUID().uuidString.lowercased(), action: action, newPath: newPath,
                              nativeEditor: originMarkerHash == hash,
                              lifecycle: state.lifecycles?[itemId], originMarkerHash: originMarkerHash)
        if let bytes { try writeVaultSyncJournal(bytes, to: payload(pending)) }
        let previous = state
        if replacingSharedProjection { state.sharedDownloads?.removeValue(forKey: itemId) }
        state.outbox[itemId] = pending
        try persist(restoring: previous)
        // The outbox now owns this origin through retries. Never consume the
        // marker before its pending upload and origin are durable together.
        if let originMarkerHash { try editOrigins.consumeNativeSave(path: path, hash: originMarkerHash) }
        return pending
    }

    public func retainedConflictCopies(path: String) throws -> [LocalVaultDocumentStore.RecoveryEntry] {
        try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
        guard let accountId else { throw LocalVaultSharedFailure.account }
        try LocalVaultAccountRootOwnership.open(root: root, binding: state.binding, accountId: accountId)
        let store = LocalVaultDocumentStore(root: root)
        var entries: [LocalVaultDocumentStore.RecoveryEntry] = []
        for (itemId, conflict) in state.conflicts where state.baselines[itemId]?.path == path || conflict.remotePath == path {
            for location in conflict.paths.prefix(2) {
                let name = (location as NSString).lastPathComponent
                let hash = name.hasPrefix("local-") ? conflict.localHash : conflict.remoteRevision
                if let copy = try? store.verifiedConflictCopy(location: location, path: path, itemId: itemId, hash: hash) {
                    entries.append(copy)
                }
            }
        }
        return entries
    }

    private func conflictCanRemainArchived(_ entry: ArchivedConflict, remote: LocalVaultRemoteItem?) throws -> Bool {
        let id = entry.id
        guard let remote, remote.isDeleted, remote.relativePath == entry.path,
              remote.revision == entry.remoteRevision, remote.lifecycle == entry.remoteLifecycle,
              let conflict = state.conflicts[id], conflict.localHash == entry.hash,
              conflict.remoteRevision == (entry.formerDeletionRevision ?? entry.remoteRevision), conflict.remotePath == entry.path,
              conflict.paths.contains(entry.location),
              state.baselines[id]?.path == entry.path, state.baselines[id]?.localHash == entry.baselineHash,
              state.outbox[id] == nil, state.binaryOutbox?[id] == nil, state.sharedRenames?[id] == nil,
              state.sharedDownloads?[id] != true, state.folderCaseCommand == nil, sharedSessions[id] == nil,
              try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id) == nil,
              try !namingProtection(id).protected,
              try !FileManager.default.fileExists(atPath: LocalVaultDocumentStore(root: root).url(for: entry.path).path) else { return false }
        if let formerRevision = entry.formerDeletionRevision {
            // Keep receipts valid only while the manifest still links the
            // retained deletion to the exact synced successor generation.
            guard remote.restoreFromRevision == formerRevision, let lifecycle = remote.lifecycle,
                  state.lifecycles?[id] == lifecycle, state.baselines[id]?.revision == remote.revision else { return false }
        }
        return try LocalVaultDocumentStore(root: root).conflictArtifactFingerprints(location: entry.location) == entry.fingerprints
    }

    private func conflictArchiveSnapshot(_ manifest: [LocalVaultRemoteItem], accountId: String, path: String?, copyId: String?) throws
        -> ([ArchivedConflict], ConflictArchiveReview) {
        let store = LocalVaultDocumentStore(root: root)
        let liveIds = try Set(store.generationPaths().map { path in
            guard let id = MarkdownIdentityCodec.extract(from: try store.generationMetadata(path: path).contents.markdown)?.itemId else {
                throw LocalVaultSyncFailure.invalidResponse
            }
            return id
        })
        var byId: [String: LocalVaultRemoteItem] = [:]
        for item in manifest {
            guard byId.updateValue(item, forKey: item.itemId) == nil else { throw LocalVaultSyncFailure.invalidResponse }
        }
        var eligible: [ArchivedConflict] = [], ineligible = 0
        var individualPaths: Set<String> = []
        for (id, conflict) in state.conflicts.sorted(by: { $0.key < $1.key }) {
            if let path, conflict.remotePath != path && state.baselines[id]?.path != path { continue }
            guard !liveIds.contains(id) else { ineligible += 1; continue }
            guard let baseline = state.baselines[id], let remote = byId[id], remote.isDeleted else { ineligible += 1; continue }
            if let existing = state.archivedConflicts?[id],
               (try? conflictCanRemainArchived(existing, remote: remote)) == true { continue }
            guard let location = conflict.paths.first(where: { ($0 as NSString).lastPathComponent.hasPrefix("local-") }),
                  let fingerprints = try? store.conflictArtifactFingerprints(location: location),
                  let tombstone = try? store.verifiedConflictTombstone(location: location), tombstone.isDeleted,
                  tombstone.itemId == id, tombstone.relativePath == remote.relativePath,
                  tombstone.revision == conflict.remoteRevision else { ineligible += 1; continue }
            let reDeleted = tombstone.revision != remote.revision || tombstone.lifecycle != remote.lifecycle
            // Within one lifecycle, a different revision is not a restore.
            if reDeleted, (remote.lifecycle == nil || tombstone.lifecycle == remote.lifecycle) {
                ineligible += 1; continue
            }
            let entry = ArchivedConflict(id: id, path: remote.relativePath, hash: conflict.localHash, baselineHash: baseline.localHash,
                                         remoteRevision: remote.revision, remoteLifecycle: remote.lifecycle,
                                         formerDeletionRevision: reDeleted ? tombstone.revision : nil,
                                         location: location, fingerprints: fingerprints)
            guard (try? conflictCanRemainArchived(entry, remote: remote)) == true,
                  let copy = try? store.verifiedConflictCopy(location: location, path: entry.path, itemId: id, hash: entry.hash),
                  (try? store.conflictArtifactFingerprints(location: location)) == fingerprints else {
                ineligible += 1; continue
            }
            if let copyId {
                if copy.id == copyId { eligible.append(entry) }
            } else if reDeleted || entry.hash != entry.baselineHash {
                individualPaths.insert(entry.path)
            } else {
                eligible.append(entry)
            }
        }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let scope = [accountId, state.binding.origin.absoluteString, state.binding.workspaceId, path ?? "", copyId ?? ""]
        let revision = TextTextStableDigest.sha256Hex(try encoder.encode(scope) + encoder.encode(eligible))
        return (eligible, ConflictArchiveReview(revision: revision, paths: eligible.map(\.path).sorted(), ineligible: ineligible,
            individualPaths: individualPaths.sorted(), reDeletedPaths: eligible.filter { $0.formerDeletionRevision != nil }.map(\.path).sorted()))
    }

    public func reviewConflictArchive(expectedRevision: String? = nil, path: String? = nil, copyId: String? = nil, beforeAcknowledge: @Sendable () async throws -> Void)
        async throws -> ConflictArchiveReview {
        guard !running else { throw LocalVaultSyncFailure.busy }
        guard (path == nil) == (copyId == nil), (copyId?.utf8.count ?? 0) <= 8192 else {
            throw LocalVaultSyncFailure.invalidResponse
        }
        if let path { _ = try LocalVaultDocumentStore(root: root).url(for: path) }
        guard let accountId else { throw LocalVaultSharedFailure.account }
        try LocalVaultAccountRootOwnership.open(root: root, binding: state.binding, accountId: accountId)
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        running = true
        defer { running = false }
        try await beforeAcknowledge()
        let catalog = try await transport.finderCatalog()
        guard catalog.structureRevision != nil else { throw LocalVaultSharedFailure.account }
        try await beforeAcknowledge()
        try Task.checkCancellation()
        try LocalVaultAccountRootOwnership.open(root: root, binding: state.binding, accountId: accountId)
        let (entries, review) = try conflictArchiveSnapshot(catalog.items, accountId: accountId, path: path, copyId: copyId)
        if let expectedRevision {
            guard review.revision == expectedRevision, !entries.isEmpty else { throw LocalVaultSyncFailure.changed }
            let original = state.archivedConflicts
            if state.archivedConflicts == nil { state.archivedConflicts = [:] }
            for entry in entries { state.archivedConflicts?[entry.id] = entry }
            do { try persist() }
            catch { state.archivedConflicts = original; throw error }
        }
        return review
    }

    public func knownLocalPaths() -> Set<String> { Set(state.baselines.values.map(\.path)).union(state.outbox.values.filter { $0.baseRevision != nil }.map(\.path)) }

    /// Resolve the hosted revision of the exact local pack the person opened.
    /// A clean shared-editor projection can be newer than the mirror baseline.
    public func hostedRevisionForCleanLocalPack(itemId: String, path: String, localHash: String) throws -> String {
        try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        try assertReplacementReadable(itemId: itemId)
        guard let baseline = state.baselines[itemId], baseline.path == path,
              state.outbox[itemId] == nil, state.binaryOutbox?[itemId] == nil, state.conflicts[itemId] == nil,
              state.folderCaseCommand == nil, state.sharedRenames?[itemId] == nil,
              sharedSessions[itemId]?.retired != true,
              try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: itemId) == nil,
              try !namingProtection(itemId).protected else { throw LocalVaultSyncFailure.changed }
        let revision: String
        if let checkpoint = try namingCheckpoint(itemId) {
            guard checkpoint.path == path, checkpoint.projectedHash == localHash else { throw LocalVaultSyncFailure.changed }
            revision = checkpoint.acknowledgedRevision
        } else {
            guard baseline.localHash == localHash else { throw LocalVaultSyncFailure.changed }
            revision = baseline.revision
        }
        let current = try namingMetadata(path, itemId: itemId)
        guard revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              current.hash == localHash, MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId else {
            throw LocalVaultSyncFailure.changed
        }
        return revision
    }

    public func canEditLocalPath(_ path: String) async -> Bool {
        if let itemId = state.identities?[path] { return await canEditLocalItem(itemId: itemId, path: path) }
        if let known = state.baselines.first(where: { $0.value.path == path }) { return await canEditLocalItem(itemId: known.key, path: path) }
        if let pending = state.outbox.values.first(where: { $0.path == path || $0.newPath == path }) { return await canEditLocalItem(itemId: pending.itemId, path: path) }
        return await transport.canWrite(itemId: "", path: path, existing: false)
    }

    public func canEditLocalItem(itemId: String, path: String) async -> Bool {
        await transport.canWrite(itemId: itemId, path: path, existing: state.baselines[itemId] != nil || state.outbox[itemId]?.baseRevision != nil)
    }

    private func canSend(_ pending: Pending) async -> Bool {
        if pending.action == "rename" || pending.action == "delete" {
            guard await transport.canOrganize() else { return false }
        }
        return await transport.canWrite(itemId: pending.itemId, path: pending.newPath ?? pending.path, existing: state.baselines[pending.itemId] != nil || pending.baseRevision != nil)
    }
    private func adoptQueuedUploadPath(_ pending: Pending, remote: LocalVaultRemoteItem?, budget: Int,
                                       report: inout LocalVaultSyncReport) async throws -> Pending? {
        // This policy only owns adoption of an existing queued upload to a
        // different authoritative live path. Ordinary sends keep their owner.
        guard pending.action == nil, let remote, !remote.isDeleted, remote.relativePath != pending.path else { return pending }
        deferredQueuedUploads.insert(pending.operationId)
        guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
        let id = pending.itemId, binding = state.binding, savedAccount = state.accountId
        let canonicalRoot = root.standardizedFileURL.resolvingSymlinksInPath()
        let device = LocalVaultDeviceState.directory(root: root)
        let ownerURL = device.appendingPathComponent(LocalVaultAccountRootOwnership.fileName)
        func ownerBytes() throws -> Data? {
            guard FileManager.default.fileExists(atPath: ownerURL.path) else { return nil }
            return try StableFileSnapshot.read(ownerURL, maximumBytes: 4096)
        }
        struct Target: Encodable {
            let accountId: String?
            let pending: Pending?, baseline: Baseline?, conflict: Conflict?, lifecycle: String?, binary: BinaryPending?
            let binaryBaselines: [String: String]?, binaryRevision: String?
            let saved: LocalVaultSharedRename.Record?, pull: Bool?, folder: LocalVaultFolderCaseSync.Command?
        }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        func target(_ value: State) throws -> Data {
            try encoder.encode(Target(accountId: value.accountId, pending: value.outbox[id], baseline: value.baselines[id], conflict: value.conflicts[id],
                lifecycle: value.lifecycles?[id], binary: value.binaryOutbox?[id], binaryBaselines: value.binaryBaselines?[id], binaryRevision: value.binaryRevisions?[id], saved: value.sharedRenames?[id],
                pull: value.sharedDownloads?[id], folder: value.folderCaseCommand))
        }
        func diskTarget() throws -> Data {
            do { return try target(Self.decodeState(StableFileSnapshot.read(directory.appendingPathComponent("state.json"), maximumBytes: 90 * 1024 * 1024), root: root, binding: binding)) }
            catch { throw QueuedUploadPathFailure.changedDurableState }
        }
        func projectionSnapshot() throws -> [String: String] {
            var hashes: [String: String] = [:]
            let shared = device.appendingPathComponent("shared-editing").appendingPathComponent(id)
            for name in ["projection.textpack", "binary-next.textpack"] {
                let url = shared.appendingPathComponent(name)
                if FileManager.default.fileExists(atPath: url.path) {
                    hashes[name] = TextTextStableDigest.sha256Hex(try StableFileSnapshot.read(url, maximumBytes: 64 * 1024 * 1024))
                }
            }
            return hashes
        }
        let captured = try target(state), durable = try diskTarget(), baseline = state.baselines[id]
        guard captured == durable else { throw QueuedUploadPathFailure.changedDurableState }
        do {
            let owner = try ownerBytes(), transportBinding = transport.protectedRenameBinding
            let context = try? Self.sharedRenameContext(root: root, binding: binding, accountId: accountId)
            let authorityVerified = context != nil && transportBinding == context?.scope
            let projections = try projectionSnapshot()
            let protection = try namingProtection(id), live = sharedSessions[id]
            let deletion = try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id)
            let path = try uniqueSameIdentityPath(itemId: id, excluding: "")
            let metadata = try path.map { try namingMetadata($0, itemId: id) }
            let staged = try StableFileSnapshot.read(payload(pending), maximumBytes: 64 * 1024 * 1024)
            try validate(.init(data: staged, relativePath: pending.path, revision: pending.hash), itemId: id, path: pending.path)
            func current() throws {
                try Task.checkCancellation()
                guard try diskTarget() == durable else { throw QueuedUploadPathFailure.changedDurableState }
                try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
                if let accountId { try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: accountId) }
                let freshContext = try? Self.sharedRenameContext(root: root, binding: binding, accountId: accountId)
                guard freshContext?.rootHash == context?.rootHash, freshContext?.scope == context?.scope,
                      root.standardizedFileURL.resolvingSymlinksInPath() == canonicalRoot,
                      LocalVaultDeviceState.directory(root: root) == device, state.binding == binding, state.accountId == savedAccount,
                      transport.protectedRenameBinding == transportBinding, try ownerBytes() == owner,
                      try target(state) == captured, try projectionSnapshot() == projections,
                      try namingProtection(id) == protection,
                      try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id) == deletion,
                      sharedSessions[id]?.token == live?.token, sharedSessions[id]?.path == live?.path,
                      sharedSessions[id]?.hash == live?.hash, sharedSessions[id]?.retired == live?.retired,
                      try uniqueSameIdentityPath(itemId: id, excluding: "") == path,
                      try StableFileSnapshot.read(payload(pending), maximumBytes: 64 * 1024 * 1024) == staged else { throw LocalVaultSyncFailure.changed }
                if let path, let metadata {
                    let fresh = try namingMetadata(path, itemId: id)
                    guard fresh.hash == metadata.hash, MarkdownIdentityCodec.extract(from: fresh.contents.markdown)?.itemId == id else { throw LocalVaultSyncFailure.changed }
                }
                try assertReplacementReadable(itemId: id)
            }
            try current()
            let permitted = await transport.canWrite(itemId: id, path: remote.relativePath, existing: true); try current()
            let deletionObject = try deletion.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let deletionPath = deletionObject?["path"] as? String
            let intentPresent = protection.fingerprints.keys.contains { $0.hasSuffix("intent.json") }
            let observed = LocalVaultMirrorQueuedUploadPathObservation(pendingKind: "upload", pendingConflicted: state.conflicts[id] != nil,
                pendingUnique: state.outbox[id] == pending, pendingPath: pending.path, pendingBaseRevision: pending.baseRevision,
                pendingLifecycle: pending.lifecycle, baselinePath: baseline?.path, baselineRevision: baseline?.revision,
                baselineLifecycle: state.lifecycles?[id], remotePath: remote.relativePath, remoteRevision: remote.revision,
                remoteLifecycle: remote.lifecycle, remoteDeleted: remote.isDeleted, remoteAuthoritative: true,
                localPath: path, localUnique: path != nil, localIdentityVerified: metadata.flatMap { MarkdownIdentityCodec.extract(from: $0.contents.markdown)?.itemId } == id,
                stagedPayloadVerified: true, editorOwned: live != nil || protection.protected,
                recoveryBlocked: state.conflicts[id] != nil || state.binaryOutbox?[id] != nil || state.sharedRenames?[id] != nil || state.sharedDownloads?[id] == true || state.folderCaseCommand != nil || intentPresent,
                permitted: permitted && authorityVerified, intentKind: deletion != nil ? "delete" : intentPresent ? "other" : "none", intentPath: deletionPath, intentDestination: nil)
            let decision = try await mirrorPolicy.queuedUploadPath(observed); try current()
            guard decision.action == "reissue-at-remote-path" else { return nil }
            let fresh = try await readSyncManifest().filter { $0.itemId == id }; try current()
            guard fresh.count == 1, fresh[0] == remote else { throw LocalVaultSyncFailure.changed }
            let finalPermission = await transport.canWrite(itemId: id, path: remote.relativePath, existing: true)
            try current()
            guard finalPermission else { return nil }
            guard let path, let metadata, var baseline else { throw LocalVaultSyncFailure.changed }
            var replacement = pending; replacement.path = remote.relativePath; replacement.operationId = UUID().uuidString.lowercased()
            // The captured bytes and command remain recoverable until the new
            // command and its payload are durable under this same State owner.
            try writeVaultSyncJournal(staged, to: payload(replacement))
            if path != remote.relativePath { try moveLocal(from: path, to: remote.relativePath, expectedHash: metadata.hash) }
            let previous = state
            state.identities?.removeValue(forKey: path); state.identities?[remote.relativePath] = id
            baseline.path = remote.relativePath; state.baselines[id] = baseline; state.outbox[id] = replacement
            try persist(restoring: previous)
            try? FileManager.default.removeItem(at: payload(pending))
            return replacement
        } catch {
            // An unsuccessful await is still a reentrancy boundary. Never
            // continue to the final State save over a changed durable target.
            guard try diskTarget() == durable else { throw QueuedUploadPathFailure.changedDurableState }
            throw error
        }
    }

    private func send(_ pending: Pending, report: inout LocalVaultSyncReport, preselected: Bool = false) async throws {
        try assertReplacementReadable(itemId: pending.itemId)
        guard !deferredQueuedUploads.contains(pending.operationId), state.outbox[pending.itemId] == pending else { return }
        if !preselected {
            guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
            let editorOwned = try sharedProtection(itemId: pending.itemId)
            let permitted = await canSend(pending)
            guard state.outbox[pending.itemId] == pending else { return }
            let selected = try await mirrorPolicy.queue(.init(candidates: [.init(operationId: pending.operationId,
                conflicted: false, editorOwned: editorOwned,
                recoveryBlocked: false, permitted: permitted)], budget: 1))
            guard selected.operationIds == [pending.operationId] else { return }
        }
        guard !deferredQueuedUploads.contains(pending.operationId), state.outbox[pending.itemId] == pending,
              try !sharedProtection(itemId: pending.itemId), await canSend(pending),
              state.outbox[pending.itemId] == pending else { return }
        try assertReplacementReadable(itemId: pending.itemId)
        let baselineBefore = state.baselines[pending.itemId], conflictBefore = state.conflicts[pending.itemId]
        var didRetire = false
        defer {
            // Network awaits may let unrelated documents advance. Restore only
            // this operation's state, without replacing their newer journals.
            if !didRetire && (state.outbox[pending.itemId] == nil || state.outbox[pending.itemId] == pending) {
                state.outbox[pending.itemId] = pending
                state.baselines[pending.itemId] = baselineBefore
                state.conflicts[pending.itemId] = conflictBefore
            }
        }
        do {
            if pending.action == "delete" {
                guard let base = pending.baseRevision else { throw LocalVaultSyncFailure.invalidResponse }
                // A cloud provider may restore a placeholder or the complete
                // file while an outbox request is waiting for a retry.
                let local = try LocalVaultDocumentStore(root: root).url(for: pending.path)
                guard !FileManager.default.fileExists(atPath: local.path) else { throw LocalVaultSyncFailure.changed }
                try await transport.delete(itemId: pending.itemId, path: pending.path, baseRevision: base, operationId: pending.operationId)
                try assertReplacementReadable(itemId: pending.itemId)
                state.baselines.removeValue(forKey: pending.itemId)
            } else if pending.action == "rename" {
                guard let base = pending.baseRevision, let newPath = pending.newPath,
                      var baseline = state.baselines[pending.itemId] else { throw LocalVaultSyncFailure.invalidResponse }
                let revision = try await transport.rename(itemId: pending.itemId, from: pending.path, to: newPath,
                    baseRevision: base, operationId: pending.operationId)
                try assertReplacementReadable(itemId: pending.itemId)
                baseline.path = newPath; baseline.revision = revision
                state.baselines[pending.itemId] = baseline
                report.hasMore = true
            } else {
                let bytes = try Data(contentsOf: payload(pending))
                guard TextTextStableDigest.sha256Hex(bytes) == pending.hash else { throw LocalVaultSyncFailure.invalidResponse }
                // A crash or failed journal write after staging may leave the
                // marker behind. Consume it before replaying the upload.
                if let originMarkerHash = pending.originMarkerHash ?? (pending.nativeEditor == true ? pending.hash : nil) {
                    try editOrigins.consumeNativeSave(path: pending.path, hash: originMarkerHash)
                }
                let revision = try await transport.upload(itemId: pending.itemId, path: pending.path, data: bytes,
                    baseRevision: pending.baseRevision, operationId: pending.operationId,
                    nativeEditor: pending.nativeEditor == true)
                try assertReplacementReadable(itemId: pending.itemId)
                if revision != pending.hash {
                    let remote = try await transport.download(itemId: pending.itemId)
                    try assertReplacementReadable(itemId: pending.itemId)
                    try install(remote, itemId: pending.itemId, path: pending.path, expectedLocal: pending.hash)
                    state.baselines[pending.itemId] = Baseline(path: pending.path, revision: remote.revision, localHash: remote.revision)
                } else {
                    state.baselines[pending.itemId] = Baseline(path: pending.path, revision: revision, localHash: pending.hash)
                }
            }
            state.conflicts.removeValue(forKey: pending.itemId)
            report.uploaded += 1
        } catch LocalVaultSyncFailure.conflict {
            let records = try await readSyncManifest()
            try assertReplacementReadable(itemId: pending.itemId)
            if let tombstone = records.first(where: { $0.itemId == pending.itemId && $0.isDeleted }) {
                report.conflicts += try preserveDeletedConflict(pending, tombstone: tombstone)
                report.attentionPaths.insert(pending.path)
            } else {
                let remote = try await transport.download(itemId: pending.itemId)
                try assertReplacementReadable(itemId: pending.itemId)
                report.conflicts += try preserveConflict(pending, remote: remote)
                report.attentionPaths.insert(pending.path)
            }
        } catch LocalVaultSyncFailure.changed {
            report.hasMore = true
        }
        try assertReplacementReadable(itemId: pending.itemId)
        state.outbox.removeValue(forKey: pending.itemId)
        try persist()
        if pending.action == "delete" { try LocalVaultDeviceState.clearDeletion(root: root, itemId: pending.itemId) }
        try? FileManager.default.removeItem(at: payload(pending))
        didRetire = true
    }

    private func removeLocal(path: String, expectedHash: String) throws {
        // Capture the actual removed inode before classifying deletion. A final
        // external replacement or old writable descriptor must remain recoverable.
        try LocalVaultDocumentStore(root: root).removeRetaining(path: path, expectedHash: expectedHash)
    }

    private func moveLocal(from: String, to: String, expectedHash: String) throws {
        // Store owns the durable move intent, actual destination verification,
        // and both-path recovery fences for user and remote-originated moves.
        do {
            _ = try LocalVaultDocumentStore(root: root).rename(path: from, expectedHash: expectedHash, newPath: to)
        } catch LocalVaultDocumentStore.Failure.changed {
            throw LocalVaultSyncFailure.changed
        } catch let error as CocoaError where error.code == .fileWriteFileExists {
            throw LocalVaultSyncFailure.conflict
        }
    }

    public func reconcileRestored(itemId: String, path: String, lifecycle: String) async throws {
        try assertReplacementReadable(itemId: itemId)
        _ = try await sync(maxItems: 512)
        guard state.lifecycles?[itemId] == lifecycle, state.outbox[itemId] == nil,
              state.conflicts[itemId] == nil, let baseline = state.baselines[itemId], baseline.path == path,
              try !sharedProtection(itemId: itemId) else { throw LocalVaultSyncFailure.changed }
        let file = try LocalVaultDocumentStore(root: root).read(path: path)
        guard file.hash == baseline.localHash,
              MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId == itemId else { throw LocalVaultSyncFailure.changed }
    }

    private func reconcileManagedFolders() async throws {
        if let catalog = await transport.authoritativeFolders() {
            try LocalVaultDocumentStore(root: root).validateFolderCatalog(catalog)
            let current = Set(catalog)
            var retained = current
            for folder in (state.managedFolders ?? []).filter({ !current.contains($0) }).sorted(by: { $0.count > $1.count }) {
                do {
                    if try !LocalVaultDocumentStore(root: root).removeEmptyManagedFolder(folder) { retained.insert(folder) }
                } catch { retained.insert(folder) }
            }
            let updated = retained.sorted()
            if state.managedFolders != updated { state.managedFolders = updated; try persist() }
        }
    }

    private struct LifecyclePlan {
        let remote: LocalVaultRemoteItem, baseline: Baseline?, pending: Pending?, conflict: Conflict?, lifecycle: String?, intent: Data?
        let decision: LocalVaultMirrorLifecycleDecision
    }
    private func requireCurrentLifecycle(_ plan: LifecyclePlan, remote: [String: LocalVaultRemoteItem]) throws {
        try Task.checkCancellation()
        let id = plan.remote.itemId
        guard let current = remote[id], current.revision == plan.remote.revision, current.lifecycle == plan.remote.lifecycle,
              current.relativePath == plan.remote.relativePath, current.isDeleted == plan.remote.isDeleted,
              try !sharedProtection(itemId: id), state.baselines[id] == plan.baseline, state.outbox[id] == plan.pending,
              state.conflicts[id] == plan.conflict, state.lifecycles?[id] == plan.lifecycle,
              try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id) == plan.intent else { throw LocalVaultSyncFailure.changed }
    }
    private func reconcileLifecycles(manifest: [LocalVaultRemoteItem], report: inout LocalVaultSyncReport) async throws {
        guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
        var plans: [LifecyclePlan] = []
        for remote in manifest where !remote.isDeleted && remote.lifecycle != nil && !catalogHeldIDs.contains(remote.itemId) {
            let id = remote.itemId
            do { try assertReplacementReadable(itemId: id) }
            catch { try report.failed(error, message: "\(remote.relativePath): retained save recovery is required", path: remote.relativePath); continue }
            guard try !sharedProtection(itemId: id) else { continue }
            let baseline = state.baselines[id], pending = state.outbox[id], conflict = state.conflicts[id], lifecycle = state.lifecycles?[id]
            let intent = try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id)
            let decision = try await mirrorPolicy.lifecycle(.init(remotePresent: true, remoteDeleted: false,
                remoteLifecycle: remote.lifecycle, remoteRevision: remote.revision, editorOwned: false,
                baselineLifecycle: lifecycle, baselineRevision: baseline?.revision, pendingKind: pending.map { $0.action ?? "upload" },
                pendingLifecycle: pending?.lifecycle, pendingBaseRevision: pending?.baseRevision, pendingConflicted: false))
            try Task.checkCancellation()
            guard try !sharedProtection(itemId: id), state.baselines[id] == baseline, state.outbox[id] == pending,
                  state.conflicts[id] == conflict, state.lifecycles?[id] == lifecycle,
                  try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id) == intent else { throw LocalVaultSyncFailure.changed }
            plans.append(.init(remote: remote, baseline: baseline, pending: pending, conflict: conflict, lifecycle: lifecycle,
                intent: intent, decision: decision))
        }
        let needsRefresh = try plans.contains { plan in
            if plan.decision.baseline == "adopt" || ["adopt", "retire-delete", "fence-edit"].contains(plan.decision.pending) { return true }
            guard let baseline = plan.baseline, plan.lifecycle != plan.remote.lifecycle, plan.pending == nil, plan.conflict == nil else { return false }
            return !FileManager.default.fileExists(atPath: try LocalVaultDocumentStore(root: root).url(for: baseline.path).path)
        }
        guard needsRefresh else { return }
        // Echoed observations attest a snapshot, not the server's current restore generation.
        func indexed(_ items: [LocalVaultRemoteItem]) throws -> [String: LocalVaultRemoteItem] {
            var result: [String: LocalVaultRemoteItem] = [:]
            for item in items {
                guard result[item.itemId] == nil else { throw LocalVaultSyncFailure.invalidResponse }
                result[item.itemId] = item
            }
            return result
        }
        var current = try indexed(await readSyncManifest())
        try await mirrorPolicy.ready()
        for plan in plans { try requireCurrentLifecycle(plan, remote: current) }
        for plan in plans {
            let id = plan.remote.itemId
            // Stream recovery one item at a time; never retain an entire outbox's archives in memory.
            var localPayload: Data?, remotePack: LocalVaultRemotePack?
            if plan.decision.pending == "fence-edit", let pending = plan.pending {
                let bytes = try StableFileSnapshot.read(payload(pending))
                guard TextTextStableDigest.sha256Hex(bytes) == pending.hash else { throw LocalVaultSyncFailure.invalidResponse }
                localPayload = bytes
                let pack = try await transport.download(itemId: id)
                try validate(pack, itemId: id, path: plan.remote.relativePath)
                guard pack.revision == plan.remote.revision, pack.relativePath == plan.remote.relativePath else { throw LocalVaultSyncFailure.changed }
                remotePack = pack
                current = try indexed(await readSyncManifest())
                try await mirrorPolicy.ready()
            }
            // Recheck even a later metadata-only plan after a prior recovery download suspended this actor.
            try requireCurrentLifecycle(plan, remote: current)
            // No suspension from the ownership check through this operation's journal writes.
            let before = state
            do {
            if plan.decision.baseline == "adopt" {
                if state.lifecycles == nil { state.lifecycles = [:] }
                state.lifecycles?[id] = plan.remote.lifecycle
            }
            if var pending = plan.pending {
                switch plan.decision.pending {
                case "adopt": pending.lifecycle = plan.remote.lifecycle; state.outbox[id] = pending
                case "fence-edit":
                    guard let pack = remotePack, let bytes = localPayload else { throw LocalVaultSyncFailure.invalidResponse }
                    report.conflicts += try preserveConflict(pending, remote: pack, verifiedLocal: bytes)
                    report.attentionPaths.insert(pending.path)
                    state.outbox.removeValue(forKey: id)
                case "retire-delete": state.outbox.removeValue(forKey: id)
                default: break
                }
            }
            try persist()
            } catch { state = before; throw error }
            if let pending = plan.pending, ["retire-delete", "fence-edit"].contains(plan.decision.pending) {
                if plan.decision.pending == "retire-delete", let intent = plan.intent,
                   try LocalVaultDeviceState.hasDeletion(root: root, itemId: id, path: pending.path, hash: pending.hash) {
                    try LocalVaultDeviceState.clearDeletion(root: root, itemId: id, matching: intent)
                }
                try? FileManager.default.removeItem(at: payload(pending))
            }
            if let baseline = state.baselines[id], state.lifecycles?[id] != plan.remote.lifecycle,
               state.outbox[id] == nil, state.conflicts[id] == nil,
               !FileManager.default.fileExists(atPath: try LocalVaultDocumentStore(root: root).url(for: baseline.path).path) {
                let beforeCleanup = state
                do { state.baselines.removeValue(forKey: id); try persist() }
                catch { state = beforeCleanup; throw error }
                if let intent = plan.intent, try LocalVaultDeviceState.hasDeletion(root: root, itemId: id, path: baseline.path, hash: baseline.localHash) {
                    try LocalVaultDeviceState.clearDeletion(root: root, itemId: id, matching: intent)
                }
            }
        }
    }

    private func requireNoFolderCaseTransition() throws {
        if state.folderCaseBaseline != nil || state.folderCaseCommand != nil { try verifyFolderCaseOwner() }
        guard state.folderCaseCommand == nil else { throw LocalVaultSyncFailure.busy }
        for observed in state.folderCaseBaseline?.identities ?? [] {
            if try LocalVaultFolderCaseSync.changed(root: root, identity: observed) != nil { throw LocalVaultSyncFailure.busy }
        }
    }
    private func verifyFolderCaseOwner() throws {
        guard let accountId, FileManager.default.fileExists(atPath: LocalVaultDeviceState.directory(root: root).appendingPathComponent(LocalVaultAccountRootOwnership.fileName).path) else { throw LocalVaultSharedFailure.account }
        try LocalVaultAccountRootOwnership.open(root: root, binding: state.binding, accountId: accountId)
    }
    private func captureFolderCaseBaseline(_ manifest: [LocalVaultRemoteItem]) async throws {
        guard state.folderCaseCommand == nil, let accountId, let context = await transport.folderCaseContext() else { return }
        try verifyFolderCaseOwner()
        let unsettled = manifest.contains { item in !item.isDeleted && state.baselines[item.itemId].map { $0.path != item.relativePath } == true }
        if unsettled {
            if state.folderCaseBaseline != nil { let previous = state; state.folderCaseBaseline = nil; try persist(restoring: previous) }
            return
        }
        let identities = try context.folders.map { try LocalVaultFolderCaseSync.identity(root: root, path: $0) }
        let items = manifest.filter { !$0.isDeleted }.map { LocalVaultFolderCaseItem(itemId: $0.itemId, relativePath: $0.relativePath, revision: $0.revision) }.sorted { $0.itemId < $1.itemId }
        try RetainedReplacementProfile.prepareFolderPropagation(root: root)
        let previous = state
        state.folderCaseBaseline = .init(version: 1, rootHash: TextTextStableDigest.sha256Hex(Data(root.path.utf8)), accountId: accountId, manifestRevision: context.manifestRevision, folders: context.folders.sorted(), items: items, identities: identities)
        try LocalVaultFolderCaseSync.validate(root: root, accountId: accountId, baseline: state.folderCaseBaseline, command: nil)
        try persist(restoring: previous)
    }
    private func folderDecision(_ observed: LocalVaultMirrorFolderObservation, context: LocalVaultFolderCaseContext?) async throws -> LocalVaultMirrorFolderDecision {
        guard let mirrorPolicy else { throw LocalVaultSyncFailure.changed }
        try verifyFolderCaseOwner()
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let memory = try encoder.encode(state)
        let stateURL = directory.appendingPathComponent("state.json")
        let durable = try StableFileSnapshot.read(stateURL, maximumBytes: 90 * 1024 * 1024)
        let decision = try await mirrorPolicy.folder(observed)
        let currentContext = await transport.folderCaseContext()
        try Task.checkCancellation(); try verifyFolderCaseOwner()
        guard try encoder.encode(state) == memory,
              try StableFileSnapshot.read(stateURL, maximumBytes: 90 * 1024 * 1024) == durable,
              currentContext?.manifestRevision == context?.manifestRevision,
              currentContext?.folders.sorted() == context?.folders.sorted() else { throw LocalVaultSyncFailure.changed }
        return decision
    }
    private func reconcileFolderCase(_ manifest: [LocalVaultRemoteItem]) async throws -> [LocalVaultRemoteItem] {
        let context = await transport.folderCaseContext()
        if state.folderCaseBaseline != nil || state.folderCaseCommand != nil { try verifyFolderCaseOwner() }
        if context != nil, state.folderCaseCommand == nil, state.folderCaseBaseline == nil, let catalog = await transport.authoritativeFolders() {
            let retained = Set(state.managedFolders ?? [])
            for folder in catalog where retained.contains(folder) || state.baselines.values.contains(where: { LocalVaultFolderCaseSync.within($0.path, folder) }) {
                if try LocalVaultFolderCaseSync.hasUnbaselinedAlias(root: root, path: folder) { throw LocalVaultSyncFailure.changed }
            }
        }
        if state.folderCaseCommand == nil, let baseline = state.folderCaseBaseline {
            var changes: [(LocalVaultFolderCaseSync.Identity, String)] = []
            for identity in baseline.identities { if let destination = try LocalVaultFolderCaseSync.changed(root: root, identity: identity) { changes.append((identity, destination)) } }
            changes.sort { $0.0.path.count < $1.0.path.count }
            if let first = changes.first {
                guard let context, let accountId else { throw LocalVaultSyncFailure.changed }
                try verifyFolderCaseOwner()
                let current = manifest.filter { !$0.isDeleted }.map { LocalVaultFolderCaseItem(itemId: $0.itemId, relativePath: $0.relativePath, revision: $0.revision) }.sorted { $0.itemId < $1.itemId }
                let topologyMatches = baseline.folders.sorted() == context.folders.sorted() && baseline.items.map({ $0.itemId + ":" + $0.relativePath }) == current.map({ $0.itemId + ":" + $0.relativePath })
                let contained = changes.allSatisfy({ LocalVaultFolderCaseSync.within($0.0.path, first.0.path) })
                let affectedIds = Set(current.filter { LocalVaultFolderCaseSync.within($0.relativePath, first.0.path) }.map(\.itemId))
                var barriers: [String] = []
                if state.outbox.values.contains(where: { affectedIds.contains($0.itemId) }) { barriers.append("document") }
                if state.binaryOutbox?.values.contains(where: { affectedIds.contains($0.itemId) }) == true { barriers.append("binary") }
                if state.sharedRenames?.keys.contains(where: { affectedIds.contains($0) }) == true { barriers.append("savedRename") }
                let decision = try await folderDecision(.init(phase: "candidate", capabilityAvailable: true, topologyMatches: topologyMatches, changesContained: contained, barriers: barriers), context: context)
                var freshChanges: [(LocalVaultFolderCaseSync.Identity, String)] = []
                for identity in baseline.identities { if let destination = try LocalVaultFolderCaseSync.changed(root: root, identity: identity) { freshChanges.append((identity, destination)) } }
                freshChanges.sort { $0.0.path.count < $1.0.path.count }
                guard changes.count == freshChanges.count, zip(changes, freshChanges).allSatisfy({ $0.0.0 == $0.1.0 && $0.0.1 == $0.1.1 }),
                      decision.action == "stage-new", topologyMatches, contained else { throw LocalVaultSyncFailure.changed }
                let request = LocalVaultFolderCaseRequest(operationId: UUID().uuidString.lowercased(), source: first.0.path, destination: first.1, baseManifestRevision: context.manifestRevision,
                    folders: baseline.folders.filter { LocalVaultFolderCaseSync.within($0, first.0.path) }, items: current.filter { LocalVaultFolderCaseSync.within($0.relativePath, first.0.path) })
                try LocalVaultFolderCaseSync.validateWire(request)
                let affected = Set(request.items.map(\.itemId))
                guard !state.outbox.values.contains(where: { affected.contains($0.itemId) }), !(state.binaryOutbox?.values.contains(where: { affected.contains($0.itemId) }) ?? false), !(state.sharedRenames?.keys.contains(where: { affected.contains($0) }) ?? false) else { throw LocalVaultSyncFailure.changed }
                let command = LocalVaultFolderCaseSync.Command(version: 1, rootHash: TextTextStableDigest.sha256Hex(Data(root.path.utf8)), accountId: accountId, request: request, identity: first.0)
                try LocalVaultFolderCaseSync.validate(root: root, accountId: accountId, baseline: baseline, command: command)
                try LocalVaultFolderCaseSync.verifyMovedTree(root: root, command: command)
                try RetainedReplacementProfile.prepareFolderPropagation(root: root)
                let previous = state; state.folderCaseCommand = command; try persist(restoring: previous)
            }
        }
        guard let command = state.folderCaseCommand else { return manifest }
        guard !(state.sharedRenames?.keys.contains(where: { command.request.items.map(\.itemId).contains($0) }) ?? false) else { throw LocalVaultSyncFailure.changed }
        try LocalVaultFolderCaseSync.validateWire(command.request)
        guard context != nil else { throw LocalVaultSyncFailure.changed }
        try verifyFolderCaseOwner(); try LocalVaultFolderCaseSync.verifyMovedTree(root: root, command: command)
        let replay = try await folderDecision(.init(phase: "pending", capabilityAvailable: true, topologyMatches: false, changesContained: false, barriers: []), context: context)
        try requireFolderCaseCommand(command)
        try LocalVaultFolderCaseSync.verifyMovedTree(root: root, command: command)
        guard replay.action == "replay-existing" else { throw LocalVaultSyncFailure.changed }
        let receipt: LocalVaultFolderCaseReceipt
        do { receipt = try await transport.moveFolderCase(command.request) }
        catch LocalVaultSyncFailure.conflict {
            let previous = state; state.folderCaseCommand?.conflicted = true; try persist(restoring: previous); throw LocalVaultSyncFailure.conflict
        }
        try Task.checkCancellation(); try verifyFolderCaseOwner()
        try LocalVaultFolderCaseSync.verifyMovedTree(root: root, command: command)
        try adoptFolderCaseReceipt(receipt, command: command)
        return try await readSyncManifest()
    }

    private func requireFolderCaseCommand(_ command: LocalVaultFolderCaseSync.Command) throws {
        try LocalVaultFolderCaseSync.validateWire(command.request)
        try verifyFolderCaseOwner()
        guard state.folderCaseCommand?.request == command.request, state.folderCaseCommand?.rootHash == command.rootHash,
              state.folderCaseCommand?.accountId == command.accountId else { throw LocalVaultSyncFailure.changed }
    }
    private func adoptFolderCaseReceipt(_ receipt: LocalVaultFolderCaseReceipt, command: LocalVaultFolderCaseSync.Command) throws {
        try requireFolderCaseCommand(command)
        try LocalVaultFolderCaseSync.verifyMovedTree(root: root, command: command)
        let r = command.request
        let folders = r.folders.map { LocalVaultFolderCaseSync.rebase($0, r.source, r.destination) }.sorted()
        let items = r.items.map { LocalVaultFolderCaseItem(itemId: $0.itemId, relativePath: LocalVaultFolderCaseSync.rebase($0.relativePath, r.source, r.destination), revision: $0.revision) }.sorted { $0.itemId < $1.itemId }
        guard receipt.operationId == r.operationId, receipt.status == "moved", receipt.source == r.source, receipt.destination == r.destination,
              LocalVaultFolderCaseSync.digest(receipt.manifestRevision), receipt.folders.sorted() == folders, receipt.items.sorted(by: { $0.itemId < $1.itemId }) == items else { throw LocalVaultSyncFailure.invalidResponse }
        for item in r.items {
            let path = LocalVaultFolderCaseSync.rebase(item.relativePath, r.source, r.destination)
            if let checkpoint = try sharedStore.checkpoint(itemId: item.itemId), checkpoint.retiredReason == nil { _ = try sharedStore.rebase(itemId: item.itemId, newPath: path, adoptingExternalChange: true) }
            if sharedSessions[item.itemId] != nil { sharedSessions[item.itemId]?.path = path }
            if state.baselines[item.itemId] != nil { state.baselines[item.itemId]?.path = path }
        }
        if let existing = state.identities {
            var rebased: [String: String] = [:]
            for (key, value) in existing {
                let path = LocalVaultFolderCaseSync.within(key, r.source) ? LocalVaultFolderCaseSync.rebase(key, r.source, r.destination) : key
                guard rebased[path] == nil || rebased[path] == value else { throw LocalVaultSyncFailure.changed }
                rebased[path] = value
            }
            state.identities = rebased
        }
        state.managedFolders = state.managedFolders.map { Array(Set($0.map { LocalVaultFolderCaseSync.within($0, r.source) ? LocalVaultFolderCaseSync.rebase($0, r.source, r.destination) : $0 })).sorted() }
        state.folderCaseBaseline = nil; state.folderCaseCommand = nil; try persist()
    }
    public func folderSyncMoveList() async throws -> [LocalVaultFolderSyncRecoveryEntry] {
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        guard let command = state.folderCaseCommand else { return [] }
        return [try await folderSyncMoveRead(id: command.request.operationId)]
    }
    public func folderSyncMoveRead(id: String) async throws -> LocalVaultFolderSyncRecoveryEntry {
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        guard let command = state.folderCaseCommand, command.request.operationId == id else { throw LocalVaultSyncFailure.changed }
        try requireFolderCaseCommand(command)
        try LocalVaultFolderCaseSync.validate(root: root, accountId: accountId, baseline: state.folderCaseBaseline, command: command)
        var server: LocalVaultFolderCaseServerRecovery?
        var unavailable = false
        do { server = try await transport.inspectFolderCase(command.request) }
        catch {
            if error is CancellationError { throw error }
            if error is URLError || error is DecodingError { unavailable = true }
            else if let failure = error as? LocalVaultSyncFailure {
                switch failure { case .invalidResponse, .conflict, .httpStatus: unavailable = true; default: throw error }
            } else { throw error }
            server = nil
        }
        try Task.checkCancellation(); try requireFolderCaseCommand(command)
        let local = try LocalVaultFolderCaseSync.inspect(root: root, command: command)
        var blocked = local.blocked
        if let value = server {
            do { try LocalVaultFolderCaseSync.validateRecovery(value, command: command.request, root: root) }
            catch { server = nil; unavailable = true }
        }
        if let server {
            if server.state == "completed" {
                do { try LocalVaultFolderCaseSync.verifyMovedTree(root: root, command: command) }
                catch { blocked = "The local folder changed. Keep all files and inspect the original and current locations before finishing." }
            }
        }
        return .init(id: id, command: command.request, state: server?.state ?? "unavailable", expectedIdentity: "mac:\(command.identity.device):\(command.identity.inode)",
            requestHash: server?.requestHash, from: local.from, to: local.to, localInspection: local.digest, inspection: server?.inspection, manifestRevision: server?.manifestRevision,
            folders: server?.folders, items: server?.items, result: server?.result, resolutionBlocked: unavailable ? "The server folder recovery could not be verified. The saved command and local files are kept. Reconnect and inspect again." : blocked)
    }
    public func resolveFolderSyncMove(id: String, inspection: String?, localInspection: String, requestHash: String,
        beforeAcknowledge: @escaping @Sendable () async throws -> Void = {}) async throws {
        guard !running else { throw LocalVaultSyncFailure.busy }
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        running = true; defer { running = false }
        guard let command = state.folderCaseCommand, command.request.operationId == id else { throw LocalVaultSyncFailure.changed }
        try await beforeAcknowledge(); try requireFolderCaseCommand(command)
        let current = try await folderSyncMoveRead(id: id)
        guard current.state != "unavailable", current.resolutionBlocked == nil, current.requestHash == requestHash,
              current.inspection == inspection, current.localInspection == localInspection else { throw LocalVaultSyncFailure.changed }
        try await beforeAcknowledge(); try requireFolderCaseCommand(command)
        guard try LocalVaultFolderCaseSync.inspect(root: root, command: command).digest == localInspection else { throw LocalVaultSyncFailure.changed }
        if current.state == "completed", let result = current.result {
            try adoptFolderCaseReceipt(result, command: command); return
        }
        let cancellation: LocalVaultFolderCaseServerRecovery
        if current.state == "review", let inspection { cancellation = try await transport.cancelFolderCase(command.request, inspection: inspection) }
        else if current.state == "cancelled" {
            cancellation = .init(state: "cancelled", requestHash: requestHash, operationId: id, source: command.request.source, destination: command.request.destination, inspection: inspection,
                manifestRevision: current.manifestRevision, folders: nil, items: nil, result: nil)
        } else { throw LocalVaultSyncFailure.changed }
        try Task.checkCancellation(); try await beforeAcknowledge(); try requireFolderCaseCommand(command)
        guard try LocalVaultFolderCaseSync.inspect(root: root, command: command).digest == localInspection else { throw LocalVaultSyncFailure.changed }
        try LocalVaultFolderCaseSync.validateRecovery(cancellation, command: command.request, root: root)
        guard cancellation.state == "cancelled", cancellation.requestHash == requestHash, cancellation.inspection == inspection else { throw LocalVaultSyncFailure.changed }
        struct RetainedCancellation: Codable {
            let version: Int; let rootHash: String; let accountId: String; let command: LocalVaultFolderCaseRequest; let receipt: LocalVaultFolderCaseServerRecovery
        }
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        let bytes = try encoder.encode(RetainedCancellation(version: 1, rootHash: command.rootHash, accountId: command.accountId, command: command.request, receipt: cancellation))
        let folder = directory.appendingPathComponent("folder-case-cancellations", isDirectory: true)
        try RetainedFileReplacement.checkedDirectory(folder)
        try RetainedFileReplacement.flushDirectory(directory)
        try writeVaultRecovery(bytes, to: folder.appendingPathComponent(id + ".json"))
        try RetainedFileReplacement.flushDirectory(folder)
        let previous = state; state.folderCaseCommand = nil; state.folderCaseBaseline = nil; try persist(restoring: previous)
    }

    public func sync(maxItems: Int = 128) async throws -> LocalVaultSyncReport {
        try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
        guard !running else { throw LocalVaultSyncFailure.busy }
        let lease = try workspaceOwnership(); defer { withExtendedLifetime(lease) {} }
        running = true
        deferredQueuedUploads.removeAll()
        defer { running = false; deferredQueuedUploads.removeAll(); generationReadonlyIDs.removeAll(); generationHeldIDs.removeAll(); catalogHeldPrefixes.removeAll(); catalogHeldIDs.removeAll(); catalogObservedFolders.removeAll() }
        guard let mirrorPolicy else { throw LocalVaultMirrorPolicy.Failure.stale }
        try await mirrorPolicy.ready()
        var report = LocalVaultSyncReport()
        let budget = max(1, min(maxItems, 512))
        var manifest = try await readSyncManifest()
        var folders = try await observeCatalog(manifest, report: &report)
        // Discover actual path debt without entering any recovering reader.
        // Discovery supplies candidates only; fresh authenticated proof still admits work.
        generationReadonlyIDs = Set((state.sharedRenames ?? [:]).filter { $0.value.version == 2 }.map(\.key))
        let scope = transport.protectedRenameBinding
        let newAbsenceAuthority = accountId != nil && scope?.accountId == accountId &&
            scope?.origin == state.binding.origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) &&
            scope?.workspaceId == state.binding.workspaceId
        // A legacy transport supplies unknown facts, never an invented proof.
        // Retained v2 work stays protected even if its transport disappeared.
        var acknowledgedMoveCandidates: [String: LocalVaultRemoteItem] = [:]
        if newAbsenceAuthority || !generationReadonlyIDs.isEmpty {
            let discoveryStore = LocalVaultDocumentStore(root: root)
            var discovered: [String: [String]] = [:]
            for path in try discoveryStore.generationPaths() where !catalogHolds(path) {
                let document = try discoveryStore.generationMetadata(path: path)
                guard let id = MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId else { throw LocalVaultSyncFailure.invalidResponse }
                discovered[id, default: []].append(path)
            }
            if newAbsenceAuthority {
                for remote in manifest where state.lifecycles?[remote.itemId] == nil && remote.lifecycle == nil && !remote.isDeleted {
                    let id = remote.itemId, paths = discovered[remote.itemId] ?? []
                    if paths.contains(where: { $0 != remote.relativePath || state.baselines[id]?.path != $0 }) {
                        if paths == [remote.relativePath] { acknowledgedMoveCandidates[id] = remote }
                        generationReadonlyIDs.insert(id)
                    }
                }
            }
        }
        // Folder history is global: normal unrelated reads may recover it.
        // Refuse an incomplete topology before entering any such reader, even
        // when the retained v2 operation currently has no transport binding.
        if !generationReadonlyIDs.isEmpty { _ = try generationStructuralInspection() }
        generationHeldIDs = catalogHeldIDs
        for id in generationReadonlyIDs where !catalogHeldIDs.contains(id) {
            do {
                if let remote = acknowledgedMoveCandidates[id], let source = state.baselines[id]?.path,
                   state.outbox[id] == nil, state.binaryOutbox?[id] == nil, state.sharedRenames?[id] == nil,
                   state.conflicts[id] == nil, state.folderCaseCommand == nil,
                   try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: id) == nil {
                    try sharedStore.finishAcknowledgedMove(itemId: id, source: source, remote: remote)
                }
                _ = try generationInspection(id)
            }
            catch {
                generationHeldIDs.insert(id)
                try report.failed(error, message: "A file move is held while its retained editing work cannot be inspected safely.")
            }
        }
        if generationHeldIDs.isEmpty && catalogHeldPrefixes.isEmpty {
            manifest = try await reconcileFolderCase(manifest)
            // A successful folder command changes the authoritative spelling. Never
            // materialize the pre-command catalog or rename its projection back.
            folders = try await observeCatalog(manifest, report: &report)
        }
        if catalogHeldPrefixes.isEmpty, let catalog = await transport.authoritativeFolders() {
            try LocalVaultDocumentStore(root: root).validateFolderCatalog(catalog)
            let updated = Array(Set(state.managedFolders ?? []).union(catalog)).sorted()
            guard updated.count <= 40_000 else { throw LocalVaultSyncFailure.invalidResponse }
            if state.managedFolders != updated { state.managedFolders = updated; try persist() }
        }
        for folder in folders where generationHeldIDs.isEmpty && catalogHeldPrefixes.isEmpty {
            do { try LocalVaultDocumentStore(root: root).ensureFolders([folder]) }
            catch { try report.failed(error, message: "A workspace folder could not be opened. Other files continue syncing.") }
        }
        var remoteByID: [String: LocalVaultRemoteItem] = [:]
        var remotePaths = Set<String>()
        for item in manifest {
            if !catalogHeldIDs.contains(item.itemId) { _ = try LocalVaultDocumentStore(root: root).url(for: item.relativePath) }
            guard remoteByID[item.itemId] == nil else { throw LocalVaultSyncFailure.invalidResponse }
            if !item.isDeleted, !remotePaths.insert(item.relativePath).inserted { throw LocalVaultSyncFailure.invalidResponse }
            remoteByID[item.itemId] = item
        }
        if generationHeldIDs.isEmpty && catalogHeldPrefixes.isEmpty { try await captureFolderCaseBaseline(manifest) }
        // A lost reply can outlive the editor and the process. Replay the exact
        // durable binary operation before ordinary file reconciliation.
        for pending in (state.binaryOutbox ?? [:]).values.sorted(by: { $0.path < $1.path }) where !pending.conflicted {
            guard !generationHeldIDs.contains(pending.itemId), state.sharedRenames?[pending.itemId] == nil, let remote = remoteByID[pending.itemId] else { continue }
            do {
                if try await syncOpenBinary(itemId: pending.itemId, path: pending.path, remote: remote) {
                    report.uploaded += 1; report.hasMore = true
                }
            } catch { try report.failed(error, message: "\(pending.path): \(error.localizedDescription)", path: pending.path) }
        }
        try await reconcileLifecycles(manifest: manifest, report: &report)
        // Retry exact journal entries before producing new operations.
        // Mac conflict history records retained versions, not a conflicted
        // operation flag. A coherent later save is staged with a fresh CAS.
        // Such durable entries normalize to conflicted:false; unchanged
        // conflicted versions are excluded before staging below.
        var capturedPending: [Pending] = []
        var candidates: [LocalVaultMirrorQueueCandidate] = []
        for pending in state.outbox.values.sorted(by: { $0.path < $1.path }) {
            guard !generationHeldIDs.contains(pending.itemId) else { deferredQueuedUploads.insert(pending.operationId); continue }
            do {
                guard let current = try await adoptQueuedUploadPath(pending, remote: remoteByID[pending.itemId], budget: budget, report: &report) else { continue }
                let editorOwned = try sharedProtection(itemId: current.itemId)
                let permitted = await canSend(current)
                guard state.outbox[current.itemId] == current else { report.hasMore = true; continue }
                capturedPending.append(current)
                candidates.append(.init(operationId: current.operationId, conflicted: false,
                    editorOwned: editorOwned, recoveryBlocked: false, permitted: permitted))
            } catch QueuedUploadPathFailure.changedDurableState {
                // Do not let this actor's final whole-State write replace a
                // changed durable target. The next owned pass reloads it.
                throw LocalVaultSyncFailure.changed
            } catch { try report.failed(error, message: "\(pending.path): \(error.localizedDescription)", path: pending.path) }
        }
        let selection = try await mirrorPolicy.queue(.init(candidates: candidates, budget: budget))
        report.hasMore = report.hasMore || selection.hasMore
        let selected = Set(selection.operationIds)
        for pending in capturedPending where selected.contains(pending.operationId) {
            do {
                // The page decides eligibility, never authority over a newer
                // native journal, permission grant or collaboration lease.
                guard state.outbox[pending.itemId] == pending, try !sharedProtection(itemId: pending.itemId),
                      await canSend(pending), state.outbox[pending.itemId] == pending else { continue }
                try await send(pending, report: &report, preselected: true)
            } catch { try report.failed(error, message: "\(pending.path): \(error.localizedDescription)", path: pending.path) }
        }
        if report.uploaded > 0 {
            manifest = try await readSyncManifest(); _ = try await observeCatalog(manifest, report: &report); remoteByID.removeAll()
            for item in manifest {
                guard remoteByID[item.itemId] == nil else { throw LocalVaultSyncFailure.invalidResponse }
                remoteByID[item.itemId] = item
            }
        }
        let store = LocalVaultDocumentStore(root: root)
        let paths = try store.list()
        let pathSet = Set(paths)
        var identities = (state.identities ?? [:]).filter { pathSet.contains($0.key) }
        var inspected = 0
        var indexComplete = true
        for path in paths where identities[path] == nil {
            guard inspected < budget else { indexComplete = false; continue }
            inspected += 1
            do {
                let document = try store.generationMetadata(path: path)
                if let id = MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId { identities[path] = id }
                else { indexComplete = false; try report.failed(LocalVaultSyncFailure.invalidResponse, message: "\(path): missing document identity", path: path) }
            } catch { indexComplete = false; try report.failed(error, message: "\(path): \(error.localizedDescription)", path: path) }
        }
        state.identities = identities
        var localByID: [String: [String]] = [:]
        for (path, id) in identities { localByID[id, default: []].append(path) }
        let ids = Array(Set(localByID.keys).union(remoteByID.keys).union(state.baselines.keys).union(state.conflicts.keys).union(state.sharedRenames?.keys ?? Dictionary<String, LocalVaultSharedRename.Record>().keys)).sorted()
        guard !ids.isEmpty else { if generationHeldIDs.isEmpty && catalogHeldPrefixes.isEmpty { try await reconcileManagedFolders() }; return report }
        let start = min(state.cursor, ids.count - 1)
        let count = min(budget, ids.count - start)
        for id in ids[start..<(start + count)] {
            if generationHeldIDs.contains(id) { continue }
            if let pending = state.outbox[id], deferredQueuedUploads.contains(pending.operationId) { continue }
            var activePath = localByID[id]?.first ?? remoteByID[id]?.relativePath ?? state.baselines[id]?.path ?? id
            do {
                if state.sharedRenames?[id] != nil {
                    let action = try await reconcileSavedRename(itemId: id, remote: remoteByID[id], allowStage: false, report: &report)
                    if action == "suppress-stopped", let record = state.sharedRenames?[id], let remote = remoteByID[id],
                       let path = try uniqueSameIdentityPath(itemId: id, excluding: "") {
                        if try await syncOpenBinary(itemId: id, path: path, remote: remote, stopped: record) {
                            report.uploaded += 1; report.hasMore = true
                        } else if try await receiveOpenBinary(itemId: id, path: path, remote: remote, stopped: record) {
                            report.downloaded += 1; report.hasMore = true
                        }
                    }
                    continue
                }
                if remoteByID[id]?.isDeleted != true, try sharedProtection(itemId: id) {
                    let pathDecision = try await protectedPathDecision(itemId: id, localPaths: localByID[id] ?? [], remote: remoteByID[id])
                    // Content protection must not pin an identity to an obsolete
                    // path. Rebase only a unique, unchanged shared projection.
                    if pathDecision.action == "follow-remote", let remote = remoteByID[id], !remote.isDeleted,
                       state.outbox[id] == nil, state.conflicts[id] == nil,
                       (localByID[id]?.count ?? 0) == 1,
                       let saved = try readSharedCheckpoint(itemId: id), saved.retiredReason == nil,
                       saved.path != remote.relativePath,
                       // A local rename the session already follows is announced below, never undone.
                       state.baselines[id]?.path != remote.relativePath,
                       localByID[id]?.first == saved.path,
                       sharedSessions[id]?.retired != true {
                        let moved = try sharedStore.rebase(itemId: id, newPath: remote.relativePath)
                        sharedSessions[id]?.path = moved.path
                        state.identities?.removeValue(forKey: saved.path)
                        state.identities?[moved.path] = id
                        if var baseline = state.baselines[id] {
                            baseline.path = moved.path; state.baselines[id] = baseline
                        }
                        activePath = moved.path
                        try persist(); report.downloaded += 1
                        if moved.pending, sharedSessions[id] == nil { report.movedPendingReplay = true }
                    } else if pathDecision.action == "announce-local", let remote = remoteByID[id], !remote.isDeleted,
                              state.outbox[id] == nil, state.conflicts[id] == nil,
                              let baseline = state.baselines[id], remote.relativePath == baseline.path,
                              let followed = try followedSharedPath(itemId: id),
                              followed.path != baseline.path, localByID[id] == [followed.path] {
                        _ = try await reconcileSavedRename(itemId: id, remote: remote, allowStage: true, report: &report)
                    }
                    if pathDecision.action == "adopt-path", let remote = remoteByID[id], var baseline = state.baselines[id],
                       let followed = try followedSharedPath(itemId: id), followed.path == remote.relativePath {
                        // Path/remote acknowledgement only. The current shared
                        // checkpoint owns content and its latest local hash.
                        baseline.path = followed.path
                        state.baselines[id] = baseline; try persist()
                    }
                    var uploadedBinary = false
                    if let remote = remoteByID[id],
                       let followed = try followedSharedPath(itemId: id),
                       try await syncOpenBinary(itemId: id, path: followed.path, remote: remote) {
                        report.uploaded += 1
                        report.hasMore = true
                        uploadedBinary = true
                    }
                    if !uploadedBinary, let remote = remoteByID[id],
                       let followed = try followedSharedPath(itemId: id),
                       try await receiveOpenBinary(itemId: id, path: followed.path, remote: remote) {
                        report.downloaded += 1
                        report.hasMore = true
                    }
                    continue
                }
                guard (localByID[id]?.count ?? 0) <= 1 else { throw LocalVaultSyncFailure.duplicateIdentity(activePath) }
                if let pending = state.outbox[id] {
                    if await canSend(pending) { report.hasMore = true }
                    continue
                }
                let remote = remoteByID[id]
                var baseline = state.baselines[id]
                var localPath = localByID[id]?.first
                var document = try localPath.map { try store.read(path: $0) }
                if let document, MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId != id {
                    state.identities?.removeValue(forKey: document.path)
                    throw LocalVaultSyncFailure.changed
                }
                if let conflict = state.conflicts[id],
                   document == nil || (conflict.localHash == document?.hash && conflict.remoteRevision == remote?.revision &&
                    (conflict.remotePath == nil || conflict.remotePath == remote?.relativePath)) {
                    continue
                }
                if let remote, remote.isDeleted {
                    let disposition = try await tombstoneDecision(itemId: id, localPaths: localByID[id] ?? [], remote: remote)
                    if disposition.action == "defer" || disposition.action == "no-local" { continue }
                    if let document, let localPath {
                        if disposition.action == "remove-local" {
                            try removeLocal(path: localPath, expectedHash: document.hash)
                            state.identities?.removeValue(forKey: localPath)
                            state.baselines.removeValue(forKey: id)
                            report.downloaded += 1
                        } else {
                            let bytes = try Data(contentsOf: store.url(for: localPath))
                            guard TextTextStableDigest.sha256Hex(bytes) == document.hash else { throw LocalVaultSyncFailure.changed }
                            let pending = try stage(itemId: id, path: localPath, hash: document.hash,
                                base: baseline?.revision, bytes: bytes)
                            report.conflicts += try preserveDeletedConflict(pending, tombstone: remote)
                            report.attentionPaths.insert(pending.path)
                            state.outbox.removeValue(forKey: id)
                            try persist(); try? FileManager.default.removeItem(at: payload(pending))
                        }
                    }
                    try persist(); continue
                }
                if let document, LocalVaultDeviceState.isCloudManaged(root: root) {
                    try LocalVaultDeviceState.clearDeletionIfRestored(root: root, itemId: id, path: document.path)
                }
                if document == nil {
                    guard indexComplete else { report.hasMore = true; continue }
                    guard let remote else { continue }
                    if let baseline {
                        // Missing cloud-provider files may be evicted or hidden
                        // during account/provider outages. Only TextText's own
                        // Trash move supplies a durable deletion intent.
                        if LocalVaultDeviceState.isCloudManaged(root: root),
                           try !LocalVaultDeviceState.hasDeletion(root: root, itemId: id,
                               path: baseline.path, hash: baseline.localHash) { continue }
                        let history = root.appendingPathComponent(".texttext/history/\(baseline.localHash).textpack")
                        let pending = try stage(itemId: id, path: baseline.path, hash: baseline.localHash,
                            base: baseline.revision, bytes: try? Data(contentsOf: history), action: "delete")
                        try await send(pending, report: &report)
                    } else {
                        let pack = try await transport.download(itemId: id)
                        try install(pack, itemId: id, path: remote.relativePath, expectedLocal: nil)
                        state.baselines[id] = Baseline(path: remote.relativePath, revision: pack.revision, localHash: pack.revision)
                        state.identities?[remote.relativePath] = id
                        try persist(); report.downloaded += 1
                    }
                    continue
                }
                guard var current = document, var path = localPath else { continue }
                if var previous = baseline, let remote {
                    if path != previous.path {
                        if remote.relativePath == path {
                            previous.path = path
                            state.baselines[id] = previous; baseline = previous
                        } else {
                            let bytes = try Data(contentsOf: store.url(for: path))
                            guard TextTextStableDigest.sha256Hex(bytes) == current.hash else { throw LocalVaultSyncFailure.changed }
                            let pending = try stage(itemId: id, path: previous.path, hash: current.hash,
                                base: previous.revision, bytes: bytes, action: "rename", newPath: path)
                            try await send(pending, report: &report)
                            continue
                        }
                    } else if remote.relativePath != previous.path {
                        // A remote rename can carry concurrent local content edits.
                        // Move those bytes first, then upload against their old base.
                        try moveLocal(from: path, to: remote.relativePath, expectedHash: current.hash)
                        state.identities?.removeValue(forKey: path)
                        path = remote.relativePath; activePath = path
                        state.identities?[path] = id
                        previous.path = path; state.baselines[id] = previous; baseline = previous
                        localPath = path; document = try store.read(path: path); current = document!
                        report.downloaded += 1
                        try persist()
                    }
                }
                if baseline != nil, remote == nil {
                    guard await transport.canWrite(itemId: id, path: path, existing: true) else { continue }
                    // The local TextPack remains authoritative when a server
                    // loses an item without a tombstone. Create with a server
                    // precondition so a concurrent remote return cannot be
                    // overwritten; the old baseline remains in the journal.
                    let bytes = try Data(contentsOf: store.url(for: path))
                    guard TextTextStableDigest.sha256Hex(bytes) == current.hash else { throw LocalVaultSyncFailure.changed }
                    let pending = try stage(itemId: id, path: path, hash: current.hash,
                        base: nil, bytes: bytes)
                    try await send(pending, report: &report)
                    continue
                }
                if let remote, remote.relativePath != path { throw LocalVaultSyncFailure.duplicateIdentity(path) }
                if state.sharedDownloads?[id] == true {
                    if let baseline, baseline.localHash == current.hash, let remote {
                        let pack = try await transport.download(itemId: id)
                        try install(pack, itemId: id, path: path, expectedLocal: current.hash)
                        state.baselines[id] = Baseline(path: path, revision: pack.revision, localHash: pack.revision)
                        state.sharedDownloads?.removeValue(forKey: id)
                        try persist(); report.downloaded += 1
                        continue
                    }
                    // An external edit after recovery is real file work, not the abandoned shared projection.
                    state.sharedDownloads?.removeValue(forKey: id)
                    try persist()
                }
                // A collaboration checkpoint can acknowledge this document
                // revision while the binary receive is still outstanding.
                // Finish it even when the shared editor has since closed.
                if let baseline, let remote,
                   baseline.path == path, baseline.localHash == current.hash,
                   baseline.revision == remote.revision,
                   state.binaryBaselines?[id] != nil,
                   state.binaryRevisions?[id] != remote.revision {
                    if try await receiveOpenBinary(itemId: id, path: path, remote: remote) {
                        report.downloaded += 1; report.hasMore = true
                    }
                    continue
                }
                if remote?.revision == current.hash {
                    state.baselines[id] = Baseline(path: path, revision: current.hash, localHash: current.hash)
                    state.conflicts.removeValue(forKey: id)
                    try persist(); continue
                }
                if let baseline, let remote {
                    // Keep workspace ownership across the page RPC. Both the
                    // upload stage and install CAS the captured current hash.
                    let action = try await mirrorPolicy.decide(LocalVaultMirrorObservation(
                        localHash: current.hash, baselineHash: baseline.localHash,
                        remoteRevision: remote.revision, baselineRevision: baseline.revision, refresh: false))
                    switch action {
                    case .idle: continue
                    case .pull:
                        let pack = try await transport.download(itemId: id)
                        try install(pack, itemId: id, path: path, expectedLocal: current.hash)
                        state.baselines[id] = Baseline(path: path, revision: pack.revision, localHash: pack.revision)
                        try persist(); report.downloaded += 1
                        continue
                    case .upload: break // The existing permission/staging transaction below owns this write.
                    }
                } else if let baseline, baseline.localHash == current.hash {
                    // Missing remote visibility has no known-item disposition.
                    // Preserve an unchanged local file until visibility returns.
                    continue
                }
                guard await transport.canWrite(itemId: id, path: path, existing: baseline != nil) else { continue }
                let pending = try editOrigins.withLock {
                    let bytes = try Data(contentsOf: store.url(for: path))
                    guard TextTextStableDigest.sha256Hex(bytes) == current.hash else { throw LocalVaultSyncFailure.changed }
                    let originMarkerHash = try editOrigins.nativeSaveHash(path: path)
                    return try stage(itemId: id, path: path, hash: current.hash, base: baseline?.revision,
                        bytes: bytes, originMarkerHash: originMarkerHash)
                }
                try await send(pending, report: &report)
            } catch LocalVaultSharedFailure.protected { continue }
            catch is LiveProjectionAdvanced {
                // An editor can advance its checkpoint while the mirror is
                // awaiting a same-path observation. Retry the fence without
                // sending the person to recovery for an ordinary save.
                try Task.checkCancellation()
                report.failureOutcomes.append(.transient)
                report.hasMore = true
            } catch { try report.failed(error, message: "\(activePath): \(error.localizedDescription)", path: activePath) }
        }
        if report.downloaded > 0 { manifest = try await readSyncManifest(); _ = try await observeCatalog(manifest, report: &report) }
        for remote in manifest where !remote.isDeleted && !catalogHeldIDs.contains(remote.itemId) {
            if let pending = state.outbox[remote.itemId], deferredQueuedUploads.contains(pending.operationId) { continue }
            if state.baselines[remote.itemId]?.revision == remote.revision, let lifecycle = remote.lifecycle {
                if state.lifecycles == nil { state.lifecycles = [:] }
                state.lifecycles?[remote.itemId] = lifecycle
            }
        }
        // The cursor bounds file reconciliation, not which unresolved
        // conflicts the workspace is allowed to report as needing attention.
        var reportedCopies = Set(report.conflicts)
        for (id, conflict) in state.conflicts.sorted(by: { $0.key < $1.key }) {
            if let entry = state.archivedConflicts?[id] {
                if indexComplete && (localByID[id]?.isEmpty ?? true),
                   (try? conflictCanRemainArchived(entry, remote: remoteByID[id])) == true { continue }
                if indexComplete { state.archivedConflicts?.removeValue(forKey: id) }
            }
            report.conflicts.append(contentsOf: conflict.paths.filter { reportedCopies.insert($0).inserted })
            if let path = localByID[id]?.first ?? conflict.remotePath ?? state.baselines[id]?.path {
                report.attentionPaths.insert(path)
            }
        }
        state.cursor = (start + count) % ids.count
        report.unvisitedItemCount = ids.count - start - count
        report.hasMore = report.hasMore || !indexComplete || report.unvisitedItemCount > 0
        var remainingCandidates: [LocalVaultMirrorQueueCandidate] = []
        for pending in state.outbox.values.sorted(by: { $0.path < $1.path }) where !deferredQueuedUploads.contains(pending.operationId) {
            do {
                let editorOwned = try sharedProtection(itemId: pending.itemId)
                let permitted = await canSend(pending)
                guard state.outbox[pending.itemId] == pending else { report.hasMore = true; continue }
                remainingCandidates.append(.init(operationId: pending.operationId, conflicted: false,
                    editorOwned: editorOwned, recoveryBlocked: false, permitted: permitted))
            } catch { try report.failed(error, message: "\(pending.path): \(error.localizedDescription)", path: pending.path) }
        }
        do {
            let remainingSelection = try await mirrorPolicy.queue(.init(candidates: remainingCandidates, budget: 0))
            report.hasMore = report.hasMore || remainingSelection.hasMore
        } catch { try report.failed(error, message: "The shared sync policy is unavailable. Reopen the workspace to retry.") }
        if generationHeldIDs.isEmpty && catalogHeldPrefixes.isEmpty {
            try await reconcileManagedFolders()
            try await captureFolderCaseBaseline(manifest)
        }
        if state.outbox.values.contains(where: { deferredQueuedUploads.contains($0.operationId) }) {
            report.errors.append("A queued file update needs review before its path can change. Your file is kept on this device.")
        }
        try persist()
        return report
    }
}
