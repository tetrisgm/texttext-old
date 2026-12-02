import Foundation
import TextTextWorkspaceCore
import TextTextFileProviderKit

/// The small sync surface the command-line client needs. Keeping this narrower
/// than `TextTextSyncAPI` makes the remote CLI path independently testable while
/// still reusing the production authenticated sync transport.
public protocol TextTextCLISyncAPI: Sendable {
    func canonicalCLIInventory(expectedWorkspaceId: String?, expectedAccountId: String?) async -> Result<TextTextCLIInventory, TextTextSyncError>
    func workspace() async -> Result<TextTextWorkspace, TextTextSyncError>
    func manifest(folderId: String) async
        -> Result<[TextTextManifestItem], TextTextSyncError>
    func fileContent(
        postId: String, representation: TextTextFileRepresentation
    ) async -> Result<TextTextFileContent, TextTextSyncError>
    func agentRunCommand(
        name: String, argumentsJSON: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentRunCommand(
        name: String, argumentsJSON: String, expectedWorkspaceId: String?,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentAvailableCommands(
        agentName: String?, agentIntent: String?
    ) async -> Result<String, TextTextSyncError>
    func agentReadItem(
        postId: String, agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentSearchItems(
        query: String, agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentCreateItem(
        markdown: String, folderPath: String, idempotencyKey: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentCaptureItem(
        capture: String, folderPath: String?, idempotencyKey: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentUpdateItem(
        postId: String, markdown: String, ifMatchHash: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentUpdateItemSection(
        postId: String, section: String, expectedBody: String,
        replacementBody: String, ifMatchHash: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
    func agentAppendItem(
        postId: String, markdown: String, ifMatchHash: String,
        idempotencyKey: String, agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError>
}

extension TextTextCLISyncAPI {
    public func agentRunCommand(
        name: String, argumentsJSON: String, expectedWorkspaceId: String?,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        guard expectedWorkspaceId == nil else { return .failure(.rejected("Workspace-bound review is unavailable.")) }
        return await agentRunCommand(name: name, argumentsJSON: argumentsJSON, agentName: agentName, agentIntent: agentIntent)
    }
}

extension LiveTextTextSyncAPI: TextTextCLISyncAPI {}

public struct RemoteDocument: Equatable, Sendable {
    public let path: String
    public let itemId: String
    public let folderId: String
    public let workspaceHandle: String
    public let representation: TextTextFileRepresentation

    public init(
        path: String, itemId: String, folderId: String,
        workspaceHandle: String, representation: TextTextFileRepresentation
    ) {
        self.path = path
        self.itemId = itemId
        self.folderId = folderId
        self.workspaceHandle = workspaceHandle
        self.representation = representation
    }
}

public struct CLIDocumentContent: Equatable, Sendable {
    public let markdown: String
    public let hash: String?

    public init(markdown: String, hash: String?) {
        self.markdown = markdown
        self.hash = hash
    }
}

public enum CLIDocumentReference: Equatable, Sendable {
    case local(URL)
    case remote(RemoteDocument)

    public var itemId: String? {
        switch self {
        case .local: return nil
        case .remote(let document): return document.itemId
        }
    }
}

public struct AgentCaptureReceipt: Equatable, Sendable {
    public let itemId: String?
    public let kind: String
    public let savedTo: String
    public let title: String

    public init(itemId: String?, kind: String, savedTo: String, title: String) {
        self.itemId = itemId
        self.kind = kind
        self.savedTo = savedTo
        self.title = title
    }
}

public struct CLICaptureResult: Equatable, Sendable {
    public let reference: CLIDocumentReference
    public let receipt: AgentCaptureReceipt

    public init(reference: CLIDocumentReference, receipt: AgentCaptureReceipt) {
        self.reference = reference
        self.receipt = receipt
    }
}

/// Command-scoped attribution travels with async work without becoming global
/// mutable process state. Only the remote transport consumes it; local files
/// retain their existing presence behavior.
public enum CLICommandActor {
    @TaskLocal public static var current: AgentActor?
}

/// One command-line view of the workspace.
///
/// Explicit roots and unowned selected vaults use offline local files.
/// Account-bound selected vaults verify one remote backend before any operation.
/// Device credentials also support remote access when no folder is selected.
public enum CLIWorkspace: Sendable {
    case local(DocumentStore)
    case remote(RemoteDocumentStore)

    public static func locate(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        fileManager: FileManager = .default,
        commandSession: URLSession? = nil
    ) async throws -> CLIWorkspace {
        func local(_ root: URL) -> CLIWorkspace {
            .local(DocumentStore(root: root, accountCommands: LocalWorkspaceCommands(root: root, environment: environment, session: commandSession)))
        }
        if let root = environment["TEXTTEXT_WORKSPACE_ROOT"], !root.isEmpty {
            return local(URL(fileURLWithPath: root))
        }

        if let configuration = try LocalVaultConfiguration.load(
            environment: environment, fileManager: fileManager,
            allowUnscopedRootFallback: true) {
            let root = try configuration.resolvingRoot()
            if try PortableWorkspaceBinding.read(root: root) != nil {
                let commands = LocalWorkspaceCommands(root: root, environment: environment, session: commandSession)
                return .remote(try await commands.authorizedStore())
            }
            return local(root)
        }

        if let credentials = DeviceCredentials.load(
            fileManager: fileManager, environment: environment),
            let origin = credentials.validatedServerOrigin
        {
            let api = LiveTextTextSyncAPI(origin: origin, token: credentials.token, session: commandSession)
            return .remote(RemoteDocumentStore(api: api, checkoutConnection: .init(origin: origin, token: credentials.token, session: commandSession), validateAuthority: {
                guard let latest = DeviceCredentials.load(environment: environment),
                      latest.token == credentials.token, latest.serverOrigin == credentials.serverOrigin else {
                    throw TextTextCLIError.workspaceUnavailable("the signed-in account changed")
                }
            }))
        }

        // Finder integration is optional and may be disabled. Never silently
        // change transports based on a mount that happens to exist: the signed
        // in app credential is the one canonical local-agent path.
        throw TextTextCLIError.workspaceNotFound
    }

    public func list(under folder: String? = nil) async throws -> [String] {
        switch self {
        case .local(let store): return try store.list(under: folder)
        case .remote(let store): return try await store.list(under: folder)
        }
    }

    public func references(under folder: String? = nil) async throws
        -> [CLIDocumentReference]
    {
        switch self {
        case .local(let store):
            return try store.list(under: folder).map {
                .local(store.root.appendingPathComponent($0))
            }
        case .remote(let store):
            return try await store.documents(under: folder).map {
                .remote($0)
            }
        }
    }

    public func resolve(_ name: String) async throws -> CLIDocumentReference {
        switch self {
        case .local(let store):
            return .local(try store.resolve(name))
        case .remote(let store):
            guard !name.hasPrefix("/") else {
                throw TextTextCLIError.invalidDocument(
                    "remote documents must use a workspace-relative path")
            }
            return .remote(try await store.resolve(name))
        }
    }

    /// Search the selected files locally, or use the remote workspace command.
    public func search(_ query: String) async throws -> [TextTextAgentSearchResult] {
        switch self {
        case .remote(let store): return try await store.search(query)
        case .local(let store): return try store.search(query)
        }
    }

    public func runCommand(
        _ name: String, argumentsJSON: String
    ) async throws -> String {
        switch self {
        case .remote(let store):
            return try await store.runCommand(name, argumentsJSON: argumentsJSON)
        case .local(let store):
            guard let commands = store.accountCommands else {
                throw TextTextCLIError.workspaceUnavailable("this folder has no signed-in account connection")
            }
            return try await commands.authorizedStore().runCommand(name, argumentsJSON: argumentsJSON)
        }
    }

    public func availableCommands() async throws -> String {
        switch self {
        case .remote(let store): return try await store.availableCommands()
        case .local(let store):
            guard let commands = store.accountCommands else {
                throw TextTextCLIError.workspaceUnavailable("this folder has no signed-in account connection")
            }
            return try await commands.authorizedStore().availableCommands()
        }
    }

    private func selectedLocalStore(for url: URL) throws -> DocumentStore {
        guard case .local(let store) = self else { throw TextTextCLIError.documentNotFound(url.lastPathComponent) }
        let root = store.root.standardizedFileURL.resolvingSymlinksInPath().path
        let target = url.standardizedFileURL.resolvingSymlinksInPath().path
        guard target.hasPrefix(root + "/") else { throw TextTextCLIError.documentNotFound(url.lastPathComponent) }
        return store
    }

    public func readContent(
        at reference: CLIDocumentReference
    ) async throws -> CLIDocumentContent {
        switch reference {
        case .local(let url):
            let store = try selectedLocalStore(for: url)
            if url.pathExtension.lowercased() == "textpack" {
                let document = try LocalVaultDocumentStore(root: store.root)
                    .read(path: store.relativePath(of: url))
                return CLIDocumentContent(markdown: document.contents.markdown, hash: document.hash)
            }
            return CLIDocumentContent(
                markdown: try store.readMarkdown(at: url),
                hash: nil)
        case .remote(let document):
            guard case .remote(let store) = self else {
                throw TextTextCLIError.documentNotFound(document.path)
            }
            return try await store.readContent(at: document)
        }
    }

    public func readMarkdown(at reference: CLIDocumentReference) async throws -> String {
        try await readContent(at: reference).markdown
    }

    public func writeMarkdown(
        _ markdown: String, to reference: CLIDocumentReference,
        ifMatchHash: String? = nil
    ) async throws {
        switch reference {
        case .local(let url):
            try selectedLocalStore(for: url).writeMarkdown(markdown, to: url, ifMatchHash: ifMatchHash)
        case .remote(let document):
            guard case .remote(let store) = self else {
                throw TextTextCLIError.documentNotFound(document.path)
            }
            try await store.writeMarkdown(
                markdown, to: document, ifMatchHash: ifMatchHash)
        }
    }

    public func appendMarkdown(
        _ markdown: String, to reference: CLIDocumentReference,
        idempotencyKey: String? = nil
    ) async throws {
        switch reference {
        case .local(let url):
            let store = try selectedLocalStore(for: url)
            if let idempotencyKey {
                guard url.pathExtension.lowercased() == "textpack" else {
                    throw TextTextCLIError.invalidDocument("retry-safe append requires a TextPack")
                }
                let vault = LocalVaultDocumentStore(root: store.root)
                let file = try vault.read(path: store.relativePath(of: url))
                let before = file.contents
                let separator = before.markdown.hasSuffix("\n") ? "" : "\n"
                _ = try vault.write(path: file.path, expectedHash: file.hash,
                    markdown: before.markdown + separator + markdown,
                    documentJSON: before.documentJSON, templateJSON: before.templateJSON,
                    templateAuthoringSourceJSON: before.templateAuthoringSourceJSON,
                    mutationKey: idempotencyKey,
                    mutationFingerprint: TextTextStableDigest.sha256Hex(Data(("append\u{0}" + markdown).utf8)))
                return
            }
            let content = try await readContent(at: reference)
            let current = content.markdown
            let separator = current.hasSuffix("\n") ? "" : "\n"
            try store.writeMarkdown(current + separator + markdown, to: url, ifMatchHash: content.hash)
        case .remote(let document):
            guard case .remote(let store) = self else {
                throw TextTextCLIError.documentNotFound(document.path)
            }
            try await store.appendMarkdown(
                markdown, to: document, idempotencyKey: idempotencyKey)
        }
    }

    public func replaceSectionBody(
        _ replacement: String, section: DocumentSection,
        in reference: CLIDocumentReference, ifMatchHash: String? = nil
    ) async throws {
        switch reference {
        case .local(let url):
            let store = try selectedLocalStore(for: url)
            let content = try await readContent(at: reference)
            let current = content.markdown
            try store.writeMarkdown(
                DocumentSections.replaceBody(
                    of: section, in: current, with: replacement),
                to: url, ifMatchHash: ifMatchHash ?? content.hash)
        case .remote(let document):
            guard case .remote(let store) = self else {
                throw TextTextCLIError.documentNotFound(document.path)
            }
            try await store.replaceSectionBody(
                replacement, section: section, in: document,
                ifMatchHash: ifMatchHash)
        }
    }

    @discardableResult
    public func create(
        title: String, body: String? = nil, folder: String? = nil,
        kind: String? = nil, idempotencyKey: String? = nil
    ) async throws -> CLIDocumentReference {
        switch self {
        case .local(let store):
            if let key = idempotencyKey {
                return .local(try store.createWithRetryKey(title: title, body: body,
                                                          folder: folder, kind: kind, key: key))
            }
            return .local(
                try store.create(
                    title: title, body: body, folder: folder, kind: kind))
        case .remote(let store):
            return .remote(
                try await store.create(
                    title: title, body: body, folder: folder, kind: kind,
                    idempotencyKey: idempotencyKey))
        }
    }

    @discardableResult
    public func capture(
        _ input: AgentCaptureInput, rawValue: String, folder: String? = nil,
        idempotencyKey: String? = nil
    ) async throws -> CLICaptureResult {
        switch self {
        case .local(let store):
            let url: URL
            if let key = idempotencyKey {
                url = try store.createWithRetryKey(title: input.title, body: input.body,
                    folder: folder ?? input.folder, kind: input.kind,
                    sourceURL: input.sourceURL, key: key)
            } else {
                url = try store.create(
                title: input.title, body: input.body,
                folder: folder ?? input.folder, kind: input.kind,
                sourceURL: input.sourceURL)
            }
            let reference = CLIDocumentReference.local(url)
            let relative = store.relativePath(of: url)
            return CLICaptureResult(
                reference: reference,
                receipt: AgentCaptureReceipt(
                    itemId: store.itemId(at: url),
                    kind: input.kind,
                    savedTo: relative.split(separator: "/").dropLast()
                        .joined(separator: "/"),
                    title: input.title))
        case .remote(let store):
            let captured = try await store.capture(
                input, rawValue: rawValue, folder: folder,
                idempotencyKey: idempotencyKey)
            return CLICaptureResult(
                reference: .remote(captured.document),
                receipt: captured.receipt)
        }
    }

    public func relativePath(of reference: CLIDocumentReference) -> String {
        switch reference {
        case .local(let url):
            if case .local(let store) = self { return store.relativePath(of: url) }
            return url.path
        case .remote(let document): return document.path
        }
    }

    public func itemId(at reference: CLIDocumentReference) async -> String? {
        switch reference {
        case .remote(let document): return document.itemId
        case .local:
            guard let content = try? await readContent(at: reference) else { return nil }
            return MarkdownIdentityCodec.extract(from: content.markdown)?.itemId
        }
    }

    public func itemLink(for reference: CLIDocumentReference) async -> URL? {
        let itemId: String?
        let workspace: String?
        switch reference {
        case .remote(let document):
            itemId = document.itemId
            workspace = document.workspaceHandle
        case .local(let url):
            return url
        }
        guard let itemId else { return nil }
        var components = URLComponents()
        components.scheme = "texttext-app"
        components.host = "item"
        components.path = "/\(itemId)"
        var query = [URLQueryItem(name: "mode", value: "edit")]
        if let workspace, !workspace.isEmpty {
            query.append(URLQueryItem(name: "workspace", value: workspace))
        }
        components.queryItems = query
        return components.url
    }

    public func lint(_ reference: CLIDocumentReference) async -> [LintFinding] {
        let name = relativePath(of: reference)
        switch reference {
        case .local(let url): return DocumentLinter.check(url, named: name)
        case .remote:
            // A remote read is decoded as a validated UTF-8 sync document by
            // the same transport the app's File Provider uses. If that read
            // succeeds, there is no package boundary left for the CLI to lint.
            do {
                _ = try await readMarkdown(at: reference)
                return []
            } catch {
                return [LintFinding(document: name, problem: String(describing: error))]
            }
        }
    }

    public var usesRemoteSync: Bool {
        if case .remote = self { return true }
        return false
    }
}

/// Direct, credentialed workspace access for the bundled CLI.
public final class RemoteDocumentStore: @unchecked Sendable {
    private struct Snapshot {
        let workspace: TextTextWorkspace
        let documents: [RemoteDocument]
        let foldersByDisplayPath: [String: TextTextWorkspaceFolder]
    }

    private let api: any TextTextCLISyncAPI
    private let expectedWorkspaceId: String?
    private let expectedAccountId: String?
    private let validateAuthority: @Sendable () throws -> Void
    private let checkoutConnection: CheckoutConnection?
    private let cacheLock = NSLock()
    private var contentByItemId: [String: TextTextFileContent] = [:]
    private var documentByItemId: [String: RemoteDocument] = [:]

    public init(api: any TextTextCLISyncAPI, expectedWorkspaceId: String? = nil, expectedAccountId: String? = nil, validateAuthority: @escaping @Sendable () throws -> Void = {}) {
        self.checkoutConnection = nil
        self.validateAuthority = validateAuthority
        self.api = api
        self.expectedWorkspaceId = expectedWorkspaceId
        self.expectedAccountId = expectedAccountId
    }

    init(api: any TextTextCLISyncAPI, expectedWorkspaceId: String? = nil, expectedAccountId: String? = nil,
         checkoutConnection: CheckoutConnection, validateAuthority: @escaping @Sendable () throws -> Void) {
        self.checkoutConnection = checkoutConnection
        self.validateAuthority = validateAuthority
        self.api = api
        self.expectedWorkspaceId = expectedWorkspaceId
        self.expectedAccountId = expectedAccountId
    }

    /// Server paths are data, never absolute filesystem locations. Reject a
    /// malformed authoritative path instead of silently inventing another one.
    static func commandPath(_ authoritative: String?, fallback: String) throws -> String {
        let value = authoritative ?? fallback
        let components = value.split(separator: "/", omittingEmptySubsequences: false)
        guard !value.isEmpty, value.utf8.count <= 4096,
            !value.contains("\\"), !value.contains(":"),
            !value.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
            components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
            value.lowercased().hasSuffix(".textpack")
        else { throw TextTextCLIError.workspaceUnavailable("the server returned an invalid document path") }
        return value
    }

    public func list(under folder: String? = nil) async throws -> [String] {
        try await documents(under: folder).map(\.path)
    }

    public func documents(under folder: String? = nil) async throws
        -> [RemoteDocument]
    {
        let snapshot = try await snapshot()
        guard let folder, !folder.isEmpty else { return snapshot.documents }
        let normalized = folder.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let prefix = normalized + "/"
        return snapshot.documents.filter {
            $0.path.caseInsensitiveCompare(normalized) == .orderedSame
                || $0.path.lowercased().hasPrefix(prefix.lowercased())
        }
    }

    public func resolve(_ name: String) async throws -> RemoteDocument {
        let normalized = name.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let cached = cacheLock.withLock({ documentByItemId[normalized] }) {
            return cached
        }
        if Self.looksLikeItemId(normalized) {
            return RemoteDocument(
                path: normalized, itemId: normalized, folderId: "",
                workspaceHandle: "", representation: .textpack)
        }
        let documents = try await snapshot().documents

        // Search results expose the durable item id. Accepting it directly
        // makes `texttext search ...` followed by `texttext read <id>` an exact
        // readback rather than a potentially ambiguous title lookup.
        if let item = documents.first(where: { $0.itemId == normalized }) {
            return item
        }

        if let exact = documents.first(where: {
            $0.path.caseInsensitiveCompare(normalized) == .orderedSame
        }) {
            return exact
        }

        for suffix in TextTextFileRepresentation.allCases.map(\.filenameSuffix)
        where !normalized.lowercased().hasSuffix(suffix) {
            if let exact = documents.first(where: {
                $0.path.caseInsensitiveCompare(normalized + suffix) == .orderedSame
            }) {
                return exact
            }
        }

        // A supplied parent is an exact scope, never a hint for global title search.
        guard !normalized.contains("/") else { throw TextTextCLIError.documentNotFound(name) }
        let needle = ((normalized as NSString).lastPathComponent as NSString)
            .deletingPathExtension.lowercased()
        let matches = documents.filter {
            ((($0.path as NSString).lastPathComponent as NSString)
                .deletingPathExtension.lowercased()) == needle
        }
        switch matches.count {
        case 0: throw TextTextCLIError.documentNotFound(name)
        case 1: return matches[0]
        default: throw TextTextCLIError.ambiguous(name, matches.map(\.path))
        }
    }

    public func readMarkdown(at document: RemoteDocument) async throws -> String {
        try await readContent(at: document).markdown
    }

    public func readContent(
        at document: RemoteDocument
    ) async throws -> CLIDocumentContent {
        let content = try await fetchCommandContent(document)
        return CLIDocumentContent(markdown: content.text, hash: content.hash)
    }

    /// Run any workspace command the route allows, and hand back its reply.
    ///
    /// The named verbs above cover what this CLI grew up with. The route allows
    /// two dozen, and without this there was no way to reach the rest from the
    /// executable, so an agent on this Mac could be told it may move an item or
    /// comment on one and have nothing to say it with.
    public func availableCommands() async throws -> String {
        switch await api.agentAvailableCommands(
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        {
        case .success(let body): return body
        case .failure(let error):
            throw TextTextCLIError.workspaceUnavailable(String(describing: error))
        }
    }

    public func runCommand(
        _ name: String, argumentsJSON: String
    ) async throws -> String {
        switch await api.agentRunCommand(
            name: name, argumentsJSON: argumentsJSON,
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        {
        case .success(let reply):
            return reply.message ?? ""
        case .failure(.rejected(let reason)):
            throw TextTextCLIError.commandRejected(reason)
        case .failure(.conflict):
            throw TextTextCLIError.documentChanged("the document")
        case .failure(let error):
            throw TextTextCLIError.workspaceUnavailable(String(describing: error))
        }
    }

    public func search(_ query: String) async throws -> [TextTextAgentSearchResult] {
        switch await api.agentSearchItems(
            query: query,
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        {
        case .success(let reply):
            guard let results = reply.structuredContent?.results else {
                throw TextTextCLIError.workspaceUnavailable(
                    "the server returned no search results")
            }
            try cacheLock.withLock {
                for result in results {
                    let filename = TextTextFilename.filename(
                        title: result.title, slug: result.id,
                        representation: .textpack)
                    documentByItemId[result.id] = RemoteDocument(
                        path: try Self.commandPath(result.path, fallback: [result.folderPath ?? "", filename]
                            .filter { !$0.isEmpty }.joined(separator: "/")),
                        itemId: result.id, folderId: "", workspaceHandle: "",
                        representation: .textpack)
                }
            }
            return results
        case .failure(let error):
            throw Self.cliError(error)
        }
    }

    public func writeMarkdown(
        _ markdown: String, to document: RemoteDocument,
        ifMatchHash: String? = nil
    ) async throws {
        let current = try await cachedOrFetchContent(document)
        let hash = try guardedHash(
            current, expected: ifMatchHash, document: document)
        let result = await api.agentUpdateItem(
            postId: document.itemId,
            markdown: markdown,
            ifMatchHash: hash,
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        switch result {
        case .success:
            _ = cacheLock.withLock { contentByItemId.removeValue(forKey: document.itemId) }
        case .failure(let error):
            throw Self.cliError(error, document: document.path)
        }
    }

    public func appendMarkdown(
        _ markdown: String, to document: RemoteDocument,
        idempotencyKey: String? = nil
    ) async throws {
        var hash = try guardedHash(try await cachedOrFetchContent(document), expected: nil, document: document)
        let key = idempotencyKey ?? "cli-append-\(UUID().uuidString.lowercased())"
        var retriedNetwork = false
        var refreshedRevision = false
        let staleRevision = "The item changed. Read it again before editing."
        while true {
            try validateAuthority()
            switch await api.agentAppendItem(
                postId: document.itemId,
                markdown: markdown,
                ifMatchHash: hash,
                idempotencyKey: key,
                agentName: CLICommandActor.current?.name,
                agentIntent: CLICommandActor.current?.message)
            {
            case .success:
                _ = cacheLock.withLock {
                    contentByItemId.removeValue(forKey: document.itemId)
                }
                return
            case .failure(.network) where !retriedNetwork:
                // A lost reply may already have a receipt. Replay exactly the
                // same request, including its original revision and key.
                retriedNetwork = true
            case .failure(.rejected(let reason)) where reason == staleRevision:
                _ = cacheLock.withLock { contentByItemId.removeValue(forKey: document.itemId) }
                guard !refreshedRevision, !retriedNetwork else { throw TextTextCLIError.documentChanged(document.path) }
                // The server reported a definite pre-write revision mismatch.
                // Re-read the same item and retry this append once.
                let latest = try guardedHash(try await fetchCommandContent(document), expected: nil, document: document)
                guard latest != hash else { throw TextTextCLIError.documentChanged(document.path) }
                hash = latest
                refreshedRevision = true
            case .failure(let error):
                throw Self.cliError(error, document: document.path)
            }
        }
    }

    public func replaceSectionBody(
        _ replacement: String, section: DocumentSection,
        in document: RemoteDocument, ifMatchHash: String? = nil
    ) async throws {
        let current = try await cachedOrFetchContent(document)
        let hash = try guardedHash(
            current, expected: ifMatchHash, document: document)
        let expected = DocumentSections.body(of: section, in: current.text)
        let result = await api.agentUpdateItemSection(
            postId: document.itemId,
            section: section.heading,
            expectedBody: expected,
            replacementBody: replacement,
            ifMatchHash: hash,
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        switch result {
        case .success:
            _ = cacheLock.withLock {
                contentByItemId.removeValue(forKey: document.itemId)
            }
        case .failure(let error):
            throw Self.cliError(error, document: document.path)
        }
    }

    @discardableResult
    public func create(
        title: String, body: String? = nil, folder: String? = nil,
        kind: String? = nil, idempotencyKey: String? = nil
    ) async throws -> RemoteDocument {
        let current = try await snapshot()
        let targetFolder = try resolveFolder(folder, in: current)
        let key = idempotencyKey ?? "cli-create-\(UUID().uuidString.lowercased())"
        // Omitted kind is intentional: the canonical command selects the folder's
        // pinned default. An explicit kind remains an explicit override.
        var arguments: [String: Any] = ["title": title, "idempotency_key": key]
        // The server files an omitted destination at the root and can replay
        // matching receipts written before root filing became the default.
        if let targetFolder { arguments["folder_path"] = targetFolder.path }
        if let body { arguments["body"] = body }
        if let kind { arguments["kind"] = kind }
        let argumentsJSON = String(decoding: try JSONSerialization.data(withJSONObject: arguments, options: [.sortedKeys]), as: UTF8.self)
        try validateAuthority()
        let result = await api.agentRunCommand(
            name: "create_item", argumentsJSON: argumentsJSON,
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        try validateAuthority()
        let itemId: String
        let authoritativePath: String?
        switch result {
        case .success(let value):
            guard let id = value.structuredContent?.item?.id, !id.isEmpty else {
                throw TextTextCLIError.workspaceUnavailable(
                    "the server created a document without an identity")
            }
            itemId = id
            authoritativePath = value.structuredContent?.item?.path
        case .failure(.network):
            // A lost response may have committed. Reusing the same key makes
            // one bounded retry safe instead of creating a duplicate.
            try validateAuthority()
            let retry = await api.agentRunCommand(
                name: "create_item", argumentsJSON: argumentsJSON,
                agentName: CLICommandActor.current?.name,
                agentIntent: CLICommandActor.current?.message)
            try validateAuthority()
            switch retry {
            case .success(let value):
                guard let id = value.structuredContent?.item?.id, !id.isEmpty else {
                    throw TextTextCLIError.workspaceUnavailable(
                        "the server created a document without an identity")
                }
                itemId = id
                authoritativePath = value.structuredContent?.item?.path
            case .failure(let error): throw Self.cliError(error)
            }
        case .failure(let error): throw Self.cliError(error)
        }

        if let authoritativePath {
            let path = try Self.commandPath(authoritativePath, fallback: "")
            let parent = path.split(separator: "/").dropLast().joined(separator: "/")
            let document = RemoteDocument(
                path: path, itemId: itemId, folderId: parent, workspaceHandle: current.workspace.blog.handle,
                representation: .textpack)
            cacheLock.withLock { documentByItemId[itemId] = document }
            return document
        }
        // The write is committed before the response. A fresh manifest gives
        // the exact user-facing path and handles sibling title collisions.
        if let created = try await snapshot().documents.first(where: {
            $0.itemId == itemId
        }) {
            return created
        }
        throw TextTextCLIError.workspaceUnavailable("the created document is absent from the canonical inventory")
    }

    @discardableResult
    public func capture(
        _: AgentCaptureInput, rawValue: String, folder: String? = nil,
        idempotencyKey: String? = nil
    ) async throws -> (document: RemoteDocument, receipt: AgentCaptureReceipt) {
        let key = idempotencyKey ?? "cli-capture-\(UUID().uuidString.lowercased())"

        func reply(
            from result: Result<TextTextAgentCommandReply, TextTextSyncError>
        ) throws -> TextTextAgentCommandReply {
            switch result {
            case .success(let value):
                guard let id = value.structuredContent?.item?.id, !id.isEmpty else {
                    throw TextTextCLIError.workspaceUnavailable(
                        "the server captured an item without an identity")
                }
                guard let receipt = value.structuredContent?.receipt,
                    receipt.itemId == id
                else {
                    throw TextTextCLIError.workspaceUnavailable(
                        "the server captured an item without an exact receipt")
                }
                return value
            case .failure(let error): throw Self.cliError(error)
            }
        }

        let first = await api.agentCaptureItem(
            capture: rawValue, folderPath: folder,
            idempotencyKey: key,
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        let capturedReply: TextTextAgentCommandReply
        if case .failure(.network) = first {
            capturedReply = try reply(
                from: await api.agentCaptureItem(
                    capture: rawValue, folderPath: folder,
                    idempotencyKey: key,
                    agentName: CLICommandActor.current?.name,
                    agentIntent: CLICommandActor.current?.message))
        } else {
            capturedReply = try reply(from: first)
        }
        guard let structured = capturedReply.structuredContent,
            let createdId = structured.item?.id,
            let authoritative = structured.receipt
        else {
            throw TextTextCLIError.workspaceUnavailable(
                "the server captured an item without an exact receipt")
        }
        let receipt = AgentCaptureReceipt(
            itemId: authoritative.itemId,
            kind: authoritative.kind,
            savedTo: authoritative.savedTo,
            title: authoritative.title)

        // The command receipt is the authority. Do not crawl every manifest
        // after a successful capture or invent a location from the requested
        // folder: an idempotent replay may return an item that was moved.
        let filename = TextTextFilename.filename(
            title: receipt.title, slug: createdId, representation: .textpack)
        let document = RemoteDocument(
            path: try Self.commandPath(authoritative.path ?? structured.item?.path,
                fallback: [receipt.savedTo, filename].filter { !$0.isEmpty }.joined(separator: "/")),
            itemId: createdId,
            folderId: "",
            workspaceHandle: "",
            representation: .textpack)
        cacheLock.withLock { documentByItemId[createdId] = document }
        return (document, receipt)
    }

    private func snapshot() async throws -> Snapshot {
        try validateAuthority()
        let inventory: TextTextCLIInventory
        switch await api.canonicalCLIInventory(expectedWorkspaceId: expectedWorkspaceId, expectedAccountId: expectedAccountId) {
        case .success(let value): inventory = value
        case .failure(let error): throw Self.cliError(error)
        }
        try validateAuthority()
        guard expectedWorkspaceId == nil || expectedWorkspaceId == inventory.workspaceId,
              expectedAccountId == nil || expectedAccountId == inventory.accountId else {
            throw TextTextCLIError.workspaceUnavailable("the signed-in workspace changed")
        }
        func fold(_ value: String) -> String { value.precomposedStringWithCanonicalMapping.lowercased() }
        var folderPaths = Set<String>()
        var folders: [TextTextWorkspaceFolder] = []
        for value in inventory.folders {
            let components = value.split(separator: "/", omittingEmptySubsequences: false)
            guard !value.isEmpty, value.utf8.count <= 4096, !value.contains("\\"), !value.contains(":"),
                  !value.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
                  components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
                  folderPaths.insert(fold(value)).inserted else {
                throw TextTextCLIError.workspaceUnavailable("the canonical folder inventory is ambiguous or invalid")
            }
            folders.append(.init(id: value, name: String(components.last!), path: value, mode: "", parentId: components.count > 1 ? components.dropLast().joined(separator: "/") : nil))
        }
        var identities = Set<String>(), paths = Set<String>(), documents: [RemoteDocument] = []
        for item in inventory.items where !item.isDeleted {
            let value = try Self.commandPath(item.relativePath, fallback: "")
            let parent = value.split(separator: "/").dropLast().joined(separator: "/")
            guard !item.itemId.isEmpty, identities.insert(item.itemId).inserted, paths.insert(fold(value)).inserted,
                  parent.isEmpty || folders.contains(where: { $0.path == parent }) else {
                throw TextTextCLIError.workspaceUnavailable("the canonical document inventory is ambiguous or invalid")
            }
            documents.append(.init(path: value, itemId: item.itemId, folderId: parent, workspaceHandle: inventory.workspaceId, representation: .textpack))
        }
        documents.sort { $0.path.localizedCaseInsensitiveCompare($1.path) == .orderedAscending }
        let workspace = TextTextWorkspace(blog: .init(handle: inventory.workspaceId, name: inventory.name, username: nil), folders: folders)
        return Snapshot(workspace: workspace, documents: documents, foldersByDisplayPath: Dictionary(uniqueKeysWithValues: folders.map { (fold($0.path), $0) }))
    }

    private func fetchCommandContent(
        _ document: RemoteDocument
    ) async throws -> TextTextFileContent {
        try validateAuthority()
        let result = await api.agentReadItem(
            postId: document.itemId,
            agentName: CLICommandActor.current?.name,
            agentIntent: CLICommandActor.current?.message)
        try validateAuthority()
        switch result {
        case .success(let reply):
            guard reply.structuredContent?.item?.id == document.itemId,
                reply.structuredContent?.item?.path == nil || document.path == document.itemId || reply.structuredContent?.item?.path == document.path,
                let markdown = reply.structuredContent?.markdown,
                let hash = reply.structuredContent?.item?.hash,
                !hash.isEmpty
            else {
                throw TextTextCLIError.workspaceUnavailable(
                    "the server returned an incomplete document")
            }
            let content = TextTextFileContent(text: markdown, hash: hash)
            cacheLock.withLock { contentByItemId[document.itemId] = content }
            return content
        case .failure(let error):
            throw Self.cliError(error, document: document.path)
        }
    }

    private func cachedOrFetchContent(
        _ document: RemoteDocument
    ) async throws -> TextTextFileContent {
        try validateAuthority()
        if let cached = cacheLock.withLock({ contentByItemId[document.itemId] }) {
            return cached
        }
        return try await fetchCommandContent(document)
    }

    private func guardedHash(
        _ current: TextTextFileContent, expected: String?,
        document: RemoteDocument
    ) throws -> String {
        guard let hash = current.hash, !hash.isEmpty else {
            throw TextTextCLIError.workspaceUnavailable(
                "the server did not provide a document version")
        }
        if let expected,
            Self.normalizeHash(expected) != Self.normalizeHash(hash)
        {
            throw TextTextCLIError.documentChanged(document.path)
        }
        return hash
    }

    private static func normalizeHash(_ value: String) -> String {
        var normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if normalized.lowercased().hasPrefix("w/") {
            normalized.removeFirst(2)
        }
        return normalized.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
    }

    private static func looksLikeItemId(_ value: String) -> Bool {
        UUID(uuidString: value) != nil
    }

    private func resolveFolder(
        _ requested: String?, in snapshot: Snapshot
    ) throws -> TextTextWorkspaceFolder? {
        guard let requested, !requested.isEmpty else { return nil }
        let normalized =
            requested
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            .precomposedStringWithCanonicalMapping.lowercased()
        if let exact = snapshot.foldersByDisplayPath[normalized] { return exact }
        let matches = snapshot.workspace.folders.filter {
            $0.path.precomposedStringWithCanonicalMapping.lowercased() == normalized || $0.name.precomposedStringWithCanonicalMapping.lowercased() == normalized
        }
        switch matches.count {
        case 0: throw TextTextCLIError.folderNotFound(requested)
        case 1: return matches[0]
        default:
            throw TextTextCLIError.ambiguous(
                requested,
                matches.map { displayPath(for: $0, folders: snapshot.workspace.folders) })
        }
    }

    private func displayPath(
        for folder: TextTextWorkspaceFolder,
        folders: [TextTextWorkspaceFolder]
    ) -> String {
        var components = [TextTextFilename.encodeComponent(folder.name)]
        var parentId = folder.parentId
        var seen = Set([folder.id])
        while let id = parentId,
            let parent = folders.first(where: { $0.id == id }),
            seen.insert(id).inserted
        {
            components.insert(TextTextFilename.encodeComponent(parent.name), at: 0)
            parentId = parent.parentId
        }
        return components.joined(separator: "/")
    }

    private static func cliError(
        _ error: TextTextSyncError, document: String? = nil
    ) -> TextTextCLIError {
        switch error {
        case .notFound:
            return .documentNotFound(document ?? "the requested document")
        case .conflict:
            return .documentChanged(document ?? "the document")
        case .rejected(let reason), .network(let reason), .decode(let reason):
            return .workspaceUnavailable(reason)
        case .http(let status, let reason):
            if status == 401 { return .workspaceNotFound }
            if status == 404 { return .documentNotFound(document ?? "the requested document") }
            return .workspaceUnavailable(reason)
        }
    }
}

extension NSLock {
    fileprivate func withLock<T>(_ body: () -> T) -> T {
        lock()
        defer { unlock() }
        return body()
    }
}

struct CheckoutConnection: Sendable {
    let origin: URL
    let token: String
    let session: URLSession?
    var mirrorRoot: URL? = nil
}

extension CLIWorkspace {
    public func checkoutMarkdown(folder: String, directory: URL) async throws -> String {
        guard case .remote(let store) = self else {
            throw TextTextCLIError.workspaceUnavailable("Checkout requires the signed-in TextText account.")
        }
        return try await store.checkoutMarkdown(folder: MarkdownCheckout.folder(folder), directory: directory)
    }

    public func applyMarkdown(directory: URL, trash: String?) async throws -> String {
        guard case .remote(let store) = self else {
            throw TextTextCLIError.workspaceUnavailable("Apply requires the signed-in TextText account.")
        }
        return try await store.applyMarkdown(directory: directory, trash: trash)
    }
}

extension RemoteDocumentStore {
    private func checkoutInventory() async throws -> TextTextCLIInventory {
        try validateAuthority()
        let result = await api.canonicalCLIInventory(expectedWorkspaceId: expectedWorkspaceId, expectedAccountId: expectedAccountId)
        try validateAuthority()
        switch result {
        case .success(let inventory): return inventory
        case .failure(let error): throw Self.cliError(error)
        }
    }

    private func checkoutScope(_ folder: String, inventory: TextTextCLIInventory, origin: URL) -> MarkdownCheckout.Scope {
        .init(origin: origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")),
              account: inventory.accountId, workspace: inventory.workspaceId, folder: folder)
    }

    fileprivate func checkoutMarkdown(folder: String, directory: URL) async throws -> String {
        guard let connection = checkoutConnection else { throw MarkdownCheckout.Failure.scope }
        try MarkdownCheckout.requireDetachedDirectory(directory, mirrorRoot: connection.mirrorRoot)
        let inventory = try await checkoutInventory()
        guard folder.isEmpty || inventory.folders.contains(folder) else {
            throw MarkdownCheckout.Failure.invalid("Choose an existing workspace-relative folder.")
        }
        let scope = checkoutScope(folder, inventory: inventory, origin: connection.origin)
        let transport = try HTTPLocalVaultSyncTransport(origin: connection.origin, workspaceId: scope.workspace,
            token: connection.token, session: connection.session ?? CanonicalFinderWorkspace.session, accountId: scope.account)
        let state = try await MarkdownCheckout.checkout(directory, scope: scope, folders: inventory.folders, items: inventory.items) { id in
            try validateAuthority()
            let pack = try await transport.download(itemId: id)
            try validateAuthority()
            return pack
        }
        return try Self.checkoutJSON(["directory": directory.path, "items": state.entries.count])
    }

    fileprivate func applyMarkdown(directory: URL, trash: String?) async throws -> String {
        guard let connection = checkoutConnection else { throw MarkdownCheckout.Failure.scope }
        try MarkdownCheckout.requireDetachedDirectory(directory, mirrorRoot: connection.mirrorRoot)
        let state = try MarkdownCheckout.load(at: directory)
        let inventory = try await checkoutInventory()
        let scope = checkoutScope(state.scope.folder, inventory: inventory, origin: connection.origin)
        let applied = try await MarkdownCheckout.apply(directory, scope: scope, folders: inventory.folders, trash: trash) { operation in
            try await applyCheckoutOperation(operation, scope: scope, inventory: inventory)
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return String(decoding: try encoder.encode(applied), as: UTF8.self)
    }

    private func applyCheckoutOperation(_ operation: MarkdownCheckout.Operation, scope: MarkdownCheckout.Scope,
                                        inventory: TextTextCLIInventory) async throws -> MarkdownCheckout.Outcome {
        let key = "checkout-" + operation.key.uuidString.lowercased()
        var args: [String: Any] = ["idempotency_key": key]
        let name: String
        switch operation.action {
        case .create:
            name = "create_item"
            args["folder_path"] = operation.folder
            args["markdown"] = operation.markdown
        case .replace:
            name = "update_item"
            guard let base = operation.base else { throw MarkdownCheckout.Failure.invalid("Missing replacement base.") }
            args["id"] = base.id
            args["if_match_hash"] = base.revision
            args["expected_path"] = base.remotePath
            args["markdown"] = operation.markdown
        case .trash:
            name = "proposal:delete_item"
            guard let base = operation.base else { throw MarkdownCheckout.Failure.invalid("Missing Trash base.") }
            if let deleted = inventory.items.first(where: { $0.itemId == base.id && $0.isDeleted }) {
                guard deleted.relativePath == base.remotePath, deleted.revision == base.revision else {
                    throw MarkdownCheckout.Failure.conflict(operation.path)
                }
                return .accepted(id: base.id, path: base.remotePath, revision: base.revision)
            }
            guard inventory.items.contains(where: { $0.itemId == base.id && !$0.isDeleted && $0.relativePath == base.remotePath && $0.revision == base.revision }) else {
                throw MarkdownCheckout.Failure.conflict(operation.path)
            }
            args["id"] = base.id
            args["path"] = base.remotePath
            args["if_match_hash"] = base.revision
        }
        let arguments = try Self.checkoutJSON(args)
        try validateAuthority()
        let result = await api.agentRunCommand(name: name, argumentsJSON: arguments,
            expectedWorkspaceId: operation.action == .trash ? scope.workspace : nil,
            agentName: CLICommandActor.current?.name, agentIntent: CLICommandActor.current?.message)
        try validateAuthority()
        switch result {
        case .failure(.conflict), .failure(.http(409, _)):
            throw MarkdownCheckout.Failure.conflict(operation.path)
        case .failure(.rejected(let message)) where message.contains("already been reviewed or expired"):
            throw MarkdownCheckout.Failure.reviewClosed(operation.path)
        case .failure(.rejected(let message)) where message.contains("changed"):
            throw MarkdownCheckout.Failure.conflict(operation.path)
        case .failure(let error): throw Self.cliError(error, document: operation.path)
        case .success(let reply):
            guard reply.isError != true, let text = reply.message else {
                throw MarkdownCheckout.Failure.invalid("TextText returned no checkout receipt.")
            }
            if operation.action == .trash {
                let review = try JSONDecoder().decode(MarkdownCheckout.Review.self, from: Data(text.utf8))
                let base = URL(string: scope.origin)?.appendingPathComponent("proposals").appendingPathComponent(review.proposalId)
                guard UUID(uuidString: review.proposalId) != nil, base?.absoluteString == review.reviewUrl else {
                    throw MarkdownCheckout.Failure.invalid("TextText returned an invalid approval link.")
                }
                return .approval(review)
            }
            struct Wire: Decodable { let itemId: String; let relativePath: String; let revision: String }
            let receipt = try JSONDecoder().decode(Wire.self, from: Data(text.utf8))
            return .accepted(id: receipt.itemId, path: receipt.relativePath, revision: receipt.revision)
        }
    }

    private static func checkoutJSON(_ values: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: values, options: [.prettyPrinted, .sortedKeys]), as: UTF8.self)
    }
}
