import Foundation
import TextTextFileProviderKit
import TextTextWorkspaceCore

struct LocalVaultAgentPassageSelection: Decodable, Sendable {
    let field: String
    let start: Int
    let end: Int
    let text: String
    let baseRevision: String

    static func parse(_ value: Any?) throws -> Self? {
        guard let value else { return nil }
        guard let fields = value as? [String: Any], Set(fields.keys) == ["field", "start", "end", "text", "baseRevision"],
              let selection = try? JSONDecoder().decode(Self.self, from: JSONSerialization.data(withJSONObject: fields)),
              selection.field == "body", selection.start >= 0, selection.end > selection.start,
              selection.end - selection.start == selection.text.utf16.count,
              selection.text.utf16.count <= 12_000,
              !selection.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              selection.baseRevision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw VaultAgentError("Select the current text in the document body.")
        }
        return selection
    }

    func matches(_ body: String) -> Bool {
        let units = body.utf16
        guard start >= 0, end > start, end <= units.count else { return false }
        let first = units.index(units.startIndex, offsetBy: start)
        let last = units.index(first, offsetBy: end - start)
        let lowSurrogate: ClosedRange<UInt16> = 0xdc00...0xdfff
        guard !lowSurrogate.contains(units[first]),
              last == units.endIndex || !lowSurrogate.contains(units[last]) else { return false }
        return units[first..<last].elementsEqual(text.utf16)
    }
}

@MainActor
struct LocalVaultAgentPassage {
    struct Run: Sendable {
        let itemId: String
        let streamId: String
        let key: String
        let revision: String
        let total: Int
        let request: String
    }

    let workspaceId: String
    let accountId: String
    let resolveRevision: (String, String, String) async throws -> String
    let send: (String) async throws -> Result<TextTextAgentCommandReply, TextTextSyncError>
    let captureStop: (Run) throws -> StopHandle.Operation

    @MainActor
    final class StopHandle {
        typealias Operation = @MainActor () async throws -> Result<Void, TextTextSyncError>
        private let operation: Operation
        private var flight: Task<Bool, Never>?

        init(operation: @escaping Operation) { self.operation = operation }

        func start() -> Task<Bool, Never> {
            if let flight { return flight }
            let task = Task {
                let confirmed = await Self.fence(operation)
                if !confirmed { self.flight = nil }
                return confirmed
            }
            flight = task
            return task
        }

        private static func fence(_ operation: Operation) async -> Bool {
            // This retries delivery of one idempotent fence, even when no write
            // has reached the server yet. It does not wait for a cursor.
            for delay in [0, 100, 250, 500] {
                if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
                switch try? await operation() {
                case .success: return true
                case .failure(.http(503, _)), .failure(.network): continue
                default: return false
                }
            }
            return false
        }
    }

    func prepare(selection: LocalVaultAgentPassageSelection, replacement: String, root: URL,
                 access: LocalVaultAgentAccess, retryKey: String) async throws -> Run {
        guard replacement.utf16.count <= 12_000, case .item(let path) = try access.validated(root: root) else {
            throw VaultAgentError("A passage edit needs the selected item and up to 12,000 characters.")
        }
        let file = try LocalVaultDocumentStore(root: root).readMetadata(path: path)
        guard let itemId = MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId,
              let json = file.contents.documentJSON,
              let object = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let content = object["content"] as? [String: Any], let body = content["body"] as? String,
              selection.matches(body),
              try await resolveRevision(itemId, path, file.hash) == selection.baseRevision else {
            throw VaultAgentError("The selected passage changed. Select it again before editing.")
        }
        let key = "native-passage:\(itemId):" + TextTextStableDigest.sha256Hex(Data(retryKey.utf8))
        let streamId = try Self.streamId(accountId: accountId, key: key)
        let arguments = try JSONSerialization.data(withJSONObject: [
            "workspace_id": workspaceId, "id": itemId, "expected_path": path,
            "start": selection.start, "end": selection.end, "expected_text": selection.text,
            "replacement_text": replacement, "if_match_hash": selection.baseRevision, "idempotency_key": key,
        ])
        return Run(itemId: itemId, streamId: streamId, key: key, revision: selection.baseRevision,
                   total: replacement.utf16.count, request: String(decoding: arguments, as: UTF8.self))
    }

    static func streamId(accountId: String, key: String) throws -> String {
        TextTextStableDigest.sha256Hex(try JSONSerialization.data(withJSONObject: ["external-passage", accountId, key]))
    }

    func write(_ run: Run) async throws -> String {
        struct Progress: Decodable {
            let streamId: String
            let state: String
            let appliedChars: Int
            let totalChars: Int
            let originalRevision: String
            let revision: String
        }
        var advanced = 0
        var retriedNetwork = false
        for _ in 0..<8 {
            try Task.checkCancellation()
            switch try await send(run.request) {
            case .failure(.network) where !retriedNetwork:
                retriedNetwork = true
            case .failure(.rejected(let reason)):
                throw VaultAgentError(reason + " Any accepted text is kept.")
            case .failure:
                throw Self.unconfirmed
            case .success(let reply):
                guard let message = reply.message,
                      let progress = try? JSONDecoder().decode(Progress.self, from: Data(message.utf8)),
                      progress.streamId == run.streamId, progress.originalRevision == run.revision,
                      progress.totalChars == run.total, (advanced...run.total).contains(progress.appliedChars),
                      progress.revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                    throw Self.unconfirmed
                }
                switch progress.state {
                case "completed" where progress.appliedChars == run.total, "stopped", "interrupted":
                    return message
                case "in_progress":
                    advanced = progress.appliedChars
                    try await Task.sleep(for: .milliseconds(50))
                default:
                    throw Self.unconfirmed
                }
            }
        }
        throw Self.unconfirmed
    }

    private static let unconfirmed = VaultAgentError(
        "The passage result could not be confirmed. Check the document before trying again. Any accepted text is kept.")
}
