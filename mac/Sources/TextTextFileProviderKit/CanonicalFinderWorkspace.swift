import Foundation

/// A direct projection of the canonical vault. Finder's replica and the
/// regular workspace folder both use the server revision to fence writes.
public struct CanonicalFinderWorkspace: Sendable {
    private final class NoRedirect: NSObject, URLSessionTaskDelegate, Sendable {
        func urlSession(_ session: URLSession, task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
            completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    public static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    }()

    public static let domainPrefix = "texttext-vault-"

    public static func readPendingContents(at url: URL) throws -> Data {
        try StableFileSnapshot.read(url)
    }

    public static func domainIdentifier(for descriptor: FileProviderWorkspace) -> String? {
        guard let accountId = descriptor.accountId,
              (try? LocalVaultAccountIdentity.validate(accountId)) != nil,
              let origin = URL(string: descriptor.origin),
              UUID(uuidString: descriptor.handle) != nil,
              (try? LocalVaultSyncBinding.validate(origin: origin, workspaceId: descriptor.handle)) != nil
        else { return nil }
        let originIdentity = origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        let identity = [originIdentity, accountId, descriptor.handle.lowercased()].joined(separator: "\u{0}")
        return domainPrefix + TextTextStableDigest.sha256Hex(identity)
    }

    private let scope: String
    private let transport: any LocalVaultSyncTransport
    private let verifyAccess: @Sendable () throws -> Void

    public init(scope: String, transport: any LocalVaultSyncTransport, verifyAccess: @escaping @Sendable () throws -> Void) {
        self.scope = scope
        self.transport = transport
        self.verifyAccess = verifyAccess
    }

    public func items() async throws -> [TextTextItem] {
        let entries = try await transport.manifest().filter { !$0.isDeleted }
        var folders = Set(try await transport.folders().map(Self.components))
        var files = [TextTextItem]()
        for entry in entries {
            let path = try Self.components(entry.relativePath)
            guard path.last?.lowercased().hasSuffix(".textpack") == true,
                  (try? LocalVaultAccountIdentity.validate(entry.itemId)) != nil else { throw LocalVaultSyncFailure.invalidResponse }
            let parent = Array(path.dropLast())
            if !parent.isEmpty { folders.insert(parent) }
            files.append(file(entry, path: path))
        }
        for folder in Array(folders) {
            for length in 1..<folder.count {
                folders.insert(Array(folder.prefix(length)))
            }
        }
        let all = folders.map { path in
            TextTextItem(identifier: folderIdentifier(path), parentIdentifier: folderIdentifier(Array(path.dropLast())),
                filename: path[path.count - 1], isFolder: true, kind: .folder, typeIdentifier: TextTextItem.folderTypeIdentifier,
                serverId: nil, contentHash: nil, documentSize: nil, creationDate: nil, contentModificationDate: nil,
                capabilities: .readOnlyFolder)
        } + files
        guard Set(all.map(\.identifier)).count == all.count else { throw LocalVaultSyncFailure.invalidResponse }
        try checkAccess()
        return all.sorted { $0.identifier.rawValue < $1.identifier.rawValue }
    }

    public func download(_ identifier: TextTextItemIdentifier) async throws -> (TextTextItem, Data) {
        guard case .file(let handle, let itemId) = identifier, handle == scope,
              let row = try await transport.manifest().first(where: { $0.itemId == itemId && !$0.isDeleted })
        else { throw LocalVaultSyncFailure.httpStatus(404) }
        try checkAccess()
        let pack = try await transport.download(itemId: itemId)
        guard row.revision == pack.revision, row.relativePath == pack.relativePath,
              pack.revision == TextTextStableDigest.sha256Hex(pack.data),
              row.byteSize.map({ $0 == pack.data.count }) ?? true
        else { throw LocalVaultSyncFailure.changed }
        try checkAccess()
        return (file(row, path: try Self.components(row.relativePath)).withContent(hash: pack.revision, size: pack.data.count), pack.data)
    }

    public func upload(_ identifier: TextTextItemIdentifier, data: Data, baseRevision: String) async throws -> (TextTextItem, Bool) {
        guard case .file(let handle, let itemId) = identifier, handle == scope,
              let row = try await transport.manifest().first(where: { $0.itemId == itemId && !$0.isDeleted })
        else { throw LocalVaultSyncFailure.httpStatus(404) }
        guard row.canEditContent == true else { throw LocalVaultSyncFailure.httpStatus(403) }
        let path = try Self.components(row.relativePath)
        let payloadHash = TextTextStableDigest.sha256Hex(data)
        try checkAccess()
        if row.revision == payloadHash {
            // A lost response can cause Finder to submit the same archive again.
            return (file(row, path: path).withContent(hash: payloadHash, size: data.count), false)
        }
        // The same archive can be submitted later after an intervening revert.
        // Each distinct Finder request needs its own server operation identity.
        let revision = try await transport.upload(itemId: itemId, path: row.relativePath, data: data, baseRevision: baseRevision,
            operationId: "finder-" + UUID().uuidString, nativeEditor: false)
        try checkAccess()
        // A server-normalized upload can have a different ZIP length and hash.
        // Ask Finder to fetch the accepted archive once its revision is known.
        if revision == payloadHash {
            let uploaded = file(row, path: path).withContent(hash: revision, size: data.count)
            return (uploaded, false)
        }
        let (accepted, _) = try await download(identifier)
        return (accepted, true)
    }

    private func checkAccess() throws {
        try Task.checkCancellation()
        try verifyAccess()
    }

    private func file(_ entry: LocalVaultRemoteItem, path: [String]) -> TextTextItem {
        TextTextItem(identifier: .file(handle: scope, id: entry.itemId),
            parentIdentifier: folderIdentifier(Array(path.dropLast())), filename: path[path.count - 1],
            isFolder: false, kind: .other("textpack"), typeIdentifier: TextTextItem.textPackTypeIdentifier,
            serverId: entry.itemId, contentHash: entry.revision, documentSize: entry.byteSize ?? 1, creationDate: nil,
            contentModificationDate: nil, capabilities: entry.canEditContent == true ? [.reading, .writing] : [.reading],
            representation: .textpack)
    }

    private func folderIdentifier(_ path: [String]) -> TextTextItemIdentifier {
        path.isEmpty ? .rootContainer : .folder(handle: scope, id: TextTextStableDigest.sha256Hex(path.joined(separator: "/")))
    }

    private static func components(_ path: String) throws -> [String] {
        let parts = path.components(separatedBy: "/")
        guard !parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." || $0.contains("\\") || $0.contains("\u{0}") })
        else { throw LocalVaultSyncFailure.invalidResponse }
        return parts
    }
}
