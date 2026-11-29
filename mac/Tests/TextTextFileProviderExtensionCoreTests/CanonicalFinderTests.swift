import FileProvider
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

    private func sizeMismatch(advertised: Int?, actual: Int) -> Bool { advertised != actual }

    private func workspace(account: String) -> FileProviderWorkspace {
        .init(name: "Fixture", handle: "291debad-a7af-477c-ab82-d3e2739a27be", origin: "https://example.test",
            token: "fixture", accountId: account)
    }

    private func makeProvider(scope: String, descriptor: FileProviderWorkspace?, transport: CanonicalFinderFixture,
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

    private func modify(_ item: NSFileProviderItem, version: NSFileProviderItemVersion, contents: URL,
                        provider: FileProviderExtension) async throws -> NSFileProviderItem {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.modifyItem(item, baseVersion: version, changedFields: .contents, contents: contents,
                request: NSFileProviderRequest()) { updated, pending, shouldFetch, error in
                if let error {
                    XCTAssertEqual(pending, .contents)
                    continuation.resume(throwing: error)
                } else if let updated {
                    XCTAssertTrue(pending.isEmpty)
                    XCTAssertFalse(shouldFetch)
                    continuation.resume(returning: updated)
                } else { continuation.resume(throwing: CocoaError(.fileWriteUnknown)) }
            }
        }
    }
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
