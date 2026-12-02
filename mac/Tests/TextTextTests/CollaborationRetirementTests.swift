import XCTest
import TextTextSyncTestSupport
import TextTextFileProviderKit
@testable import TextTextApp

@MainActor
final class CollaborationRetirementTests: XCTestCase {
    func testQueuedOpenOwnsItsItemUntilTheAttemptFinishes() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let item = UUID().uuidString.lowercased()
        let relay = LocalVaultCollaboration()
        let finished = expectation(description: "isolated open refusal")
        relay.start(id: "pending", method: "collaborationOpen", params: ["itemId": item, "path": "Note.textpack", "hash": String(repeating: "a", count: 64)], root: root) { result in
            if case .success = result { XCTFail("The fixture has no engine to open") }
            finished.fulfill()
        }
        XCTAssertTrue(relay.ownsSharedItem(itemId: item))
        XCTAssertFalse(relay.ownsSharedItem(itemId: UUID().uuidString.lowercased()))
        await fulfillment(of: [finished], timeout: 3)
        XCTAssertFalse(relay.ownsSharedItem(itemId: item))
        await relay.retireAndWait()
    }
    func testQueuedBackgroundOpenOwnsTheLeaseWithoutClaimingWindowFocus() async {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let relay = LocalVaultCollaboration()
        let finished = expectation(description: "isolated background open refusal")
        relay.start(id: "background", method: "collaborationOpen", params: [
            "itemId": "pending-item", "path": "Note.textpack", "hash": String(repeating: "a", count: 64), "backgroundReplay": true
        ], root: root) { _ in finished.fulfill() }
        XCTAssertTrue(relay.ownsSharedItem(itemId: "pending-item"))
        XCTAssertFalse(relay.ownsSharedItem(itemId: "pending-item", includeBackground: false))
        await fulfillment(of: [finished], timeout: 3)
        XCTAssertFalse(relay.ownsSharedItem(itemId: "pending-item"))
        await relay.retireAndWait()
    }
    func testRetirementAwaitsPreviouslyCanceledSessionRelease() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: LocalVaultDeviceState.directory(root: root))
            try? FileManager.default.removeItem(at: root)
        }
        let item = UUID().uuidString.lowercased(), path = "Note.textpack"
        let document = try BuiltinTextPackDocument.create(title: "Retirement", body: "Keep exact source")
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "---\ntextTextId: \"\(item)\"\n---\n\nKeep exact source",
            documentJSON: document.documentJSON, templateJSON: document.templateJSON, assets: [], sourceURL: nil, in: root)
        let archive = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: root)
        try FileManager.default.moveItem(at: archive, to: root.appendingPathComponent(path))
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        let engine = try makeTestSync(root: root, binding: binding, transport: RetirementTransport())
        _ = try await engine.sync()
        let file = try LocalVaultDocumentStore(root: root).read(path: path)
        let bytes = try Data(contentsOf: root.appendingPathComponent(path))
        var releases = 0
        let relay = LocalVaultCollaboration(engine: { engine }, didRelease: { releases += 1 })
        let opened: [String: Any]? = try await withCheckedThrowingContinuation { continuation in
            relay.start(id: "open", method: "collaborationOpen", params: ["itemId": item, "path": path, "hash": file.hash], root: root) {
                continuation.resume(with: $0)
            }
        }
        XCTAssertNotNil(opened?["sessionToken"])
        relay.cancelAll()
        await relay.retireAndWait()
        XCTAssertEqual(releases, 1, "Retirement must await cleanup started by cancelAll before the shared owner can stop")
        let competitor = try makeTestSync(root: root, binding: binding, transport: RetirementTransport())
        let next = try await competitor.beginSharedEditing(itemId: item, path: path, expectedHash: file.hash)
        try await competitor.endSharedEditing(sessionToken: next.sessionToken, itemId: item)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), bytes)
        await relay.retireAndWait()
        XCTAssertEqual(releases, 1)
    }
}

private actor RetirementTransport: LocalVaultSyncTransport {
    func manifest() async throws -> [LocalVaultRemoteItem] { [] }
    func upload(itemId: String, path: String, data: Data, baseRevision: String?, operationId: String, nativeEditor: Bool) async throws -> String { TextTextStableDigest.sha256Hex(data) }
    func download(itemId: String) async throws -> LocalVaultRemotePack { throw LocalVaultSyncFailure.invalidResponse }
    func rename(itemId: String, from: String, to: String, baseRevision: String, operationId: String) async throws -> String { throw LocalVaultSyncFailure.invalidResponse }
    func delete(itemId: String, path: String, baseRevision: String, operationId: String) async throws { throw LocalVaultSyncFailure.invalidResponse }
}
