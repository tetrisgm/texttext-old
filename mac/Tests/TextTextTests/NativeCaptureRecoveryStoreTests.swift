import Foundation
import Darwin
import XCTest
@testable import TextTextApp

@MainActor
final class NativeCaptureRecoveryStoreTests: XCTestCase {
    private var base: URL!
    private var root: URL!
    private var privateBase: URL!
    private var windowID = UUID()
    override func setUpWithError() throws {
        base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        root = base.appendingPathComponent("Workspace"); privateBase = base.appendingPathComponent("Private")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        windowID = UUID()
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: base) }
    private func store(window: UUID? = nil, principal: String = "fixture-origin/account-a", maximumRecords: Int = 128,
                       hook: (@Sendable (NativeCaptureRecoveryStore.PublicationStage) throws -> Void)? = nil) throws -> NativeCaptureRecoveryStore {
        try NativeCaptureRecoveryStore(scope: .init(root: root, principal: principal, windowID: window ?? windowID),
            baseDirectory: privateBase, maximumRecords: maximumRecords, publicationHook: hook)
    }
    private func snapshot(_ text: String = "Raw capture", title: String = "Title", mode: String = "mixed") -> NativeCaptureRecoveryStore.Snapshot {
        .init(text: text, title: title, mode: mode, folder: "Research/Nested", look: .init(path: "Designs/Bookmark.textpack", hash: String(repeating: "a", count: 64)))
    }
    private func file(_ record: NativeCaptureRecoveryStore.Record, in store: NativeCaptureRecoveryStore) -> URL {
        store.directory.appendingPathComponent(record.id.uuidString.lowercased() + ".json")
    }

    func testRawRoundTripAndBeginRetryRemainPrivateAndRecoveryOnly() throws {
        let store = try store(), raw = "  café\ne\u{301}\r\n👩🏽‍💻\0  "
        let first = try store.begin(snapshot(raw)), retry = try store.begin(snapshot(raw))
        XCTAssertEqual(first.id, retry.id)
        let read = try store.read(id: first.id)
        XCTAssertEqual(Data(read.snapshot.text.utf8), Data(raw.utf8))
        XCTAssertEqual(try store.list().count, 1)
        XCTAssertFalse(store.directory.path.hasPrefix(root.path + "/"))
        let directoryMode = try FileManager.default.attributesOfItem(atPath: store.directory.path)[.posixPermissions] as? NSNumber
        let fileMode = try FileManager.default.attributesOfItem(atPath: file(first, in: store).path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(directoryMode?.intValue, 0o700); XCTAssertEqual(fileMode?.intValue, 0o600)
        let wire = try JSONSerialization.jsonObject(with: JSONEncoder().encode(read)) as? [String: Any]
        XCTAssertEqual(wire?["recoveryOnly"] as? Bool, true)
        XCTAssertFalse(LocalVaultWindowController.nativeFlushDecision(wire).acknowledged)
        let anotherPrincipal = try self.store(principal: "fixture-origin/account-b")
        XCTAssertEqual(try anotherPrincipal.list(allWindows: true).count, 0)
        XCTAssertThrowsError(try anotherPrincipal.read(id: first.id))
    }

    func testOrderedCheckpointsDeduplicateLostRepliesAndRejectStaleMutation() throws {
        let store = try store(), first = try store.begin(snapshot())
        let updated = snapshot("Later exact bytes", title: "New title")
        let second = try store.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: updated)
        let retry = try store.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: updated)
        XCTAssertEqual(second, retry)
        let bytes = try Data(contentsOf: file(second, in: store))
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: 2, expectedHash: first.hash, snapshot: snapshot("stale")))
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: 3, expectedHash: second.hash, snapshot: snapshot("skipped")))
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: 1, expectedHash: second.hash, snapshot: snapshot("collision")))
        XCTAssertThrowsError(try store.discard(id: first.id, sequence: 0, hash: first.hash))
        XCTAssertEqual(try Data(contentsOf: file(second, in: store)), bytes)
        try store.discard(id: second.id, sequence: second.sequence, hash: second.hash)
        try store.discard(id: second.id, sequence: second.sequence, hash: second.hash)
        XCTAssertEqual(try store.list().count, 0)
    }

    func testUnicodeNormalizationIsNotAnExactSnapshotRetry() throws {
        let store = try store(), first = try store.begin(snapshot("é"))
        XCTAssertThrowsError(try store.begin(snapshot("e\u{301}")))
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: 0, expectedHash: first.hash, snapshot: snapshot("e\u{301}")))
        let second = try store.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: snapshot("e\u{301}"))
        XCTAssertNotEqual(second.hash, first.hash)
        XCTAssertEqual(Data(second.snapshot.text.utf8), Data("e\u{301}".utf8))
    }

    func testExplicitClaimAdvancesCASAndCreatedReceiptRetriesKeepStableIdentity() throws {
        let firstStore = try store(), first = try firstStore.begin(snapshot())
        let newWindow = UUID(), secondStore = try store(window: newWindow)
        XCTAssertEqual(try secondStore.list().count, 0)
        XCTAssertEqual(try secondStore.list(allWindows: true).map(\.id), [first.id])
        XCTAssertThrowsError(try secondStore.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: snapshot("wrong window")))
        let claimed = try secondStore.claim(id: first.id, sequence: first.sequence, hash: first.hash)
        XCTAssertEqual(claimed.windowID, newWindow); XCTAssertEqual(claimed.sequence, 1)
        XCTAssertEqual(try secondStore.claim(id: first.id, sequence: first.sequence, hash: first.hash), claimed)
        XCTAssertThrowsError(try firstStore.claim(id: first.id, sequence: first.sequence, hash: first.hash))
        let receipt = NativeCaptureRecoveryStore.CreatedReceipt(itemId: first.id.uuidString.lowercased(), path: "Research/Created.textpack", fileHash: String(repeating: "b", count: 64))
        let created = try secondStore.markCreated(id: claimed.id, sequence: claimed.sequence, hash: claimed.hash, receipt: receipt)
        XCTAssertEqual(try secondStore.markCreated(id: claimed.id, sequence: claimed.sequence, hash: claimed.hash, receipt: receipt), created)
        XCTAssertEqual(created.hash, claimed.hash)
        XCTAssertThrowsError(try secondStore.checkpoint(id: claimed.id, sequence: 2, expectedHash: claimed.hash, snapshot: snapshot("after create")))
        let replacement = try secondStore.begin(snapshot("Another capture"))
        XCTAssertNotEqual(replacement.id, created.id)
    }

    private enum InjectedFailure: Error { case publication }
    func testPublicationFailuresKeepPreviousBytesAndLostBeginReplyReusesRecord() throws {
        let stable = try store(), first = try stable.begin(snapshot())
        let original = try Data(contentsOf: file(first, in: stable))
        let before = try store { stage in if stage == .beforePublish { throw InjectedFailure.publication } }
        XCTAssertThrowsError(try before.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: snapshot("not committed")))
        XCTAssertEqual(try Data(contentsOf: file(first, in: stable)), original)
        try stable.discard(id: first.id, sequence: first.sequence, hash: first.hash)
        let after = try store { stage in if stage == .afterPublish { throw InjectedFailure.publication } }
        XCTAssertThrowsError(try after.begin(snapshot("published without reply")))
        let retained = try XCTUnwrap(stable.list().first)
        let retried = try stable.begin(snapshot("published without reply"))
        XCTAssertEqual(retried.id, retained.id)
        let names = try FileManager.default.contentsOfDirectory(atPath: stable.directory.path)
        XCTAssertFalse(names.contains(where: { $0.hasSuffix(".tmp") }))
    }

    func testFutureSchemaAndSymlinkArePreservedAndRootReplacementIsRejected() throws {
        let filesystemScope = try NativeCaptureRecoveryStore.Scope(root: URL(fileURLWithPath: "/"), principal: "fixture", windowID: windowID)
        XCTAssertThrowsError(try NativeCaptureRecoveryStore(scope: filesystemScope, baseDirectory: privateBase))
        let store = try store(), first = try store.begin(snapshot()), location = file(first, in: store)
        var json = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: location)) as? [String: Any])
        json["version"] = 99
        let future = try JSONSerialization.data(withJSONObject: json)
        try future.write(to: location)
        XCTAssertThrowsError(try store.read(id: first.id)); XCTAssertThrowsError(try store.begin(snapshot("other")))
        XCTAssertEqual(try Data(contentsOf: location), future)
        try FileManager.default.removeItem(at: location)
        let sentinel = base.appendingPathComponent("sentinel.json")
        try Data("external original".utf8).write(to: sentinel)
        try FileManager.default.createSymbolicLink(at: location, withDestinationURL: sentinel)
        XCTAssertThrowsError(try store.read(id: first.id)); XCTAssertThrowsError(try store.discard(id: first.id, sequence: 0, hash: first.hash))
        XCTAssertEqual(try Data(contentsOf: sentinel), Data("external original".utf8))
        let moved = base.appendingPathComponent("Original workspace")
        try FileManager.default.moveItem(at: root, to: moved)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        XCTAssertThrowsError(try store.list())
        XCTAssertEqual(try Data(contentsOf: sentinel), Data("external original".utf8))
    }

    func testCharacterLimitsDoNotSilentlyTruncateAndQuotaCountsPublishedRecords() throws {
        let store = try store(maximumRecords: 1)
        let controls = String(repeating: "\u{1}", count: 1_000_000)
        let first = try store.begin(snapshot(controls, title: String(repeating: "😀", count: 100)))
        XCTAssertEqual(try store.read(id: first.id).snapshot.text.utf16.count, 1_000_000)
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: snapshot(controls + "x")))
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: snapshot("x", title: String(repeating: "😀", count: 101))))
        let receipt = NativeCaptureRecoveryStore.CreatedReceipt(itemId: first.id.uuidString, path: "Created.textpack", fileHash: String(repeating: "c", count: 64))
        _ = try store.markCreated(id: first.id, sequence: first.sequence, hash: first.hash, receipt: receipt)
        XCTAssertThrowsError(try store.begin(snapshot("quota must include existing created record")))
        XCTAssertEqual(try store.list().count, 1)
    }

    func testMaximumSequenceNeverOverflowsAndStillAllowsVerifiedCreateOrDiscard() throws {
        let store = try store(), first = try store.begin(snapshot())
        let location = file(first, in: store), maximum = 9_007_199_254_740_991
        var json = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: location)) as? [String: Any])
        var record = try XCTUnwrap(json["record"] as? [String: Any])
        record["sequence"] = maximum; json["record"] = record
        try JSONSerialization.data(withJSONObject: json).write(to: location)
        let boundary = try store.read(id: first.id), bytes = try Data(contentsOf: location)
        XCTAssertEqual(boundary.sequence, maximum)
        XCTAssertEqual(try store.checkpoint(id: first.id, sequence: maximum, expectedHash: boundary.hash, snapshot: boundary.snapshot), boundary)
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: maximum + 1, expectedHash: boundary.hash, snapshot: snapshot("overflow")))
        let otherWindow = try self.store(window: UUID())
        XCTAssertThrowsError(try otherWindow.claim(id: first.id, sequence: maximum, hash: boundary.hash))
        XCTAssertEqual(try Data(contentsOf: location), bytes)
        record["sequence"] = maximum + 1; json["record"] = record
        let invalid = try JSONSerialization.data(withJSONObject: json)
        try invalid.write(to: location)
        XCTAssertThrowsError(try store.read(id: first.id))
        XCTAssertEqual(try Data(contentsOf: location), invalid)
        try bytes.write(to: location)
        let receipt = NativeCaptureRecoveryStore.CreatedReceipt(itemId: first.id.uuidString, path: "Created.textpack", fileHash: String(repeating: "d", count: 64))
        XCTAssertEqual(try store.markCreated(id: first.id, sequence: maximum, hash: boundary.hash, receipt: receipt).sequence, maximum)
        try store.discard(id: first.id, sequence: maximum, hash: boundary.hash)
        XCTAssertEqual(try store.list().count, 0)
    }

    func testCompetingDirectoryWriterCannotPartiallyReplaceSnapshot() throws {
        let store = try store(), first = try store.begin(snapshot())
        let original = try Data(contentsOf: file(first, in: store))
        let descriptor = Darwin.open(store.directory.appendingPathComponent(".lock").path, O_RDWR | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { return XCTFail("Could not open the isolated fixture lock") }
        defer { _ = flock(descriptor, LOCK_UN); Darwin.close(descriptor) }
        XCTAssertEqual(flock(descriptor, LOCK_EX | LOCK_NB), 0)
        XCTAssertThrowsError(try store.checkpoint(id: first.id, sequence: 1, expectedHash: first.hash, snapshot: snapshot("must wait"))) { error in
            guard case NativeCaptureRecoveryStore.Failure.busy = error else { return XCTFail("Expected bounded lock refusal") }
        }
        XCTAssertEqual(try Data(contentsOf: file(first, in: store)), original)
    }

    func testClaimCannotHideAnotherUnfinishedCaptureInTheReceivingWindow() throws {
        let original = try store(), first = try original.begin(snapshot("Original window draft"))
        let receiver = try store(window: UUID()), second = try receiver.begin(snapshot("Receiving window draft"))
        XCTAssertThrowsError(try receiver.claim(id: first.id, sequence: first.sequence, hash: first.hash)) { error in
            guard case NativeCaptureRecoveryStore.Failure.existingDraft = error else { return XCTFail("Expected existing capture refusal") }
        }
        XCTAssertEqual(try original.read(id: first.id), first)
        XCTAssertEqual(try receiver.read(id: second.id), second)
        try receiver.discard(id: second.id, sequence: second.sequence, hash: second.hash)
        let claimed = try receiver.claim(id: first.id, sequence: first.sequence, hash: first.hash)
        XCTAssertEqual(claimed.sequence, first.sequence + 1)
        XCTAssertEqual(try receiver.list().map(\.id), [first.id])
    }
}
