import Foundation
import CoreFoundation
import TextTextFileProviderKit
import TextTextWorkspaceCore

struct LocalVaultCollaborationError: LocalizedError {
    let code: String
    let message: String
    var status: Int? = nil
    /// Where the live local session now writes, when the file moved outside TextText.
    var path: String? = nil
    var errorDescription: String? { message }

    static func response(status: Int, payload: [String: Any]?) -> Self {
        let message = (payload?["error"] as? String).map { String($0.prefix(1000)) } ?? "Workspace request could not complete."
        let recovery = payload?["code"] as? String
        let code = status == 409 && ["recovery_unavailable", "recovery_conflict", "recovery_lifecycle"].contains(recovery ?? "")
            ? recovery! : String(status)
        return Self(code: code, message: message, status: status)
    }
}

struct LocalVaultAccountCredential: Sendable {
    let origin: URL
    let token: String
    var accountId: String? = nil
    static func forWindow(initial: Self?, current: Self?) -> Self? {
        guard let initial, let current else { return current }
        if initial.accountId == nil, initial.origin == current.origin, initial.token == current.token {
            return Self(origin: current.origin, token: current.token)
        }
        return current
    }
    func sameAccount(as other: Self) -> Bool {
        guard origin == other.origin else { return false }
        if let accountId, let otherId = other.accountId { return accountId == otherId }
        return accountId == nil && other.accountId == nil && token == other.token
    }
}

enum LocalVaultCredentialLifetime {
    case uncaptured
    case captured(LocalVaultAccountCredential?)
}

/// Narrow authenticated relay. No URL or credential is accepted from JavaScript.
@MainActor
final class LocalVaultCollaboration {
    private struct Context: Sendable { let binding: LocalVaultSyncBinding; let token: String; let accountId: String? }
    private struct Configuration: Sendable {
        let namespace: String
        let workspaceId: String
        let itemId: String
        let accountId: String?
        var localHandoff = false
        var value: [String: Any] { var result: [String: Any] = ["namespace": namespace, "workspaceId": workspaceId, "itemId": itemId, "localFiles": true]; if let accountId { result["accountId"] = accountId }; if localHandoff { result["localHandoff"] = ["version": 1, "profileVersion": 4] }; return result }
    }
    private let credentials: () -> LocalVaultAccountCredential?
    private let expectedLifetime: LocalVaultCredentialLifetime
    private let session: URLSession
    private let engine: () -> LocalVaultSync?
    private let didRelease: () -> Void
    private var localSessions: [String: (itemId: String, engine: LocalVaultSync, account: LocalVaultAccountCredential?, background: Bool)] = [:]
    private var tasks: [String: Task<Void, Never>] = [:]
    private var openingItems: [String: (itemId: String, background: Bool)] = [:]
    private var retiringSessions: [UUID: Task<Void, Never>] = [:]
    private var retired = false
#if TEXTTEXT_STRESS_ACTOR
    func stressAssetSession(itemId: String) async throws -> LocalVaultSync.StressSessionObservation {
        let matches = localSessions.filter { $0.value.itemId == itemId }
        guard !retired, matches.count == 1, let (token, active) = matches.first,
              active.account?.accountId != nil, matchesLifetime(credentials()), owns(active.account, current: credentials()) else {
            throw LocalVaultCollaborationError(code: "actor_session", message: "Verified private session unavailable.")
        }
        let observation = try await active.engine.stressSessionObservation(sessionToken: token, itemId: itemId)
        guard !retired, let current = localSessions[token], current.itemId == itemId,
              current.engine === active.engine, localSessions.filter({ $0.value.itemId == itemId }).count == 1,
              owns(active.account, current: current.account), owns(active.account, current: credentials()),
              matchesLifetime(credentials()), observation.accountId == active.account?.accountId else {
            throw LocalVaultCollaborationError(code: "actor_session", message: "Private session changed during observation.")
        }
        return observation
    }
    // Actual live checkpoint routing, not a filesystem lookup or expected path.
    func stressSharedSessionPath(itemId: String) async throws -> String {
        let matches = localSessions.filter { $0.value.itemId == itemId }
        guard !retired, matches.count == 1, let (token, active) = matches.first,
              active.account?.accountId != nil, matchesLifetime(credentials()), owns(active.account, current: credentials()) else {
            throw LocalVaultCollaborationError(code: "actor_session", message: "The private actor requires one current verified editing session.")
        }
        let path = await active.engine.sharedSessionPath(sessionToken: token, itemId: itemId)
        guard !retired, let current = localSessions[token], current.itemId == itemId,
              current.engine === active.engine, localSessions.filter({ $0.value.itemId == itemId }).count == 1,
              owns(active.account, current: credentials()), owns(active.account, current: current.account),
              matchesLifetime(credentials()), let path else {
            throw LocalVaultCollaborationError(code: "actor_session", message: "The private actor's editing session changed during inspection.")
        }
        return path
    }
#endif
    init(credentials: @escaping () -> (origin: URL, token: String)? = { nil }, verifiedCredentials: (() -> LocalVaultAccountCredential?)? = nil, expectedLifetime: LocalVaultCredentialLifetime = .uncaptured, session: URLSession? = nil, engine: @escaping () -> LocalVaultSync? = { nil }, didRelease: @escaping () -> Void = {}) {
        self.credentials = verifiedCredentials ?? { credentials().map { LocalVaultAccountCredential(origin: $0.origin, token: $0.token) } }
        self.expectedLifetime = expectedLifetime
        self.engine = engine
        self.didRelease = didRelease
        self.session = session ?? URLSession(configuration: .ephemeral, delegate: CollaborationNoRedirect(), delegateQueue: nil)
    }
    deinit { for task in tasks.values { task.cancel() }; session.invalidateAndCancel() }
    func cancel(_ requestId: String) { tasks[requestId]?.cancel() }
    func ownsSharedItem(itemId: String, includeBackground: Bool = true) -> Bool {
        guard !retired else { return false }
        return openingItems.values.contains { $0.itemId == itemId && (includeBackground || !$0.background) }
            || localSessions.values.contains { $0.itemId == itemId && (includeBackground || !$0.background) }
    }
    func cancelAll() {
        // Keep canceled operations tracked until their own completion. A later
        // retirement must await an in-flight open's lease cleanup as well.
        for task in tasks.values { task.cancel() }
        let closing = localSessions; localSessions.removeAll()
        for (token, active) in closing {
            let id = UUID()
            retiringSessions[id] = Task { [self] in
                defer { retiringSessions.removeValue(forKey: id) }
                try? await active.engine.endSharedEditing(sessionToken: token, itemId: active.itemId)
                didRelease()
            }
        }
    }

    func retireAndWait() async {
        retired = true
        let pending = Array(tasks.values)
        for task in pending { task.cancel() }
        for task in pending { await task.value }
        tasks.removeAll()
        let retiring = Array(retiringSessions.values)
        for task in retiring { await task.value }
        let closing = localSessions; localSessions.removeAll()
        for (token, active) in closing {
            try? await active.engine.endSharedEditing(sessionToken: token, itemId: active.itemId)
            didRelease()
        }
    }

    nonisolated private static func context(root: URL, account: LocalVaultAccountCredential?) throws -> Context? {
        guard let account, let stored = try LocalVaultSync.binding(root: root),
              stored.origin.scheme == account.origin.scheme, stored.origin.host == account.origin.host,
              stored.origin.port == account.origin.port else { return nil }
        let binding = try LocalVaultSyncBinding(origin: stored.origin, workspaceId: stored.workspaceId)
        if let id = account.accountId { _ = try LocalVaultAccountIdentity.validate(id) }
        return Context(binding: binding, token: account.token, accountId: account.accountId)
    }
    nonisolated static func identifier(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$", options: .regularExpression) != nil
    }
    nonisolated private static func integer(_ value: Any?, minimum: Int, maximum: Int) throws -> Int {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue,
              number.doubleValue >= Double(minimum), number.doubleValue <= Double(maximum) else {
            throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration cursor.")
        }
        return number.intValue
    }
    /// Pure request builder is shared by relay and validation tests.
    nonisolated static func request(origin: URL, workspaceId: String, token: String, method: String, params: [String: Any]) throws -> URLRequest {
        _ = try LocalVaultSyncBinding(origin: origin, workspaceId: workspaceId)
        if method == "templateSources" {
            guard identifier(workspaceId), params.isEmpty else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid template library request.")
            }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("items")
            var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            components.queryItems = [URLQueryItem(name: "templateSources", value: "1")]
            var request = URLRequest(url: components.url!, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            return request
        }
        if method == "activityList" || method == "activityChange" {
            let write = method == "activityChange"
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("activity")
            var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            if !write {
                guard params.keys.allSatisfy({ ["folder", "before", "id"].contains($0) }),
                    params.values.allSatisfy({ (($0 as? String)?.utf8.count ?? Int.max) <= 4096 }) else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid Activity filter.")
                }
                components.queryItems = params.compactMap { key, value in
                    (value as? String).map { URLQueryItem(name: key, value: $0) }
                }
            }
            var request = URLRequest(url: components.url!, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if write {
                guard Set(params.keys) == ["id", "action", "expectedHash"],
                    let id = params["id"] as? String, UUID(uuidString: id) != nil,
                    let action = params["action"] as? String, ["undo", "correct"].contains(action),
                    let hash = params["expectedHash"] as? String,
                    hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                    throw LocalVaultCollaborationError(code: "400", message: "Choose an Activity entry.")
                }
                request.httpMethod = "POST"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try JSONSerialization.data(withJSONObject: params)
            }
            return request
        }
        if method == "saveRecordView" {
            guard Set(params.keys) == ["folderId", "command"],
                  params["folderId"] is NSNull || (params["folderId"] as? String).map({ $0.utf8.count <= 128 }) == true,
                  params["command"] is [String: Any] else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose a destination and record query.")
            }
            let body = try JSONSerialization.data(withJSONObject: params)
            guard body.count <= 8192 else {
                throw LocalVaultCollaborationError(code: "413", message: "The record query is too large.")
            }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("folder-view")
            var request = URLRequest(url: endpoint, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
            return request
        }
        if method == "folderQuery" {
            guard Set(params.keys) == ["folder"], let folder = params["folder"] as? String,
                  folder.utf8.count <= 1000, !folder.contains("\\"),
                  (folder.isEmpty || folder.split(separator: "/", omittingEmptySubsequences: false).allSatisfy {
                      !$0.isEmpty && !$0.hasPrefix(".") && !$0.unicodeScalars.contains(where: { $0.value < 32 })
                  }) else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose a valid query folder.")
            }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("items")
            var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            components.queryItems = [URLQueryItem(name: "folderViews", value: folder), URLQueryItem(name: "queryOnly", value: "1")]
            var request = URLRequest(url: components.url!, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            return request
        }
        if ["notebookList", "notebookInstructionsRead", "notebookInstructionsSave", "notebookMemorySave"].contains(method) {
            let write = method == "notebookInstructionsSave" || method == "notebookMemorySave"
            let memory = method == "notebookMemorySave"
            let payloadKey = memory ? "memoryPaused" : "text"
            var keys: Set<String> = write ? [payloadKey, "expectedRevision"] : []
            var query = [URLQueryItem(name: "workspaceId", value: workspaceId)]
            if method == "notebookList" {
                query.append(URLQueryItem(name: "list", value: "1"))
            } else if let folderPath = params["folderPath"] as? String {
                guard !folderPath.isEmpty, folderPath.utf8.count <= 4096 else {
                    throw LocalVaultCollaborationError(code: "400", message: "Choose a valid notebook.")
                }
                keys.insert("folderPath")
                query.append(URLQueryItem(name: "folderPath", value: folderPath))
            }
            if method == "notebookInstructionsRead", keys.contains("folderPath"),
               let connections = params["connections"] as? NSNumber,
               CFGetTypeID(connections) == CFBooleanGetTypeID(), connections.boolValue {
                keys.insert("connections")
                query.append(URLQueryItem(name: "connections", value: "1"))
            }
            guard Set(params.keys) == keys, !memory || keys.contains("folderPath") else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid notebook instruction request.")
            }
            let endpoint = origin.appendingPathComponent("api/agent/notebook-instructions")
            var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            components.queryItems = query
            var request = URLRequest(url: components.url!, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if write {
                guard let payload = params[payloadKey],
                      let revision = params["expectedRevision"], revision is NSNull || (revision as? String).map({ $0.utf8.count <= 128 }) == true else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid notebook instruction.")
                }
                let validPayload = memory
                    ? (payload as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() } == true
                    : payload is NSNull || (payload as? String).map { $0.utf16.count <= 4000 } == true
                guard validPayload else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid notebook update.")
                }
                request.httpMethod = "PUT"
                request.httpBody = try JSONSerialization.data(withJSONObject: [payloadKey: payload, "expectedRevision": revision])
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            return request
        }
        if ["trashList", "trashRestore"].contains(method) {
            let keys: Set<String> = ["itemId", "operationId", "basePath", "baseRevision", "relativePath"]
            guard identifier(workspaceId), method == "trashList" ? params.isEmpty : Set(params.keys) == keys,
                  method == "trashList" || keys.allSatisfy({ (params[$0] as? String).map { !$0.isEmpty && $0.utf8.count <= 4096 } == true }) else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid restore request.")
            }
            var request = URLRequest(url: origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("trash"), timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if method == "trashRestore" { request.httpMethod = "POST"; request.setValue("application/json", forHTTPHeaderField: "Content-Type"); request.httpBody = try JSONSerialization.data(withJSONObject: params) }
            return request
        }
        if ["folderTrashPreview", "folderTrash", "folderTrashRestore"].contains(method) {
            let preview = method == "folderTrashPreview"
            let guardKey = method == "folderTrash" ? "baseManifestRevision" : "trashId"
            let expectedKeys: Set<String> = preview ? ["relativePath"] : ["relativePath", "folderId", "operationId", guardKey]
            guard identifier(workspaceId), Set(params.keys) == expectedKeys,
                  let relativePath = params["relativePath"] as? String, !relativePath.isEmpty, relativePath.utf8.count <= 4096,
                  preview || ((params["folderId"] as? String).map(identifier) == true &&
                    (params["operationId"] as? String).flatMap(UUID.init(uuidString:)) != nil &&
                    (params[guardKey] as? String)?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil) else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid folder Trash request.")
            }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("folder-trash")
            var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            if preview { components.queryItems = [URLQueryItem(name: "path", value: relativePath)] }
            var request = URLRequest(url: components.url!, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if !preview {
                request.httpMethod = "POST"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try JSONSerialization.data(withJSONObject: params)
            }
            return request
        }
        if method == "createFolderIntroduction" {
            guard identifier(workspaceId), Set(params.keys) == ["relativePath", "folderId", "operationId"],
                  let relativePath = params["relativePath"] as? String, !relativePath.isEmpty, relativePath.utf8.count <= 4096,
                  let folderId = params["folderId"] as? String, identifier(folderId),
                  let operationId = params["operationId"] as? String, UUID(uuidString: operationId) != nil else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose a workspace folder.")
            }
            var request = URLRequest(url: origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("folder-introduction"), timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: params)
            return request
        }
        if method == "createFolder" {
            guard identifier(workspaceId), Set(params.keys) == ["relativePath", "operationId"],
                  let path = params["relativePath"] as? String, !path.isEmpty, path.utf8.count <= 1024,
                  let operationId = params["operationId"] as? String, UUID(uuidString: operationId) != nil else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose a valid folder name and location.")
            }
            var request = URLRequest(url: origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("folders"), timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: params)
            return request
        }
        if method == "promotePage" {
            let keys: Set<String> = ["itemId", "operationId", "basePath", "baseRevision", "folder"]
            guard identifier(workspaceId), Set(params.keys) == keys,
                  let itemId = params["itemId"] as? String, identifier(itemId),
                  let operationId = params["operationId"] as? String, UUID(uuidString: operationId) != nil,
                  let baseRevision = params["baseRevision"] as? String, baseRevision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  let source = params["basePath"] as? String, let folder = params["folder"] as? String,
                  !source.isEmpty, !folder.isEmpty, source.utf8.count <= 4096, folder.utf8.count <= 4096 else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose a valid new sibling folder.")
            }
            var request = URLRequest(url: origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("page-promotion"), timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: params)
            return request
        }
        if method == "folderMoveReview" {
            guard identifier(workspaceId), Set(params.keys).isSubset(of: ["source", "destination", "stagingKey"]),
                  params["stagingKey"] == nil || (params["stagingKey"] as? String)?.range(of: "^[A-Za-z0-9_-]{16,128}$", options: .regularExpression) != nil,
                  let source = params["source"] as? String, let destination = params["destination"] as? String,
                  !source.isEmpty, !destination.isEmpty, source.utf8.count <= 256, destination.utf8.count <= 256 else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose a source folder and destination.")
            }
            var request = URLRequest(url: origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("folder-moves"), timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: params)
            return request
        }
        if method == "workspaceAccess" {
            guard identifier(workspaceId), params.isEmpty else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid workspace access request.")
            }
            var request = URLRequest(url: origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("access"), timeoutInterval: 15)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            return request
        }
        if method == "accountRead" {
            guard identifier(workspaceId), params.isEmpty else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid account request.")
            }
            var request = URLRequest(url: origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("account"), timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            return request
        }
        if method == "personalReadList" || method == "personalReadSet" {
            guard identifier(workspaceId) else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid workspace.")
            }
            let body: [String: Any]
            if method == "personalReadList",
               Set(params.keys) == ["itemIds"], let ids = params["itemIds"] as? [String], ids.count <= 200,
               ids.allSatisfy({ identifier($0) }) {
                body = ["action": "list", "itemIds": ids]
            } else if method == "personalReadSet",
                      Set(params.keys) == ["itemId", "isRead"], let itemId = params["itemId"] as? String,
                      identifier(itemId), let isRead = params["isRead"] as? NSNumber,
                      CFGetTypeID(isRead) == CFBooleanGetTypeID() {
                body = ["action": "set", "itemId": itemId, "isRead": isRead.boolValue]
            } else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose an item and read status.")
            }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("personal-reading")
            var request = URLRequest(url: endpoint, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            return request
        }
        if method == "feedOpmlExport" || method == "feedOpmlImport" {
            guard identifier(workspaceId) else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid workspace.")
            }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId)
                .appendingPathComponent("feeds").appendingPathComponent("opml")
            var request = URLRequest(url: endpoint, timeoutInterval: 70)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if method == "feedOpmlExport", params.isEmpty { return request }
            guard method == "feedOpmlImport", Set(params.keys) == ["folder", "opml"],
                  let folder = params["folder"] as? String, folder.utf8.count <= 4000,
                  let opml = params["opml"] as? String, !opml.isEmpty, opml.utf8.count <= 2_000_000 else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose an OPML file up to 2 MB and a destination folder.")
            }
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: ["folder": folder, "opml": opml])
            return request
        }
        if ["feedDiscover", "feedRead", "feedEntry", "feedChildren", "feedKeep", "feedDismiss"].contains(method) {
            var body: [String: String]
            if ["feedChildren", "feedKeep", "feedDismiss"].contains(method) {
                let readsChildren = method == "feedChildren"
                let expected: Set<String> = readsChildren ? ["subscriptionId"] : ["subscriptionId", "itemId"]
                guard identifier(workspaceId), Set(params.keys) == expected, let source = params["subscriptionId"] as? String,
                      UUID(uuidString: source) != nil else {
                    throw LocalVaultCollaborationError(code: "400", message: "Choose a feed subscription.")
                }
                body = ["action": readsChildren ? "children" : method == "feedKeep" ? "keep" : "dismiss", "subscriptionId": source]
                if !readsChildren {
                    guard let item = params["itemId"] as? String, UUID(uuidString: item) != nil else {
                        throw LocalVaultCollaborationError(code: "400", message: "Choose a saved feed article.")
                    }
                    body["itemId"] = item
                }
            } else {
                let key = method == "feedDiscover" ? "address" : "feedURL"
                let expected: Set<String> = method == "feedEntry" ? ["feedURL", "externalKey"] : [key]
                guard identifier(workspaceId), Set(params.keys) == expected,
                      let address = params[key] as? String, !address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      address.utf8.count <= 4096 else {
                    throw LocalVaultCollaborationError(code: "400", message: "Choose a feed address up to 4096 characters.")
                }
                body = ["action": method == "feedDiscover" ? "discover" : method == "feedRead" ? "read" : "entry", key: address]
                if method == "feedEntry" {
                    guard let externalKey = params["externalKey"] as? String, !externalKey.isEmpty,
                          externalKey.utf8.count <= 2048 else {
                        throw LocalVaultCollaborationError(code: "400", message: "Choose a feed entry from the current list.")
                    }
                    body["externalKey"] = externalKey
                }
            }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("feeds")
            var request = URLRequest(url: endpoint, timeoutInterval: 35)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            return request
        }
        if ["shareList", "shareInvite", "shareRole", "shareRevoke"].contains(method) {
            guard identifier(workspaceId), let scopeType = params["scopeType"] as? String,
                  ["item", "folder"].contains(scopeType), let scopeKey = params["scopeKey"] as? String,
                  !scopeKey.isEmpty, scopeKey.utf8.count <= 1000,
                  (scopeType == "item" ? identifier(scopeKey) : !scopeKey.hasPrefix("/") &&
                   scopeKey.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({ part in
                       !part.isEmpty && part != "." && part != ".." && !part.hasPrefix(".") &&
                       !part.contains("\\") && !part.contains(":") &&
                       !part.unicodeScalars.contains(where: { $0.value < 32 })
                   })) else { throw LocalVaultCollaborationError(code: "400", message: "Choose a valid file or folder to share.") }
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("shares")
            var request = URLRequest(url: endpoint, timeoutInterval: 15)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if method == "shareList" {
                guard Set(params.keys) == ["scopeType", "scopeKey"] else { throw LocalVaultCollaborationError(code: "400", message: "Invalid share request.") }
                var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
                components.queryItems = [URLQueryItem(name: "scopeType", value: scopeType), URLQueryItem(name: "scopeKey", value: scopeKey)]
                request.url = components.url
            } else {
                let keys: Set<String> = method == "shareInvite" ? ["scopeType", "scopeKey", "email", "role"]
                    : method == "shareRole" ? ["scopeType", "scopeKey", "grantId", "role"] : ["scopeType", "scopeKey", "grantId"]
                guard Set(params.keys) == keys else { throw LocalVaultCollaborationError(code: "400", message: "Invalid share request.") }
                var body: [String: String] = ["scopeType": scopeType, "scopeKey": scopeKey]
                if method == "shareInvite" {
                    guard let email = params["email"] as? String, email.utf8.count <= 254,
                          email.contains("@"), !email.unicodeScalars.contains(where: { $0.value < 33 || $0.value == 127 }) else {
                        throw LocalVaultCollaborationError(code: "400", message: "Enter a valid email address.")
                    }
                    body["email"] = email
                } else {
                    guard let grantId = params["grantId"] as? String, UUID(uuidString: grantId) != nil else {
                        throw LocalVaultCollaborationError(code: "400", message: "Choose a share to change.")
                    }
                    body["grantId"] = grantId
                }
                if method != "shareRevoke" {
                    guard let role = params["role"] as? String, ["viewer", "commenter", "editor"].contains(role) else {
                        throw LocalVaultCollaborationError(code: "400", message: "Choose an access level.")
                    }
                    body["role"] = role
                }
                request.httpMethod = method == "shareInvite" ? "POST" : method == "shareRole" ? "PATCH" : "DELETE"
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            return request
        }
        guard let itemId = params["itemId"] as? String, identifier(itemId), identifier(workspaceId) else {
            throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration item.")
        }
        let decisionRequest = method == "decisionHistory" || method == "supersedeDecision"
        let passageStop = method == "stopAgentPassage"
        let boardAdoption = method == "adoptBoardStatus"
        let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId)
            .appendingPathComponent("items").appendingPathComponent(itemId)
            .appendingPathComponent(passageStop ? "passage" : boardAdoption ? "board-status" : decisionRequest ? "supersession" : method.hasPrefix("binary") ? "binary" : method.hasPrefix("presence") ? "presence" : method.hasPrefix("comments") ? "comments" : method.hasPrefix("publication") ? "publication" : "collaboration")
        var request = URLRequest(url: endpoint, timeoutInterval: 35)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if passageStop {
            guard Set(params.keys) == ["itemId", "streamId"],
                  let streamId = params["streamId"] as? String,
                  streamId.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose a current passage edit.")
            }
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: ["streamId": streamId])
        } else if boardAdoption {
            var keys: Set<String> = ["itemId", "operationId", "itemHash", "viewHash", "status"]
            let queryBoard = params["queryBoard"] as? [String: Any]
            if let queryBoard {
                guard Set(queryBoard.keys) == ["folderPath", "folderId"],
                      let path = queryBoard["folderPath"] as? String, path.utf8.count <= 1000,
                      path.isEmpty ? queryBoard["folderId"] is NSNull : (queryBoard["folderId"] as? String).map(identifier) == true else {
                    throw LocalVaultCollaborationError(code: "400", message: "Choose a valid query board.")
                }
                keys.insert("queryBoard")
            }
            guard Set(params.keys) == keys,
                  let operationId = params["operationId"] as? String, UUID(uuidString: operationId) != nil,
                  let itemHash = params["itemHash"] as? String, let viewHash = params["viewHash"] as? String,
                  [itemHash, viewHash].allSatisfy({ $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }),
                  let status = params["status"] as? String, ["not-started", "in-progress", "done"].contains(status) else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose the current note, board and destination status.")
            }
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            var body: [String: Any] = ["operationId": operationId, "itemHash": itemHash, "viewHash": viewHash, "status": status]
            if let queryBoard { body["queryBoard"] = queryBoard }
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        } else if decisionRequest {
            let writes = method == "supersedeDecision"
            let keys: Set<String> = writes ? ["itemId", "replacementId", "hash", "operationId"] : ["itemId"]
            guard Set(params.keys) == keys else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid decision request.")
            }
            if writes {
                guard let replacement = params["replacementId"] as? String, identifier(replacement),
                      let hash = params["hash"] as? String, hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                      let operation = params["operationId"] as? String, UUID(uuidString: operation) != nil else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid decision supersession.")
                }
                request.httpMethod = "POST"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try JSONSerialization.data(withJSONObject: ["replacementId": replacement, "hash": hash, "operationId": operation])
            }
        } else if method == "binaryManifest" {
            guard Set(params.keys) == ["itemId"] else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid binary manifest request.")
            }
        } else if method == "binaryRead" {
            guard Set(params.keys) == ["itemId", "entryPath"], let entry = params["entryPath"] as? String,
                  entry.hasPrefix("assets/"), entry.utf8.count <= 512,
                  !entry.contains("\\"), !entry.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }) else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid binary entry request.")
            }
            var url = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            url.queryItems = [URLQueryItem(name: "entry", value: entry)]
            request.url = url.url
        } else if method == "binaryPatch" {
            guard Set(params.keys) == ["itemId", "operationId", "entryPath", "expectedHash", "expectedLifecycle", "bytesBase64"],
                  let operationId = params["operationId"] as? String, identifier(operationId),
                  let entry = params["entryPath"] as? String, entry.hasPrefix("assets/"), entry.utf8.count <= 512,
                  !entry.contains("\\"), !entry.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }),
                  params["expectedHash"] is NSNull || (params["expectedHash"] as? String)?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  params["expectedLifecycle"] is NSNull || (params["expectedLifecycle"] as? String).map(identifier) == true,
                  params["bytesBase64"] is NSNull || (params["bytesBase64"] as? String).map({ $0.utf8.count <= 22 * 1024 * 1024 && Data(base64Encoded: $0)?.base64EncodedString() == $0 }) == true else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid binary entry mutation.")
            }
            let data = try JSONSerialization.data(withJSONObject: ["operationId": operationId, "entryPath": entry,
                "expectedHash": params["expectedHash"]!, "expectedLifecycle": params["expectedLifecycle"]!, "bytesBase64": params["bytesBase64"]!])
            guard data.count <= 23 * 1024 * 1024 else { throw LocalVaultCollaborationError(code: "413", message: "Binary entry request exceeds its size limit.") }
            request.httpMethod = "PATCH"; request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else if method == "publicationRead" {
            guard Set(params.keys) == ["itemId"] else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid publication read request.")
            }
        } else if method == "publicationSet" {
            guard Set(params.keys) == ["itemId", "operationId", "baseRevision", "published"],
                  let operationId = params["operationId"] as? String, UUID(uuidString: operationId) != nil,
                  let baseRevision = params["baseRevision"] as? String,
                  baseRevision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  let published = params["published"] as? NSNumber,
                  CFGetTypeID(published) == CFBooleanGetTypeID() else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid publication change.")
            }
            let data = try JSONSerialization.data(withJSONObject: ["operationId": operationId,
                "baseRevision": baseRevision, "published": published.boolValue])
            guard data.count <= 1024 else { throw LocalVaultCollaborationError(code: "413", message: "Publication request exceeds its size limit.") }
            request.httpMethod = "POST"; request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else if method == "commentsRead" {
            guard Set(params.keys).isSubset(of: ["itemId", "limit", "after"]) else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid comments request.")
            }
            var query: [URLQueryItem] = []
            if params["limit"] != nil {
                let limit = try integer(params["limit"], minimum: 1, maximum: 100)
                query.append(URLQueryItem(name: "limit", value: String(limit)))
            }
            if let after = params["after"] {
                guard let after = after as? String, UUID(uuidString: after) != nil else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid comment cursor.")
                }
                query.append(URLQueryItem(name: "after", value: after))
            }
            var url = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            url.queryItems = query.isEmpty ? nil : query
            request.url = url.url
        } else if method == "commentsAdd" || method == "commentsResolve" {
            let keys = Set(params.keys)
            let expected: Set<String> = method == "commentsAdd" ? ["itemId", "operationId", "body"] : ["itemId", "operationId", "commentId", "resolved"]
            guard (method == "commentsAdd" ? expected.isSubset(of: keys) && keys.isSubset(of: expected.union(["parentId", "imageAssetId"])) : keys == expected),
                  let operationId = params["operationId"] as? String, UUID(uuidString: operationId) != nil else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid comment operation.")
            }
            var body: [String: Any] = ["operationId": operationId]
            if method == "commentsAdd" {
                guard let comment = params["body"] as? String, !comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      comment.utf8.count <= 4000 else {
                    throw LocalVaultCollaborationError(code: "400", message: "Write a comment up to 4000 characters.")
                }
                body["body"] = comment
                if let image = params["imageAssetId"] {
                    guard let image = image as? String, !image.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, image.count <= 120 else {
                        throw LocalVaultCollaborationError(code: "400", message: "Invalid image anchor.")
                    }
                    body["imageAssetId"] = image
                }
                if let parent = params["parentId"] {
                    guard let parent = parent as? String, UUID(uuidString: parent) != nil else {
                        throw LocalVaultCollaborationError(code: "400", message: "Invalid comment thread.")
                    }
                    body["parentId"] = parent
                }
            } else {
                guard let commentId = params["commentId"] as? String, UUID(uuidString: commentId) != nil,
                      let resolved = params["resolved"] as? NSNumber, CFGetTypeID(resolved) == CFBooleanGetTypeID() else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid comment resolution.")
                }
                body["commentId"] = commentId
                body["resolved"] = resolved.boolValue
            }
            let data = try JSONSerialization.data(withJSONObject: body)
            guard data.count <= 12 * 1024 else { throw LocalVaultCollaborationError(code: "413", message: "Comment request exceeds its size limit.") }
            request.httpMethod = method == "commentsAdd" ? "POST" : "PATCH"
            request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else if method == "collaborationRead" {
            guard Set(params.keys).isSubset(of: ["itemId", "epoch", "seq", "waitMs"]) else { throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration read parameters.") }
            var query: [URLQueryItem] = []
            let wait = try params["waitMs"].map { try integer($0, minimum: 0, maximum: 25_000) } ?? 0
            if params["epoch"] != nil || params["seq"] != nil || wait > 0 {
                let epoch = try integer(params["epoch"], minimum: 1, maximum: 9_007_199_254_740_991)
                let seq = try integer(params["seq"], minimum: 0, maximum: 9_007_199_254_740_991)
                query = [URLQueryItem(name: "epoch", value: String(epoch)), URLQueryItem(name: "seq", value: String(seq))]
            }
            if wait > 0 { query.append(URLQueryItem(name: "waitMs", value: String(wait))) }
            var url = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            url.queryItems = query.isEmpty ? nil : query
            request.url = url.url
        } else if method == "collaborationPush" {
            guard Set(params.keys).isSubset(of: ["itemId", "operationId", "epoch", "updates", "recoveryUpdate", "externalBody", "externalFileHash", "externalPath"]),
                  let operationId = params["operationId"] as? String, identifier(operationId) else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration update.")
            }
            let epoch = try integer(params["epoch"], minimum: 1, maximum: 9_007_199_254_740_991)
            var body: [String: Any] = ["operationId": operationId, "epoch": epoch]
            if let externalBody = params["externalBody"] {
                guard params["updates"] == nil, params["recoveryUpdate"] == nil,
                      let text = externalBody as? String, text.utf8.count <= 256 * 1024,
                      let externalPath = params["externalPath"] as? String, !externalPath.isEmpty, externalPath.utf8.count <= 4096,
                      let fileHash = params["externalFileHash"] as? String,
                      fileHash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid observed file replacement.")
                }
                body["externalBody"] = text
                body["externalPath"] = externalPath
            } else if let recovery = params["recoveryUpdate"] {
                guard params["updates"] == nil, let update = recovery as? String,
                      !update.isEmpty, update.utf8.count <= 6 * 1024 * 1024 else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration recovery.")
                }
                body["recoveryUpdate"] = update
            } else {
                guard let updates = params["updates"] as? [String], !updates.isEmpty, updates.count <= 64,
                      updates.allSatisfy({ $0.utf8.count <= 512 * 1024 }) else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration update.")
                }
                body["updates"] = updates
            }
            let data = try JSONSerialization.data(withJSONObject: body)
            guard data.count <= 6 * 1024 * 1024 else { throw LocalVaultCollaborationError(code: "413", message: "Collaboration update exceeds its size limit.") }
            request.httpMethod = "POST"; request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else if method == "presenceRead" {
            guard Set(params.keys) == ["itemId"] else { throw LocalVaultCollaborationError(code: "400", message: "Invalid presence read parameters.") }
        } else if ["presenceJoin", "presenceUpdate", "presenceLeave"].contains(method) {
            var agent: [String: String]?
            if let raw = params["agent"] {
                guard let value = raw as? [String: String], Set(value.keys) == ["name", "taskId"],
                      let name = value["name"], name.range(of: "^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$", options: .regularExpression) != nil,
                      let taskId = value["taskId"], taskId.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$", options: .regularExpression) != nil else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid agent presence identity.")
                }
                agent = value
            }
            let parameterKeys = Set(params.keys).subtracting(agent == nil ? [] : ["agent"])
            var body: [String: Any]
            if method == "presenceJoin" {
                guard parameterKeys == ["itemId", "awarenessClientId"] else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid presence join parameters.")
                }
                let awarenessClientId = try integer(params["awarenessClientId"], minimum: 0, maximum: 4_294_967_295)
                body = ["join": true, "awarenessClientId": awarenessClientId]
            } else {
                let expected: Set<String> = method == "presenceUpdate"
                    ? ["itemId", "clientId", "sessionCredential", "awareness"]
                    : ["itemId", "clientId", "sessionCredential"]
                guard parameterKeys == expected,
                      let clientId = params["clientId"] as? String,
                      clientId.range(of: "^p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", options: .regularExpression) != nil,
                      let credential = params["sessionCredential"] as? String,
                      credential.hasPrefix("v1:"), credential.utf8.count <= 4096 else {
                    throw LocalVaultCollaborationError(code: "400", message: "Invalid presence session.")
                }
                body = ["clientId": clientId, "sessionCredential": credential]
                if method == "presenceUpdate" {
                    guard let awareness = params["awareness"] as? String, awareness.utf8.count <= 20 * 1024 else {
                        throw LocalVaultCollaborationError(code: "400", message: "Invalid presence awareness.")
                    }
                    body["awareness"] = awareness
                } else { body["leave"] = true }
            }
            if let agent { body["agent"] = agent }
            let data = try JSONSerialization.data(withJSONObject: body)
            guard data.count <= 96 * 1024 else { throw LocalVaultCollaborationError(code: "413", message: "Presence request exceeds its size limit.") }
            request.httpMethod = "POST"; request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else { throw LocalVaultCollaborationError(code: "400", message: "Unknown collaboration operation.") }
        return request
    }
    /// Turn the server's relative public path into a URL on the bound origin.
    /// Only the known publication DTO crosses into the file:// web view.
    nonisolated static func publicationResponse(origin: URL, workspaceId: String, itemId: String,
                                               payload: [String: Any]) throws -> [String: Any] {
        _ = try LocalVaultSyncBinding(origin: origin, workspaceId: workspaceId)
        let expectedPath = "/v/\(workspaceId)/\(itemId)"
        let fields: Set<String> = ["itemId", "revision", "published", "publishedAt", "publicPath", "canPublish"]
        let keys = Set(payload.keys)
        guard identifier(workspaceId), identifier(itemId),
              (keys == fields || keys == fields.union(["status"])),
              payload["itemId"] as? String == itemId,
              let revision = payload["revision"] as? String,
              revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let published = payload["published"] as? NSNumber,
              CFGetTypeID(published) == CFBooleanGetTypeID(),
              let canPublish = payload["canPublish"] as? NSNumber,
              CFGetTypeID(canPublish) == CFBooleanGetTypeID(),
              payload["publicPath"] as? String == expectedPath else {
            throw LocalVaultCollaborationError(code: "503", message: "Invalid publication response.")
        }
        let publishedAt = payload["publishedAt"]
        guard publishedAt == nil || publishedAt is NSNull ||
                (publishedAt as? String).map({ $0.utf8.count <= 40 &&
                    $0.range(of: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z$", options: .regularExpression) != nil }) == true,
              published.boolValue == (publishedAt is String) else {
            throw LocalVaultCollaborationError(code: "503", message: "Invalid publication response.")
        }
        if keys.contains("status") {
            guard let status = payload["status"] as? String,
                  ["written", "unchanged", "stale", "conflict"].contains(status) else {
                throw LocalVaultCollaborationError(code: "503", message: "Invalid publication response.")
            }
        }
        let publicURL = origin.appendingPathComponent("v").appendingPathComponent(workspaceId)
            .appendingPathComponent(itemId).absoluteString
        var result: [String: Any] = ["itemId": itemId, "revision": revision,
            "published": published.boolValue, "publishedAt": publishedAt ?? NSNull(),
            "canPublish": canPublish.boolValue,
            "publicPath": expectedPath, "publicURL": publicURL]
        if let status = payload["status"] as? String { result["status"] = status }
        return result
    }
    /// Streaming runs on the generic executor, keeping large replies off AppKit's main actor.
    nonisolated private static func responseData(session: URLSession, request: URLRequest, maxBytes: Int = 16 * 1024 * 1024) async throws -> (Data, Int) {
        let (stream, response) = try await session.bytes(for: request)
        guard let response = response as? HTTPURLResponse else { throw LocalVaultCollaborationError(code: "503", message: "Invalid collaboration response.") }
        var data = Data()
        for try await byte in stream {
            guard data.count < maxBytes else { throw LocalVaultCollaborationError(code: "413", message: "Workspace response exceeds its size limit.") }
            data.append(byte)
        }
        try Task.checkCancellation()
        return (data, response.statusCode)
    }
    static let localCapabilities = ["epoch-adoption", "external-body-replacement"]
    private func matchesLifetime(_ current: LocalVaultAccountCredential?) -> Bool {
        switch expectedLifetime {
        case .uncaptured: return true
        case .captured(let expected): return owns(expected, current: current)
        }
    }
    private func owns(_ captured: LocalVaultAccountCredential?, current: LocalVaultAccountCredential?) -> Bool {
        if let captured, let current { return captured.sameAccount(as: current) }
        return captured == nil && current == nil
    }
    private func localOperation(_ method: String, params: [String: Any], root: URL) async throws -> [String: Any] {
        guard let itemId = params["itemId"] as? String, Self.identifier(itemId) else {
            throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration item.")
        }
        if method != "collaborationClose", !matchesLifetime(credentials()) {
            throw LocalVaultCollaborationError(code: "account_changed", message: "Return to the original account to continue this window's saved work.")
        }
        if method == "collaborationOpen" {
            guard (Set(params.keys) == ["itemId", "path", "hash"] || Set(params.keys) == ["itemId", "path", "hash", "localHandoffVersion"] ||
                   Set(params.keys) == ["itemId", "path", "hash", "backgroundReplay"] && params["backgroundReplay"] as? Bool == true),
                  let path = params["path"] as? String, let hash = params["hash"] as? String,
                  let engine = engine() else { throw LocalVaultCollaborationError(code: "409", message: "This folder is not ready for shared editing.") }
            let owner = credentials()
            guard engine.accountId == owner?.accountId else { throw LocalVaultCollaborationError(code: "account_changed", message: "Saved edits need their original account or explicit recovery.") }
            let handoff = params["localHandoffVersion"] != nil
            if handoff {
                guard let accountId = owner?.accountId, let binding = try LocalVaultSync.binding(root: root) else { throw LocalVaultCollaborationError(code: "account_changed", message: "Verify this account before transferring its draft.") }
                guard try Self.integer(params["localHandoffVersion"], minimum: 1, maximum: 1) == 1 else { throw LocalVaultCollaborationError(code: "400", message: "Update TextText before transferring this draft.") }
                // This catch ends before beginSharedEditing: this attempt has
                // not asked the engine to publish or acquire an editing session.
                do {
                    try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: accountId)
                    try LocalVaultDeviceState.prepareLocalHandoff(root: root)
                } catch {
                    guard LocalVaultDeviceState.isLocalHandoffPreparationBusy(error),
                          owns(owner, current: credentials()), !Task.isCancelled,
                          !localSessions.values.contains(where: { $0.itemId == itemId }) else { throw error }
                    try LocalVaultDeviceState.requireLocalHandoffPrincipal(root: root, binding: binding, accountId: accountId)
                    throw LocalVaultCollaborationError(code: "handoff_not_open", message: "Shared editing has not opened. Try connecting again.")
                }
            }
            let opened: LocalVaultSharedSession
            do { opened = try await engine.beginSharedEditing(itemId: itemId, path: path, expectedHash: hash, pendingReplay: params["backgroundReplay"] as? Bool == true) }
            catch LocalVaultSyncFailure.changed {
                didRelease()
                throw LocalVaultCollaborationError(code: "local_changed", message: "The file changed before shared editing opened.", path: path)
            }
            catch LocalVaultSyncFailure.busy where !handoff {
                // beginSharedEditing publishes its session only after acquiring
                // both leases and finishing all throwing preparation steps.
                throw LocalVaultCollaborationError(code: "local_open_busy", message: "Shared editing is busy. Reopen this file to try again.")
            }
            if Task.isCancelled {
                try? await engine.endSharedEditing(sessionToken: opened.sessionToken, itemId: itemId)
                throw CancellationError()
            }
            guard owns(owner, current: credentials()) else {
                try? await engine.endSharedEditing(sessionToken: opened.sessionToken, itemId: itemId)
                throw LocalVaultCollaborationError(code: "account_changed", message: "This account changed. Your saved work remains on this device.")
            }
            localSessions[opened.sessionToken] = (itemId, engine, owner, params["backgroundReplay"] as? Bool == true)
            // The shared client consumes this exact name; only stores that verify
            // and archive authorized epoch adoption may announce it.
            var result: [String: Any] = ["sessionToken": opened.sessionToken, "path": opened.document.path, "hash": opened.document.hash,
                    "acknowledgedRevision": opened.acknowledgedRevision, "capabilities": Self.localCapabilities,
                    "projectedHash": opened.checkpoint?.projectedHash as Any? ?? NSNull(),
                    "journal": opened.checkpoint?.journal as Any? ?? NSNull(),
                    "retiredReason": opened.checkpoint?.retiredReason as Any? ?? NSNull()]
            if handoff { result["localHandoff"] = ["version": 1, "profileVersion": 4] }
            return result
        }
        if method == "collaborationClose" {
            guard Set(params.keys).isSubset(of: ["itemId", "sessionToken", "retiredReason"]),
                  let token = params["sessionToken"] as? String, !token.isEmpty,
                  params["retiredReason"] == nil || params["retiredReason"] is String else {
                throw LocalVaultCollaborationError(code: "400", message: "Invalid collaboration close request.")
            }
            // Navigation or an account change may have already closed it.
            // Repeating close must not strand a clean editor in recovery.
            guard let active = localSessions[token] else { return [:] }
            guard active.itemId == itemId else { throw LocalVaultCollaborationError(code: "409", message: "This session belongs to another item.") }
            let reason = owns(active.account, current: credentials()) ? (params["retiredReason"] as? String).map { String($0.prefix(1000)) } : nil
            try await active.engine.endSharedEditing(sessionToken: token, itemId: itemId, retiredReason: reason)
            localSessions.removeValue(forKey: token)
            didRelease()
            return [:]
        }
        guard let token = params["sessionToken"] as? String, let active = localSessions[token], active.itemId == itemId else {
            throw LocalVaultCollaborationError(code: "session_closed", message: "This shared editing session has closed. Your recovery journal is kept.")
        }
        guard owns(active.account, current: credentials()) else {
            throw LocalVaultCollaborationError(code: "account_changed", message: "Return to the original account to continue these saved edits.")
        }
        if method == "collaborationRecover" {
            guard Set(params.keys) == ["itemId", "sessionToken", "recoveryPath", "recoveryHash"],
                  let path = params["recoveryPath"] as? String, let hash = params["recoveryHash"] as? String else {
                throw LocalVaultCollaborationError(code: "400", message: "Choose the saved recovery copy.")
            }
            try await active.engine.finishSharedRecovery(sessionToken: token, itemId: itemId, recoveryPath: path, recoveryHash: hash)
            localSessions.removeValue(forKey: token)
            didRelease()
            return [:]
        }
        guard method == "collaborationCheckpoint",
              Set(params.keys) == ["itemId", "sessionToken", "hash", "epoch", "seq", "revision", "journalGeneration", "journal", "pending", "markdown", "documentJSON"],
              let hash = params["hash"] as? String, let revision = params["revision"] as? String,
              let journal = params["journal"] as? String, journal.utf8.count <= 4 * 1024 * 1024,
              let pendingNumber = params["pending"] as? NSNumber, CFGetTypeID(pendingNumber) == CFBooleanGetTypeID(),
              let markdown = params["markdown"] as? String, markdown.utf8.count <= 8 * 1024 * 1024,
              let documentJSON = params["documentJSON"] as? String, documentJSON.utf8.count <= 8 * 1024 * 1024 else {
            throw LocalVaultCollaborationError(code: "400", message: "Invalid local collaboration checkpoint.")
        }
        let epoch = try Self.integer(params["epoch"], minimum: 1, maximum: 9_007_199_254_740_991)
        let seq = try Self.integer(params["seq"], minimum: 0, maximum: 9_007_199_254_740_991)
        let generation = try Self.integer(params["journalGeneration"], minimum: 1, maximum: 9_007_199_254_740_991)
        do {
            let saved = try await active.engine.materializeSharedEditing(sessionToken: token, itemId: itemId,
                expectedHash: hash, epoch: epoch, seq: seq, acknowledgedRevision: revision,
                journalGeneration: UInt64(generation), journal: journal, pending: pendingNumber.boolValue,
                markdown: markdown, documentJSON: documentJSON)
            return ["path": saved.document.path, "hash": saved.document.hash]
        } catch LocalVaultSyncFailure.changed {
            // The file changed outside the session, possibly at a new path the
            // actor already follows. The editor reconciles from that path.
            let current = await active.engine.sharedSessionPath(sessionToken: token, itemId: itemId)
            throw LocalVaultCollaborationError(code: "local_changed",
                message: "The file changed outside shared editing.", path: current)
        }
    }
    func hasBackgroundSession(for itemId: String) -> Bool {
        localSessions.values.contains { $0.itemId == itemId && $0.background }
    }

    func start(id: String, method: String, params: [String: Any], root: URL, completion: @escaping (Result<[String: Any]?, Error>) -> Void) {
        guard !retired else { completion(.failure(LocalVaultCollaborationError(code: "session_closed", message: "This editing session has closed."))); return }
        guard tasks[id] == nil, tasks.count < 8 else { completion(.failure(LocalVaultCollaborationError(code: "429", message: "Too many collaboration requests."))); return }
        let account = credentials()
        if method == "collaborationOpen", let itemId = params["itemId"] as? String, Self.identifier(itemId) {
            openingItems[id] = (itemId, params["backgroundReplay"] as? Bool == true)
        }
        tasks[id] = Task { [weak self] in
            guard let self else { return }
            defer { self.tasks.removeValue(forKey: id); self.openingItems.removeValue(forKey: id) }
            do {
                if ["collaborationOpen", "collaborationCheckpoint", "collaborationClose", "collaborationRecover"].contains(method) {
                    completion(.success(try await self.localOperation(method, params: params, root: root))); return
                }
                guard matchesLifetime(self.credentials()) else { throw LocalVaultCollaborationError(code: "account_changed", message: "This account changed. Your saved work remains on this device.") }
                let context = try await Task.detached(priority: .utility) { try Self.context(root: root, account: account) }.value
                try Task.checkCancellation()
                guard let context else {
                    if method == "collaborationConfig" { completion(.success(nil)); return }
                    throw LocalVaultCollaborationError(code: "401", message: method.hasPrefix("feed")
                        ? "Connect this folder to TextText to read feeds." : "Connect this folder to TextText to collaborate.")
                }
                if method == "collaborationPendingReplay" {
                    guard params.isEmpty, let accountId = context.accountId, let engine = self.engine(),
                          engine.accountId == accountId else {
                        throw LocalVaultCollaborationError(code: "409", message: "This folder is not ready for shared editing.")
                    }
                    let paths = try await engine.pendingSharedReplayPaths()
                    try Task.checkCancellation()
                    guard owns(account, current: credentials()), matchesLifetime(credentials()) else {
                        throw LocalVaultCollaborationError(code: "account_changed", message: "Saved edits need their original account.")
                    }
                    completion(.success(["paths": paths, "namespace": context.binding.origin.absoluteString,
                                         "workspaceId": context.binding.workspaceId, "accountId": accountId])); return
                }
                if method == "collaborationConfig" {
                    let keys = Set(params.keys)
                    guard (keys == ["path"] || keys == ["path", "readyOnly"] && params["readyOnly"] is Bool),
                          let path = params["path"] as? String else { throw LocalVaultCollaborationError(code: "400", message: "Choose a file to collaborate on.") }
                    let readyOnly = params["readyOnly"] as? Bool ?? false
                    let candidate = await Task.detached(priority: .utility) { () -> (itemId: String, ready: Bool, hash: String)? in
                        guard let file = try? LocalVaultDocumentStore(root: root).readMetadata(path: path),
                              let itemId = MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId, Self.identifier(itemId) else { return nil }
                        return (itemId, (try? LocalVaultSync.collaborationReady(root: root, path: path, itemId: itemId, localHash: file.hash)) == true, file.hash)
                    }.value
                    var configuration: Configuration?
                    if let candidate, let engine = self.engine() {
                        let retained = readyOnly ? nil : try await engine.readSharedCheckpoint(itemId: candidate.itemId)
                        if candidate.ready || retained != nil {
                            configuration = Configuration(namespace: context.binding.origin.absoluteString, workspaceId: context.binding.workspaceId, itemId: candidate.itemId, accountId: context.accountId)
                        } else if !readyOnly, owns(account, current: credentials()),
                                  (try? await engine.queueObservedLocalReplacement(itemId: candidate.itemId, path: path, expectedHash: candidate.hash)) == true {
                            didRelease()
                        }
                    }
                    try Task.checkCancellation()
                    guard matchesLifetime(self.credentials()), let current = self.credentials(), let account,
                          account.sameAccount(as: current) else { throw LocalVaultCollaborationError(code: "account_changed", message: "This account changed. Your saved work remains on this device.") }
                    if configuration != nil, let accountId = context.accountId {
                        try LocalVaultAccountRootOwnership.open(root: root, binding: context.binding, accountId: accountId)
                        configuration?.localHandoff = try LocalVaultDeviceState.supportsLocalHandoff(root: root)
                    }
                    completion(.success(configuration?.value)); return
                }
                if method == "cleanHostedRevision" {
                    guard Set(params.keys) == ["itemId", "path", "localHash"],
                          let itemId = params["itemId"] as? String, Self.identifier(itemId),
                          let path = params["path"] as? String, !path.isEmpty, path.utf8.count <= 4096,
                          let hash = params["localHash"] as? String, hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                          let engine = self.engine() else {
                        throw LocalVaultCollaborationError(code: "400", message: "Choose a synced TextPack.")
                    }
                    let revision: String
                    do { revision = try await engine.hostedRevisionForCleanLocalPack(itemId: itemId, path: path, localHash: hash) }
                    catch { throw LocalVaultCollaborationError(code: "409", message: "Wait for this file to finish syncing, then try again.") }
                    try Task.checkCancellation()
                    guard matchesLifetime(self.credentials()), let current = self.credentials(), let account,
                          account.sameAccount(as: current) else { throw LocalVaultCollaborationError(code: "account_changed", message: "This account changed. Your saved work remains on this device.") }
                    completion(.success(["baseRevision": revision]))
                    return
                }
                var request = try Self.request(origin: context.binding.origin, workspaceId: context.binding.workspaceId, token: context.token, method: method, params: params)
                if let accountId = context.accountId { request.setValue(accountId, forHTTPHeaderField: "X-TextText-Account") }
                if method == "collaborationPush", params["externalBody"] != nil {
                    guard let itemId = params["itemId"] as? String,
                          let expected = params["externalFileHash"] as? String,
                          let owner = self.localSessions.first(where: { $0.value.itemId == itemId }),
                          self.owns(owner.value.account, current: self.credentials()),
                          let relativePath = await owner.value.engine.sharedSessionPath(sessionToken: owner.key, itemId: itemId),
                          relativePath == (params["externalPath"] as? String) else {
                        throw LocalVaultCollaborationError(code: "session_closed", message: "The observed file session is no longer available.")
                    }
                    let observed = try await Task.detached(priority: .utility) {
                        try LocalVaultDocumentStore(root: root).readMetadata(path: relativePath)
                    }.value
                    guard observed.hash == expected, self.owns(owner.value.account, current: self.credentials()) else {
                        throw LocalVaultCollaborationError(code: "local_changed", message: "The external file changed again. Its saved versions are retained.")
                    }
                }
                if method == "collaborationPush", let itemId = params["itemId"] as? String,
                   let operationId = params["operationId"] as? String, let updates = params["updates"] as? [String],
                   let active = self.localSessions.values.first(where: { $0.itemId == itemId }) {
                    let epoch = try Self.integer(params["epoch"], minimum: 1, maximum: 9_007_199_254_740_991)
                    if try await active.engine.isNativeSharedPush(itemId: itemId, operationId: operationId, epoch: epoch, updates: updates) {
                        request.setValue("native-editor", forHTTPHeaderField: "X-TextText-Edit-Origin")
                    }
                }
                // Native checkpoint attribution can suspend while a different
                // account replaces this workspace connection.
                try Task.checkCancellation()
                let beforeSend = self.credentials()
                guard self.owns(account, current: beforeSend), self.matchesLifetime(beforeSend) else {
                    throw LocalVaultCollaborationError(code: "account_changed", message: "This account changed. Your saved work remains on this device.")
                }
                let maxBytes = method == "binaryRead" ? 16 * 1024 * 1024 : (method == "folderMoveReview" || method == "workspaceAccess") ? 2_100_000 : (method == "accountRead" || method == "folderQuery") ? 64 * 1024 : method.hasPrefix("publication") ? 64 * 1024 : method.hasPrefix("share") ? 256 * 1024 : method.hasPrefix("comments") || method.hasPrefix("feed") ? 2_100_000 : 16 * 1024 * 1024
                var (data, status) = try await Self.responseData(session: self.session, request: request, maxBytes: maxBytes)
                try Task.checkCancellation()
                // A response can arrive after credential renewal. Retry only
                // idempotent collaboration operations, once, for the same binding.
                if status == 401, ["collaborationRead", "collaborationPush", "binaryManifest", "binaryRead", "binaryPatch"].contains(method),
                   let renewed = try Self.context(root: root, account: self.credentials()),
                   renewed.binding == context.binding, let accountId = context.accountId, renewed.accountId == accountId, renewed.token != context.token {
                    request.setValue("Bearer \(renewed.token)", forHTTPHeaderField: "Authorization")
                    (data, status) = try await Self.responseData(session: self.session, request: request, maxBytes: maxBytes)
                    try Task.checkCancellation()
                }
                let value = method == "binaryRead" && status == 200
                    ? ["entryPath": params["entryPath"]!, "bytesBase64": data.base64EncodedString()]
                    : (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                guard let current = self.credentials(),
                      LocalVaultAccountCredential(origin: context.binding.origin, token: context.token, accountId: context.accountId).sameAccount(as: current) else {
                    throw LocalVaultCollaborationError(code: "account_changed", message: "This account changed. Your saved work remains on this device.")
                }
                let succeeded = status == 200 || method == "folderMoveReview" && status == 201
                guard succeeded, let value else {
                    throw LocalVaultCollaborationError.response(status: status, payload: value)
                }
                if method.hasPrefix("publication") {
                    guard let itemId = params["itemId"] as? String else {
                        throw LocalVaultCollaborationError(code: "400", message: "Invalid publication item.")
                    }
                    completion(.success(try Self.publicationResponse(origin: context.binding.origin,
                        workspaceId: context.binding.workspaceId, itemId: itemId, payload: value)))
                } else {
                    completion(.success(value))
                }
            } catch { completion(.failure(error)) }
        }
    }
}
private final class CollaborationNoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
