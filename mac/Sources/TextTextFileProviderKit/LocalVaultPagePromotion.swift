import Darwin
import Foundation
import TextTextWorkspaceCore

private struct Promotion: Codable, Equatable {
    let source: String, itemId: String, revision: String, folder: String
    var stagedDirectoryIdentity: String?
    var filename: String { "Folder page " + itemId + ".textpack" }
    var destination: String { folder + "/" + filename }
    var key: String {
        TextTextStableDigest.sha256Hex(Data([source, itemId, revision, folder].joined(separator: "\n").utf8))
    }
}

extension LocalVaultDocumentStore {
    static func isWorkspaceMetadataDocument(_ documentJSON: String?) -> Bool {
        guard let documentJSON,
              let document = try? JSONSerialization.jsonObject(with: Data(documentJSON.utf8)) as? [String: Any],
              let content = document["content"] as? [String: Any],
              let fields = content["fields"] as? [String: Any] else { return false }
        return fields["texttextFolderView"] != nil || fields["texttextRecordType"] as? String == "template-retirement"
    }

    private var promotionStaging: URL { root.appendingPathComponent(".texttext/page-promotion-staging", isDirectory: true) }
    private var promotionIntents: URL { LocalVaultDeviceState.directory(root: root).appendingPathComponent("page-promotion-intents", isDirectory: true) }
    private func intent(for key: String) -> URL { promotionIntents.appendingPathComponent(key + ".json") }

    public func promoteUnboundPage(path: String, itemId: String, expectedHash: String, folder: String) throws -> Document {
        let lease = try LocalVaultDocumentLease.workspace(root: root)
        defer { withExtendedLifetime(lease) {} }
        guard try LocalVaultSync.binding(root: root) == nil else { throw Failure.changed }
        let command = Promotion(source: path, itemId: itemId, revision: expectedHash, folder: folder)
        try check(command)
        return try publish(command)
    }

    /// Resume previously authorized work before listing the unbound folder.
    /// Unknown or conflicted entries keep their bytes in private staging.
    public func resumeUnboundPagePromotions() throws {
        // A dragged-in workspace can provide staging bytes, never authority
        // to replay a move. That authorization lives in this device's state.
        guard !promotionIntents.path.hasPrefix(root.path + "/"),
              FileManager.default.fileExists(atPath: promotionStaging.path) else { return }
        let lease = try LocalVaultDocumentLease.workspace(root: root)
        defer { withExtendedLifetime(lease) {} }
        guard try LocalVaultSync.binding(root: root) == nil,
              promotionStaging.resolvingSymlinksInPath().path == promotionStaging.path else { return }
        let stages = try FileManager.default.contentsOfDirectory(at: promotionStaging, includingPropertiesForKeys: nil)
        for staged in stages.prefix(512) {
            let registered = intent(for: staged.lastPathComponent)
            guard registered.resolvingSymlinksInPath().path == registered.path,
                  let record = try? readPromotion(registered), record.key == staged.lastPathComponent,
                  (try? check(record)) != nil else { continue }
            _ = try? publish(record)
        }
    }

    private func check(_ command: Promotion) throws {
        _ = try url(for: command.source)
        let parent = (command.source as NSString).deletingLastPathComponent
        guard !command.folder.isEmpty, (command.folder as NSString).deletingLastPathComponent == parent,
              command.itemId.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$", options: .regularExpression) != nil,
              command.revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              (command.source as NSString).lastPathComponent != command.filename else {
            throw Failure.invalidPath
        }
    }

    private func publish(_ command: Promotion) throws -> Document {
        let source = try url(for: command.source)
        let target = try folderCreationTarget(command.folder)
        var coordinationError: NSError?
        var result: Result<Document, Error>?
        NSFileCoordinator().coordinate(writingItemAt: source, options: .forMoving, writingItemAt: target, options: [], error: &coordinationError) { coordinatedSource, coordinatedFolder in
            result = Result {
                guard coordinatedSource.path == source.path, coordinatedFolder.path == target.path else { throw Failure.changed }
                let staged = promotionStaging.appendingPathComponent(command.key, isDirectory: true)
                let stagedFile = staged.appendingPathComponent(command.filename)
                let intent = intent(for: command.key)
                var record = command
                if FileManager.default.fileExists(atPath: intent.path) {
                    record = try readPromotion(intent)
                    var fingerprintFree = record
                    fingerprintFree.stagedDirectoryIdentity = nil
                    var request = command
                    request.stagedDirectoryIdentity = nil
                    guard fingerprintFree == request else { throw Failure.changed }
                } else {
                    guard try folderNameAvailable(target) else { throw Failure.changed }
                    let bytes = try StableFileSnapshot.read(source)
                    let original = try parseDocument(path: command.source, bytes: bytes, preserveHistory: true)
                    guard original.hash == command.revision, MarkdownIdentityCodec.extract(from: original.contents.markdown)?.itemId == command.itemId else { throw Failure.changed }
                    guard !Self.isWorkspaceMetadataDocument(original.contents.documentJSON) else { throw Failure.invalidPath }
                    try RetainedFileReplacement.checkedDirectory(staged)
                    record.stagedDirectoryIdentity = try promotionIdentity(staged)
                    guard record.stagedDirectoryIdentity != nil else { throw Failure.changed }
                    try RetainedFileReplacement.flushDirectory(promotionStaging)
                    try RetainedFileReplacement.checkedDirectory(promotionIntents)
                    try RetainedFileReplacement.create(JSONEncoder().encode(record), at: intent)
                    try RetainedFileReplacement.flushDirectory(promotionIntents)
                    try writeObservationForTesting?("pagePromotionPrepared")
                }
                guard let identity = record.stagedDirectoryIdentity else { throw Failure.changed }
                // Discard only a proved empty staging directory after the original
                // is safely visible. A staged race with no source remains retained.
                func discardEmptyStage() throws {
                    guard try promotionIdentity(staged) == identity, rmdir(staged.path) == 0 else { return }
                    try RetainedFileReplacement.flushDirectory(promotionStaging)
                    if unlink(intent.path) == 0 { try RetainedFileReplacement.flushDirectory(promotionIntents) }
                }
                if try promotionIdentity(target) != identity {
                    guard try promotionIdentity(staged) == identity else { throw Failure.changed }
                    if !FileManager.default.fileExists(atPath: stagedFile.path) {
                        guard try folderNameAvailable(target),
                              TextTextStableDigest.sha256Hex(try StableFileSnapshot.read(source)) == record.revision else {
                            try discardEmptyStage()
                            throw Failure.changed
                        }
                        try exclusiveMove(source, stagedFile)
                        try writeObservationForTesting?("pagePromotionRetained")
                    }
                    let retained = try StableFileSnapshot.read(stagedFile)
                    guard !FileManager.default.fileExists(atPath: source.path),
                          TextTextStableDigest.sha256Hex(retained) == record.revision,
                          try folderNameAvailable(target) else {
                        if !FileManager.default.fileExists(atPath: source.path) {
                            try exclusiveMove(stagedFile, source)
                            try discardEmptyStage()
                        }
                        throw Failure.changed
                    }
                    do { try exclusiveMove(staged, target) }
                    catch {
                        if try promotionIdentity(target) != identity, !FileManager.default.fileExists(atPath: source.path) {
                            try exclusiveMove(stagedFile, source)
                            try discardEmptyStage()
                        }
                        throw error
                    }
                    try writeObservationForTesting?("pagePromotionPublished")
                }
                let final = try StableFileSnapshot.read(target.appendingPathComponent(record.filename))
                let moved = try parseDocument(path: record.destination, bytes: final, preserveHistory: true)
                guard moved.hash == record.revision else { throw Failure.changed }
                return moved
            }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw Failure.changed }
        return try result.get()
    }

    private func readPromotion(_ intent: URL) throws -> Promotion {
        guard intent.resolvingSymlinksInPath().path == intent.path else { throw Failure.invalidPath }
        return try JSONDecoder().decode(Promotion.self, from: StableFileSnapshot.read(intent, maximumBytes: 8192))
    }

    private func promotionIdentity(_ target: URL) throws -> String? {
        var metadata = stat()
        if lstat(target.path, &metadata) != 0 {
            if errno == ENOENT { return nil }
            throw Failure.changed
        }
        guard metadata.st_mode & S_IFMT == S_IFDIR else { return nil }
        return "\(metadata.st_dev):\(metadata.st_ino):\(metadata.st_birthtimespec.tv_sec):\(metadata.st_birthtimespec.tv_nsec)"
    }

    private func exclusiveMove(_ source: URL, _ destination: URL) throws {
        let from = try RetainedFileReplacement.physicalPath(source)
        let to = try RetainedFileReplacement.physicalPath(destination)
        guard renamex_np(from, to, UInt32(RENAME_EXCL | RENAME_NOFOLLOW_ANY)) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        try RetainedFileReplacement.flushDirectory(source.deletingLastPathComponent())
        try RetainedFileReplacement.flushDirectory(destination.deletingLastPathComponent())
    }
}
