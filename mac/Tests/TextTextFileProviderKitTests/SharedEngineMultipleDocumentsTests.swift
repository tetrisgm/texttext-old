import TextTextSyncTestSupport
import XCTest
import ZIPFoundation
import TextTextWorkspaceCore
@testable import TextTextFileProviderKit

final class SharedEngineMultipleDocumentsTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: LocalVaultDeviceState.directory(root: root.standardizedFileURL.resolvingSymlinksInPath()))
        try? FileManager.default.removeItem(at: root)
    }

    private func fixture(id: String, path: String, title: String, asset: Data) throws -> LocalVaultDocumentStore.Document {
        let document = try BuiltinTextPackDocument.create(title: title, body: "Original \(title)")
        let markdown = "---\ntextTextId: \"\(id)\"\ntitle: \"\(title)\"\n---\n\nOriginal \(title)"
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: markdown,
            documentJSON: document.documentJSON, templateJSON: document.templateJSON,
            assets: [.init(filename: "same-name.bin", data: asset, remoteURL: "assets/same-name.bin")],
            sourceURL: nil, in: root)
        let archive = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: root)
        let destination = root.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: archive, to: destination)
        try FileManager.default.removeItem(at: archive)
        return try LocalVaultDocumentStore(root: root).read(path: path)
    }

    private func materialize(engine: LocalVaultSync, session: LocalVaultSharedSession,
        itemId: String, path: String, original: LocalVaultDocumentStore.Document,
        expected: LocalVaultDocumentStore.Document, generation: UInt64, body: String) async throws -> LocalVaultSharedMaterialization {
        var json = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(try XCTUnwrap(expected.contents.documentJSON).utf8)) as? [String: Any])
        var content = try XCTUnwrap(json["content"] as? [String: Any])
        content["body"] = body; json["content"] = content
        let title = try XCTUnwrap(content["title"] as? String)
        let markdown = "---\ntextTextId: \"\(itemId)\"\ntitle: \"\(title)\"\n---\n\n\(body)"
        let journal: [String: Any] = ["version": 1, "journalGeneration": generation,
            "epoch": 1, "seq": 0, "revision": original.hash, "relativePath": path,
            "update": "AQ==", "pending": ["AQ=="], "batch": NSNull()]
        return try await engine.materializeSharedEditing(sessionToken: session.sessionToken, itemId: itemId,
            expectedHash: expected.hash, epoch: 1, seq: 0, acknowledgedRevision: original.hash,
            journalGeneration: generation,
            journal: String(decoding: try JSONSerialization.data(withJSONObject: journal), as: UTF8.self),
            pending: true, markdown: markdown,
            documentJSON: String(decoding: try JSONSerialization.data(withJSONObject: json), as: UTF8.self))
    }

    func testOneEngineDurablyEditsTwoItemsAndClosingOneKeepsTheOtherLease() async throws {
        let idA = "a1111111-1111-4111-8111-111111111111", idB = "b2222222-2222-4222-8222-222222222222"
        let pathA = "First/Note.textpack", pathB = "Second/Note.textpack"
        let assetA = Data([1, 2, 3]), assetB = Data([9, 8, 7])
        let originalA = try fixture(id: idA, path: pathA, title: "First", asset: assetA)
        let originalB = try fixture(id: idB, path: pathB, title: "Second", asset: assetB)
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        let transport = MultipleDocumentTransport()
        let engine = try makeTestSync(root: root, binding: binding, transport: transport)
        let initial = try await engine.sync()
        XCTAssertEqual(initial.uploaded, 2)
        // Both sessions intentionally share this exact actor, rather than two
        // actors whose workspace-writer leases should exclude one another.
        let sessionA = try await engine.beginSharedEditing(itemId: idA, path: pathA, expectedHash: originalA.hash)
        let sessionB = try await engine.beginSharedEditing(itemId: idB, path: pathB, expectedHash: originalB.hash)
        XCTAssertNotEqual(sessionA.sessionToken, sessionB.sessionToken)
        do {
            _ = try await engine.beginSharedEditing(itemId: idA, path: pathA, expectedHash: originalA.hash)
            XCTFail("A second editor displaced the same item's active session")
        } catch LocalVaultSyncFailure.busy { }

        async let first = materialize(engine: engine, session: sessionA, itemId: idA, path: pathA,
            original: originalA, expected: originalA, generation: 1, body: "Durable first edit")
        async let second = materialize(engine: engine, session: sessionB, itemId: idB, path: pathB,
            original: originalB, expected: originalB, generation: 1, body: "Durable second edit")
        let (savedA, savedB) = try await (first, second)
        let store = LocalVaultDocumentStore(root: root)
        XCTAssertEqual(try store.read(path: pathA).hash, savedA.document.hash)
        XCTAssertEqual(try store.read(path: pathB).hash, savedB.document.hash)
        let checkpointA = try await engine.readSharedCheckpoint(itemId: idA)
        let checkpointB = try await engine.readSharedCheckpoint(itemId: idB)
        XCTAssertEqual(checkpointA?.projectedHash, savedA.document.hash)
        XCTAssertEqual(checkpointB?.projectedHash, savedB.document.hash)
        XCTAssertEqual(checkpointA?.acknowledgedRevision, originalA.hash)
        XCTAssertEqual(checkpointB?.acknowledgedRevision, originalB.hash)
        XCTAssertTrue(checkpointA?.pending == true)
        XCTAssertTrue(checkpointB?.pending == true)

        try await engine.endSharedEditing(sessionToken: sessionA.sessionToken, itemId: idA)
        let competing = try makeTestSync(root: root, binding: binding, transport: transport)
        do {
            _ = try await competing.beginSharedEditing(itemId: idB, path: pathB, expectedHash: savedB.document.hash)
            XCTFail("Closing A released the workspace or B's document lease")
        } catch LocalVaultSyncFailure.busy { }
        let nextB = try await materialize(engine: engine, session: sessionB, itemId: idB, path: pathB,
            original: originalB, expected: savedB.document, generation: 2, body: "Second edit after first window closed")
        let diskA = try store.read(path: pathA), diskB = try store.read(path: pathB)
        XCTAssertEqual(diskA.hash, savedA.document.hash)
        XCTAssertEqual(diskB.hash, nextB.document.hash)
        XCTAssertTrue(diskA.contents.markdown.contains(idA))
        XCTAssertTrue(diskB.contents.markdown.contains(idB))
        XCTAssertFalse(diskA.contents.markdown.contains(idB))
        XCTAssertFalse(diskB.contents.markdown.contains(idA))
        XCTAssertTrue(diskB.contents.markdown.contains("Second edit after first window closed"))
        XCTAssertEqual(diskA.contents.assets.first?.data, assetA)
        XCTAssertEqual(diskB.contents.assets.first?.data, assetB)
        let protectedPass = try await engine.sync()
        XCTAssertEqual(protectedPass.uploaded, 0, "Pending shared projections must not become full-pack uploads")
        let uploads = await transport.uploadCount()
        XCTAssertEqual(uploads, 2)
        let reopenedA = try await engine.beginSharedEditing(itemId: idA, path: pathA, expectedHash: savedA.document.hash)
        XCTAssertNotEqual(reopenedA.sessionToken, sessionA.sessionToken)
        XCTAssertEqual(reopenedA.checkpoint?.journal, checkpointA?.journal)
        do {
            try await engine.endSharedEditing(sessionToken: sessionA.sessionToken, itemId: idA)
            XCTFail("A stale close ended the replacement session")
        } catch LocalVaultSharedFailure.staleSession { }
        try await engine.endSharedEditing(sessionToken: reopenedA.sessionToken, itemId: idA)
        try await engine.endSharedEditing(sessionToken: sessionB.sessionToken, itemId: idB)
    }
}

private actor MultipleDocumentTransport: LocalVaultSyncTransport {
    private var items: [String: LocalVaultRemoteItem] = [:]
    private var bytes: [String: Data] = [:]
    private var uploads = 0
    func uploadCount() -> Int { uploads }
    func manifest() async throws -> [LocalVaultRemoteItem] { Array(items.values) }
    func download(itemId: String) async throws -> LocalVaultRemotePack {
        guard let item = items[itemId], let data = bytes[itemId] else { throw LocalVaultSyncFailure.invalidResponse }
        return .init(data: data, relativePath: item.relativePath, revision: item.revision)
    }
    func binaryManifest(itemId: String) async throws -> LocalVaultBinaryManifest {
        guard let item = items[itemId], let data = bytes[itemId] else { throw LocalVaultSyncFailure.invalidResponse }
        let archive = try Archive(data: data, accessMode: .read)
        var entries: [LocalVaultBinaryManifest.Entry] = []
        for entry in archive where entry.path.contains("assets/") && !entry.path.hasSuffix("/") {
            var value = Data(); _ = try archive.extract(entry) { value.append($0) }
            let parts = entry.path.split(separator: "/")
            guard let index = parts.firstIndex(of: "assets") else { continue }
            entries.append(.init(path: parts[index...].joined(separator: "/"), sha256: TextTextStableDigest.sha256Hex(value), size: value.count))
        }
        return .init(revision: item.revision, entries: entries)
    }
    func binaryRead(itemId: String, entryPath: String) async throws -> Data {
        guard let data = bytes[itemId] else { throw LocalVaultSyncFailure.invalidResponse }
        let archive = try Archive(data: data, accessMode: .read)
        let matches = archive.filter { $0.path == entryPath || $0.path.hasSuffix("/" + entryPath) }
        guard matches.count == 1 else { throw LocalVaultSyncFailure.invalidResponse }
        var value = Data(); _ = try archive.extract(matches[0]) { value.append($0) }
        return value
    }
    func upload(itemId: String, path: String, data: Data, baseRevision: String?, operationId: String, nativeEditor: Bool) async throws -> String {
        let revision = TextTextStableDigest.sha256Hex(data)
        items[itemId] = .init(itemId: itemId, relativePath: path, revision: revision)
        bytes[itemId] = data; uploads += 1
        return revision
    }
    func rename(itemId: String, from: String, to: String, baseRevision: String, operationId: String) async throws -> String {
        throw LocalVaultSyncFailure.invalidResponse
    }
    func delete(itemId: String, path: String, baseRevision: String, operationId: String) async throws {
        throw LocalVaultSyncFailure.invalidResponse
    }
}
