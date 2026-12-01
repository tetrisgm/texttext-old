import XCTest
import TextTextWorkspaceCore
@testable import TextTextFileProviderKit
import TextTextSpotlight
@testable import TextTextApp

@MainActor
final class CanonicalWorkspaceSpotlightTests: XCTestCase {
    func testRevokedAndExpiredConnectionsCannotPublishCachedPaths() {
        XCTAssertTrue(LocalVaultConnectionController.permitsSpotlight(outcome: nil))
        XCTAssertTrue(LocalVaultConnectionController.permitsSpotlight(outcome: .success))
        XCTAssertTrue(LocalVaultConnectionController.permitsSpotlight(outcome: .transient))
        for outcome: LocalVaultMirrorScheduleOutcome in [.permission, .authRequired, .stopped] {
            XCTAssertFalse(LocalVaultConnectionController.permitsSpotlight(outcome: outcome))
        }
    }
    private var previousStateBase: URL?
    private let id = "e1111111-1111-4111-8111-111111111111"
    private func root() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        previousStateBase = LocalVaultDeviceState.exchangeConfiguredBase(root.appendingPathComponent("private-state"))
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: "owner")
        try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
        return root
    }
    private func write(_ root: URL, title: String, body: String) throws {
        let document = try BuiltinTextPackDocument.create(title: title, body: body)
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "---\ntextTextId: \"\(id)\"\ntitle: \"\(title)\"\n---\n\n\(body)", documentJSON: document.documentJSON,
            templateJSON: document.templateJSON, assets: [], sourceURL: nil, in: root)
        defer { try? FileManager.default.removeItem(at: package.url) }
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: root)
        defer { try? FileManager.default.removeItem(at: pack) }
        let destination = root.appendingPathComponent("Note.textpack")
        if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
        try FileManager.default.copyItem(at: pack, to: destination)
    }
    private func scope(_ root: URL, identities: [String: String]? = nil, account: String = "owner") -> CanonicalSpotlightScope {
        CanonicalSpotlightScope(root: root, accountId: account, origin: URL(string: "https://texttext.test")!, workspaceId: "workspace", identities: identities ?? ["Note.textpack": id])
    }
    func testReaderUsesVerifiedFileIdentityAndCachesUnchangedArchive() async throws {
        let root = try root(); defer { _ = LocalVaultDeviceState.exchangeConfiguredBase(previousStateBase); try? FileManager.default.removeItem(at: root) }
        try write(root, title: "First", body: "Searchable authored words")
        let reader = CanonicalSpotlightReader(), scope = scope(root)
        let first = await reader.snapshot(scope)
        XCTAssertEqual(first.archiveReads, 1)
        XCTAssertEqual(first.documents.count, 1)
        XCTAssertEqual(first.documents.first?.title, "First")
        XCTAssertEqual(first.documents.first?.textContent, "Searchable authored words")
        XCTAssertEqual(first.documents.first?.kind, "document")
        XCTAssertFalse(first.documents.first?.textContent.contains(id) ?? true)
        let identical = await reader.snapshot(scope)
        XCTAssertEqual(identical.documents, first.documents)
        XCTAssertEqual(identical.archiveReads, 0)
        try write(root, title: "Changed title", body: "Edited authored words")
        let edited = await reader.snapshot(scope)
        XCTAssertEqual(edited.archiveReads, 1)
        XCTAssertEqual(edited.documents.first?.textContent, "Edited authored words")
        XCTAssertEqual(edited.documents.first?.title, "Changed title")
        let foreign = await reader.snapshot(self.scope(root, identities: ["Note.textpack": UUID().uuidString]))
        XCTAssertTrue(foreign.documents.isEmpty)
        let duplicates = await reader.snapshot(self.scope(root, identities: ["Note.textpack": id, "Elsewhere.textpack": id]))
        XCTAssertTrue(duplicates.documents.isEmpty)
        let hidden = await reader.snapshot(self.scope(root, identities: [".texttext/Note.textpack": id]))
        XCTAssertTrue(hidden.documents.isEmpty)
        let wrongOwner = await reader.snapshot(self.scope(root, account: "different-owner"))
        XCTAssertTrue(wrongOwner.documents.isEmpty)
        XCTAssertEqual(wrongOwner.archiveReads, 0)
        let moved = root.appendingPathComponent("Moved")
        try FileManager.default.createDirectory(at: moved, withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: root.appendingPathComponent("Note.textpack"), to: moved.appendingPathComponent("Note.textpack"))
        let renamed = await reader.snapshot(self.scope(root, identities: ["Moved/Note.textpack": id]))
        XCTAssertEqual(renamed.documents.first?.textTextId, id)
        XCTAssertEqual(renamed.documents.first?.relativePath, "Moved/Note.textpack")
        XCTAssertEqual(renamed.documents.first?.title, "Changed title")
    }
    func testPublisherRemovesTrashAndCannotRepopulateAfterRevocation() async throws {
        let root = try root(); defer { _ = LocalVaultDeviceState.exchangeConfiguredBase(previousStateBase); try? FileManager.default.removeItem(at: root) }
        try write(root, title: "One", body: "Private authored words")
        var indexed: [String: WorkspaceSpotlightDocument] = [:], events: [String] = []
        var hold = false, entered = false
        var release: CheckedContinuation<Void, Never>?
        let publisher = CanonicalWorkspaceSpotlight(backend: .init(clear: { indexed.removeAll(); events.append("clear") }, remove: { ids in
            for id in ids { indexed.removeValue(forKey: id) }; events.append("remove")
        }, index: { documents in
            if hold { entered = true; await withCheckedContinuation { release = $0 } }
            for document in documents { indexed[document.textTextId] = document }; events.append("index")
        }))
        publisher.update(scope(root)); await publisher.settle()
        XCTAssertEqual(indexed.count, 1)
        XCTAssertEqual(events, ["clear", "index"])
        events.removeAll()
        publisher.update(scope(root)); await publisher.settle()
        XCTAssertTrue(events.isEmpty, "Identical snapshot must perform zero index writes")
        publisher.update(scope(root, identities: [:])); await publisher.settle()
        XCTAssertTrue(indexed.isEmpty); XCTAssertEqual(events, ["remove"])
        hold = true
        publisher.update(scope(root))
        for _ in 0..<250 { if entered { break }; try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(entered)
        publisher.update(nil)
        release?.resume(); release = nil
        await publisher.settle()
        XCTAssertTrue(indexed.isEmpty)
        XCTAssertEqual(events.suffix(2), ["index", "clear"])
        XCTAssertNil(publisher.lastError)
    }
    func testOwnershipChangeDuringIndexWriteClearsWithoutAnotherWake() async throws {
        let root = try root()
        defer { _ = LocalVaultDeviceState.exchangeConfiguredBase(previousStateBase); try? FileManager.default.removeItem(at: root) }
        try write(root, title: "One", body: "Owned content")
        let marker = LocalVaultDeviceState.directory(root: root).appendingPathComponent(LocalVaultAccountRootOwnership.fileName)
        var indexed = false, clears = 0
        let publisher = CanonicalWorkspaceSpotlight(backend: .init(clear: { indexed = false; clears += 1 }, remove: { _ in }, index: { _ in
            indexed = true
            var owner = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: marker)) as? [String: Any])
            owner["accountId"] = "different-owner"
            try JSONSerialization.data(withJSONObject: owner).write(to: marker, options: .atomic)
        }))
        publisher.update(scope(root)); await publisher.settle()
        XCTAssertFalse(indexed)
        XCTAssertEqual(clears, 2)
        XCTAssertNil(publisher.lastError)
    }

}
