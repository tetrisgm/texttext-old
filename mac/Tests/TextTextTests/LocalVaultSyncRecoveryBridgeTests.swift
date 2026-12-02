import Foundation
import XCTest
@testable import TextTextApp

@MainActor
final class LocalVaultSyncRecoveryBridgeTests: XCTestCase {
    private let root = URL(fileURLWithPath: "/fixture/workspace")
    @MainActor private final class Scope {
        var valid = true
        func check() throws { guard valid else { throw CancellationError() } }
    }
    private actor Calls {
        var requests: [LocalVaultSyncRecoveryBridge.Request] = []
        var acknowledgments = 0
        func entered(_ request: LocalVaultSyncRecoveryBridge.Request) { requests.append(request) }
        func acknowledged() { acknowledgments += 1 }
        func counts() -> (Int, Int) { (requests.count, acknowledgments) }
    }

    func testDecodesAllEightOperationsAndKeepsScopeAndInspectionTokens() throws {
        let token = String(repeating: "a", count: 64)
        let examples: [(String, [String: Any], LocalVaultSyncRecoveryBridge.Request.Operation, Bool)] = [
            ("reviewConflictArchive", ["path": "Note.textpack", "copyId": "retained"], .reviewArchive(path: "Note.textpack", copyID: "retained"), false),
            ("acknowledgeConflictArchive", ["revision": token, "consent": true], .acknowledgeArchive(revision: token, path: nil, copyID: nil), true),
            ("savedFileMoveRead", ["id": "saved"], .savedMove(id: "saved"), false),
            ("retrySavedFileMove", ["id": "saved", "requestHash": "request", "inspection": "inspection", "consent": true], .retrySavedMove(id: "saved", requestHash: "request", inspection: "inspection"), true),
            ("keepSavedFileMoveNames", ["id": "saved", "requestHash": "request", "inspection": "inspection", "consent": true], .keepSavedMoveNames(id: "saved", requestHash: "request", inspection: "inspection"), true),
            ("folderSyncMoveRead", ["id": "folder"], .folderMove(id: "folder"), false),
            ("resolveFolderSyncMove", ["id": "folder", "requestHash": "request", "inspection": NSNull(), "localInspection": "local", "consent": true], .resolveFolderMove(id: "folder", requestHash: "request", inspection: nil, localInspection: "local"), true),
            ("recoveryList", ["path": "Note.textpack"], .list(path: "Note.textpack"), false),
        ]
        for (method, fields, operation, mutates) in examples {
            var params = fields; params["workspaceRoot"] = root.path
            let request = try LocalVaultSyncRecoveryBridge.Request(method: method, params: params)
            XCTAssertEqual(request.workspaceRoot, root.path); XCTAssertEqual(request.operation, operation)
            XCTAssertEqual(request.changesRecovery, mutates)
        }
    }

    func testEveryRecoveryMutationRequiresRealExplicitBooleanConsent() throws {
        for method in ["acknowledgeConflictArchive", "retrySavedFileMove", "keepSavedFileMoveNames", "resolveFolderSyncMove"] {
            for consent in [NSNull(), false, 1, "true"] as [Any] {
                let params: [String: Any] = ["workspaceRoot": root.path, "id": "fixture", "revision": String(repeating: "a", count: 64),
                    "requestHash": "hash", "inspection": "inspection", "localInspection": "local", "consent": consent]
                XCTAssertThrowsError(try LocalVaultSyncRecoveryBridge.Request(method: method, params: params)) { error in
                    guard case LocalVaultSyncRecoveryBridge.Failure.consent = error else { XCTFail("Unexpected error: \(error)"); return }
                }
            }
        }
    }

    func testMalformedRequestsCannotAcquireAuthorityFromUnknownFields() {
        let invalid: [(String, [String: Any])] = [
            ("recoveryList", [:]),
            ("unknown", ["workspaceRoot": root.path]),
            ("recoveryList", ["workspaceRoot": root.path, "accountId": "another-account"]),
            ("reviewConflictArchive", ["workspaceRoot": root.path, "path": "Note.textpack"]),
            ("acknowledgeConflictArchive", ["workspaceRoot": root.path, "revision": "stale", "consent": true]),
            ("savedFileMoveRead", ["workspaceRoot": root.path, "id": ""]),
            ("folderSyncMoveRead", ["workspaceRoot": root.path, "id": 7]),
            ("recoveryList", ["workspaceRoot": root.path, "path": ["unexpected"]]),
        ]
        for (method, params) in invalid { XCTAssertThrowsError(try LocalVaultSyncRecoveryBridge.Request(method: method, params: params)) }
    }

    func testWrongRootAndRetiredScopeNeverReachBackend() async throws {
        let scope = Scope(), calls = Calls()
        let bridge = LocalVaultSyncRecoveryBridge(backend: { request, _ in
            await calls.entered(request); return Data("{}".utf8)
        })
        let request = try LocalVaultSyncRecoveryBridge.Request(method: "recoveryList", params: ["workspaceRoot": root.path])
        do {
            _ = try await bridge.perform(request, authority: .init(root: root.appendingPathComponent("Other"), check: scope.check))
            XCTFail("Foreign workspace reached backend")
        } catch { XCTAssertTrue(error is CancellationError) }
        scope.valid = false
        do {
            _ = try await bridge.perform(request, authority: .init(root: root, check: scope.check))
            XCTFail("Retired scope reached backend")
        } catch { XCTAssertTrue(error is CancellationError) }
        let counts = await calls.counts(); XCTAssertEqual(counts.0, 0)
    }

    func testScopeChangeDuringAwaitPreventsAcknowledgment() async throws {
        let scope = Scope(), calls = Calls()
        let bridge = LocalVaultSyncRecoveryBridge(backend: { request, beforeAcknowledge in
            await calls.entered(request)
            await MainActor.run { scope.valid = false }
            try await beforeAcknowledge()
            await calls.acknowledged()
            return Data("{\"resolved\":true}".utf8)
        })
        let request = try LocalVaultSyncRecoveryBridge.Request(method: "retrySavedFileMove", params: ["workspaceRoot": root.path,
            "id": "saved", "requestHash": "request", "inspection": "inspection", "consent": true])
        do {
            _ = try await bridge.perform(request, authority: .init(root: root, check: scope.check))
            XCTFail("Changed account/root/engine/page acknowledged recovery")
        } catch { XCTAssertTrue(error is CancellationError) }
        let counts = await calls.counts(); XCTAssertEqual(counts.0, 1); XCTAssertEqual(counts.1, 0)
    }

    func testScopeChangeAfterReadCannotReturnStalePayload() async throws {
        let scope = Scope()
        let bridge = LocalVaultSyncRecoveryBridge(backend: { _, _ in
            await MainActor.run { scope.valid = false }
            return Data("{\"entries\":[]}".utf8)
        })
        let request = try LocalVaultSyncRecoveryBridge.Request(method: "recoveryList", params: ["workspaceRoot": root.path])
        do {
            _ = try await bridge.perform(request, authority: .init(root: root, check: scope.check))
            XCTFail("Stale payload was delivered")
        } catch { XCTAssertTrue(error is CancellationError) }
    }
}
