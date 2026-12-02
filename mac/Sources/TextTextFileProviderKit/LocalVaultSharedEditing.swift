import Foundation
import Darwin
import CoreFoundation
import ZIPFoundation
import TextTextWorkspaceCore

public struct LocalVaultSharedCheckpoint: Codable, Sendable {
    public var version: Int? = 1
    public var itemId: String
    public var path: String
    public var projectedHash: String
    public var acknowledgedRevision: String
    public var epoch: Int
    public var seq: Int
    public var journalGeneration: UInt64
    public var journal: String
    public var pending: Bool
    public var retiredReason: String?
}
public struct LocalVaultSharedSession: Sendable {
    public let sessionToken: String
    public let acknowledgedRevision: String
    public let document: LocalVaultDocumentStore.Document
    public let checkpoint: LocalVaultSharedCheckpoint?
}
public struct LocalVaultSharedMaterialization: Sendable {
    public let document: LocalVaultDocumentStore.Document
    public let checkpoint: LocalVaultSharedCheckpoint
}

enum LocalVaultSharedFailure: Error, LocalizedError {
    case invalid, staleSession, generation, protected, interrupted, account
    var errorDescription: String? {
        switch self {
        case .invalid: return "Invalid shared editing checkpoint. Your retained journal has not been removed."
        case .staleSession: return "This shared editing session is no longer active. Reopen the document."
        case .generation: return "A newer shared editing checkpoint is already saved."
        case .protected: return "This document has protected shared edits."
        case .interrupted: return "Shared editing materialization was interrupted."
        case .account: return "Saved edits need their original account or explicit recovery. They remain on this device."
        }
    }
}

/// Used exclusively by the workspace's LocalVaultSync actor. No independent file writer or worker.
struct LocalVaultSharedEditingStore: Sendable {
    let root: URL
    let accountId: String?
    init(root: URL, accountId: String? = nil) { self.root = root; self.accountId = accountId }
    private func journalAccount(_ checkpoint: LocalVaultSharedCheckpoint) throws -> String? {
        guard let journal = try JSONSerialization.jsonObject(with: Data(checkpoint.journal.utf8)) as? [String: Any] else { throw LocalVaultSharedFailure.invalid }
        guard let value = journal["accountId"], !(value is NSNull) else { return nil }
        guard let owner = value as? String, Self.identifier(owner) else { throw LocalVaultSharedFailure.invalid }
        return owner
    }
    private static func identifier(_ value: String) -> Bool { value.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\\z", options: .regularExpression) != nil }
    private func requireAccount(_ checkpoint: LocalVaultSharedCheckpoint) throws {
        if let accountId, !Self.identifier(accountId) { throw LocalVaultSharedFailure.invalid }
        guard try journalAccount(checkpoint) == accountId else { throw LocalVaultSharedFailure.account }
    }
    private func verifyAccountIntents(_ directory: URL) throws {
        if let data = try read(directory.appendingPathComponent("intent.json"), limit: 9 * 1024 * 1024) {
            try requireAccount(JSONDecoder().decode(Intent.self, from: data).checkpoint)
        }
        if let data = try read(directory.appendingPathComponent("move-intent.json"), limit: 5 * 1024 * 1024) {
            try requireAccount(decodeMoveIntent(data).checkpoint)
        }
    }
    func prepareAccount(itemId: String, path: String, expectedHash: String) throws {
        if let accountId, !Self.identifier(accountId) { throw LocalVaultSharedFailure.invalid }
        let directory = try itemDirectory(itemId)
        try verifyAccountIntents(directory)
        let file = directory.appendingPathComponent("checkpoint.json")
        guard let data = try read(file, limit: 5 * 1024 * 1024) else { return }
        let checkpoint = try JSONDecoder().decode(LocalVaultSharedCheckpoint.self, from: data)
        try validate(checkpoint)
        if try journalAccount(checkpoint) == accountId { return }
        let journal = try JSONSerialization.jsonObject(with: Data(checkpoint.journal.utf8)) as? [String: Any]
        guard accountId != nil, !checkpoint.pending, checkpoint.retiredReason == nil,
              journal?["retired"] == nil || journal?["retired"] is NSNull,
              journal?["recovery"] == nil || journal?["recovery"] is NSNull,
              !FileManager.default.fileExists(atPath: directory.appendingPathComponent("binary-intent.json").path) else { throw LocalVaultSharedFailure.account }
        let current = try LocalVaultDocumentStore(root: root).readMetadata(path: path)
        guard MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId,
              current.hash == expectedHash || current.hash == checkpoint.projectedHash else { throw LocalVaultSyncFailure.changed }
        try write(data, to: directory.appendingPathComponent("archived-account-" + UUID().uuidString + ".json"))
        try FileManager.default.removeItem(at: file)
    }
    private struct MoveIntent: Codable {
        var version: Int? = 1
        var sourcePath: String
        var checkpoint: LocalVaultSharedCheckpoint
        /// The destination was renamed and edited outside TextText; the retained
        /// projection stays as the reconciliation base at the new path.
        var adoptsExternalChange: Bool?
        var caseOnly: Bool? = nil
    }
    private func decodeMoveIntent(_ data: Data) throws -> MoveIntent {
        guard let fields = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(fields.keys).isSubset(of: Set(["version", "sourcePath", "checkpoint", "adoptsExternalChange", "caseOnly"])) else { throw LocalVaultSharedFailure.invalid }
        let intent = try JSONDecoder().decode(MoveIntent.self, from: data)
        guard intent.version == nil || intent.version == 1 else { throw LocalVaultSharedFailure.invalid }
        if intent.caseOnly == true {
            let destination = intent.checkpoint.path
            guard intent.sourcePath != destination,
                  (intent.sourcePath as NSString).deletingLastPathComponent == (destination as NSString).deletingLastPathComponent,
                  (intent.sourcePath as NSString).lastPathComponent.lowercased() == (destination as NSString).lastPathComponent.lowercased() else { throw LocalVaultSharedFailure.invalid }
        }
        return intent
    }
    private struct Intent: Codable {
        var version: Int? = 1
        var beforeHash: String
        var checkpoint: LocalVaultSharedCheckpoint
        var markdown: String
        var documentJSON: String
    }
    private struct BinaryIntent: Codable {
        var version: Int? = 1
        var itemId: String
        var path: String
        var beforeHash: String
        var afterHash: String
        var entryPath: String
        var expectedAssetHash: String?
        var assetHash: String?
    }
    struct ProtectionSnapshot: Equatable, Sendable { let fingerprints: [String: String]; let protected: Bool }
    /// Reads fixed retained files after standard store admission. That admission
    /// may finish earlier recovery; private observers use stressProtectionSnapshot.
    func protectionSnapshot(itemId: String) throws -> ProtectionSnapshot {
        try fixedProtectionSnapshot(itemId: itemId, directory: itemDirectory(itemId), load: { try read($0, limit: $1) })
    }
    private func fixedProtectionSnapshot(itemId: String, directory: URL, load: (URL, Int) throws -> Data?) throws -> ProtectionSnapshot {
        var fingerprints: [String: String] = [:], protected = false
        for name in ["checkpoint.json", "intent.json", "move-intent.json", "binary-intent.json"] {
            guard let bytes = try load(directory.appendingPathComponent(name), 9 * 1024 * 1024) else { continue }
            guard let object = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw LocalVaultSharedFailure.invalid }
            if let version = object["version"], !(version is NSNull), (version as? Int != 1 || CFGetTypeID(version as CFTypeRef) == CFBooleanGetTypeID()) { throw LocalVaultSharedFailure.invalid }
            if name == "checkpoint.json" {
                guard Set(object.keys).isSubset(of: Set(["version", "itemId", "path", "projectedHash", "acknowledgedRevision", "epoch", "seq", "journalGeneration", "journal", "pending", "retiredReason"])) else { throw LocalVaultSharedFailure.invalid }
                let checkpoint = try JSONDecoder().decode(LocalVaultSharedCheckpoint.self, from: bytes)
                guard checkpoint.itemId == itemId else { throw LocalVaultSharedFailure.invalid }
                try validate(checkpoint); try requireAccount(checkpoint)
                protected = protected || checkpoint.pending || checkpoint.retiredReason != nil
            } else {
                // Any retained intent is a fence. Decode its existing schema
                // without invoking its completion/recovery path.
                if name == "intent.json" {
                    guard Set(object.keys).isSubset(of: Set(["version", "beforeHash", "checkpoint", "markdown", "documentJSON"])) else { throw LocalVaultSharedFailure.invalid }
                    let intent = try JSONDecoder().decode(Intent.self, from: bytes); guard intent.checkpoint.itemId == itemId else { throw LocalVaultSharedFailure.invalid }; try validate(intent.checkpoint); try requireAccount(intent.checkpoint)
                }
                if name == "move-intent.json" { let intent = try decodeMoveIntent(bytes); guard intent.checkpoint.itemId == itemId else { throw LocalVaultSharedFailure.invalid }; try validate(intent.checkpoint); try requireAccount(intent.checkpoint) }
                if name == "binary-intent.json" { guard Set(object.keys).isSubset(of: Set(["version", "itemId", "path", "beforeHash", "afterHash", "entryPath", "expectedAssetHash", "assetHash"])) else { throw LocalVaultSharedFailure.invalid }; let intent = try JSONDecoder().decode(BinaryIntent.self, from: bytes); guard intent.itemId == itemId else { throw LocalVaultSharedFailure.invalid } }
                protected = true
            }
            fingerprints[name] = TextTextStableDigest.sha256Hex(bytes)
        }
        return .init(fingerprints: fingerprints, protected: protected)
    }
    /// Private observation must not enter assertReadable: that API may finish
    /// retained transactions. Only already-completed history can be attested.
    func generationProtectionSnapshot(itemId: String, principalHash: String? = nil, scopedHistory: Bool = false) throws -> ProtectionSnapshot {
        func directory() throws -> URL {
            guard Self.identifier(itemId) else { throw LocalVaultSharedFailure.invalid }
            try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
            let state = LocalVaultDeviceState.directory(root: root)
            guard state.resolvingSymlinksInPath().path == state.path else { throw LocalVaultSharedFailure.invalid }
            var result = state
            for component in ["shared-editing", itemId] {
                result.appendPathComponent(component, isDirectory: true)
                guard result.resolvingSymlinksInPath().path == result.path else { throw LocalVaultSharedFailure.invalid }
                var info = stat()
                if lstat(result.path, &info) == 0 { guard info.st_mode & S_IFMT == S_IFDIR else { throw LocalVaultSharedFailure.invalid } }
                else if errno != ENOENT { throw LocalVaultSharedFailure.invalid }
            }
            return result
        }
        func history() throws -> [String: String] {
            let state = LocalVaultDeviceState.directory(root: root)
            var present = false
            for name in ["replacement-index", "folder-case-renames"] {
                var info = stat()
                if lstat(state.appendingPathComponent(name).path, &info) == 0 { present = true }
                else if errno != ENOENT { throw LocalVaultSharedFailure.invalid }
            }
            guard present else { return [:] }
            guard let principalHash else { throw LocalVaultSharedFailure.protected }
            let registry = try ReplacementRecoveryRegistry(root: root).completedHistoryInspection(principalHash: principalHash, itemId: scopedHistory ? itemId : nil)
            let folders = try FolderCaseRename(root: root).completedHistoryInspection(principalHash: principalHash)
            var result = [String: String]()
            for (key, value) in registry { result["history/registry/" + key] = value }
            for (key, value) in folders { result["history/folder/" + key] = value }
            return result
        }
        let historyBefore = try history()
        let selected = try directory()
        let value = try fixedProtectionSnapshot(itemId: itemId, directory: selected) { url, limit in
            var info = stat()
            if lstat(url.path, &info) != 0 { guard errno == ENOENT else { throw LocalVaultSharedFailure.invalid }; return nil }
            let bytes = try StableFileSnapshot.read(url, maximumBytes: limit)
            try LocalVaultSharedRename.validateStateBytes(bytes)
            return bytes
        }
        guard try directory() == selected, try history() == historyBefore else { throw LocalVaultSharedFailure.invalid }
        var fingerprints = value.fingerprints
        for (key, entry) in historyBefore { guard fingerprints[key] == nil else { throw LocalVaultSharedFailure.invalid }; fingerprints[key] = entry }
        return ProtectionSnapshot(fingerprints: fingerprints, protected: value.protected)
    }
    private func generationDirectoryInventory(itemId: String) throws -> [String: String] {
        let directory = LocalVaultDeviceState.directory(root: root).appendingPathComponent("shared-editing").appendingPathComponent(itemId)
        var info = stat()
        if lstat(directory.path, &info) != 0 { guard errno == ENOENT else { throw LocalVaultSharedFailure.invalid }; return [:] }
        guard info.st_mode & S_IFMT == S_IFDIR, directory.resolvingSymlinksInPath().path == directory.path else { throw LocalVaultSharedFailure.invalid }
        guard let files = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil,
            options: [.skipsSubdirectoryDescendants, .skipsPackageDescendants]) else { throw LocalVaultSharedFailure.invalid }
        let fixed: Set<String> = ["checkpoint.json", "intent.json", "move-intent.json", "binary-intent.json", "projection.textpack", "before.textpack"]
        let archivePattern = "\\A(?:archived-account-[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}\\.json|recovery-[A-Za-z0-9][A-Za-z0-9_-]{0,127}\\.json|archived-[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}(?:\\.json|-(?:projection|before)\\.textpack))\\z"
        var result: [String: String] = [:], count = 0
        for case let file as URL in files {
            count += 1
            let name = file.lastPathComponent
            // binary-next and binary-asset.tmp are staged only while a binary
            // transaction is incomplete. An orphan is still retained work.
            guard count <= 1000, fixed.contains(name) || name.range(of: archivePattern, options: .regularExpression) != nil,
                  lstat(file.path, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
                  info.st_size >= 0, info.st_size <= 64 * 1024 * 1024 else { throw LocalVaultSharedFailure.protected }
            result["entry/" + name] = try RetainedFileReplacement.fingerprint(file)
        }
        return result
    }
    func generationInspection(itemId: String, principalHash: String) throws -> (protection: ProtectionSnapshot, checkpoint: LocalVaultSharedCheckpoint?) {
        let value = try generationProtectionSnapshot(itemId: itemId, principalHash: principalHash, scopedHistory: true)
        let inventory = try generationDirectoryInventory(itemId: itemId)
        var fingerprints = value.fingerprints
        for (key, hash) in inventory { fingerprints[key] = hash }
        let protection = ProtectionSnapshot(fingerprints: fingerprints, protected: value.protected)
        guard !["intent.json", "move-intent.json", "binary-intent.json"].contains(where: { protection.fingerprints[$0] != nil }) else { throw LocalVaultSharedFailure.protected }
        let url = LocalVaultDeviceState.directory(root: root).appendingPathComponent("shared-editing").appendingPathComponent(itemId).appendingPathComponent("checkpoint.json")
        guard let hash = protection.fingerprints["checkpoint.json"] else {
            guard try generationDirectoryInventory(itemId: itemId) == inventory else { throw LocalVaultSharedFailure.invalid }
            return (protection, nil)
        }
        let bytes = try StableFileSnapshot.read(url, maximumBytes: 9 * 1024 * 1024)
        guard TextTextStableDigest.sha256Hex(bytes) == hash else { throw LocalVaultSharedFailure.invalid }
        let checkpoint = try JSONDecoder().decode(LocalVaultSharedCheckpoint.self, from: bytes)
        guard try generationProtectionSnapshot(itemId: itemId, principalHash: principalHash, scopedHistory: true) == value,
              try generationDirectoryInventory(itemId: itemId) == inventory else { throw LocalVaultSharedFailure.invalid }
        return (protection, checkpoint)
    }
#if TEXTTEXT_STRESS_ACTOR
    func stressProtectionSnapshot(itemId: String, principalHash: String? = nil) throws -> ProtectionSnapshot {
        try generationProtectionSnapshot(itemId: itemId, principalHash: principalHash)
    }
#endif

    private func itemDirectory(_ itemId: String, create: Bool = false, inspectOnly: Bool = false) throws -> URL {
        if !inspectOnly { try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: itemId) }
        try LocalVaultAccountRootOwnership.requireNoAdoption(root: root)
        guard itemId.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\\z", options: .regularExpression) == itemId.startIndex..<itemId.endIndex else { throw LocalVaultSharedFailure.invalid }
        let canonical = root.standardizedFileURL.resolvingSymlinksInPath()
        var directory = LocalVaultDeviceState.directory(root: canonical)
        for component in ["shared-editing", itemId] {
            directory.appendPathComponent(component, isDirectory: true)
            guard directory.resolvingSymlinksInPath().path == directory.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
            if create {
                var isDirectory: ObjCBool = false
                if FileManager.default.fileExists(atPath: directory.path, isDirectory: &isDirectory) {
                    guard isDirectory.boolValue else { throw LocalVaultSharedFailure.invalid }
                } else { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false) }
            }
        }
        return directory
    }
    private func read(_ url: URL, limit: Int) throws -> Data? {
        guard url.resolvingSymlinksInPath().path == url.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let attributes = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard attributes.isRegularFile == true, (attributes.fileSize ?? 0) <= limit else { throw LocalVaultSharedFailure.invalid }
        let data = try Data(contentsOf: url)
        guard data.count <= limit else { throw LocalVaultSharedFailure.invalid }
        return data
    }
    private func write(_ data: Data, to url: URL) throws {
        guard url.resolvingSymlinksInPath().path == url.path else { throw LocalVaultDocumentStore.Failure.invalidPath }
        try data.write(to: url, options: .atomic)
        let handle = try FileHandle(forWritingTo: url)
        try handle.synchronize(); try handle.close()
    }
    private func validHash(_ value: String) -> Bool { value.count == 64 && value.allSatisfy({ $0.isHexDigit }) }
    private func journalInteger(_ value: Any?, equals expected: UInt64) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue else { return false }
        return number.doubleValue == Double(expected)
    }
    func validate(_ checkpoint: LocalVaultSharedCheckpoint) throws {
        _ = try LocalVaultDocumentStore(root: root).url(for: checkpoint.path)
        guard checkpoint.version == nil || checkpoint.version == 1 else { throw LocalVaultSharedFailure.invalid }
        guard validHash(checkpoint.projectedHash), validHash(checkpoint.acknowledgedRevision),
              checkpoint.epoch >= 1, checkpoint.epoch <= 9_007_199_254_740_991,
              checkpoint.seq >= 0, checkpoint.seq <= 9_007_199_254_740_991,
              checkpoint.journalGeneration > 0, checkpoint.journalGeneration <= 9_007_199_254_740_991,
              checkpoint.journal.utf8.count <= 4 * 1024 * 1024,
              (checkpoint.retiredReason?.utf8.count ?? 0) <= 2000,
              let journal = try JSONSerialization.jsonObject(with: Data(checkpoint.journal.utf8)) as? [String: Any],
              journalInteger(journal["version"], equals: 1), journalInteger(journal["epoch"], equals: UInt64(checkpoint.epoch)),
              journalInteger(journal["seq"], equals: UInt64(checkpoint.seq)), journalInteger(journal["journalGeneration"], equals: checkpoint.journalGeneration), journal["revision"] as? String == checkpoint.acknowledgedRevision,
              journal["relativePath"] as? String == checkpoint.path,
              let update = journal["update"] as? String, !update.isEmpty, Data(base64Encoded: update) != nil,
              let pending = journal["pending"] as? [String], pending.count <= 1024,
              pending.allSatisfy({ $0.utf8.count <= 512 * 1024 && Data(base64Encoded: $0) != nil }) else { throw LocalVaultSharedFailure.invalid }
        let hasBatch = journal["batch"] != nil && !(journal["batch"] is NSNull)
        guard checkpoint.pending || (pending.isEmpty && !hasBatch && journal["unqueuedDirty"] as? Bool != true) else { throw LocalVaultSharedFailure.invalid }
        if let raw = journal["recovery"], !(raw is NSNull) {
            guard let intent = Self.recoveryIntent(raw), intent.epoch <= checkpoint.epoch else { throw LocalVaultSharedFailure.invalid }
        }
    }
    /// The client's durable epoch-recovery intent: the exact bytes it sent to the
    /// server for the old epoch, plus whether the replacement epoch is adopted.
    struct RecoveryIntent: Equatable {
        let operationId: String
        let epoch: Int
        let update: String
        let adopted: Bool
    }
    static func recoveryIntent(_ raw: Any) -> RecoveryIntent? {
        guard let fields = raw as? [String: Any],
              Set(fields.keys).isSubset(of: ["operationId", "epoch", "update", "adopted"]),
              let operationId = fields["operationId"] as? String,
              operationId.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\\z", options: .regularExpression) == operationId.startIndex..<operationId.endIndex,
              let epochNumber = fields["epoch"] as? NSNumber, CFGetTypeID(epochNumber) != CFBooleanGetTypeID(),
              let epoch = fields["epoch"] as? Int, epoch >= 1, epoch <= 9_007_199_254_740_991,
              let update = fields["update"] as? String, !update.isEmpty, update.utf8.count <= 6 * 1024 * 1024, Data(base64Encoded: update) != nil else { return nil }
        let adopted: Bool
        if let flag = fields["adopted"] {
            guard let number = flag as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
            adopted = number.boolValue
        } else { adopted = false }
        return RecoveryIntent(operationId: operationId, epoch: epoch, update: update, adopted: adopted)
    }
    private func recoveryIntent(of checkpoint: LocalVaultSharedCheckpoint) -> RecoveryIntent? {
        guard let journal = try? JSONSerialization.jsonObject(with: Data(checkpoint.journal.utf8)) as? [String: Any],
              let raw = journal["recovery"], !(raw is NSNull) else { return nil }
        return Self.recoveryIntent(raw)
    }
    /// A retirement that only repeats the retained journal's own `retired` text
    /// was written by the browser client, not found by this store. The reopened
    /// editor may revive that journal (the server still decides access); a newer
    /// unretired checkpoint of the same epoch and path lifts it. Retirements this
    /// store or the sync engine recorded carry other text and stay fenced.
    private func liftsMirroredRetirement(prior: LocalVaultSharedCheckpoint, incoming: LocalVaultSharedCheckpoint) -> Bool {
        guard let reason = prior.retiredReason, incoming.retiredReason == nil,
              let journal = try? JSONSerialization.jsonObject(with: Data(prior.journal.utf8)) as? [String: Any],
              journal["retired"] as? String == reason else { return false }
        return incoming.epoch == prior.epoch && incoming.path == prior.path && incoming.journalGeneration > prior.journalGeneration
    }
    /// A pending journal may only move to a newer epoch when the incoming
    /// checkpoint proves the client adopted the epoch produced by the recovery
    /// intent this store already holds. Server acknowledgement alone never
    /// qualifies: the intent must have been checkpointed here before the send.
    private func authorizedAdoption(prior: LocalVaultSharedCheckpoint, incoming: LocalVaultSharedCheckpoint,
                                    current: LocalVaultDocumentStore.Document) -> RecoveryIntent? {
        guard prior.pending, prior.retiredReason == nil, incoming.epoch > prior.epoch,
              incoming.itemId == prior.itemId, incoming.path == prior.path, current.path == prior.path,
              current.hash == prior.projectedHash,
              incoming.journalGeneration > prior.journalGeneration,
              let retained = recoveryIntent(of: prior), !retained.adopted, retained.epoch == prior.epoch,
              let adopted = recoveryIntent(of: incoming), adopted.adopted,
              adopted.operationId == retained.operationId, adopted.epoch == retained.epoch,
              adopted.update == retained.update else { return nil }
        return adopted
    }
    private struct Presentation {
        let templateJSON: String?
        let templateAuthoringSourceJSON: String?
    }
    private func presentation(_ checkpoint: LocalVaultSharedCheckpoint) throws -> Presentation? {
        let journal = try JSONSerialization.jsonObject(with: Data(checkpoint.journal.utf8)) as? [String: Any]
        guard let raw = journal?["presentation"] else { return nil }
        guard let fields = raw as? [String: Any], Set(fields.keys) == ["templateJSON", "templateAuthoringSourceJSON"] else { throw LocalVaultSharedFailure.invalid }
        func field(_ key: String) throws -> String? {
            if fields[key] is NSNull { return nil }
            guard let value = fields[key] as? String, value.utf8.count <= 1024 * 1024,
                  (try? JSONSerialization.jsonObject(with: Data(value.utf8))) is [String: Any] else { throw LocalVaultSharedFailure.invalid }
            return value
        }
        return try Presentation(templateJSON: field("templateJSON"), templateAuthoringSourceJSON: field("templateAuthoringSourceJSON"))
    }
    private func contentMatches(_ document: LocalVaultDocumentStore.Document, intent: Intent) -> Bool {
        guard document.contents.markdown == intent.markdown,
              let raw = document.contents.documentJSON,
              let actual = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? NSDictionary,
              let expected = try? JSONSerialization.jsonObject(with: Data(intent.documentJSON.utf8)) as? NSDictionary else { return false }
        if let metadata = try? presentation(intent.checkpoint) {
            guard document.contents.templateJSON == metadata.templateJSON, document.contents.templateAuthoringSourceJSON == metadata.templateAuthoringSourceJSON else { return false }
        }
        return actual == expected
    }
    /// Digest unchanged archive entries, so a same-text external asset/metadata edit is never adopted as our write.
    private func preservedEntries(_ bytes: Data, replacingPresentation: Bool = false) throws -> [String: String] {
        let archive = try Archive(data: bytes, accessMode: .read)
        let canonical: String
        if archive["text.md"] != nil { canonical = "" }
        else {
            let candidates = archive.filter { entry in
                let components = entry.path.split(separator: "/")
                return components.count == 2 && components.last == "text.md" && archive[String(entry.path.dropLast("text.md".count)) + "document.json"] != nil
            }
            guard candidates.count == 1 else { throw LocalVaultSharedFailure.invalid }
            canonical = String(candidates[0].path.dropLast("text.md".count))
        }
        var result: [String: String] = [:], total: UInt64 = 0, count = 0
        for entry in archive {
            count += 1; total += entry.uncompressedSize
            guard count <= 10000, total <= 64 * 1024 * 1024 else { throw LocalVaultSharedFailure.invalid }
            // The projection sidecar is derived from the two content entries.
            if [canonical + "text.md", canonical + "document.json", canonical + TextTextProjectionBaseline.entryName].contains(entry.path) || (replacingPresentation && [canonical + "template.json", canonical + "template-source.json"].contains(entry.path)) { continue }
            guard result[entry.path] == nil else { throw LocalVaultSharedFailure.invalid }
            var data = Data(); _ = try archive.extract(entry) { data.append($0) }
            result[entry.path] = TextTextStableDigest.sha256Hex(data)
        }
        return result
    }
    func pendingIntentBeforeHash(itemId: String) throws -> String? {
        let directory = try itemDirectory(itemId)
        guard let data = try read(directory.appendingPathComponent("intent.json"), limit: 9 * 1024 * 1024) else { return nil }
        let intent = try JSONDecoder().decode(Intent.self, from: data)
        guard intent.checkpoint.itemId == itemId, validHash(intent.beforeHash) else { throw LocalVaultSharedFailure.invalid }
        return intent.beforeHash
    }
    func pendingReplayCheckpoints() throws -> [LocalVaultSharedCheckpoint] {
        guard accountId != nil else { return [] }
        let directory = LocalVaultDeviceState.directory(root: root.standardizedFileURL.resolvingSymlinksInPath())
            .appendingPathComponent("shared-editing", isDirectory: true)
        guard directory.resolvingSymlinksInPath().path == directory.path else { throw LocalVaultSharedFailure.invalid }
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted().compactMap { itemId in
            guard Self.identifier(itemId), let saved = try? checkpoint(itemId: itemId, recoverIntents: false, inspectOnly: true),
                  saved.pending, saved.retiredReason == nil else { return nil }
            do { try requireAccount(saved) } catch { return nil }
            return saved
        }
    }

    func checkpoint(itemId: String, recoverIntents: Bool = true) throws -> LocalVaultSharedCheckpoint? {
        try checkpoint(itemId: itemId, recoverIntents: recoverIntents, inspectOnly: false)
    }
    private func checkpoint(itemId: String, recoverIntents: Bool, inspectOnly: Bool) throws -> LocalVaultSharedCheckpoint? {
        let directory = try itemDirectory(itemId, inspectOnly: inspectOnly)
        // Readiness is an observation, not another writer. An owned actor must
        // recover interrupted transactions before this can advertise readiness.
        if !recoverIntents {
            guard !["move-intent.json", "intent.json", "binary-intent.json"].contains(where: {
                FileManager.default.fileExists(atPath: directory.appendingPathComponent($0).path)
            }) else { return nil }
            return try storedCheckpoint(itemId: itemId, in: directory)
        }
        if let data = try read(directory.appendingPathComponent("move-intent.json"), limit: 5 * 1024 * 1024) {
            let intent = try decodeMoveIntent(data)
            guard intent.checkpoint.itemId == itemId else { throw LocalVaultSharedFailure.invalid }
            return try finishMove(intent, directory: directory)
        }
        if let data = try read(directory.appendingPathComponent("intent.json"), limit: 9 * 1024 * 1024) {
            let intent = try JSONDecoder().decode(Intent.self, from: data)
            guard intent.checkpoint.itemId == itemId else { throw LocalVaultSharedFailure.invalid }
            return try finish(intent, directory: directory).checkpoint
        }
        if let data = try read(directory.appendingPathComponent("binary-intent.json"), limit: 4096) {
            let intent = try JSONDecoder().decode(BinaryIntent.self, from: data)
            guard intent.itemId == itemId else { throw LocalVaultSharedFailure.invalid }
            _ = try finishBinary(intent, directory: directory)
        }
        return try storedCheckpoint(itemId: itemId, in: directory)
    }

    private func storedCheckpoint(itemId: String, in directory: URL) throws -> LocalVaultSharedCheckpoint? {
        guard let data = try read(directory.appendingPathComponent("checkpoint.json"), limit: 5 * 1024 * 1024) else { return nil }
        let value = try JSONDecoder().decode(LocalVaultSharedCheckpoint.self, from: data)
        guard value.itemId == itemId else { throw LocalVaultSharedFailure.invalid }
        try validate(value)
        return value
    }

    /// Finish the journal for a move that already installed the acknowledged
    /// projection and its checkpoint. This path never moves or writes a pack.
    func finishAcknowledgedMove(itemId: String, source: String, remote: LocalVaultRemoteItem) throws {
        let file = LocalVaultDeviceState.directory(root: root).appendingPathComponent("shared-editing/\(itemId)/move-intent.json")
        guard FileManager.default.fileExists(atPath: file.path) else { return }
        let directory: URL
        do { directory = try itemDirectory(itemId) }
        catch RetainedFileReplacement.Failure.unresolved(let lease) where isCaptureLease(lease) { throw LocalVaultSyncFailure.busy }
        guard let bytes = try read(file, limit: 5 * 1024 * 1024) else { return }
        let intent = try decodeMoveIntent(bytes), target = intent.checkpoint
        guard intent.sourcePath == source, !remote.isDeleted, remote.itemId == itemId,
              target.itemId == itemId, target.path == remote.relativePath, target.acknowledgedRevision == remote.revision,
              !target.pending, target.retiredReason == nil, intent.adoptsExternalChange != true,
              try !RetainedFileMove.exactRelativeExists(root: root, path: source),
              try read(directory.appendingPathComponent("intent.json"), limit: 9 * 1024 * 1024) == nil,
              try read(directory.appendingPathComponent("binary-intent.json"), limit: 4096) == nil,
              let installed = try read(directory.appendingPathComponent("checkpoint.json"), limit: 5 * 1024 * 1024) else { return }
        let checkpoint = try JSONDecoder().decode(LocalVaultSharedCheckpoint.self, from: installed)
        try validate(checkpoint); try requireAccount(checkpoint)
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        guard try encoder.encode(checkpoint) == encoder.encode(target) else { return }
        let current = try LocalVaultDocumentStore(root: root).generationMetadata(path: target.path)
        guard current.hash == target.projectedHash,
              MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId,
              try read(file, limit: 5 * 1024 * 1024) == bytes,
              try read(directory.appendingPathComponent("checkpoint.json"), limit: 5 * 1024 * 1024) == installed else { return }
        try FileManager.default.removeItem(at: file)
        try RetainedFileReplacement.flushDirectory(directory)
    }

    func isCaptureLease(_ url: URL) -> Bool {
        url.deletingLastPathComponent() == LocalVaultDeviceState.directory(root: root).appendingPathComponent("replacement-capture-leases", isDirectory: true)
    }

    /// A direct writer may replace text and an asset in the same TextPack.
    /// Do not publish its asset separately until the open editor has imported
    /// the text; otherwise a later checkpoint can mistake that file revision
    /// for an asset-only change and discard the writer's text.
    func projectionContentMatches(itemId: String, path: String) throws -> Bool {
        guard let saved = try checkpoint(itemId: itemId) else { return true }
        guard saved.path == path,
              let bytes = try read(itemDirectory(itemId).appendingPathComponent("projection.textpack"), limit: 64 * 1024 * 1024) else { return false }
        let archive = try Archive(data: bytes, accessMode: .read)
        let prefix = try binaryPrefix(archive)
        func entry(_ name: String) throws -> String? {
            guard let file = archive[prefix + name], file.uncompressedSize <= 2 * 1024 * 1024 else { return nil }
            var data = Data(); _ = try archive.extract(file) { data.append($0) }
            return String(data: data, encoding: .utf8)
        }
        let current = try LocalVaultDocumentStore(root: root).readMetadata(path: path, includeTemplate: true).contents
        return try current.markdown == entry("text.md") && current.documentJSON == entry("document.json") &&
            current.templateJSON == entry("template.json") && current.templateAuthoringSourceJSON == entry("template-source.json")
    }
    private func assetEntry(_ entryPath: String, in archive: Archive) throws -> Entry? {
        let matches = archive.filter { $0.path == entryPath || $0.path.hasSuffix("/" + entryPath) }
        guard matches.count <= 1 else { throw LocalVaultSharedFailure.invalid }
        return matches.first
    }
    private func asset(_ entryPath: String, in archive: Archive) throws -> Data? {
        guard let entry = try assetEntry(entryPath, in: archive) else { return nil }
        guard entry.uncompressedSize <= 16 * 1024 * 1024 else { throw LocalVaultSharedFailure.invalid }
        var bytes = Data()
        _ = try archive.extract(entry) { bytes.append($0) }
        guard bytes.count <= 16 * 1024 * 1024 else { throw LocalVaultSharedFailure.invalid }
        return bytes
    }
    private func binaryPrefix(_ archive: Archive) throws -> String {
        if archive["text.md"] != nil, archive["document.json"] != nil { return "" }
        let candidates = archive.filter { $0.path.hasSuffix("/text.md") && $0.path.split(separator: "/").count == 2 }
        guard candidates.count == 1 else { throw LocalVaultSharedFailure.invalid }
        let prefix = String(candidates[0].path.dropLast("text.md".count))
        guard archive[prefix + "document.json"] != nil else { throw LocalVaultSharedFailure.invalid }
        return prefix
    }
    private func finishBinary(_ intent: BinaryIntent, directory: URL, interruptAfterWrite: Bool = false) throws -> LocalVaultDocumentStore.Document {
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.itemId)
        guard intent.version == nil || intent.version == 1 else { throw LocalVaultSharedFailure.invalid }
        guard validHash(intent.beforeHash), validHash(intent.afterHash),
              intent.entryPath.hasPrefix("assets/"), intent.entryPath.utf8.count <= 512,
              !intent.entryPath.contains("\\"),
              intent.entryPath.split(separator: "/").allSatisfy({ $0 != "." && $0 != ".." && !$0.isEmpty }),
              intent.expectedAssetHash == nil || validHash(intent.expectedAssetHash!),
              intent.assetHash == nil || validHash(intent.assetHash!) else { throw LocalVaultSharedFailure.invalid }
        guard let bytes = try read(directory.appendingPathComponent("binary-next.textpack"), limit: 64 * 1024 * 1024),
              TextTextStableDigest.sha256Hex(bytes) == intent.afterHash else { throw LocalVaultSharedFailure.invalid }
        let store = LocalVaultDocumentStore(root: root)
        let current = try store.read(path: intent.path)
        guard MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == intent.itemId else { throw LocalVaultSharedFailure.invalid }
        let document: LocalVaultDocumentStore.Document
        if current.hash == intent.beforeHash {
            document = try store.replaceExact(path: intent.path, expectedHash: intent.beforeHash, bytes: bytes)
            if interruptAfterWrite { throw LocalVaultSharedFailure.interrupted }
        } else if current.hash == intent.afterHash { document = current }
        else { throw LocalVaultSyncFailure.changed }
        if let data = try read(directory.appendingPathComponent("checkpoint.json"), limit: 5 * 1024 * 1024) {
            var saved = try JSONDecoder().decode(LocalVaultSharedCheckpoint.self, from: data)
            try validate(saved)
            guard saved.itemId == intent.itemId, saved.path == intent.path,
                  saved.retiredReason == nil,
                  saved.projectedHash == intent.beforeHash || saved.projectedHash == intent.afterHash else { throw LocalVaultSharedFailure.staleSession }
            saved.projectedHash = intent.afterHash
            try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.itemId)
            try write(bytes, to: directory.appendingPathComponent("projection.textpack"))
            try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.itemId)
            try write(JSONEncoder().encode(saved), to: directory.appendingPathComponent("checkpoint.json"))
        }
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.itemId)
        try FileManager.default.removeItem(at: directory.appendingPathComponent("binary-intent.json"))
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.itemId)
        try FileManager.default.removeItem(at: directory.appendingPathComponent("binary-next.textpack"))
        return document
    }
    func applyRemoteBinary(itemId: String, path: String, expectedHash: String, entryPath: String,
                           expectedAssetHash: String?, bytes: Data?, interruptAfterIntent: Bool = false,
                           interruptAfterWrite: Bool = false) throws -> LocalVaultDocumentStore.Document {
        guard entryPath.hasPrefix("assets/"), entryPath.utf8.count <= 512,
              !entryPath.contains("\\"),
              entryPath.split(separator: "/").allSatisfy({ $0 != "." && $0 != ".." && !$0.isEmpty }),
              bytes == nil || bytes!.count <= 16 * 1024 * 1024 else { throw LocalVaultSharedFailure.invalid }
        let directory = try itemDirectory(itemId, create: true)
        let saved = try checkpoint(itemId: itemId)
        if let saved {
            guard saved.path == path, saved.projectedHash == expectedHash,
                  saved.retiredReason == nil else { throw LocalVaultSharedFailure.staleSession }
        }
        let store = LocalVaultDocumentStore(root: root)
        let document = try store.read(path: path)
        guard document.hash == expectedHash,
              MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId == itemId else { throw LocalVaultSyncFailure.changed }
        let original = try Data(contentsOf: store.url(for: path))
        let archive = try Archive(data: original, accessMode: .read)
        let prefix = try binaryPrefix(archive)
        let existingPath = try assetEntry(entryPath, in: archive)?.path
        let actualHash = try asset(entryPath, in: archive).map(TextTextStableDigest.sha256Hex)
        guard actualHash == expectedAssetHash else { throw LocalVaultSyncFailure.conflict }
        let staged = directory.appendingPathComponent("binary-next.textpack")
        try write(original, to: staged)
        let updated = try Archive(url: staged, accessMode: .update)
        if let old = try assetEntry(entryPath, in: updated) { try updated.remove(old) }
        if let bytes {
            let assetFile = directory.appendingPathComponent("binary-asset.tmp")
            try write(bytes, to: assetFile)
            defer { try? FileManager.default.removeItem(at: assetFile) }
            try updated.addEntry(with: existingPath ?? prefix + entryPath, fileURL: assetFile, compressionMethod: .deflate)
        }
        let next = try Data(contentsOf: staged)
        guard next.count <= 64 * 1024 * 1024 else { throw LocalVaultSharedFailure.invalid }
        let intent = BinaryIntent(itemId: itemId, path: path, beforeHash: expectedHash,
            afterHash: TextTextStableDigest.sha256Hex(next), entryPath: entryPath,
            expectedAssetHash: expectedAssetHash, assetHash: bytes.map(TextTextStableDigest.sha256Hex))
        try write(JSONEncoder().encode(intent), to: directory.appendingPathComponent("binary-intent.json"))
        if interruptAfterIntent { throw LocalVaultSharedFailure.interrupted }
        return try finishBinary(intent, directory: directory, interruptAfterWrite: interruptAfterWrite)
    }
    /// Move the projection and its journal as one recoverable operation. Content,
    /// pending update batches and generations remain unchanged.
    /// `adoptingExternalChange` lets a gone source follow a same-identity file
    /// whose content also changed outside TextText. The caller must have proven
    /// the destination unique; the projection is kept as the reconciliation base.
    func rebase(itemId: String, newPath: String, adoptingExternalChange: Bool = false,
                interruptAfterIntent: Bool = false, interruptAfterMove: Bool = false) throws -> LocalVaultSharedCheckpoint {
        guard var target = try checkpoint(itemId: itemId), target.retiredReason == nil else { throw LocalVaultSharedFailure.staleSession }
        if target.path == newPath { return target }
        let source = target.path
        target.path = newPath
        guard var journal = try JSONSerialization.jsonObject(with: Data(target.journal.utf8)) as? [String: Any] else { throw LocalVaultSharedFailure.invalid }
        journal["relativePath"] = newPath
        target.journal = String(decoding: try JSONSerialization.data(withJSONObject: journal), as: UTF8.self)
        try validate(target)
        let store = LocalVaultDocumentStore(root: root)
        var adopted = false
        _ = try store.url(for: source); _ = try store.url(for: newPath)
        let sourceURL = root.appendingPathComponent(source), destinationURL = root.appendingPathComponent(newPath)
        let caseOnly = try RetainedFileMove.caseOnlyAlias(sourceURL, destinationURL) || RetainedFileMove.caseOnlyAlias(destinationURL, sourceURL)
        let sourcePresent = try RetainedFileMove.exactRelativeExists(root: root, path: source)
        if sourcePresent {
            let destinationOccupied = FileManager.default.fileExists(atPath: try store.url(for: newPath).path)
            let current = try store.read(path: source)
            guard current.hash == target.projectedHash,
                  MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == itemId,
                  (caseOnly || !destinationOccupied) else { throw LocalVaultSyncFailure.changed }
        } else {
            // Finder, the CLI or a cloud provider already moved the file. Adopt
            // the same identity at its new location; a changed projection is
            // allowed only when the caller asks for external-change adoption.
            let moved = try store.read(path: newPath)
            guard MarkdownIdentityCodec.extract(from: moved.contents.markdown)?.itemId == itemId,
                  moved.hash == target.projectedHash || adoptingExternalChange else { throw LocalVaultSyncFailure.changed }
            adopted = moved.hash != target.projectedHash
        }
        let directory = try itemDirectory(itemId)
        let intent = MoveIntent(sourcePath: source, checkpoint: target, adoptsExternalChange: adopted ? true : nil, caseOnly: caseOnly ? true : nil)
        try write(JSONEncoder().encode(intent), to: directory.appendingPathComponent("move-intent.json"))
        if interruptAfterIntent { throw LocalVaultSharedFailure.interrupted }
        return try finishMove(intent, directory: directory, interruptAfterMove: interruptAfterMove)
    }
    private func finishMove(_ intent: MoveIntent, directory: URL, interruptAfterMove: Bool = false) throws -> LocalVaultSharedCheckpoint {
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
        guard intent.version == nil || intent.version == 1 else { throw LocalVaultSharedFailure.invalid }
        try validate(intent.checkpoint)
        let store = LocalVaultDocumentStore(root: root)
        let validatedSource = try store.url(for: intent.sourcePath)
        let source = intent.caseOnly == true ? root.appendingPathComponent(intent.sourcePath) : validatedSource
        let target = intent.checkpoint
        guard intent.sourcePath != target.path else { throw LocalVaultSharedFailure.invalid }
        let sourcePresent = try RetainedFileMove.exactRelativeExists(root: root, path: intent.sourcePath)
        if sourcePresent {
            if intent.caseOnly == true {
                guard try RetainedFileMove.caseOnlyAlias(source, root.appendingPathComponent(target.path)) else { throw LocalVaultSyncFailure.changed }
            }
            let current = try store.read(path: intent.sourcePath)
            guard current.hash == target.projectedHash,
                  MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId == target.itemId else { throw LocalVaultSyncFailure.changed }
            _ = try store.rename(path: intent.sourcePath, expectedHash: current.hash, newPath: target.path)
            if interruptAfterMove { throw LocalVaultSharedFailure.interrupted }
        }
        if intent.caseOnly == true {
            guard try !RetainedFileMove.exactLeafExists(source), try RetainedFileMove.exactLeafExists(root.appendingPathComponent(target.path)) else { throw LocalVaultSyncFailure.changed }
        }
        let moved = try store.read(path: target.path)
        guard moved.hash == target.projectedHash || intent.adoptsExternalChange == true,
              MarkdownIdentityCodec.extract(from: moved.contents.markdown)?.itemId == target.itemId else { throw LocalVaultSyncFailure.changed }
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
        if intent.caseOnly == true {
            guard try !RetainedFileMove.exactLeafExists(source), try RetainedFileMove.exactLeafExists(root.appendingPathComponent(target.path)) else { throw LocalVaultSyncFailure.changed }
        }
        try write(JSONEncoder().encode(target), to: directory.appendingPathComponent("checkpoint.json"))
        do { try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId) }
        catch RetainedFileReplacement.Failure.unresolved(let lease) where isCaptureLease(lease) {
            throw LocalVaultSyncFailure.busy
        }
        try FileManager.default.removeItem(at: directory.appendingPathComponent("move-intent.json"))
        return target
    }
    private func finish(_ intent: Intent, directory: URL, interruptAfterWrite: Bool = false) throws -> LocalVaultSharedMaterialization {
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
        guard intent.version == nil || intent.version == 1 else { throw LocalVaultSharedFailure.invalid }
        try validate(intent.checkpoint)
        let store = LocalVaultDocumentStore(root: root)
        guard let original = try read(directory.appendingPathComponent("before.textpack"), limit: 64 * 1024 * 1024),
              TextTextStableDigest.sha256Hex(original) == intent.beforeHash else { throw LocalVaultSharedFailure.invalid }
        let current = try? store.read(path: intent.checkpoint.path)
        let metadata = try presentation(intent.checkpoint)
        var checkpoint = intent.checkpoint
        let document: LocalVaultDocumentStore.Document
        if let current, current.hash == intent.beforeHash {
            // The shared editor projects both representations from one snapshot;
            // the store re-digests the stamp over the bytes it writes.
            document = try store.write(path: current.path, expectedHash: current.hash, markdown: intent.markdown,
                documentJSON: intent.documentJSON, templateJSON: metadata.map { $0.templateJSON } ?? current.contents.templateJSON,
                templateAuthoringSourceJSON: metadata.map { $0.templateAuthoringSourceJSON } ?? current.contents.templateAuthoringSourceJSON,
                projectionJSON: "")
            if interruptAfterWrite { throw LocalVaultSharedFailure.interrupted }
        } else if let current, contentMatches(current, intent: intent),
                  let bytes = try read(store.url(for: current.path), limit: 64 * 1024 * 1024),
                  try preservedEntries(bytes, replacingPresentation: metadata != nil) == preservedEntries(original, replacingPresentation: metadata != nil) {
            document = current
        } else {
            checkpoint.retiredReason = "The file changed outside shared editing. Its saved shared journal is available for recovery."
            try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
            try write(JSONEncoder().encode(checkpoint), to: directory.appendingPathComponent("checkpoint.json"))
            try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
            try FileManager.default.removeItem(at: directory.appendingPathComponent("intent.json"))
            throw LocalVaultSyncFailure.changed
        }
        guard MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId == checkpoint.itemId else { throw LocalVaultSharedFailure.invalid }
        checkpoint.projectedHash = document.hash
        let bytes = try Data(contentsOf: store.url(for: document.path))
        guard TextTextStableDigest.sha256Hex(bytes) == document.hash else { throw LocalVaultSyncFailure.changed }
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
        try write(bytes, to: directory.appendingPathComponent("projection.textpack"))
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
        try write(JSONEncoder().encode(checkpoint), to: directory.appendingPathComponent("checkpoint.json"))
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: intent.checkpoint.itemId)
        try FileManager.default.removeItem(at: directory.appendingPathComponent("intent.json"))
        return LocalVaultSharedMaterialization(document: document, checkpoint: checkpoint)
    }
    func materialize(checkpoint: LocalVaultSharedCheckpoint, expectedHash: String, markdown: String, documentJSON: String,
                     interruptAfterIntent: Bool = false, interruptAfterWrite: Bool = false) throws -> LocalVaultSharedMaterialization {
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: checkpoint.itemId)
        try validate(checkpoint)
        _ = try presentation(checkpoint)
        guard markdown.utf8.count <= 2 * 1024 * 1024, documentJSON.utf8.count <= 2 * 1024 * 1024,
              MarkdownIdentityCodec.extract(from: markdown)?.itemId == checkpoint.itemId,
              let snapshot = try JSONSerialization.jsonObject(with: Data(documentJSON.utf8)) as? [String: Any],
              snapshot["schemaVersion"] as? Int == 1, snapshot["content"] is [String: Any] else { throw LocalVaultSharedFailure.invalid }
        let directory = try itemDirectory(checkpoint.itemId, create: true)
        try requireAccount(checkpoint)
        try verifyAccountIntents(directory)
        let prior = try self.checkpoint(itemId: checkpoint.itemId)
        if let prior { try requireAccount(prior) }
        let store = LocalVaultDocumentStore(root: root), current = try store.read(path: checkpoint.path)
        let intent = Intent(beforeHash: expectedHash, checkpoint: checkpoint, markdown: markdown, documentJSON: documentJSON)
        if let prior {
            guard prior.retiredReason == nil || liftsMirroredRetirement(prior: prior, incoming: checkpoint) else { throw LocalVaultSharedFailure.staleSession }
            guard checkpoint.journalGeneration >= prior.journalGeneration else { throw LocalVaultSharedFailure.generation }
            if checkpoint.journalGeneration == prior.journalGeneration {
                let incomingJournal = try JSONSerialization.jsonObject(with: Data(checkpoint.journal.utf8))
                let retainedJournal = try JSONSerialization.jsonObject(with: Data(prior.journal.utf8))
                guard try JSONSerialization.data(withJSONObject: incomingJournal, options: [.sortedKeys]) == JSONSerialization.data(withJSONObject: retainedJournal, options: [.sortedKeys]), checkpoint.pending == prior.pending,
                      current.hash == prior.projectedHash, contentMatches(current, intent: intent) else { throw LocalVaultSharedFailure.generation }
                return LocalVaultSharedMaterialization(document: current, checkpoint: prior)
            }
            if prior.pending && checkpoint.epoch != prior.epoch {
                guard let adoption = authorizedAdoption(prior: prior, incoming: checkpoint, current: current),
                      current.hash == expectedHash else { throw LocalVaultSharedFailure.staleSession }
                // The replaced epoch's journal stays recoverable on disk before
                // anything about it is rewritten. A retry of the same operation
                // rewrites the identical archive.
                try write(JSONEncoder().encode(prior), to: directory.appendingPathComponent("recovery-" + adoption.operationId + ".json"))
            }
        }
        guard current.hash == expectedHash else { throw LocalVaultSyncFailure.changed }
        let original = try Data(contentsOf: store.url(for: current.path))
        guard TextTextStableDigest.sha256Hex(original) == expectedHash else { throw LocalVaultSyncFailure.changed }
        try write(original, to: directory.appendingPathComponent("before.textpack"))
        try write(JSONEncoder().encode(intent), to: directory.appendingPathComponent("intent.json"))
        if interruptAfterIntent { throw LocalVaultSharedFailure.interrupted }
        return try finish(intent, directory: directory, interruptAfterWrite: interruptAfterWrite)
    }
    func archive(itemId: String) throws {
        let directory = try itemDirectory(itemId)
        guard let data = try read(directory.appendingPathComponent("checkpoint.json"), limit: 5 * 1024 * 1024) else { return }
        let name = "archived-" + UUID().uuidString
        for retained in ["projection", "before"] {
            if let bytes = try read(directory.appendingPathComponent(retained + ".textpack"), limit: 64 * 1024 * 1024) {
                try write(bytes, to: directory.appendingPathComponent(name + "-" + retained + ".textpack"))
            }
        }
        try write(data, to: directory.appendingPathComponent(name + ".json"))
        try FileManager.default.removeItem(at: directory.appendingPathComponent("checkpoint.json"))
    }
    func retire(itemId: String, reason: String) throws -> LocalVaultSharedCheckpoint? {
        guard var checkpoint = try checkpoint(itemId: itemId) else { return nil }
        checkpoint.retiredReason = String(reason.prefix(1000))
        let directory = try itemDirectory(itemId)
        try write(JSONEncoder().encode(checkpoint), to: directory.appendingPathComponent("checkpoint.json"))
        return checkpoint
    }
}
