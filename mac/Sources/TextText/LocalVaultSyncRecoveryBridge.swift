import Foundation
import CoreFoundation
import TextTextFileProviderKit

/// The eight engine-backed recovery operations. File-only recoveryList stays
/// on the file bridge when there is no connected recovery engine.
@MainActor
struct LocalVaultSyncRecoveryBridge {
    struct Request: Equatable, Sendable {
        let workspaceRoot: String
        let operation: Operation

        enum Operation: Equatable, Sendable {
            case reviewArchive(path: String?, copyID: String?)
            case acknowledgeArchive(revision: String, path: String?, copyID: String?)
            case savedMove(id: String)
            case retrySavedMove(id: String, requestHash: String, inspection: String)
            case keepSavedMoveNames(id: String, requestHash: String, inspection: String)
            case folderMove(id: String)
            case resolveFolderMove(id: String, requestHash: String, inspection: String?, localInspection: String)
            case list(path: String?)
        }

        var changesRecovery: Bool {
            switch operation {
            case .acknowledgeArchive, .retrySavedMove, .keepSavedMoveNames, .resolveFolderMove: true
            default: false
            }
        }

        init(method: String, params: [String: Any]) throws {
            workspaceRoot = try Self.string(params, "workspaceRoot")
            var allowed: Set<String> = ["workspaceRoot"]
            switch method {
            case "reviewConflictArchive", "acknowledgeConflictArchive":
                allowed.formUnion(["path", "copyId"])
                let path = try Self.optionalString(params, "path"), copy = try Self.optionalString(params, "copyId")
                guard (path == nil) == (copy == nil) else { throw Failure.invalid }
                if method == "acknowledgeConflictArchive" {
                    allowed.formUnion(["revision", "consent"])
                    try Self.consent(params)
                    let revision = try Self.string(params, "revision")
                    guard revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw Failure.invalid }
                    operation = .acknowledgeArchive(revision: revision, path: path, copyID: copy)
                } else { operation = .reviewArchive(path: path, copyID: copy) }
            case "savedFileMoveRead", "folderSyncMoveRead":
                allowed.insert("id")
                let id = try Self.string(params, "id")
                operation = method == "savedFileMoveRead" ? .savedMove(id: id) : .folderMove(id: id)
            case "retrySavedFileMove", "keepSavedFileMoveNames":
                allowed.formUnion(["id", "requestHash", "inspection", "consent"])
                try Self.consent(params)
                let id = try Self.string(params, "id"), hash = try Self.string(params, "requestHash"), inspection = try Self.string(params, "inspection")
                operation = method == "retrySavedFileMove" ? .retrySavedMove(id: id, requestHash: hash, inspection: inspection)
                    : .keepSavedMoveNames(id: id, requestHash: hash, inspection: inspection)
            case "resolveFolderSyncMove":
                allowed.formUnion(["id", "requestHash", "inspection", "localInspection", "consent"])
                try Self.consent(params)
                operation = .resolveFolderMove(id: try Self.string(params, "id"), requestHash: try Self.string(params, "requestHash"),
                    inspection: try Self.optionalString(params, "inspection"), localInspection: try Self.string(params, "localInspection"))
            case "recoveryList":
                allowed.insert("path"); operation = .list(path: try Self.optionalString(params, "path"))
            default: throw Failure.invalid
            }
            guard Set(params.keys).isSubset(of: allowed) else { throw Failure.invalid }
        }

        private static func string(_ params: [String: Any], _ key: String) throws -> String {
            guard let value = params[key] as? String, !value.isEmpty, value.utf8.count <= 8192, !value.contains("\0") else { throw Failure.invalid }
            return value
        }
        private static func optionalString(_ params: [String: Any], _ key: String) throws -> String? {
            guard params[key] != nil, !(params[key] is NSNull) else { return nil }
            return try string(params, key)
        }
        private static func consent(_ params: [String: Any]) throws {
            guard let value = params["consent"] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID(), value.boolValue else { throw Failure.consent }
        }
    }

    enum Failure: LocalizedError {
        case invalid, consent
        var errorDescription: String? {
            switch self {
            case .invalid: "Inspect the latest recovery details before continuing."
            case .consent: "Review the listed recovery details and explicitly confirm this action."
            }
        }
    }

    struct Authority: Sendable {
        let root: URL
        /// Captures native account/root/engine/attachment/page identity.
        let check: @MainActor @Sendable () throws -> Void
    }
    typealias BeforeAcknowledge = @Sendable () async throws -> Void
    typealias Backend = @Sendable (Request, @escaping BeforeAcknowledge) async throws -> Data
    typealias FileRecovery = @Sendable (String?, Data, [LocalVaultDocumentStore.RecoveryEntry]) async throws -> Data
    private let backend: Backend

    init(backend: @escaping Backend) { self.backend = backend }
    init(engine: LocalVaultSync, fileRecovery: @escaping FileRecovery) {
        backend = { request, check in try await Self.execute(request, engine: engine, fileRecovery: fileRecovery, check: check) }
    }

    func perform(_ request: Request, authority: Authority) async throws -> Data {
        guard request.workspaceRoot == authority.root.path else { throw CancellationError() }
        try authority.check()
        let data = try await backend(request, { try await authority.check() })
        try authority.check()
        return data
    }

    private nonisolated static func execute(_ request: Request, engine: LocalVaultSync,
        fileRecovery: @escaping FileRecovery, check: @escaping BeforeAcknowledge) async throws -> Data {
        try await check()
        switch request.operation {
        case .reviewArchive(let path, let copy), .acknowledgeArchive(_, let path, let copy):
            let revision: String?
            if case .acknowledgeArchive(let value, _, _) = request.operation { revision = value } else { revision = nil }
            let value = try await engine.reviewConflictArchive(expectedRevision: revision, path: path, copyId: copy, beforeAcknowledge: check)
            try await check(); return try JSONEncoder().encode(value)
        case .savedMove(let id):
            let value = try await engine.savedFileMoveRead(id: id)
            try await check(); return try JSONEncoder().encode(value)
        case .retrySavedMove(let id, let hash, let inspection):
            try await engine.retrySavedFileMove(id: id, requestHash: hash, inspection: inspection, consent: true, beforeAcknowledge: check)
            try await check(); return Data("{\"resolved\":true}".utf8)
        case .keepSavedMoveNames(let id, let hash, let inspection):
            try await engine.keepSavedFileMoveNames(id: id, requestHash: hash, inspection: inspection, consent: true, beforeAcknowledge: check)
            try await check(); return Data("{\"resolved\":true}".utf8)
        case .folderMove(let id):
            let value = try await engine.folderSyncMoveRead(id: id)
            try await check(); return try JSONSerialization.data(withJSONObject: folderPayload(value))
        case .resolveFolderMove(let id, let hash, let inspection, let localInspection):
            try await engine.resolveFolderSyncMove(id: id, inspection: inspection, localInspection: localInspection, requestHash: hash, beforeAcknowledge: check)
            try await check(); return Data("{\"resolved\":true}".utf8)
        case .list(let path):
            let moves = try await engine.folderSyncMoveList()
            try await check()
            let rows = try JSONSerialization.data(withJSONObject: moves.map(folderPayload))
            let conflicts: [LocalVaultDocumentStore.RecoveryEntry]
            if let path { conflicts = try await engine.retainedConflictCopies(path: path); try await check() } else { conflicts = [] }
            let saved = try await engine.savedFileMoveList(path: path)
            try await check()
            let bytes = try await fileRecovery(path, rows, conflicts)
            try await check()
            guard var payload = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  let savedRows = try JSONSerialization.jsonObject(with: JSONEncoder().encode(saved.entries)) as? [[String: Any]] else { throw Failure.invalid }
            payload["savedFileMoves"] = savedRows; payload["savedFileMovesTruncated"] = saved.truncated
            return try JSONSerialization.data(withJSONObject: payload)
        }
    }

    private nonisolated static func folderPayload(_ entry: LocalVaultFolderSyncRecoveryEntry) throws -> [String: Any] {
        let command = try JSONSerialization.jsonObject(with: JSONEncoder().encode(entry.command))
        let result: Any = try entry.result.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } ?? NSNull()
        let items: Any = try entry.items.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } ?? NSNull()
        return ["id": entry.id, "command": command, "state": entry.state, "requestHash": entry.requestHash as Any? ?? NSNull(),
            "expectedIdentity": entry.expectedIdentity, "from": ["present": entry.from.present, "identity": entry.from.identity as Any? ?? NSNull()] as [String: Any],
            "to": ["present": entry.to.present, "identity": entry.to.identity as Any? ?? NSNull()] as [String: Any],
            "localInspection": entry.localInspection, "inspection": entry.inspection as Any? ?? NSNull(), "manifestRevision": entry.manifestRevision as Any? ?? NSNull(),
            "folders": entry.folders as Any? ?? NSNull(), "items": items, "result": result, "resolutionBlocked": entry.resolutionBlocked as Any? ?? NSNull()]
    }
}
