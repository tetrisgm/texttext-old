import Foundation
import TextTextFileProviderKit
import TextTextWorkspaceCore

/// Only the assistant's explicit Markdown tool uses the attributed workspace command.
@MainActor
struct LocalVaultAgentConnectedWrite {
    let workspaceID: String
    let resolveRevision: (String, String, String) async throws -> String
    let send: (String) async throws -> Result<TextTextAgentCommandReply, TextTextSyncError>

    func save(arguments: [String: Any], root: URL, access: LocalVaultAgentAccess,
              retryKey: String, cancellation: LocalVaultAgentCancellation) async throws -> String {
        try cancellation.check()
        let access = try access.validated(root: root)
        try access.authorize(tool: "write_file")
        guard Set(arguments.keys) == ["path", "hash", "markdown"],
              let requestedPath = arguments["path"] as? String, requestedPath.utf8.count <= 4096,
              let hash = arguments["hash"] as? String,
              let markdown = arguments["markdown"] as? String, markdown.utf8.count <= 1_000_000 else {
            throw VaultAgentError("Read the file and supply its path, current hash, and Markdown.")
        }
        let path = try access.authorizeFile(requestedPath, operation: "write", root: root)
        let current = try LocalVaultDocumentStore(root: root).readMetadata(path: path)
        guard current.hash == hash,
              let id = MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId else {
            throw VaultAgentError("The file changed or has no synced identity. Read it again before editing.")
        }
        let revision = try await resolveRevision(id, path, hash)
        try cancellation.check()
        try Task.checkCancellation()
        let encoded = try JSONSerialization.data(withJSONObject: [
            "workspace_id": workspaceID, "id": id, "expected_path": path, "if_match_hash": revision,
            "markdown": markdown, "idempotency_key": TextTextStableDigest.sha256Hex(Data(retryKey.utf8)),
        ])
        guard encoded.count <= 1_099_000 else {
            throw VaultAgentError("This Markdown save exceeds the connected workspace command limit.")
        }
        let request = String(decoding: encoded, as: UTF8.self)
        var result = try await send(request)
        if case .failure(.network) = result, !Task.isCancelled, (try? cancellation.check()) != nil {
            do { result = try await send(request) }
            catch { throw Self.unconfirmed }
        }
        let details: String
        switch result {
        case .success(let reply):
            guard let text = reply.message else { throw Self.unconfirmed }
            details = text
        case .failure(.conflict):
            throw VaultAgentError("The hosted file changed. Wait for it to sync and read it again before editing.")
        case .failure(.rejected(let reason)):
            throw VaultAgentError(reason)
        case .failure:
            throw Self.unconfirmed
        }
        struct Receipt: Decodable {
            let status: String
            let itemId: String
            let relativePath: String
            let revision: String
        }
        guard let receipt = try? JSONDecoder().decode(Receipt.self, from: Data(details.utf8)),
              receipt.status == "written", receipt.itemId == id, receipt.relativePath == path,
              receipt.revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw Self.unconfirmed
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: [
            "path": path, "revision": receipt.revision, "save": "hosted",
            "message": receipt.revision == revision
                ? "The connected workspace already had this content."
                : "Saved to the connected workspace. Activity records the edit, and the local copy may take a moment to refresh.",
        ]), as: UTF8.self)
    }

    private static let unconfirmed = VaultAgentError(
        "The connected save could not be confirmed. Check Activity and the current file before trying again.")
}
