import FileProvider
import UniformTypeIdentifiers
import XCTest
import TextTextFileProviderBridge
import TextTextFileProviderKit
@testable import TextTextFileProviderExtensionCore

final class CanonicalFinderTests: XCTestCase {
    private let itemId = "cfcf13bd-3150-4478-98b7-a945c14f1dde"

    func testSameRevisionKeepsExactBytesAndStaleWriteLeavesReplicaPending() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let initial = try pack(in: root, body: "The initial bytes")
        let edited = try pack(in: root, body: "An independently encoded replacement with different contents.")
        let fixture = CanonicalFinderFixture(id: itemId, data: initial)
        let descriptor = workspace(account: "account-one")
        let scope = try XCTUnwrap(CanonicalFinderWorkspace.domainIdentifier(for: descriptor))
        let provider = makeProvider(scope: scope, descriptor: descriptor, transport: fixture, directory: root)
        let identifier = NSFileProviderItemIdentifier(TextTextItemIdentifier.file(handle: scope, id: itemId))

        let enumerated = try await item(identifier, from: provider)
        XCTAssertEqual(enumerated.documentSize??.intValue, initial.count)
        let (local, fetched) = try await fetch(identifier, from: provider)
        let localBytes = try Data(contentsOf: local)
        // Calibrate the length comparator on an identical pair, then verify
        // both directions of error detection with known mismatches.
        XCTAssertFalse(sizeMismatch(advertised: initial.count, actual: initial.count))
        XCTAssertTrue(sizeMismatch(advertised: initial.count + 1, actual: initial.count))
        XCTAssertTrue(sizeMismatch(advertised: initial.count - 1, actual: initial.count))
        XCTAssertFalse(sizeMismatch(advertised: fetched.documentSize??.intValue, actual: localBytes.count))
        XCTAssertEqual(localBytes, initial)

        let destination = root.appendingPathComponent("finder-write.textpack")
        try edited.write(to: destination)
        let changed = try await modify(fetched, version: fetched.itemVersion!, contents: destination, provider: provider)
        XCTAssertEqual(changed.itemIdentifier, identifier)
        XCTAssertEqual(changed.documentSize??.intValue, edited.count)

        let stale = root.appendingPathComponent("stale-write.textpack")
        let staleBytes = try pack(in: root, body: "A second independent edit made against the original revision.")
        try staleBytes.write(to: stale)
        do {
            _ = try await modify(fetched, version: fetched.itemVersion!, contents: stale, provider: provider)
            XCTFail("A stale Finder edit must remain pending")
        } catch let error as NSError {
            if #available(macOS 26, *) {
                XCTAssertEqual(error.code, NSFileProviderError.localVersionConflictingWithServer.rawValue)
            }
        }
        let (reopened, latestItem) = try await fetch(identifier, from: makeProvider(scope: scope,
            descriptor: descriptor, transport: fixture, directory: root))
        let latestBytes = try Data(contentsOf: reopened)
        XCTAssertEqual(latestBytes, edited)
        XCTAssertEqual(try Data(contentsOf: stale), staleBytes)
        XCTAssertFalse(sizeMismatch(advertised: latestItem.documentSize??.intValue, actual: latestBytes.count))
        // Repeated delivery after a lost response sees the same persisted bytes.
        _ = try await modify(fetched, version: fetched.itemVersion!, contents: destination, provider: provider)
        let writes = await fixture.writes
        XCTAssertEqual(writes, 1)
    }

    func testDomainIsolationAndExpiredHandoffFailClosed() async throws {
        let original = workspace(account: "account-one")
        var refreshed = original
        refreshed.token = "rotated-fixture-token"
        refreshed.name = "Renamed"
        let originalDomain = try XCTUnwrap(CanonicalFinderWorkspace.domainIdentifier(for: original))
        XCTAssertEqual(CanonicalFinderWorkspace.domainIdentifier(for: refreshed), originalDomain)
        let other = workspace(account: "account-two")
        XCTAssertNotEqual(CanonicalFinderWorkspace.domainIdentifier(for: other), originalDomain)
        let fixture = CanonicalFinderFixture(id: itemId, data: Data([0, 1]))
        let provider = makeProvider(scope: originalDomain, descriptor: other, transport: fixture, directory: nil)
        do {
            _ = try await item(NSFileProviderItemIdentifier(TextTextItemIdentifier.file(handle: originalDomain, id: itemId)), from: provider)
            XCTFail("A mismatched handoff must not see vault data")
        } catch let error as NSError {
            XCTAssertEqual(error.code, NSFileProviderError.notAuthenticated.rawValue)
        }
        let reads = await fixture.reads
        XCTAssertEqual(reads, 0)
    }

    func testARestrictedCatalogCannotConfirmThatAnUnseenItemWasDeleted() async throws {
        let fixture = CanonicalFinderFixture(id: itemId, data: Data([0, 1]))
        let scope = "fixture"
        let workspace = CanonicalFinderWorkspace(scope: scope, transport: fixture, verifyAccess: {})
        let hiddenItem = TextTextItemIdentifier.file(handle: scope, id: "separately-shared-item")
        do {
            _ = try await workspace.delete(hiddenItem, baseRevision: nil, recursive: false, matchesMetadata: { _ in true })
            XCTFail("A catalog without structural permission does not certify absence")
        } catch let failure as LocalVaultSyncFailure {
            guard case .httpStatus(403) = failure else { return XCTFail("Unexpected failure: \(failure)") }
        }
    }

    func testStructureRetainsFolderIdentityAndRejectsStaleOrNonrecursiveDeletion() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let descriptor = workspace(account: "account-one")
        let scope = try XCTUnwrap(CanonicalFinderWorkspace.domainIdentifier(for: descriptor))
        let transport = CanonicalStructureFixture()
        let provider = makeProvider(scope: scope, descriptor: descriptor, transport: transport, directory: root)
        let rootItem = try await item(.rootContainer, from: provider)
        XCTAssertTrue(rootItem.capabilities?.contains(.allowsAddingSubItems) == true)

        let newFolder = FinderTemplate(id: "folder-request", name: "Empty", isFolder: true, parent: .rootContainer)
        let folder = try await create(newFolder, provider: provider)
        let replay = try await create(newFolder, provider: provider)
        XCTAssertEqual(replay.itemIdentifier, folder.itemIdentifier)
        let folderCount = await transport.createdFolders
        XCTAssertEqual(folderCount, 1)
        XCTAssertTrue(folder.capabilities?.contains(.allowsRenaming) == true)

        let fileURL = root.appendingPathComponent("input.textpack")
        try pack(in: root, body: "Portable content").write(to: fileURL)
        let newFile = FinderTemplate(id: "file-request", name: "Original.textpack", isFolder: false, parent: folder.itemIdentifier)
        let file = try await create(newFile, contents: fileURL, provider: provider)
        XCTAssertEqual(file.parentItemIdentifier, folder.itemIdentifier)
        XCTAssertTrue(file.capabilities?.contains(.allowsDeleting) == true)

        let freshFolder = try await item(folder.itemIdentifier, from: provider)
        let renamedFolder = FinderTemplate(id: folder.itemIdentifier.rawValue, name: "Renamed", isFolder: true, parent: .rootContainer)
        let renamed = try await modify(renamedFolder, version: freshFolder.itemVersion!, fields: .filename, provider: provider)
        XCTAssertEqual(renamed.itemIdentifier, folder.itemIdentifier)
        let afterRename = try await item(file.itemIdentifier, from: provider)
        XCTAssertEqual(afterRename.parentItemIdentifier, renamed.itemIdentifier)

        do {
            try await delete(folder.itemIdentifier, version: freshFolder.itemVersion!, provider: provider)
            XCTFail("A stale structural version must not delete the renamed folder")
        } catch let error as NSError {
            XCTAssertEqual(error.code, NSFileProviderError.deletionRejected.rawValue)
        }
        do {
            try await delete(renamed.itemIdentifier, version: renamed.itemVersion!, provider: provider)
            XCTFail("An ordinary delete must not remove a nonempty folder")
        } catch let error as NSError {
            XCTAssertEqual(error.code, NSFileProviderError.directoryNotEmpty.rawValue)
        }

        let relocatedFile = FinderTemplate(id: file.itemIdentifier.rawValue, name: "Moved.textpack", isFolder: false, parent: .rootContainer)
        let moved = try await modify(relocatedFile, version: afterRename.itemVersion!, fields: [.filename, .parentItemIdentifier], provider: provider)
        XCTAssertEqual(moved.itemIdentifier, file.itemIdentifier)
        XCTAssertEqual(moved.parentItemIdentifier, .rootContainer)
        XCTAssertEqual(moved.filename, "Moved.textpack")
        try await delete(moved.itemIdentifier, version: moved.itemVersion!, provider: provider)
        try await delete(moved.itemIdentifier, version: moved.itemVersion!, provider: provider)
        let latestFolder = try await item(renamed.itemIdentifier, from: provider)
        try await delete(latestFolder.itemIdentifier, version: latestFolder.itemVersion!, provider: provider)
        let deletedCount = await transport.deletedFiles
        XCTAssertEqual(deletedCount, 1)
    }

    private func sizeMismatch(advertised: Int?, actual: Int) -> Bool { advertised != actual }

    private func workspace(account: String) -> FileProviderWorkspace {
        .init(name: "Fixture", handle: "291debad-a7af-477c-ab82-d3e2739a27be", origin: "https://example.test",
            token: "fixture", accountId: account)
    }

    private func makeProvider(scope: String, descriptor: FileProviderWorkspace?, transport: any LocalVaultSyncTransport,
                              directory: URL?) -> FileProviderExtension {
        let domain = NSFileProviderDomain(identifier: NSFileProviderDomainIdentifier(rawValue: scope), displayName: "Fixture")
        return FileProviderExtension(domain: domain, apiFactory: { _ in
            XCTFail("Canonical calls must never use the legacy transport")
            return nil
        }, temporaryDirectoryProvider: { directory }, canonicalCacheDirectory: directory,
            canonicalDescriptorProvider: { descriptor }, canonicalTransportFactory: { _ in transport })
    }

    private func pack(in root: URL, body: String) throws -> Data {
        let scratch = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        let document = try BuiltinTextPackDocument.create(title: "Fixture", body: body)
        let bundle = try TextTextTextBundlePackage.materialize(
            canonicalMarkdown: "---\ntextTextId: \"\(itemId)\"\n---\n\n\(body)",
            documentJSON: document.documentJSON, templateJSON: document.templateJSON, assets: [], sourceURL: nil, in: scratch)
        return try Data(contentsOf: TextTextTextBundlePackage.zipToTextPack(packageURL: bundle.url, in: scratch))
    }

    private func item(_ id: NSFileProviderItemIdentifier, from provider: FileProviderExtension) async throws -> NSFileProviderItem {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.item(for: id, request: NSFileProviderRequest()) { item, error in
                if let error { continuation.resume(throwing: error) }
                else if let item { continuation.resume(returning: item) }
                else { continuation.resume(throwing: CocoaError(.fileNoSuchFile)) }
            }
        }
    }

    private func fetch(_ id: NSFileProviderItemIdentifier, from provider: FileProviderExtension) async throws -> (URL, NSFileProviderItem) {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.fetchContents(for: id, version: nil, request: NSFileProviderRequest()) { url, item, error in
                if let error { continuation.resume(throwing: error) }
                else if let url, let item { continuation.resume(returning: (url, item)) }
                else { continuation.resume(throwing: CocoaError(.fileNoSuchFile)) }
            }
        }
    }

    private func modify(_ item: NSFileProviderItem, version: NSFileProviderItemVersion,
                        fields: NSFileProviderItemFields = .contents, contents: URL? = nil,
                        provider: FileProviderExtension) async throws -> NSFileProviderItem {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.modifyItem(item, baseVersion: version, changedFields: fields, contents: contents,
                request: NSFileProviderRequest()) { updated, pending, shouldFetch, error in
                if let error {
                    XCTAssertEqual(pending, fields)
                    continuation.resume(throwing: error)
                } else if let updated {
                    XCTAssertTrue(pending.isEmpty)
                    XCTAssertFalse(shouldFetch)
                    continuation.resume(returning: updated)
                } else { continuation.resume(throwing: CocoaError(.fileWriteUnknown)) }
            }
        }
    }

    private func create(_ template: NSFileProviderItem, contents: URL? = nil,
                        provider: FileProviderExtension) async throws -> NSFileProviderItem {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.createItem(basedOn: template, fields: [.filename, .parentItemIdentifier], contents: contents,
                request: NSFileProviderRequest()) { item, pending, shouldFetch, error in
                if let error { continuation.resume(throwing: error) }
                else if let item {
                    XCTAssertTrue(pending.isEmpty)
                    XCTAssertFalse(shouldFetch)
                    continuation.resume(returning: item)
                } else { continuation.resume(throwing: CocoaError(.fileWriteUnknown)) }
            }
        }
    }

    private func delete(_ identifier: NSFileProviderItemIdentifier, version: NSFileProviderItemVersion,
                        provider: FileProviderExtension) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            _ = provider.deleteItem(identifier: identifier, baseVersion: version, request: NSFileProviderRequest()) { error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume() }
            }
        }
    }
}

private final class FinderTemplate: NSObject, NSFileProviderItem {
    let itemIdentifier: NSFileProviderItemIdentifier
    let parentItemIdentifier: NSFileProviderItemIdentifier
    let filename: String
    let contentType: UTType

    init(id: String, name: String, isFolder: Bool, parent: NSFileProviderItemIdentifier) {
        itemIdentifier = .init(rawValue: id)
        parentItemIdentifier = parent
        filename = name
        contentType = isFolder ? .folder : .zip
    }
}

private actor CanonicalStructureFixture: LocalVaultSyncTransport {
    private let folderId = "folder_53ba4f4c-bc28-4521-8e32-df58fc8fc6e5"
    private var folderPath: String?
    private var file: LocalVaultRemoteItem?
    private var version = 0
    private var creationOperation: String?
    var createdFolders = 0
    var deletedFiles = 0

    private var revision: String { TextTextStableDigest.sha256Hex(String(version)) }
    func manifest() async throws -> [LocalVaultRemoteItem] { file.map { [$0] } ?? [] }
    func finderCatalog() async throws -> LocalVaultFinderCatalog {
        .init(items: try await manifest(), folders: folderPath.map { [$0] } ?? [],
              identities: folderPath.map { [.init(relativePath: $0, itemId: folderId)] } ?? [],
              structureRevision: revision)
    }
    func createFinderFolder(path: String, parentId: String?, operationId: String) async throws -> String {
        if operationId == creationOperation { return folderId }
        guard folderPath == nil, parentId == nil else { throw LocalVaultSyncFailure.conflict }
        XCTAssertNotNil(UUID(uuidString: operationId))
        creationOperation = operationId
        folderPath = path
        createdFolders += 1
        version += 1
        return folderId
    }
    func mutateFinderFolder(_ command: LocalVaultFinderFolderMutation) async throws {
        guard let folderPath, command.folderId == folderId, command.relativePath == folderPath,
              command.baseManifestRevision == revision else { throw LocalVaultSyncFailure.conflict }
        if let destination = command.destination {
            if let file, file.relativePath.hasPrefix(folderPath + "/") {
                self.file = .init(itemId: file.itemId, relativePath: destination + file.relativePath.dropFirst(folderPath.count),
                                  revision: file.revision, canEditContent: true, byteSize: file.byteSize)
            }
            self.folderPath = destination
        } else {
            if command.requireEmpty == true && file?.relativePath.hasPrefix(folderPath + "/") == true {
                throw LocalVaultSyncFailure.httpStatus(422)
            }
            self.folderPath = nil
        }
        version += 1
    }
    func createFinderFile(itemId: String, path: String, parentId: String?, data: Data, operationId: String) async throws -> String {
        XCTAssertEqual(parentId, folderId)
        let hash = TextTextStableDigest.sha256Hex(data)
        file = .init(itemId: itemId, relativePath: path, revision: hash, canEditContent: true, byteSize: data.count)
        version += 1
        return hash
    }
    func moveFinderFile(itemId: String, from: String, to: String, parentId: String?, baseRevision: String, operationId: String) async throws -> String {
        XCTAssertNil(parentId)
        guard let file, file.itemId == itemId, file.relativePath == from, file.revision == baseRevision else { throw LocalVaultSyncFailure.conflict }
        self.file = .init(itemId: itemId, relativePath: to, revision: baseRevision, canEditContent: true, byteSize: file.byteSize)
        version += 1
        return baseRevision
    }
    func deleteFinderFile(itemId: String, path: String, parentId: String?, baseRevision: String, operationId: String) async throws {
        XCTAssertNil(parentId)
        guard let file, file.itemId == itemId, file.relativePath == path, file.revision == baseRevision else { throw LocalVaultSyncFailure.conflict }
        self.file = nil
        deletedFiles += 1
        version += 1
    }
    func download(itemId: String) async throws -> LocalVaultRemotePack { throw LocalVaultSyncFailure.invalidResponse }
    func upload(itemId: String, path: String, data: Data, baseRevision: String?, operationId: String, nativeEditor: Bool) async throws -> String { throw LocalVaultSyncFailure.invalidResponse }
    func rename(itemId: String, from: String, to: String, baseRevision: String, operationId: String) async throws -> String { throw LocalVaultSyncFailure.invalidResponse }
    func delete(itemId: String, path: String, baseRevision: String, operationId: String) async throws { throw LocalVaultSyncFailure.invalidResponse }
}

private actor CanonicalFinderFixture: LocalVaultSyncTransport {
    let id: String
    let path = "Notes/Fixture.textpack"
    var data: Data
    var reads = 0
    var writes = 0

    init(id: String, data: Data) { self.id = id; self.data = data }

    func manifest() async throws -> [LocalVaultRemoteItem] {
        reads += 1
        return [.init(itemId: id, relativePath: path, revision: TextTextStableDigest.sha256Hex(data),
            canEditContent: true, byteSize: data.count)]
    }

    func download(itemId: String) async throws -> LocalVaultRemotePack {
        .init(data: data, relativePath: path, revision: TextTextStableDigest.sha256Hex(data))
    }

    func upload(itemId: String, path: String, data: Data, baseRevision: String?,
                operationId: String, nativeEditor: Bool) async throws -> String {
        guard baseRevision == TextTextStableDigest.sha256Hex(self.data) else { throw LocalVaultSyncFailure.conflict }
        XCTAssertEqual(self.id, itemId)
        XCTAssertEqual(self.path, path)
        XCTAssertTrue(operationId.hasPrefix("finder-"))
        XCTAssertFalse(nativeEditor)
        writes += 1
        self.data = data
        return TextTextStableDigest.sha256Hex(data)
    }

    func rename(itemId: String, from: String, to: String, baseRevision: String, operationId: String) async throws -> String {
        throw LocalVaultSyncFailure.invalidResponse
    }
    func delete(itemId: String, path: String, baseRevision: String, operationId: String) async throws {
        throw LocalVaultSyncFailure.invalidResponse
    }
}
