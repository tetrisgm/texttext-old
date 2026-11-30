import Foundation

public protocol NativeWorkspaceCommandServer {
    func command(_ name: String, args: [String: Any]) throws -> [String: Any]
    func setPublication(workspaceId: String, itemId: String, revision: String, published: Bool, operationId: UUID) throws -> URL?
}

public enum NativeWorkspaceCommandRegistry {
    public static var makeServer: () -> NativeWorkspaceCommandServer? = { nil }
    public static var openURL: @MainActor (URL) -> Bool = { _ in false }
}

/// Shortcuts work on the same file-backed workspace as the app.
public struct NativeItemActions {
    private let server: NativeWorkspaceCommandServer
    public init(server: NativeWorkspaceCommandServer? = nil) throws {
        guard let resolved = server ?? NativeWorkspaceCommandRegistry.makeServer() else {
            throw WorkspaceIntentError.notSignedIn
        }
        self.server = resolved
    }
    public func create(title: String, body: String, folder: String) throws -> WorkspaceDocumentRecord {
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw WorkspaceIntentError.emptyTitle }
        var args: [String: Any] = ["title": title, "body": body, "kind": "note", "idempotency_key": UUID().uuidString]
        if !folder.isEmpty { args["folder_path"] = folder }
        return try item(server.command("create_item", args: args))
    }
    public func createBookmark(from url: URL, title: String?, folder: String) throws -> WorkspaceDocumentRecord {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
              let scheme = parts.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil else {
            throw WorkspaceIntentServerError.rejected("Use an HTTP or HTTPS URL without credentials")
        }
        let label = title?.trimmingCharacters(in: .whitespacesAndNewlines)
        return try item(server.command("create_item", args: [
            "kind": "bookmark", "title": label.flatMap { $0.isEmpty ? nil : $0 } ?? host,
            "fields": ["sourceUrl": url.absoluteString], "folder_path": folder, "idempotency_key": UUID().uuidString
        ]))
    }
    public func createFolder(name: String, parentPath: String) throws -> WorkspaceFolderRecord {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw WorkspaceIntentError.emptyFolderName }
        let result = try server.command("create_folder", args: [
            "name": trimmed, "parent_path": parentPath, "idempotency_key": UUID().uuidString
        ])
        guard result["status"] as? String == "folder_created",
              let path = result["relativePath"] as? String,
              let folder = try folders().first(where: { $0.folderPath == path }) else {
            throw WorkspaceIntentServerError.transport("The folder has no stable identity")
        }
        return folder
    }
    public func folders() throws -> [WorkspaceFolderRecord] {
        let result = try server.command("list_folders", args: [:])
        guard let values = result["folders"] as? [[String: Any]] else {
            throw WorkspaceIntentServerError.transport("Invalid folders response")
        }
        return values.compactMap { value in
            guard let id = value["id"] as? String, let path = value["path"] as? String,
                  let title = value["title"] as? String else { return nil }
            return WorkspaceFolderRecord(id: id, title: title, kind: "folder", folderPath: path, modifiedDate: nil)
        }
    }
    public func moveDocument(id: String, toFolder folder: String) throws -> WorkspaceDocumentRecord {
        let current = try readValue(id: id)
        let document = try record(current)
        if folder == document.folderPath { return document }
        guard !document.relativePath.isEmpty else {
            throw WorkspaceIntentServerError.transport("The item has no file path")
        }
        let receipt = try server.command("move_item", args: [
            "id": id, "path": document.relativePath, "if_match_hash": try revision(current),
            "folder_path": folder, "idempotency_key": UUID().uuidString
        ])
        guard receipt["status"] as? String == "moved", receipt["itemId"] as? String == id,
              let path = receipt["relativePath"] as? String else {
            throw WorkspaceIntentServerError.transport("Invalid move receipt")
        }
        let moved = try read(id: id)
        guard moved.relativePath == path, moved.folderPath == folder else {
            throw WorkspaceIntentServerError.conflict
        }
        return moved
    }
    public func recentDocuments(limit: Int) throws -> [WorkspaceDocumentRecord] {
        let result = try server.command("list_items", args: ["sort": "modified", "limit": min(100, max(1, limit))])
        guard let values = result["items"] as? [[String: Any]] else {
            throw WorkspaceIntentServerError.transport("Invalid recent documents response")
        }
        return try values.map(record)
    }
    public func setPublication(id: String, published: Bool) throws -> WorkspaceDocumentRecord {
        let current = try readValue(id: id)
        var document = try record(current)
        let content = (current["document"] as? [String: Any])?["content"] as? [String: Any]
        let fields = content?["fields"] as? [String: Any]
        if published && (fields?["texttextFolderView"] != nil || fields?["texttextRecordType"] as? String == "template-retirement") {
            throw WorkspaceIntentServerError.rejected("Workspace metadata cannot be published")
        }
        let hash = try revision(current)
        let workspace = try server.command("get_workspace", args: [:])["workspace"] as? [String: Any]
        guard let workspaceId = workspace?["id"] as? String else {
            throw WorkspaceIntentServerError.transport("No workspace identity")
        }
        document.publishedURL = try server.setPublication(workspaceId: workspaceId, itemId: id, revision: hash,
                                                          published: published, operationId: UUID())
        document.status = published ? "published" : "draft"
        return document
    }
    public func append(id: String, text: String) throws -> WorkspaceDocumentRecord {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw WorkspaceIntentError.emptyText }
        let hash = try revision(readValue(id: id))
        return try item(server.command("append_to_item", args: ["id": id, "markdown": text,
            "if_match_hash": hash, "idempotency_key": UUID().uuidString]))
    }
    public func search(query: String, limit: Int) throws -> [WorkspaceDocumentRecord] {
        let result = try server.command("search", args: ["query": query, "limit": min(50, max(1, limit))])
        guard let values = result["results"] as? [[String: Any]] else {
            throw WorkspaceIntentServerError.transport("Invalid search response")
        }
        return try values.map(record)
    }
    public func read(id: String) throws -> WorkspaceDocumentRecord {
        try record(readValue(id: id))
    }
    public func open(id: String) throws -> URL {
        // Resolve access afresh before handing anything to Launch Services.
        try read(id: id).deepLink
    }
    private func readValue(id: String) throws -> [String: Any] {
        let value = try itemValue(server.command("read_item", args: ["id": id]))
        guard value["id"] as? String == id, value["kind"] as? String != "folder" else {
            throw WorkspaceIntentError.documentNotFound(id)
        }
        return value
    }
    private func revision(_ value: [String: Any]) throws -> String {
        guard let hash = value["hash"] as? String, !hash.isEmpty else {
            throw WorkspaceIntentServerError.transport("The item has no version")
        }
        return hash
    }
    private func item(_ result: [String: Any]) throws -> WorkspaceDocumentRecord {
        try record(itemValue(result))
    }
    private func itemValue(_ result: [String: Any]) throws -> [String: Any] {
        guard let value = result["item"] as? [String: Any] else {
            throw WorkspaceIntentServerError.transport("Invalid item response")
        }
        return value
    }
    private func record(_ value: [String: Any]) throws -> WorkspaceDocumentRecord {
        guard let id = value["id"] as? String, !id.isEmpty,
              let title = value["title"] as? String else { throw WorkspaceIntentServerError.transport("Invalid item response") }
        let modified = (value["updated_at"] as? String).flatMap { date in
            try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(date)
        }
        return WorkspaceDocumentRecord(id: id, title: title, kind: value["kind"] as? String ?? "note",
            folderPath: value["folder_path"] as? String ?? "", relativePath: value["path"] as? String ?? "",
            modifiedDate: modified, status: value["status"] as? String,
            publishedURL: (value["published_url"] as? String).flatMap(URL.init(string:)),
            sourceURL: (value["source_url"] as? String).flatMap(URL.init(string:)))
    }
}
