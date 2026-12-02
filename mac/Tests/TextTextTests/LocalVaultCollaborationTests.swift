import XCTest
@testable import TextTextFileProviderKit
@testable import TextTextApp

final class LocalVaultCollaborationTests: XCTestCase {
    func testActivityRelayUsesOnlyBoundWorkspaceAndOperation() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspace = UUID().uuidString
        let id = UUID().uuidString
        let list = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture",
            method: "activityList", params: ["folder": "Research/Café"])
        XCTAssertEqual(list.url?.path, "/api/vault/\(workspace)/activity")
        XCTAssertEqual(URLComponents(url: list.url!, resolvingAgainstBaseURL: false)?.queryItems,
            [URLQueryItem(name: "folder", value: "Research/Café")])
        XCTAssertEqual(list.httpMethod, "GET")
        let payload = ["id": id, "action": "undo", "expectedHash": String(repeating: "a", count: 64)]
        let edit = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture",
            method: "activityChange", params: payload)
        XCTAssertEqual(edit.httpMethod, "POST")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: edit.httpBody!) as? [String: String], payload)
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture",
            method: "activityChange", params: ["id": id, "action": "replace", "expectedHash": String(repeating: "a", count: 64)]))
    }

    func testOpmlRelayUsesBoundWorkspaceWithBoundedImportAndPlainExportRequest() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspace = UUID().uuidString
        let opml = "<opml><body/></opml>"
        let exported = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture",
            method: "feedOpmlExport", params: [:])
        XCTAssertEqual(exported.url?.path, "/api/vault/\(workspace)/feeds/opml")
        XCTAssertEqual(exported.httpMethod, "GET")
        XCTAssertNil(exported.httpBody)
        let imported = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture",
            method: "feedOpmlImport", params: ["folder": "Research/Feeds", "opml": opml])
        XCTAssertEqual(imported.url, exported.url)
        XCTAssertEqual(imported.httpMethod, "POST")
        XCTAssertEqual(imported.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(imported.httpBody)) as? [String: String])
        XCTAssertEqual(body, ["folder": "Research/Feeds", "opml": opml])
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture",
            method: "feedOpmlImport", params: ["folder": "", "opml": String(repeating: "a", count: 2_000_001)]))
    }

    func testPassageStopRelayPinsWorkspaceItemAndStream() throws {
        let origin = try XCTUnwrap(URL(string: "https://texttext.example"))
        let stream = String(repeating: "a", count: 64)
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace-1",
            token: "fixture-only", method: "stopAgentPassage", params: ["itemId": "one", "streamId": stream])
        XCTAssertEqual(request.url?.path, "/api/vault/workspace-1/items/one/passage")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String], ["streamId": stream])
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace-1",
            token: "fixture-only", method: "stopAgentPassage", params: ["itemId": "one", "streamId": "bad-id"]))
    }

    func testBoardAdoptionRelayPinsItemAndBothRevisions() throws {
        let origin = try XCTUnwrap(URL(string: "https://texttext.example"))
        let operation = UUID().uuidString
        let revision = String(repeating: "a", count: 64)
        let view = String(repeating: "b", count: 64)
        let body = ["itemId": "one", "operationId": operation, "itemHash": revision, "viewHash": view, "status": "done"]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace-1",
            token: "fixture-only", method: "adoptBoardStatus", params: body)
        XCTAssertEqual(request.url?.path, "/api/vault/workspace-1/items/one/board-status")
        XCTAssertEqual(request.httpMethod, "POST")
        let encoded = try XCTUnwrap(request.httpBody)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: encoded) as? [String: String],
            body.filter { $0.key != "itemId" })
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace-1",
            token: "fixture-only", method: "adoptBoardStatus", params: body.merging(["status": "anything"]) { _, value in value }))
    }

    func testFolderQueryRequestsOnlyTheBoundWorkspaceAndProjection() throws {
        let origin = try XCTUnwrap(URL(string: "https://texttext.example"))
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace-1",
            token: "fixture-only", method: "folderQuery", params: ["folder": "Parent/A & B"])
        let url = try XCTUnwrap(request.url)
        XCTAssertEqual(url.path, "/api/vault/workspace-1/items")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-only")
        let query = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(Set(query), Set([
            URLQueryItem(name: "folderViews", value: "Parent/A & B"), URLQueryItem(name: "queryOnly", value: "1")
        ]))
        for params in [["folder": "Parent/../Other"], ["folder": "Parent", "workspaceId": "different-workspace"]] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace-1",
                token: "fixture-only", method: "folderQuery", params: params))
        }
    }

    func testTemplateLibraryRelayRequestsOnlyTheBoundWorkspace() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspaceId = UUID().uuidString
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId,
            token: "fixture", method: "templateSources", params: [:])
        let url = try XCTUnwrap(request.url)
        XCTAssertEqual(url.path, "/api/vault/\(workspaceId)/items")
        XCTAssertEqual(url.query, "templateSources=1")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId,
            token: "fixture", method: "templateSources", params: ["workspaceId": "other"]))
    }

    func testNotebookInstructionsRelayPinsWorkspaceAndSendsGuardedRevision() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspaceId = UUID().uuidString
        let revision = UUID().uuidString
        let folder = "Projects/Design & review"
        let params: [String: Any] = ["folderPath": folder, "text": NSNull(), "expectedRevision": revision]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "notebookInstructionsSave", params: params)
        let url = try XCTUnwrap(request.url)
        let query = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(url.path, "/api/agent/notebook-instructions")
        XCTAssertEqual(query, [URLQueryItem(name: "workspaceId", value: workspaceId), URLQueryItem(name: "folderPath", value: folder)])
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertTrue(body["text"] is NSNull)
        XCTAssertEqual(body["expectedRevision"] as? String, revision)
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "notebookInstructionsRead", params: ["workspaceId": "other"]))
    }

    func testRecordViewRelayPinsWorkspaceAndPreservesRevision() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspaceId = UUID().uuidString
        let revision = String(repeating: "a", count: 64)
        let command: [String: Any] = ["folder_path": "Selected", "layout": "list",
                                       "query": ["record_type": "task"], "if_match_hash": revision]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "saveRecordView", params: ["folderId": "folder_selected", "command": command])
        XCTAssertEqual(request.url?.path, "/api/vault/\(workspaceId)/folder-view")
        XCTAssertEqual(request.httpMethod, "POST")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["folderId"] as? String, "folder_selected")
        XCTAssertEqual((body["command"] as? [String: Any])?["if_match_hash"] as? String, revision)
    }

    func testQueryBoardRelayPreservesSeparatePresentationFolder() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspaceId = UUID().uuidString
        let hash = String(repeating: "a", count: 64)
        let scope = ["folderPath": "Roadmap", "folderId": "folder_board"]
        let params: [String: Any] = ["itemId": "source_note", "operationId": UUID().uuidString,
                                      "itemHash": hash, "viewHash": hash, "status": "done", "queryBoard": scope]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "adoptBoardStatus", params: params)
        XCTAssertEqual(request.url?.path, "/api/vault/\(workspaceId)/items/source_note/board-status")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["queryBoard"] as? [String: String], scope)
    }

    func testNotebookConnectionsRequireFolderOnRead() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspaceId = UUID().uuidString
        let params: [String: Any] = ["folderPath": "Projects/Release", "connections": true]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "notebookInstructionsRead", params: params)
        let url = try XCTUnwrap(request.url)
        XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems, [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "folderPath", value: "Projects/Release"),
            URLQueryItem(name: "connections", value: "1")
        ])
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId,
            token: "fixture", method: "notebookInstructionsRead", params: ["connections": true]))
    }

    func testNotebookInventoryUsesOwnerWorkspaceWithoutCallerPath() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspaceId = UUID().uuidString
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "notebookList", params: [:])
        let endpoint = try XCTUnwrap(request.url)
        XCTAssertEqual(endpoint.path, "/api/agent/notebook-instructions")
        XCTAssertEqual(URLComponents(url: endpoint, resolvingAgainstBaseURL: false)?.queryItems,
            [URLQueryItem(name: "workspaceId", value: workspaceId), URLQueryItem(name: "list", value: "1")])
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "notebookList", params: ["folderPath": "another"]))
    }

    func testObservedBodyReplacementSendsTheBoundPathWithoutItsLocalHash() throws {
        let origin = URL(string: "https://texttext.test")!
        let replacement: [String: Any] = ["itemId": "item", "operationId": "observation-1", "epoch": 1,
            "externalBody": "Preserve punctuation.", "externalPath": "Notes/Shared.textpack",
            "externalFileHash": String(repeating: "a", count: 64)]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "collaborationPush", params: replacement)
        let data = try XCTUnwrap(request.httpBody)
        let encoded = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(encoded["externalBody"] as? String, "Preserve punctuation.")
        XCTAssertEqual(encoded["externalPath"] as? String, "Notes/Shared.textpack")
        XCTAssertNil(encoded["externalFileHash"])
        for bad in [["externalFileHash": "unknown"], ["externalPath": ""], ["updates": ["AAA="]]] as [[String: Any]] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
                method: "collaborationPush", params: replacement.merging(bad) { _, value in value }))
        }
    }

    func testNotebookMemoryRelayRequiresABooleanAndPinsTheNotebook() throws {
        let origin = URL(string: "https://texttext.test")!
        let workspaceId = UUID().uuidString
        let folder = "Projects/Release"
        let params: [String: Any] = ["folderPath": folder, "memoryPaused": true, "expectedRevision": NSNull()]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "notebookMemorySave", params: params)
        let query = try XCTUnwrap(URLComponents(url: XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(query, [URLQueryItem(name: "workspaceId", value: workspaceId), URLQueryItem(name: "folderPath", value: folder)])
        XCTAssertEqual(request.httpMethod, "PUT")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["memoryPaused"] as? Bool, true)
        XCTAssertTrue(body["expectedRevision"] is NSNull)
        for bad in [params.filter { $0.key != "folderPath" }, params.merging(["memoryPaused": 1]) { _, value in value }] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
                method: "notebookMemorySave", params: bad))
        }
    }

    func testRecoveryResponsePreservesHTTPStatusAndOnlyKnownRecoveryCodes() {
        for code in ["recovery_unavailable", "recovery_conflict", "recovery_lifecycle"] {
            let error = LocalVaultCollaborationError.response(status: 409, payload: ["code": code, "error": "Saved edits need review"])
            XCTAssertEqual(error.code, code)
            XCTAssertEqual(error.status, 409)
        }
        for status in [401, 403, 404, 503] {
            let error = LocalVaultCollaborationError.response(status: status, payload: ["code": "recovery_lifecycle"])
            XCTAssertEqual(error.code, String(status))
            XCTAssertEqual(error.status, status)
        }
        XCTAssertEqual(LocalVaultCollaborationError.response(status: 409, payload: ["code": "untrusted"]).code, "409")
        XCTAssertEqual(LocalVaultCollaborationError.response(status: 409, payload: nil).code, "409")
    }
    func testTrashRequestsArePinnedAndPreserveRetryIdentity() throws {
        let params = ["itemId": "item", "operationId": "operation", "basePath": "Notes/A.textpack", "baseRevision": String(repeating: "a", count: 64), "relativePath": "Notes/A.textpack"]
        let request = try LocalVaultCollaboration.request(origin: URL(string: "https://texttext.app")!, workspaceId: "workspace", token: "fixture", method: "trashRestore", params: params)
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/trash")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: request.httpBody!) as? [String: String], params)
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: URL(string: "https://texttext.app")!, workspaceId: "workspace", token: "fixture", method: "trashList", params: ["url": "https://other.test"]))
    }
    func testWorkspaceAccessIsPinnedAndRejectsRendererRouting() throws {
        let request = try LocalVaultCollaboration.request(origin: URL(string: "https://texttext.app")!, workspaceId: "workspace", token: "fixture", method: "workspaceAccess", params: [:])
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/access")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertNil(request.httpBody)
        XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        for key in ["url", "token", "workspaceId", "accountId", "role"] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: URL(string: "https://texttext.app")!, workspaceId: "workspace", token: "fixture", method: "workspaceAccess", params: [key: "other"]))
        }
    }
    func testAccountReadIsPinnedAndRejectsRendererRouting() throws {
        let request = try LocalVaultCollaboration.request(origin: URL(string: "https://texttext.app")!, workspaceId: "workspace", token: "fixture", method: "accountRead", params: [:])
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/account")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertNil(request.httpBody)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        for key in ["url", "token", "workspaceId", "userId"] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: URL(string: "https://texttext.app")!, workspaceId: "workspace", token: "fixture", method: "accountRead", params: [key: "other"]))
        }
    }
    private let origin = URL(string: "https://texttext.app")!
    @MainActor
    func testInFlightUnauthorizedReadRetriesRenewedCredentialsOnce() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let sync = root.appendingPathComponent(".texttext/sync")
        try FileManager.default.createDirectory(at: sync, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let state: [String: Any] = ["binding": ["origin": origin.absoluteString, "workspaceId": "workspace"],
            "baselines": [:], "outbox": [:], "conflicts": [:], "cursor": 0]
        try JSONSerialization.data(withJSONObject: state).write(to: sync.appendingPathComponent("state.json"))
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RenewedCollaborationProtocol.self]
        var reads = 0
        let relay = LocalVaultCollaboration(verifiedCredentials: {
            reads += 1
            return LocalVaultAccountCredential(origin: self.origin, token: reads == 1 ? "fixture-old" : "fixture-new", accountId: "account-a")
        }, session: URLSession(configuration: config))
        RenewedCollaborationProtocol.reset()
        let done = expectation(description: "read succeeds after renewal")
        relay.start(id: "renewal", method: "collaborationRead", params: ["itemId": "item"], root: root) { result in
            switch result {
            case .success(let value): XCTAssertEqual(value?["renewed"] as? Bool, true)
            case .failure(let error): XCTFail("Renewed credential rejected: \(error.localizedDescription)")
            }
            done.fulfill()
        }
        await fulfillment(of: [done], timeout: 3)
        XCTAssertEqual(RenewedCollaborationProtocol.authorizations(), ["Bearer fixture-old", "Bearer fixture-new"])
    }
    @MainActor
    func testUnauthorizedOldRequestNeverRetriesAsAReplacementAccount() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let sync = root.appendingPathComponent(".texttext/sync")
        try FileManager.default.createDirectory(at: sync, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let state: [String: Any] = ["binding": ["origin": origin.absoluteString, "workspaceId": "workspace"],
            "baselines": [:], "outbox": [:], "conflicts": [:], "cursor": 0]
        try JSONSerialization.data(withJSONObject: state).write(to: sync.appendingPathComponent("state.json"))
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [RenewedCollaborationProtocol.self]
        let operations: [(String, [String: Any])] = [
            ("collaborationRead", ["itemId": "item"]),
            ("collaborationPush", ["itemId": "item", "operationId": "replay-batch", "epoch": 1, "updates": ["AQ=="]])
        ]
        for (method, params) in operations {
            for verified in [true, false] {
                for (lastOldRead, sent) in [(2, false), (3, true)] {
                    RenewedCollaborationProtocol.reset()
                    var reads = 0
                    let relay = LocalVaultCollaboration(verifiedCredentials: {
                        reads += 1
                        let old = reads <= lastOldRead
                        return LocalVaultAccountCredential(origin: self.origin, token: old ? "fixture-old" : "fixture-new",
                            accountId: verified ? (old ? "account-a" : "account-b") : nil)
                    }, session: URLSession(configuration: config))
                    let rejected = expectation(description: "replacement cannot send or retry old request")
                    relay.start(id: "account-change", method: method, params: params, root: root) { result in
                        if case .failure = result {} else { XCTFail("Another account answered the old request") }
                        rejected.fulfill()
                    }
                    await fulfillment(of: [rejected], timeout: 3)
                    XCTAssertEqual(RenewedCollaborationProtocol.authorizations(), sent ? ["Bearer fixture-old"] : [],
                        "No request may use the replacement credential or start after the switch")
                }
            }
        }
    }
    @MainActor
    func testNativeCheckpointReportsExternalFileChangeSeparatelyFromOtherFailures() {
        XCTAssertEqual(LocalVaultWindowController.collaborationErrorCode(LocalVaultSyncFailure.changed, method: "collaborationCheckpoint"), "local_changed")
        XCTAssertEqual(LocalVaultWindowController.collaborationErrorCode(LocalVaultSyncFailure.changed, method: "collaborationOpen"), "local_changed")
        XCTAssertEqual(LocalVaultWindowController.collaborationErrorCode(LocalVaultSyncFailure.changed, method: "collaborationRead"), "503")
        XCTAssertEqual(LocalVaultWindowController.collaborationErrorCode(LocalVaultSyncFailure.busy, method: "collaborationCheckpoint"), "503")
        let retainedReplacement = RetainedFileReplacement.Failure.unresolved(URL(fileURLWithPath: "/private-fixture"))
        XCTAssertEqual(LocalVaultWindowController.collaborationErrorCode(retainedReplacement, method: "collaborationOpen"), "local_open_replacement_review")
        XCTAssertEqual(LocalVaultWindowController.collaborationErrorCode(retainedReplacement, method: "collaborationCheckpoint"), "503")
    }
    @MainActor
    func testEditorOpenDiagnosticsExcludeRetriesAndUseOnlyKnownLabels() {
        let privateError = LocalVaultCollaborationError(code: "unexpected-private-code", message: "/private-fixture", path: "/private-fixture")
        XCTAssertEqual(LocalVaultWindowController.editorOpenFailureKind(privateError, method: "collaborationOpen", code: privateError.code), .unknown)
        XCTAssertNil(LocalVaultWindowController.editorOpenFailureKind(privateError, method: "collaborationCheckpoint", code: privateError.code))
        for code in ["cancelled", "local_open_busy", "local_open_elsewhere", "local_changed", "handoff_not_open"] {
            XCTAssertNil(LocalVaultWindowController.editorOpenFailureKind(privateError, method: "collaborationOpen", code: code))
        }
        let retained = RetainedFileReplacement.Failure.unresolved(URL(fileURLWithPath: "/private-fixture"))
        XCTAssertEqual(LocalVaultWindowController.editorOpenFailureKind(retained, method: "collaborationOpen", code: "local_open_replacement_review"), .replacementReview)
    }
    @MainActor
    func testCheckpointClassificationIsScopedWithoutChangingExistingErrorCodes() {
        XCTAssertEqual(LocalVaultWindowController.checkpointFailureKind(LocalVaultSyncFailure.busy, method: "collaborationCheckpoint"), "sync-busy")
        let changed = LocalVaultCollaborationError(code: "local_changed", message: "Private fixture text", path: "/private/fixture")
        XCTAssertEqual(LocalVaultWindowController.checkpointFailureKind(changed, method: "collaborationCheckpoint"), "sync-changed")
        for method in ["collaborationOpen", "collaborationRead", "read", "collaborationClose"] {
            XCTAssertNil(LocalVaultWindowController.checkpointFailureKind(LocalVaultSyncFailure.busy, method: method))
        }
        XCTAssertEqual(LocalVaultWindowController.collaborationErrorCode(LocalVaultSyncFailure.busy, method: "collaborationCheckpoint"), "503")
    }
    @MainActor
    func testClosingExpiredSessionIsIdempotentButCannotCheckpoint() async {
        let relay = LocalVaultCollaboration(credentials: { nil })
        for attempt in 0..<2 {
            let closed = expectation(description: "closed \(attempt)")
            relay.start(id: "close-\(attempt)", method: "collaborationClose", params: ["itemId": "item", "sessionToken": "expired"], root: FileManager.default.temporaryDirectory) { result in
                if case .failure(let error) = result { XCTFail(error.localizedDescription) }
                closed.fulfill()
            }
            await fulfillment(of: [closed], timeout: 2)
        }
        let rejected = expectation(description: "expired checkpoint rejected")
        relay.start(id: "write", method: "collaborationCheckpoint", params: ["itemId": "item", "sessionToken": "expired"], root: FileManager.default.temporaryDirectory) { result in
            if case .success = result { XCTFail("An expired session must not write") }
            rejected.fulfill()
        }
        await fulfillment(of: [rejected], timeout: 2)
    }
    func testConfigurationReadinessRequiresAcknowledgedUnchangedFileAndNoPendingWork() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let sync = root.appendingPathComponent(".texttext/sync")
        try FileManager.default.createDirectory(at: sync, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let hash = String(repeating: "a", count: 64)
        var state: [String: Any] = ["binding": ["origin": origin.absoluteString, "workspaceId": "workspace"],
            "baselines": ["item": ["path": "Note.textpack", "revision": hash, "localHash": hash]], "outbox": [:], "conflicts": [:], "cursor": 0]
        func save() throws { try JSONSerialization.data(withJSONObject: state).write(to: sync.appendingPathComponent("state.json")) }
        try save()
        XCTAssertTrue(try LocalVaultSync.collaborationReady(root: root, path: "Note.textpack", itemId: "item", localHash: hash))
        XCTAssertFalse(try LocalVaultSync.collaborationReady(root: root, path: "Note.textpack", itemId: "new-item", localHash: hash))
        XCTAssertFalse(try LocalVaultSync.collaborationReady(root: root, path: "Note.textpack", itemId: "item", localHash: String(repeating: "b", count: 64)))
        state["outbox"] = ["item": ["itemId": "item", "path": "Note.textpack", "hash": hash, "baseRevision": hash, "operationId": UUID().uuidString]]
        try save()
        XCTAssertFalse(try LocalVaultSync.collaborationReady(root: root, path: "Note.textpack", itemId: "item", localHash: hash))
    }
    func testFolderCreationUsesBoundWorkspaceAndRetainsOperationIdentity() throws {
        let workspaceId = UUID().uuidString
        let params = ["relativePath": "Projects/Ideas", "operationId": UUID().uuidString]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "createFolder", params: params)
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/\(workspaceId)/folders")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String]
        XCTAssertEqual(body, params)
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspaceId, token: "fixture",
            method: "createFolder", params: params.merging(["workspaceId": "other"]) { old, _ in old }))
    }

    func testPagePromotionUsesBoundEndpointAndRequiresAnObservedRevision() throws {
        var input: [String: String] = ["itemId": "item", "operationId": "8eddad67-a465-42df-84c7-d2685bb5f789",
            "basePath": "Library/Page.textpack", "baseRevision": String(repeating: "f", count: 64), "folder": "Library/Page"]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "promotePage", params: input)
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/page-promotion")
        XCTAssertEqual(request.httpMethod, "POST")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: String])
        XCTAssertEqual(body, input)
        input["baseRevision"] = "stale-unversioned"
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "promotePage", params: input))
    }

    func testFolderTrashUsesBoundEndpointsAndGuardsMutations() throws {
        let workspace = "workspace"
        let path = "Library/Notes & Ideas"
        let preview = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture",
            method: "folderTrashPreview", params: ["relativePath": path])
        let url = try XCTUnwrap(preview.url)
        XCTAssertEqual(url.path, "/api/vault/workspace/folder-trash")
        XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems, [URLQueryItem(name: "path", value: path)])
        XCTAssertEqual(preview.httpMethod, "GET")
        let shared = ["relativePath": path, "folderId": "folder_123", "operationId": UUID().uuidString]
        for (method, key) in [("folderTrash", "baseManifestRevision"), ("folderTrashRestore", "trashId")] {
            let command = shared.merging([key: String(repeating: "a", count: 64)]) { old, _ in old }
            let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture", method: method, params: command)
            XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/folder-trash")
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
            XCTAssertEqual(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String], command)
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: workspace, token: "fixture", method: method, params: shared))
        }
    }

    func testCreateFolderIntroductionBindsTheExistingFolderAndRetryKey() throws {
        let parameters = ["relativePath": "Library/Empty", "folderId": "folder_123", "operationId": UUID().uuidString]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "createFolderIntroduction", params: parameters)
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/folder-introduction")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String], parameters)
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "createFolderIntroduction", params: parameters.filter { $0.key != "folderId" }))
    }

    func testFolderReviewUsesBoundEndpointAndCannotSupplyApproval() throws {
        let params: [String: Any] = ["source": "Notes", "destination": "Archive/Notes"]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "folderMoveReview", params: params)
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/folder-moves")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: String])
        XCTAssertEqual(body, ["source": "Notes", "destination": "Archive/Notes"])
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "folderMoveReview", params: ["source": "Notes", "destination": "Archive/Notes", "approved": true]))
    }

    func testFolderReviewRetainsRetryIdentityAndRejectsInvalidKeys() throws {
        let params: [String: Any] = ["source": "Notes", "destination": "Archive/Notes", "stagingKey": "retry-key-123456789"]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture", method: "folderMoveReview", params: params)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: String])
        XCTAssertEqual(body["stagingKey"], "retry-key-123456789")
        for invalid in ["short", "invalid/key-123456789"] {
            var changed = params; changed["stagingKey"] = invalid
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture", method: "folderMoveReview", params: changed))
        }
    }

    @MainActor
    func testFolderReviewRelayAcceptsCreatedAndRetainsConflictFailure() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let sync = root.appendingPathComponent(".texttext/sync")
        try FileManager.default.createDirectory(at: sync, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try JSONSerialization.data(withJSONObject: ["binding": ["origin": origin.absoluteString, "workspaceId": "workspace"],
            "baselines": [:], "outbox": [:], "conflicts": [:], "cursor": 0] as [String: Any])
            .write(to: sync.appendingPathComponent("state.json"))
        for status in [201, 409] {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [FolderReviewProtocol.self]
            let relay = LocalVaultCollaboration(credentials: { (self.origin, "fixture-\(status)") }, session: URLSession(configuration: config))
            let done = expectation(description: "folder review \(status)")
            relay.start(id: "review-\(status)", method: "folderMoveReview",
                params: ["source": "Notes", "destination": "Archive/Notes"], root: root) { result in
                switch result {
                case .success(let value):
                    XCTAssertEqual(status, 201)
                    XCTAssertEqual(value?["reviewPath"] as? String, "/proposals/fixture")
                case .failure(let error):
                    XCTAssertEqual(status, 409)
                    XCTAssertEqual((error as? LocalVaultCollaborationError)?.code, "409")
                }
                done.fulfill()
            }
            await fulfillment(of: [done], timeout: 3)
        }
    }

    func testReadBuildsOnlyBoundEndpointAndCursor() throws {
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture-token",
            method: "collaborationRead", params: ["itemId": "item-1", "epoch": 3, "seq": 4, "waitMs": 25_000])
        XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/items/item-1/collaboration?epoch=3&seq=4&waitMs=25000")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-token")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.timeoutInterval, 35)
    }
    func testPersonalReadingUsesBoundWorkspaceAndStableFileIdentifiers() throws {
        let list = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "personalReadList", params: ["itemIds": ["legacy-portable-id"]])
        XCTAssertEqual(list.url?.absoluteString, "https://texttext.app/api/vault/workspace/personal-reading")
        XCTAssertEqual(list.httpMethod, "POST")
        XCTAssertEqual(list.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        let listBody = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(list.httpBody)) as? [String: Any])
        XCTAssertEqual(listBody["action"] as? String, "list")
        XCTAssertEqual(listBody["itemIds"] as? [String], ["legacy-portable-id"])
        let set = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "personalReadSet", params: ["itemId": "legacy-portable-id", "isRead": true])
        let setBody = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(set.httpBody)) as? [String: Any])
        XCTAssertEqual(setBody["action"] as? String, "set")
        XCTAssertEqual(setBody["isRead"] as? Bool, true)
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "personalReadSet", params: ["itemId": "legacy-portable-id", "isRead": true, "userId": "spoof"]))
    }
    func testFeedRequestsUseBoundWorkspaceAndWhitelistedBodies() throws {
        let subscription = "6884a6c0-8824-4a39-bfd5-3982ff51e8d3", article = "7e324bad-5d66-8c82-8479-34d36a39a3f6"
        for (method, params, expected) in [
            ("feedChildren", ["subscriptionId": subscription], ["action": "children", "subscriptionId": subscription]),
            ("feedKeep", ["subscriptionId": subscription, "itemId": article], ["action": "keep", "subscriptionId": subscription, "itemId": article]),
            ("feedDismiss", ["subscriptionId": subscription, "itemId": article], ["action": "dismiss", "subscriptionId": subscription, "itemId": article]),
            ("feedDiscover", ["address": "https://example.com"], ["action": "discover", "address": "https://example.com"]),
            ("feedRead", ["feedURL": "https://example.com/feed"], ["action": "read", "feedURL": "https://example.com/feed"]),
            ("feedEntry", ["feedURL": "https://example.com/feed", "externalKey": "entry-1"],
                ["action": "entry", "feedURL": "https://example.com/feed", "externalKey": "entry-1"]),
        ] {
            let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
                method: method, params: params)
            XCTAssertEqual(request.url?.absoluteString, "https://texttext.app/api/vault/workspace/feeds")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String], expected)
        }
        for (method, params) in [
            ("feedChildren", ["subscriptionId": subscription, "root": "/private"]),
            ("feedDismiss", ["subscriptionId": subscription, "itemId": "../private"]),
            ("feedKeep", ["subscriptionId": subscription]),
            ("feedDiscover", ["address": "https://example.com", "workspaceId": "forged"]),
            ("feedRead", ["feedURL": "https://example.com/feed", "token": "forged"]),
            ("feedEntry", ["feedURL": "https://example.com/feed", "externalKey": ""]),
            ("feedEntry", ["feedURL": "https://example.com/feed", "externalKey": "entry", "root": "/private"]),
        ] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
                method: method, params: params))
        }
    }
    func testRejectsPathInjectionUnknownParametersAndInvalidCursor() throws {
        for params: [String: Any] in [["itemId": "../private"], ["itemId": "item", "url": "https://outside.example"],
            ["itemId": "item", "waitMs": 1], ["itemId": "item", "epoch": true, "seq": 1],
            ["itemId": "item", "epoch": 1, "seq": -1], ["itemId": "item", "waitMs": 25_001]] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
                method: "collaborationRead", params: params))
        }
    }
    func testPushUsesBoundedWhitelistedDTO() throws {
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "collaborationPush", params: ["itemId": "item", "operationId": "operation-1", "epoch": 1, "updates": ["AQ=="]])
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["operationId", "epoch", "updates"])
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertNil(request.value(forHTTPHeaderField: "X-TextText-Edit-Origin"))
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "collaborationPush", params: ["itemId": "item", "operationId": "op", "epoch": 1, "updates": []]))
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "collaborationPush", params: ["itemId": "item", "operationId": "op", "epoch": 1, "updates": [String(repeating: "a", count: 512 * 1024 + 1)]]))
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "collaborationPush", params: ["itemId": "item", "operationId": "op", "epoch": 1, "updates": ["AQ=="], "editOrigin": "native-editor"]))
    }
    func testRecoveryPushPreservesOperationAndRejectsAmbiguousOrOversizedPayloads() throws {
        let params: [String: Any] = ["itemId": "item", "operationId": "recovery-1", "epoch": 1, "recoveryUpdate": "AQ=="]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "collaborationPush", params: params)
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["operationId", "epoch", "recoveryUpdate"])
        XCTAssertEqual(body["recoveryUpdate"] as? String, "AQ==")
        XCTAssertEqual(body["operationId"] as? String, "recovery-1")
        XCTAssertEqual(request.httpMethod, "POST")
        // The request factory cannot assert a native journal has accepted the operation.
        XCTAssertNil(request.value(forHTTPHeaderField: "X-TextText-Edit-Origin"))
        for extra: [String: Any] in [["updates": ["AQ=="]], ["recoveryUpdate": ""],
            ["recoveryUpdate": NSNull()], ["recoveryUpdate": String(repeating: "a", count: 6 * 1024 * 1024)],
            ["editOrigin": "native-editor"], ["epoch": true]] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
                method: "collaborationPush", params: params.merging(extra) { _, new in new }))
        }
    }
    func testPresenceUsesBoundItemEndpointAndWhitelistedSessions() throws {
        let read = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "presenceRead", params: ["itemId": "item-1"])
        XCTAssertEqual(read.url?.absoluteString, "https://texttext.app/api/vault/workspace/items/item-1/presence")
        XCTAssertEqual(read.httpMethod, "GET")
        let join = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "presenceJoin", params: ["itemId": "item-1", "awarenessClientId": 42])
        let joinBody = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(join.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(joinBody.keys), ["join", "awarenessClientId"])
        let session: [String: Any] = ["itemId": "item-1", "clientId": "p-00000000-0000-4000-8000-000000000001", "sessionCredential": "v1:fixture"]
        let update = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "presenceUpdate", params: session.merging(["awareness": "AAA="]) { _, new in new })
        let updateBody = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(update.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(updateBody.keys), ["clientId", "sessionCredential", "awareness"])
        let leave = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "presenceLeave", params: session)
        let leaveBody = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(leave.httpBody)) as? [String: Any])
        XCTAssertEqual(leaveBody["leave"] as? Bool, true)
        for invalid in [session.merging(["url": "https://outside.example"]) { _, new in new },
                        session.merging(["clientId": "../outside"]) { _, new in new },
                        session.merging(["sessionCredential": String(repeating: "x", count: 4097)]) { _, new in new }] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
                method: "presenceLeave", params: invalid))
        }
    }
    func testAgentPresenceKeepsTaskAttributionAndRejectsForgedIdentity() throws {
        let agent = ["name": "Codex", "taskId": "task-1"]
        let join = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
            method: "presenceJoin", params: ["itemId": "item", "awarenessClientId": 42, "agent": agent])
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(join.httpBody)) as? [String: Any])
        XCTAssertEqual(body["agent"] as? [String: String], agent)
        let session: [String: Any] = ["itemId": "item", "clientId": "p-00000000-0000-4000-8000-000000000001", "sessionCredential": "v1:fixture", "agent": agent]
        for method in ["presenceUpdate", "presenceLeave"] {
            let params = method == "presenceUpdate" ? session.merging(["awareness": "AAA="]) { _, new in new } : session
            let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture", method: method, params: params)
            let encoded = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            XCTAssertEqual(encoded["agent"] as? [String: String], agent)
        }
        for invalid in [["name": "Codex", "taskId": "../other"], ["name": "Codex", "taskId": "task", "actorUserId": "victim"]] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "fixture",
                method: "presenceJoin", params: ["itemId": "item", "awarenessClientId": 42, "agent": invalid]))
        }
    }
    func testShareRequestsUseBoundWorkspaceAndOnlyApprovedFields() throws {
        let scope: [String: Any] = ["scopeType": "folder", "scopeKey": "Research/Shared"]
        let list = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "shareList", params: scope)
        XCTAssertEqual(list.url?.absoluteString, "https://texttext.app/api/vault/workspace/shares?scopeType=folder&scopeKey=Research/Shared")
        XCTAssertEqual(list.value(forHTTPHeaderField: "Authorization"), "Bearer app-token")
        XCTAssertEqual(list.httpMethod, "GET")
        let invite = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "shareInvite", params: scope.merging(["email": "reader@example.com", "role": "commenter"]) { _, new in new })
        XCTAssertEqual(invite.httpMethod, "POST")
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(invite.httpBody)) as? [String: String])
        XCTAssertEqual(body, ["scopeType": "folder", "scopeKey": "Research/Shared", "email": "reader@example.com", "role": "commenter"])
        let grant = "0bd05f92-c562-4a78-8c0d-b5e41ca3215d"
        let role = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "shareRole", params: scope.merging(["grantId": grant, "role": "viewer"]) { _, new in new })
        XCTAssertEqual(role.httpMethod, "PATCH")
        let revoke = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "shareRevoke", params: scope.merging(["grantId": grant]) { _, new in new })
        XCTAssertEqual(revoke.httpMethod, "DELETE")
        for invalid in [scope.merging(["url": "https://outside.example"]) { _, new in new },
                        ["scopeType": "folder", "scopeKey": "../outside"],
                        scope.merging(["email": "reader@example.com", "role": "owner"]) { _, new in new }] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
                method: "shareInvite", params: invalid))
        }
    }
    func testCommentRequestsUseBoundItemAndWhitelistedFields() throws {
        let itemId = "item-1"
        let commentId = "0bd05f92-c562-4a78-8c0d-b5e41ca3215d"
        let operationId = "2bd05f92-c562-4a78-8c0d-b5e41ca3215d"
        let read = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "commentsRead", params: ["itemId": itemId, "limit": 100, "after": commentId])
        XCTAssertEqual(read.url?.absoluteString, "https://texttext.app/api/vault/workspace/items/item-1/comments?limit=100&after=\(commentId)")
        XCTAssertEqual(read.value(forHTTPHeaderField: "Authorization"), "Bearer app-token")
        XCTAssertEqual(read.httpMethod, "GET")
        let add = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "commentsAdd", params: ["itemId": itemId, "operationId": operationId, "body": "A useful note", "parentId": commentId, "imageAssetId": "photo-1"])
        XCTAssertEqual(add.httpMethod, "POST")
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(add.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["operationId", "body", "parentId", "imageAssetId"])
        XCTAssertEqual(body["imageAssetId"] as? String, "photo-1")
        let resolve = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "commentsResolve", params: ["itemId": itemId, "operationId": operationId, "commentId": commentId, "resolved": true])
        XCTAssertEqual(resolve.httpMethod, "PATCH")
        let resolution = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(resolve.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(resolution.keys), ["operationId", "commentId", "resolved"])
        for invalid: [String: Any] in [["itemId": itemId, "operationId": operationId, "body": "Note", "imageAssetId": String(repeating: "x", count: 121)],
                                       ["itemId": itemId, "limit": 101],
                                       ["itemId": itemId, "after": "../other"],
                                       ["itemId": itemId, "operationId": operationId, "body": "", "workspaceId": "forged"],
                                       ["itemId": itemId, "operationId": operationId, "commentId": commentId, "resolved": "yes"]] {
            let method = invalid["resolved"] != nil ? "commentsResolve" : invalid["operationId"] != nil ? "commentsAdd" : "commentsRead"
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
                method: method, params: invalid))
        }
    }
    func testBinaryEntryRequestsStayScopedAndValidateCASFields() throws {
        let scope = ["itemId": "item-1"]
        let manifest = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "binaryManifest", params: scope)
        XCTAssertEqual(manifest.url?.absoluteString, "https://texttext.app/api/vault/workspace/items/item-1/binary")
        let read = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "binaryRead", params: ["itemId": "item-1", "entryPath": "assets/data.bin"])
        XCTAssertEqual(read.url?.absoluteString, "https://texttext.app/api/vault/workspace/items/item-1/binary?entry=assets/data.bin")
        let patch: [String: Any] = ["itemId": "item-1", "operationId": "operation-1", "entryPath": "assets/data.bin",
            "expectedHash": String(repeating: "a", count: 64), "expectedLifecycle": NSNull(), "bytesBase64": "AAH/"]
        let request = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "binaryPatch", params: patch)
        XCTAssertEqual(request.httpMethod, "PATCH")
        let payload = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(payload["entryPath"] as? String, "assets/data.bin")
        XCTAssertEqual(payload["bytesBase64"] as? String, "AAH/")
        XCTAssertNil(payload["itemId"])
        for invalid in [patch.merging(["entryPath": "../escape"]) { _, new in new },
                        patch.merging(["bytesBase64": "not base64"]) { _, new in new },
                        patch.merging(["url": "https://outside.example"]) { _, new in new }] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
                method: "binaryPatch", params: invalid))
        }
    }
    func testDecisionHistoryAndSupersessionUseBoundItem() throws {
        let itemId = "decision", operationId = UUID().uuidString
        let hash = String(repeating: "a", count: 64)
        let read = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "decisionHistory", params: ["itemId": itemId])
        XCTAssertEqual(read.url?.absoluteString, "https://texttext.app/api/vault/workspace/items/decision/supersession")
        XCTAssertEqual(read.httpMethod, "GET")
        let params = ["itemId": itemId, "replacementId": "next", "operationId": operationId, "hash": hash]
        let write = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "supersedeDecision", params: params)
        XCTAssertEqual(write.url, read.url)
        XCTAssertEqual(write.httpMethod, "POST")
        XCTAssertEqual(write.value(forHTTPHeaderField: "Authorization"), "Bearer app-token")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(write.httpBody)) as? [String: String])
        XCTAssertEqual(body, ["replacementId": "next", "operationId": operationId, "hash": hash])
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "supersedeDecision", params: params.merging(["replacementId": "../other"], uniquingKeysWith: { _, new in new })))
    }

    func testPublicationUsesBoundItemAndBuildsAValidatedPublicURL() throws {
        let itemId = "item-1", revision = String(repeating: "a", count: 64)
        let operationId = "2bd05f92-c562-4a78-8c0d-b5e41ca3215d"
        let read = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "publicationRead", params: ["itemId": itemId])
        XCTAssertEqual(read.url?.absoluteString, "https://texttext.app/api/vault/workspace/items/item-1/publication")
        XCTAssertEqual(read.httpMethod, "GET")
        XCTAssertEqual(read.value(forHTTPHeaderField: "Authorization"), "Bearer app-token")
        let set = try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "publicationSet", params: ["itemId": itemId, "operationId": operationId,
                "baseRevision": revision, "published": true])
        XCTAssertEqual(set.url, read.url)
        XCTAssertEqual(set.httpMethod, "POST")
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(set.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["operationId", "baseRevision", "published"])
        XCTAssertEqual(body["operationId"] as? String, operationId)
        let response = try LocalVaultCollaboration.publicationResponse(origin: origin, workspaceId: "workspace", itemId: itemId,
            payload: ["itemId": itemId, "revision": revision, "published": true, "canPublish": true,
                "publishedAt": "2026-09-30T19:00:00.000Z", "publicPath": "/v/workspace/item-1", "status": "written"])
        XCTAssertEqual(response["publicURL"] as? String, "https://texttext.app/v/workspace/item-1")
        XCTAssertEqual(response["canPublish"] as? Bool, true)
        XCTAssertNil(response["token"])
        for invalid: [String: Any] in [["itemId": itemId, "operationId": operationId,
                                          "baseRevision": revision, "published": "true"],
                                         ["itemId": itemId, "operationId": operationId,
                                          "baseRevision": "../wrong", "published": true],
                                         ["itemId": itemId, "operationId": operationId,
                                          "baseRevision": revision, "published": true, "url": "https://outside.example"]] {
            XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
                method: "publicationSet", params: invalid))
        }
        XCTAssertThrowsError(try LocalVaultCollaboration.request(origin: origin, workspaceId: "workspace", token: "app-token",
            method: "publicationRead", params: ["itemId": itemId, "url": "https://outside.example"]))
        XCTAssertThrowsError(try LocalVaultCollaboration.publicationResponse(origin: origin, workspaceId: "workspace", itemId: itemId,
            payload: ["itemId": itemId, "revision": revision, "published": true, "canPublish": true,
                "publishedAt": "2026-09-30T19:00:00.000Z", "publicPath": "https://outside.example/v/workspace/item-1"]))
        XCTAssertThrowsError(try LocalVaultCollaboration.publicationResponse(origin: origin, workspaceId: "workspace", itemId: itemId,
            payload: ["itemId": itemId, "revision": revision, "published": false, "canPublish": false,
                "publishedAt": NSNull(), "publicPath": "/v/workspace/item-1", "token": "unexpected"]))
        XCTAssertThrowsError(try LocalVaultCollaboration.publicationResponse(origin: origin, workspaceId: "workspace", itemId: itemId,
            payload: ["itemId": itemId, "revision": revision, "published": false, "canPublish": "true",
                "publishedAt": NSNull(), "publicPath": "/v/workspace/item-1"]))
    }
}

private final class RenewedCollaborationProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var headers: [String] = []
    static func reset() { lock.lock(); defer { lock.unlock() }; headers = [] }
    static func authorizations() -> [String] { lock.lock(); defer { lock.unlock() }; return headers }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); Self.headers.append(request.value(forHTTPHeaderField: "Authorization") ?? ""); Self.lock.unlock()
        let renewed = request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-new"
        let response = HTTPURLResponse(url: request.url!, statusCode: renewed ? 200 : 401, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((renewed ? "{\"renewed\":true}" : "{\"error\":\"Expired\"}").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class FolderReviewProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let created = request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-201"
        let response = HTTPURLResponse(url: request.url!, statusCode: created ? 201 : 409, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((created ? "{\"reviewPath\":\"/proposals/fixture\"}" : "{\"error\":\"Changed folder\"}").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
