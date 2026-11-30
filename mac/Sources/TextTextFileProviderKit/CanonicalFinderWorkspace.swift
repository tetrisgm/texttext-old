import Foundation
import TextTextWorkspaceCore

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
        let projection = try await projection()
        return projection.nodes.values.map(\.item).sorted { $0.identifier.rawValue < $1.identifier.rawValue }
    }

    public func canAddAtRoot() async throws -> Bool {
        try await projection().structureRevision != nil
    }

    private struct Node {
        let path: [String]
        let item: TextTextItem
        var exactByteSize: Int? = nil
    }

    private struct Projection {
        let nodes: [TextTextItemIdentifier: Node]
        let structureRevision: String?

        func locate(_ id: TextTextItemIdentifier) throws -> Node {
            guard let node = nodes[id] else { throw LocalVaultSyncFailure.httpStatus(404) }
            return node
        }

        func writableParent(_ id: TextTextItemIdentifier) throws -> (path: [String], id: String?) {
            guard structureRevision != nil else { throw LocalVaultSyncFailure.httpStatus(403) }
            if id == .rootContainer { return ([], nil) }
            let node = try locate(id)
            guard node.item.capabilities.contains(.addingSubItems), let portableId = node.item.serverId
            else { throw LocalVaultSyncFailure.httpStatus(403) }
            return (node.path, portableId)
        }
    }

    private func projection() async throws -> Projection {
        try checkAccess()
        let catalog = try await transport.finderCatalog()
        try checkAccess()
        var folders = Set(try catalog.folders.map(Self.components))
        var identities: [[String]: String] = [:]
        var ids = Set<String>()
        for identity in catalog.identities {
            let path = try Self.components(identity.relativePath)
            guard folders.contains(path), identities[path] == nil, ids.insert(identity.itemId).inserted,
                  (try? LocalVaultAccountIdentity.validate(identity.itemId)) != nil
            else { throw LocalVaultSyncFailure.invalidResponse }
            identities[path] = identity.itemId
        }
        let entries = try catalog.items.filter { !$0.isDeleted }.map { entry in
            let path = try Self.components(entry.relativePath)
            guard path.last?.lowercased().hasSuffix(".textpack") == true,
                  (try? LocalVaultAccountIdentity.validate(entry.itemId)) != nil
            else { throw LocalVaultSyncFailure.invalidResponse }
            if path.count > 1 { folders.insert(Array(path.dropLast())) }
            return (entry, path)
        }
        for folder in Array(folders) {
            for length in 1..<folder.count { folders.insert(Array(folder.prefix(length))) }
        }
        let folderIds = folders.reduce(into: [[String]: TextTextItemIdentifier]()) { map, path in
            let id = identities[path] ?? TextTextStableDigest.sha256Hex(path.joined(separator: "/"))
            map[path] = .folder(handle: scope, id: id)
        }
        // Finder's base version tracks each subtree. The server command still
        // carries the complete current manifest revision to fence publication.
        var folderVersions: [[String]: String] = [:]
        if catalog.structureRevision != nil {
            var children: [[String]: [String]] = [:]
            for (entry, path) in entries {
                children[Array(path.dropLast()), default: []].append(
                    ["file", path[path.count - 1], entry.itemId, entry.revision].joined(separator: "\u{0}"))
            }
            for path in folders.sorted(by: { $0.count > $1.count }) {
                let version = TextTextStableDigest.sha256Hex((children[path] ?? []).sorted().joined(separator: "\u{1}"))
                folderVersions[path] = version
                children[Array(path.dropLast()), default: []].append(
                    ["folder", path[path.count - 1], folderIds[path]!.rawValue, version].joined(separator: "\u{0}"))
            }
        }
        var nodes: [TextTextItemIdentifier: Node] = [:]
        for path in folders {
            let identifier = folderIds[path]!
            let parent = folderIds[Array(path.dropLast())] ?? .rootContainer
            var capabilities: TextTextItemCapabilities = .readOnlyFolder
            if catalog.structureRevision != nil, identities[path] != nil, !Self.reservedPath(path) {
                capabilities.formUnion([.addingSubItems, .renaming, .reparenting, .deleting])
            }
            let item = TextTextItem(identifier: identifier, parentIdentifier: parent, filename: path[path.count - 1],
                isFolder: true, kind: .folder, typeIdentifier: TextTextItem.folderTypeIdentifier,
                serverId: identities[path], contentHash: folderVersions[path], documentSize: nil,
                creationDate: nil, contentModificationDate: nil, capabilities: capabilities)
            guard nodes.updateValue(Node(path: path, item: item), forKey: identifier) == nil
            else { throw LocalVaultSyncFailure.invalidResponse }
        }
        for (entry, path) in entries {
            let parent = folderIds[Array(path.dropLast())] ?? .rootContainer
            let item = file(entry, path: path, parent: parent, canOrganize: catalog.structureRevision != nil)
            guard nodes.updateValue(Node(path: path, item: item, exactByteSize: entry.byteSize), forKey: item.identifier) == nil
            else { throw LocalVaultSyncFailure.invalidResponse }
        }
        return Projection(nodes: nodes, structureRevision: catalog.structureRevision)
    }

    public func download(_ identifier: TextTextItemIdentifier) async throws -> (TextTextItem, Data) {
        let node = try await projection().locate(identifier)
        guard !node.item.isFolder, let itemId = node.item.serverId else { throw LocalVaultSyncFailure.httpStatus(404) }
        try checkAccess()
        let pack = try await transport.download(itemId: itemId)
        guard node.item.contentHash == pack.revision, node.path.joined(separator: "/") == pack.relativePath,
              pack.revision == TextTextStableDigest.sha256Hex(pack.data),
              node.exactByteSize.map({ $0 == pack.data.count }) ?? true
        else { throw LocalVaultSyncFailure.changed }
        try checkAccess()
        return (node.item.withContent(hash: pack.revision, size: pack.data.count), pack.data)
    }

    public func upload(_ identifier: TextTextItemIdentifier, data: Data, baseRevision: String) async throws -> (TextTextItem, Bool) {
        let node = try await projection().locate(identifier)
        guard !node.item.isFolder, let itemId = node.item.serverId else { throw LocalVaultSyncFailure.httpStatus(404) }
        guard node.item.capabilities.contains(.writing) else { throw LocalVaultSyncFailure.httpStatus(403) }
        let payloadHash = TextTextStableDigest.sha256Hex(data)
        try checkAccess()
        if node.item.contentHash == payloadHash {
            // A lost response can cause Finder to submit the same archive again.
            return (node.item.withContent(hash: payloadHash, size: data.count), false)
        }
        // The same archive can be submitted later after an intervening revert.
        // Each distinct Finder request needs its own server operation identity.
        let revision = try await transport.upload(itemId: itemId, path: node.path.joined(separator: "/"), data: data, baseRevision: baseRevision,
            operationId: "finder-" + UUID().uuidString, nativeEditor: false)
        try checkAccess()
        // A server-normalized upload can have a different ZIP length and hash.
        // Ask Finder to fetch the accepted archive once its revision is known.
        if revision == payloadHash {
            let uploaded = node.item.withContent(hash: revision, size: data.count)
            return (uploaded, false)
        }
        let (accepted, _) = try await download(identifier)
        return (accepted, true)
    }

    public func createFolder(named name: String, under identifier: TextTextItemIdentifier, requestId: String) async throws -> TextTextItem {
        try Self.validateName(name, folder: true)
        let parent = try await projection().writableParent(identifier)
        let path = parent.path + [name]
        guard !Self.reservedPath(path) else { throw LocalVaultSyncFailure.httpStatus(403) }
        let relativePath = path.joined(separator: "/")
        let operation = operationId(for: ["folder-create", requestId, identifier.rawValue, name])
        try checkAccess()
        let itemId = try await transport.createFinderFolder(path: relativePath, parentId: parent.id, operationId: operation)
        let node = try await projection().locate(.folder(handle: scope, id: itemId))
        guard node.path == path else { throw LocalVaultSyncFailure.conflict }
        return node.item
    }

    public func createFile(named name: String, under identifier: TextTextItemIdentifier, requestId: String,
                           contents: URL, temporaryDirectory: URL) async throws -> (TextTextItem, Bool) {
        try Self.validateName(name, folder: false)
        let parent = try await projection().writableParent(identifier)
        let path = parent.path + [name]
        guard !Self.reservedPath(path) else { throw LocalVaultSyncFailure.httpStatus(403) }
        let data = try Self.readPendingContents(at: contents)
        let copy = temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("textpack")
        try data.write(to: copy, options: .withoutOverwriting)
        defer { try? FileManager.default.removeItem(at: copy) }
        let pack: TextTextTextBundleContents
        do {
            pack = try TextTextTextBundlePackage.read(from: copy, in: temporaryDirectory)
        } catch {
            throw LocalVaultSyncFailure.httpStatus(422)
        }
        guard let id = MarkdownIdentityCodec.extract(from: pack.markdown)?.itemId,
              (try? LocalVaultAccountIdentity.validate(id)) != nil, !Self.reservedDocument(name, itemId: id)
        else { throw LocalVaultSyncFailure.httpStatus(422) }
        let hash = TextTextStableDigest.sha256Hex(data)
        let operation = operationId(for: ["file-create", requestId, identifier.rawValue, name, hash])
        try checkAccess()
        let revision = try await transport.createFinderFile(itemId: id, path: path.joined(separator: "/"),
            parentId: parent.id, data: data, operationId: operation)
        let node = try await projection().locate(.file(handle: scope, id: id))
        guard node.path == path, node.item.contentHash == revision else { throw LocalVaultSyncFailure.conflict }
        return (node.item, revision != hash)
    }

    public func move(_ identifier: TextTextItemIdentifier, name: String?, parent parentId: TextTextItemIdentifier?,
                     baseRevision: String?, matchesMetadata: (TextTextItem) -> Bool) async throws -> TextTextItem {
        let current = try await projection()
        let node = try current.locate(identifier)
        guard let itemId = node.item.serverId, let manifestRevision = current.structureRevision,
              node.item.capabilities.contains(name == nil ? .reparenting : .renaming),
              parentId == nil || node.item.capabilities.contains(.reparenting)
        else { throw LocalVaultSyncFailure.httpStatus(403) }
        let parentIdentifier = parentId ?? node.item.parentIdentifier
        let parent = try current.writableParent(parentIdentifier)
        let filename = name ?? node.item.filename
        try Self.validateName(filename, folder: node.item.isFolder)
        let destination = parent.path + [filename]
        guard !Self.reservedPath(destination), node.item.isFolder || !Self.reservedDocument(filename, itemId: itemId)
        else { throw LocalVaultSyncFailure.httpStatus(403) }
        // A folder rename preserves its children. Finder may still carry the
        // earlier subtree version after one of its own child writes settled.
        // Fence the folder's identity and metadata here, then CAS the freshly
        // observed complete tree during server publication.
        guard node.item.isFolder || (baseRevision != nil && node.item.contentHash == baseRevision)
        else { throw LocalVaultSyncFailure.conflict }
        if node.path == destination { return node.item }
        guard matchesMetadata(node.item) else { throw LocalVaultSyncFailure.conflict }
        let from = node.path.joined(separator: "/")
        let to = destination.joined(separator: "/")
        let operation = UUID().uuidString.lowercased()
        try checkAccess()
        if node.item.isFolder {
            try await transport.mutateFinderFolder(.init(relativePath: from, folderId: itemId, operationId: operation,
                baseManifestRevision: manifestRevision, destination: to, requireEmpty: nil))
        } else {
            guard let baseRevision else { throw LocalVaultSyncFailure.conflict }
            let revision = try await transport.moveFinderFile(itemId: itemId, from: from, to: to,
                parentId: parent.id, baseRevision: baseRevision, operationId: "finder-" + operation)
            guard revision == baseRevision else { throw LocalVaultSyncFailure.invalidResponse }
        }
        let moved = try await projection().locate(identifier)
        guard moved.path == destination, node.item.isFolder || moved.item.contentHash == baseRevision
        else { throw LocalVaultSyncFailure.conflict }
        return moved.item
    }

    public enum DeleteResult {
        case deleted, rejected(TextTextItem), directoryNotEmpty
    }

    public func delete(_ identifier: TextTextItemIdentifier, baseRevision: String?, recursive: Bool,
                       matchesMetadata: (TextTextItem) -> Bool) async throws -> DeleteResult {
        switch identifier {
        case .file(let handle, _) where handle == scope,
             .folder(let handle, _) where handle == scope: break
        default: throw LocalVaultSyncFailure.httpStatus(404)
        }
        let current = try await projection()
        guard let manifestRevision = current.structureRevision else { throw LocalVaultSyncFailure.httpStatus(403) }
        guard let node = current.nodes[identifier] else { return .deleted }
        let requireEmpty = node.item.isFolder && (!recursive ||
            !current.nodes.values.contains(where: { $0.item.parentIdentifier == identifier }))
        guard let itemId = node.item.serverId, node.item.capabilities.contains(.deleting), matchesMetadata(node.item),
              requireEmpty || (baseRevision != nil && node.item.contentHash == baseRevision)
        else { return .rejected(node.item) }
        let path = node.path.joined(separator: "/")
        let operation = UUID().uuidString.lowercased()
        try checkAccess()
        do {
            if node.item.isFolder {
                try await transport.mutateFinderFolder(.init(relativePath: path, folderId: itemId, operationId: operation,
                    baseManifestRevision: manifestRevision, destination: nil, requireEmpty: requireEmpty ? true : nil))
            } else {
                guard let baseRevision else { return .rejected(node.item) }
                let parent = try current.writableParent(node.item.parentIdentifier)
                try await transport.deleteFinderFile(itemId: itemId, path: path, parentId: parent.id,
                    baseRevision: baseRevision, operationId: "finder-" + operation)
            }
        } catch LocalVaultSyncFailure.httpStatus(422) where requireEmpty {
            return .directoryNotEmpty
        } catch LocalVaultSyncFailure.conflict {
            let latest = try await projection().nodes[identifier]
            return latest.map { .rejected($0.item) } ?? .deleted
        } catch LocalVaultSyncFailure.httpStatus(404) {
            let latest = try await projection().nodes[identifier]
            return latest.map { .rejected($0.item) } ?? .deleted
        }
        try checkAccess()
        return .deleted
    }

    private func operationId(for key: [String]) -> String {
        let digest = TextTextStableDigest.sha256(([scope] + key).joined(separator: "\u{0}"))
        let bytes = Array(digest.prefix(16))
        return UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5],
            (bytes[6] & 0x0f) | 0x40, bytes[7], (bytes[8] & 0x3f) | 0x80, bytes[9],
            bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15])).uuidString.lowercased()
    }

    private static func validateName(_ name: String, folder: Bool) throws {
        let reserved = name.range(of: #"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)"#, options: [.regularExpression, .caseInsensitive])
        guard !name.isEmpty, !name.hasPrefix("."), !name.hasSuffix("."), !name.hasSuffix(" "),
              name.utf8.count <= TextTextFilename.maximumComponentUTF8Length, reserved == nil,
              !name.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 || "<>:\\/\"|?*".unicodeScalars.contains($0) }),
              folder ? !name.lowercased().hasSuffix(".textpack") : name.hasSuffix(".textpack")
        else { throw LocalVaultSyncFailure.httpStatus(422) }
    }

    private func checkAccess() throws {
        try Task.checkCancellation()
        try verifyAccess()
    }

    private func file(_ entry: LocalVaultRemoteItem, path: [String], parent: TextTextItemIdentifier, canOrganize: Bool) -> TextTextItem {
        var capabilities: TextTextItemCapabilities = [.reading]
        if entry.canEditContent == true {
            capabilities.insert(.writing)
            if canOrganize, !Self.reservedPath(path), !Self.reservedDocument(path[path.count - 1], itemId: entry.itemId) {
                capabilities.formUnion([.renaming, .reparenting, .deleting])
            }
        }
        return TextTextItem(identifier: .file(handle: scope, id: entry.itemId),
            parentIdentifier: parent, filename: path[path.count - 1],
            isFolder: false, kind: .other("textpack"), typeIdentifier: TextTextItem.textPackTypeIdentifier,
            serverId: entry.itemId, contentHash: entry.revision, documentSize: entry.byteSize ?? 1, creationDate: nil,
            contentModificationDate: nil, capabilities: capabilities,
            representation: .textpack)
    }

    private static func reservedPath(_ path: [String]) -> Bool {
        ["templates", "recovered"].contains(path.first?.lowercased() ?? "")
    }

    private static func reservedDocument(_ name: String, itemId: String) -> Bool {
        name == "Folder page \(itemId).textpack" || name.caseInsensitiveCompare("Folder view.textpack") == .orderedSame
    }

    private static func components(_ path: String) throws -> [String] {
        let parts = path.components(separatedBy: "/")
        guard !parts.contains(where: {
            $0.isEmpty || $0 == "." || $0 == ".." || $0.unicodeScalars.contains { $0.value < 32 || $0 == "\\" }
        })
        else { throw LocalVaultSyncFailure.invalidResponse }
        return parts
    }
}
