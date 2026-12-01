import Foundation
import XCTest
@testable import TextTextApp

@MainActor
final class NativeCaptureRecoveryBridgeTests: XCTestCase {
    @MainActor private final class Authority { var current = true; var canClaim = false; var kept = 0; var discarded = 0 }
    private struct Fixture: Sendable {
        let base: URL, root: URL, privateBase: URL
        let scope: NativeCaptureRecoveryStore.Scope
    }
    private func fixture() throws -> Fixture {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        let root = base.appendingPathComponent("Workspace")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return try Fixture(base: base, root: root, privateBase: base.appendingPathComponent("Private"),
            scope: .init(root: root, principal: "fixture-account/workspace", windowID: UUID()))
    }
    private func bridge(_ f: Fixture, authority: Authority) -> NativeCaptureRecoveryBridge {
        NativeCaptureRecoveryBridge(context: {
            .init(scope: f.scope, principal: "fixture-account/workspace", current: { authority.current }, canClaim: { _ in authority.canClaim })
        }, didKeepInput: { authority.kept += 1 }, didDiscard: { authority.discarded += 1 },
            storeFactory: { try NativeCaptureRecoveryStore(scope: $0, baseDirectory: f.privateBase) })
    }
    private func perform(_ bridge: NativeCaptureRecoveryBridge, _ method: String, _ params: [String: Any]) async -> Result<[String: Any], Error> {
        await withCheckedContinuation { continuation in bridge.perform(method, params: params) { continuation.resume(returning: $0) } }
    }
    private func fields(_ raw: String = "Raw exact capture") -> [String: Any] {
        ["text": raw, "title": "Capture title", "mode": "mixed", "folder": ""]
    }
    private func decoded(_ payload: [String: Any]) throws -> NativeCaptureRecoveryStore.Record {
        try JSONDecoder().decode(NativeCaptureRecoveryStore.Record.self, from: JSONSerialization.data(withJSONObject: payload))
    }
    private func assertInvalid(_ result: Result<[String: Any], Error>, file: StaticString = #filePath, line: UInt = #line) {
        switch result {
        case .success: XCTFail("Malformed bridge request succeeded", file: file, line: line)
        case .failure(let error): XCTAssertTrue(error is NativeCaptureRecoveryBridge.Failure, "Unexpected error: \(error)", file: file, line: line)
        }
    }

    func testBeginCheckpointReadAndDiscardPreserveExactTextAndKeepCallbacks() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let authority = Authority(), bridge = bridge(f, authority: authority)
        let raw = "  café e\u{301}\r\n👩🏽‍💻\0  "
        let first = try decoded(try await perform(bridge, "captureRecoveryBegin", ["snapshot": fields(raw)]).get())
        XCTAssertEqual(Data(first.snapshot.text.utf8), Data(raw.utf8)); XCTAssertEqual(authority.kept, 1)
        let second = try decoded(try await perform(bridge, "captureRecoveryCheckpoint", ["id": first.id.uuidString, "sequence": 1,
            "expectedHash": first.hash, "snapshot": fields("Later raw text")]).get())
        XCTAssertEqual(second.sequence, 1); XCTAssertEqual(authority.kept, 2)
        let ownRead = try await perform(bridge, "captureRecoveryRead", ["id": first.id.uuidString]).get()
        let rows = try XCTUnwrap(ownRead["records"] as? [[String: Any]])
        XCTAssertEqual(try decoded(try XCTUnwrap(rows.first)), second)
        XCTAssertEqual(authority.kept, 3, "Restoring this window's record must clear requeued original input")
        _ = try await perform(bridge, "captureRecoveryDiscard", ["id": second.id.uuidString, "sequence": second.sequence, "hash": second.hash]).get()
        XCTAssertEqual(authority.discarded, 1)
        let empty = try await perform(bridge, "captureRecoveryRead", [:]).get()
        XCTAssertEqual((empty["records"] as? [[String: Any]])?.count, 0)
        XCTAssertEqual(authority.kept, 3, "An empty read cannot acknowledge pending input")
    }

    func testReadRejectsMalformedAllWindowsAndClaimFieldsWithoutKeepingInput() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let authority = Authority(), bridge = bridge(f, authority: authority)
        let invalid: [[String: Any]] = [["allWindows": 1], ["allWindows": "true"], ["allWindows": NSNull()],
            ["claim": [:]], ["id": UUID().uuidString, "allWindows": false], ["id": UUID().uuidString, "claim": false],
            ["id": UUID().uuidString, "claim": ["sequence": 0, "hash": String(repeating: "a", count: 64), "extra": true]], ["extra": true]]
        for params in invalid { assertInvalid(await perform(bridge, "captureRecoveryRead", params)) }
        XCTAssertEqual(authority.kept, 0); XCTAssertEqual(authority.discarded, 0)
        XCTAssertTrue(try NativeCaptureRecoveryStore(scope: f.scope, baseDirectory: f.privateBase).list(allWindows: true).isEmpty)
    }

    func testForeignReadDoesNotKeepInputAndExplicitClaimRequiresNativePermission() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let foreignScope = try NativeCaptureRecoveryStore.Scope(root: f.root, principal: "fixture-account/workspace", windowID: UUID())
        let foreignStore = try NativeCaptureRecoveryStore(scope: foreignScope, baseDirectory: f.privateBase)
        let foreign = try foreignStore.begin(.init(text: "Other window text", title: "Other", mode: "mixed", folder: ""))
        let authority = Authority(), bridge = bridge(f, authority: authority)
        let listed = try await perform(bridge, "captureRecoveryRead", ["allWindows": true]).get()
        XCTAssertEqual((listed["records"] as? [[String: Any]])?.count, 1); XCTAssertEqual(authority.kept, 0)
        let claim: [String: Any] = ["id": foreign.id.uuidString, "claim": ["sequence": foreign.sequence, "hash": foreign.hash]]
        switch await perform(bridge, "captureRecoveryRead", claim) {
        case .success: XCTFail("Another live window's capture was claimed")
        case .failure(let error): guard case NativeCaptureRecoveryStore.Failure.wrongWindow = error else { XCTFail("Unexpected error: \(error)"); return }
        }
        XCTAssertEqual(try foreignStore.read(id: foreign.id), foreign); XCTAssertEqual(authority.kept, 0)
        authority.canClaim = true
        let recovered = try await perform(bridge, "captureRecoveryRead", claim).get()
        let row = try XCTUnwrap((recovered["records"] as? [[String: Any]])?.first), owned = try decoded(row)
        XCTAssertEqual(owned.windowID, f.scope.windowID); XCTAssertEqual(owned.sequence, foreign.sequence + 1)
        XCTAssertEqual(authority.kept, 1, "An explicitly claimed record acknowledges retained input")
    }

    func testClaimRejectsBooleanFractionalAndUnsafeSequenceWithoutChangingOwner() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let foreignScope = try NativeCaptureRecoveryStore.Scope(root: f.root, principal: "fixture-account/workspace", windowID: UUID())
        let store = try NativeCaptureRecoveryStore(scope: foreignScope, baseDirectory: f.privateBase)
        let record = try store.begin(.init(text: "Retained", title: "Other", mode: "mixed", folder: ""))
        let authority = Authority(); authority.canClaim = true
        let bridge = bridge(f, authority: authority)
        for sequence in [true, -1, 0.5, 9_007_199_254_740_992.0] as [Any] {
            assertInvalid(await perform(bridge, "captureRecoveryRead", ["id": record.id.uuidString, "claim": ["sequence": sequence, "hash": record.hash]]))
        }
        XCTAssertEqual(try store.read(id: record.id), record); XCTAssertEqual(authority.kept, 0)
    }

    func testStaleNativeContextCannotCreateOrAcknowledgeARecoveryRecord() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let authority = Authority(); authority.current = false
        let bridge = bridge(f, authority: authority)
        switch await perform(bridge, "captureRecoveryBegin", ["snapshot": fields()]) {
        case .success: XCTFail("Stale context created a recovery record")
        case .failure(let error): guard case NativeCaptureRecoveryBridge.Failure.unavailable = error else { XCTFail("Unexpected error: \(error)"); return }
        }
        XCTAssertEqual(authority.kept, 0); XCTAssertEqual(authority.discarded, 0)
        XCTAssertTrue(try NativeCaptureRecoveryStore(scope: f.scope, baseDirectory: f.privateBase).list(allWindows: true).isEmpty)
    }
}
