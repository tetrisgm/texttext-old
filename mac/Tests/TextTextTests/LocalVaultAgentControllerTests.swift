import Foundation
import XCTest
import TextTextFileProviderKit

@testable import TextTextApp
@testable import TextTextWorkspaceCore

private final class VaultAgentTestServer: LocalVaultAgentServer {
    struct Request {
        let id: String
        let method: String
        let params: [String: Any]
    }
    struct Response {
        let id: AnyHashable
        let result: [String: Any]
    }

    var onEvent: ((CodexAppServerMessage) -> Void)?
    var onExit: ((Int32) -> Void)?
    private(set) var requests: [Request] = []
    private(set) var responses: [Response] = []
    private(set) var notifications: [(String, [String: Any])] = []
    private(set) var stopCount = 0
    private let accountEmail: String?
    private let signedIn: Bool

    init(accountEmail: String? = "writer@example.com", signedIn: Bool = true) {
        self.signedIn = signedIn
        self.accountEmail = accountEmail
    }

    func start() throws {}
    func stop() { stopCount += 1 }

    func send(id: String, method: String, params: [String: Any]) throws {
        let request = Request(id: id, method: method, params: params)
        requests.append(request)
        switch method {
        case "initialize":
            emitResponse(request, result: [:])
        case "account/read":
            var account: [String: Any] = ["type": "chatgpt", "planType": "pro"]
            if let accountEmail { account["email"] = accountEmail }
            emitResponse(request, result: signedIn ? ["account": account] : [:])
        case "config/read":
            emitResponse(request, result: ["config": ["mcp_servers": [String: Any]()]])
        default:
            break
        }
    }

    func notify(method: String, params: [String: Any]) throws {
        notifications.append((method, params))
    }

    func respond(id: AnyHashable, result: [String: Any]) throws {
        responses.append(Response(id: id, result: result))
    }

    func requests(_ method: String) -> [Request] {
        requests.filter { $0.method == method }
    }

    func emitResponse(_ request: Request, result: [String: Any]) {
        emit(["jsonrpc": "2.0", "id": request.id, "result": result])
    }

    func emitNotification(_ method: String, params: [String: Any], id: AnyHashable? = nil) {
        var value: [String: Any] = ["jsonrpc": "2.0", "method": method, "params": params]
        if let id { value["id"] = id.base }
        emit(value)
    }

    private func emit(_ value: [String: Any]) {
        let data = try! JSONSerialization.data(withJSONObject: value)
        onEvent?(try! CodexAppServerMessage(data: data))
    }
}

final class LocalVaultAgentControllerTests: XCTestCase {
    private struct Timeout: Error {}

    @MainActor
    func testStatusRestoresExistingAccountOnceWithoutLogin() async throws {
        let server = VaultAgentTestServer()
        let controller = LocalVaultAgentController(root: FileManager.default.temporaryDirectory, serverFactory: { server })
        defer { controller.stop() }
        try controller.restoreConnectionIfNeeded()
        try await eventually { controller.status["state"] as? String == "ready" }
        try controller.restoreConnectionIfNeeded()
        XCTAssertEqual(server.requests("initialize").count, 1)
        XCTAssertEqual(server.requests("account/login/start").count, 0)
        XCTAssertEqual(controller.status["accountEmail"] as? String, "writer@example.com")
    }

    @MainActor
    func testSignedOutStatusNeverStartsLoginOrRepeatedRuntime() async throws {
        let server = VaultAgentTestServer(signedIn: false)
        let controller = LocalVaultAgentController(root: FileManager.default.temporaryDirectory, serverFactory: { server })
        defer { controller.stop() }
        try controller.restoreConnectionIfNeeded()
        try await eventually { controller.status["state"] as? String == "signed-out" }
        try controller.restoreConnectionIfNeeded()
        XCTAssertEqual(server.requests("initialize").count, 1)
        XCTAssertEqual(server.requests("account/login/start").count, 0)
        try controller.connect()
        try await eventually { server.requests("account/login/start").count == 1 }
    }


    @MainActor
    func testExplicitFolderTaskExposesCreationWithinValidatedBoundary() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root.appendingPathComponent("Notes"), withIntermediateDirectories: true)
        XCTAssertThrowsError(try controller.send(taskID: "outside", prompt: "Create", folderPath: "../outside"))
        XCTAssertThrowsError(try controller.send(taskID: "mixed", prompt: "Create", path: "Some.textpack", folderPath: "Notes"))
        XCTAssertTrue(server.requests("thread/start").isEmpty)
        try controller.send(taskID: "folder-create", prompt: "Create a note", folderPath: "Notes")
        let request = try XCTUnwrap(server.requests("thread/start").first)
        let namespaces = try XCTUnwrap(request.params["dynamicTools"] as? [[String: Any]])
        let tools = try XCTUnwrap(namespaces.first?["tools"] as? [[String: Any]])
        XCTAssertTrue(tools.contains { $0["name"] as? String == "create_file" })
        XCTAssertTrue((request.params["developerInstructions"] as? String)?.contains("selected folder is Notes") == true)
    }

    @MainActor
    func testFolderDesignMetadataDoesNotExpandOrdinaryItemTask() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        _ = try LocalVaultAgentFiles.perform("create_file", arguments: ["title": "Design", "body": "Keep"],
            root: root, access: .folder(path: ""))
        let store = LocalVaultDocumentStore(root: root)
        let file = try store.read(path: "Design.textpack")
        var document = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try XCTUnwrap(file.contents.documentJSON).utf8)) as? [String: Any])
        var content = try XCTUnwrap(document["content"] as? [String: Any])
        var fields = content["fields"] as? [String: Any] ?? [:]
        fields["texttextFolderView"] = "v1"; content["fields"] = fields; document["content"] = content
        _ = try store.write(path: file.path, expectedHash: file.hash, markdown: file.contents.markdown,
            documentJSON: String(decoding: JSONSerialization.data(withJSONObject: document), as: UTF8.self),
            templateJSON: file.contents.templateJSON,
            templateAuthoringSourceJSON: file.contents.templateAuthoringSourceJSON)
        try controller.send(taskID: "item-boundary", prompt: "Read this item", path: file.path)
        let request = try XCTUnwrap(server.requests("thread/start").first)
        let namespaces = try XCTUnwrap(request.params["dynamicTools"] as? [[String: Any]])
        let tools = try XCTUnwrap(namespaces.first?["tools"] as? [[String: Any]])
        let names = tools.compactMap { $0["name"] as? String }
        XCTAssertEqual(Set(names), Set(["read_file", "write_file"]))
        XCTAssertTrue((request.params["developerInstructions"] as? String)?.contains("No other file or folder is in scope") == true)
    }

    @MainActor
    func testSelectedPhotoInputIsBoundedAndAttachedToItsTurn() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        _ = try LocalVaultAgentFiles.perform("create_file", arguments: ["title": "Photo", "body": "Keep"],
            root: root, access: .folder(path: ""))
        for url in ["https://example.test/photo.jpg", "data:image/jpeg;base64,bm90LWpwZWc=",
                    "data:image/jpeg;base64," + String(repeating: "A", count: 1_000_000)] {
            XCTAssertThrowsError(try controller.send(taskID: "invalid", prompt: "Describe", path: "Photo.textpack", imageURL: url))
        }
        XCTAssertTrue(server.requests("thread/start").isEmpty)
        let url = "data:image/jpeg;base64,/9j/AA=="
        try controller.send(taskID: "photo", prompt: "Describe", path: "Photo.textpack", imageURL: url)
        server.emitResponse(try XCTUnwrap(server.requests("thread/start").first), result: ["thread": ["id": "photo-thread"]])
        try await eventually { server.requests("turn/start").count == 1 }
        let input = try XCTUnwrap(server.requests("turn/start").first?.params["input"] as? [[String: Any]])
        XCTAssertEqual(input.count, 2)
        XCTAssertEqual(input[1]["type"] as? String, "image")
        XCTAssertEqual(input[1]["url"] as? String, url)
    }

    @MainActor
    func testFeedProposalUsesCapturedFolderAndDiscardsCancelledResult() async throws {
        var capturedFolder: String?
        var resume: CheckedContinuation<String, Never>?
        let (root, controller, server) = try await fixture(feedProposal: { folder, _, retryKey in
            capturedFolder = folder
            XCTAssertTrue(retryKey.hasPrefix("native-agent:"))
            return await withCheckedContinuation { resume = $0 }
        })
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root.appendingPathComponent("News"), withIntermediateDirectories: true)
        try await start("feed-task", threadID: "feed-thread", turnID: "feed-turn", controller: controller, server: server, folderPath: "News")
        let namespaces = try XCTUnwrap(server.requests("thread/start").first?.params["dynamicTools"] as? [[String: Any]])
        let tools = try XCTUnwrap(namespaces.first?["tools"] as? [[String: Any]])
        XCTAssertTrue(tools.contains { $0["name"] as? String == "propose_feed" })
        server.emitNotification("item/tool/call", params: [
            "threadId": "feed-thread", "turnId": "feed-turn", "namespace": "texttext",
            "tool": "propose_feed", "arguments": ["url": "https://example.test/feed"],
        ], id: AnyHashable(921))
        try await eventually { resume != nil }
        XCTAssertEqual(capturedFolder, "News")
        try controller.cancel(taskID: "feed-task")
        resume?.resume(returning: "Review proposal retained on server")
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertFalse(server.responses.contains { $0.id == AnyHashable(921) })
    }

    @MainActor
    func testWorkspaceProposalDiscoveryAndDispatchRequireRootTask() async throws {
        var calls = 0
        let (root, controller, server) = try await fixture(workspaceProposalTool: { tool, folder, _, _ in
            XCTAssertEqual(tool, "describe_workspace_proposals"); XCTAssertEqual(folder, "")
            calls += 1; return "[]"
        })
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        try await start("root-task", threadID: "root-thread", turnID: "root-turn", controller: controller, server: server)
        func offered(_ index: Int) -> [String] {
            let namespaces = server.requests("thread/start")[index].params["dynamicTools"] as? [[String: Any]]
            return (namespaces?.first?["tools"] as? [[String: Any]])?.compactMap { $0["name"] as? String } ?? []
        }
        XCTAssertTrue(offered(0).contains("propose_workspace_change"))
        server.emitNotification("item/tool/call", params: ["threadId": "root-thread", "turnId": "root-turn",
            "namespace": "texttext", "tool": "describe_workspace_proposals", "arguments": [String: Any]()], id: AnyHashable(931))
        try await eventually { calls == 1 }
        complete(threadID: "root-thread", turnID: "root-turn", server: server)
        try await eventually { controller.status["state"] as? String == "ready" }
        try FileManager.default.createDirectory(at: root.appendingPathComponent("Notes"), withIntermediateDirectories: true)
        try await start("folder-task", threadID: "folder-thread", turnID: "folder-turn", controller: controller, server: server, folderPath: "Notes")
        XCTAssertFalse(offered(1).contains("propose_workspace_change"))
        server.emitNotification("item/tool/call", params: ["threadId": "folder-thread", "turnId": "folder-turn",
            "namespace": "texttext", "tool": "describe_workspace_proposals", "arguments": [String: Any]()], id: AnyHashable(932))
        try await eventually { server.responses.contains { $0.id == AnyHashable(932) } }
        XCTAssertEqual(calls, 1)
    }

    @MainActor
    func testConnectedMarkdownWriteUsesScopedHostedCASAndDoesNotWriteLocalPack() async throws {
        let hostedRevision = String(repeating: "a", count: 64)
        let acceptedRevision = String(repeating: "b", count: 64)
        let workspaceID = UUID().uuidString
        var resolved: [(String, String, String)] = []
        var requests: [String] = []
        var outcome = "retry"
        let writer = LocalVaultAgentConnectedWrite(workspaceID: workspaceID, resolveRevision: { id, path, hash in
            resolved.append((id, path, hash))
            return hostedRevision
        }, send: { request in
            requests.append(request)
            if outcome == "retry", requests.count == 1 { return .failure(.network("lost reply")) }
            if outcome == "ambiguous" { return .failure(.network("connection lost")) }
            if outcome == "malformed" { return .success(.init(message: "{}")) }
            if outcome == "conflict" { return .failure(.conflict) }
            let arguments = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: String])
            let receipt = try JSONSerialization.data(withJSONObject: [
                "status": "written", "itemId": arguments["id"]!, "relativePath": arguments["expected_path"]!,
                "revision": acceptedRevision,
            ])
            return .success(.init(message: String(decoding: receipt, as: UTF8.self)))
        })
        let (root, controller, server) = try await fixture(connectedWrite: writer)
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        for name in ["Selected", "Other"] {
            _ = try LocalVaultAgentFiles.perform("create_file", arguments: ["title": name, "body": "Original"],
                root: root, access: .folder(path: ""))
        }
        let store = LocalVaultDocumentStore(root: root)
        let selected = try store.read(path: "Selected.textpack")
        let other = try store.read(path: "Other.textpack")
        let id = try XCTUnwrap(MarkdownIdentityCodec.extract(from: selected.contents.markdown)?.itemId)
        try await start("task-edit", threadID: "edit-thread", turnID: "edit-turn",
            controller: controller, server: server, path: selected.path)

        func write(_ id: Int, path: String, hash: String) async throws -> Bool {
            server.emitNotification("item/tool/call", params: [
                "threadId": "edit-thread", "turnId": "edit-turn", "namespace": "texttext",
                "tool": "write_file", "callId": "edit-\(id)",
                "arguments": ["path": path, "hash": hash, "markdown": "Changed"],
            ], id: AnyHashable(id))
            try await eventually { server.responses.contains { $0.id == AnyHashable(id) } }
            return try XCTUnwrap(server.responses.first { $0.id == AnyHashable(id) }?.result["success"] as? Bool)
        }

        let outsideScope = try await write(1, path: other.path, hash: other.hash)
        let wrongHash = try await write(2, path: selected.path, hash: "stale")
        XCTAssertFalse(outsideScope)
        XCTAssertFalse(wrongHash)
        XCTAssertTrue(resolved.isEmpty)
        XCTAssertTrue(requests.isEmpty)

        let saved = try await write(3, path: selected.path, hash: selected.hash)
        XCTAssertTrue(saved)
        XCTAssertEqual(resolved.count, 1)
        XCTAssertEqual(resolved.first?.0, id)
        XCTAssertEqual(resolved.first?.1, selected.path)
        XCTAssertEqual(resolved.first?.2, selected.hash)
        XCTAssertEqual(requests.count, 2)
        XCTAssertEqual(requests.first, requests.last)
        let request = try XCTUnwrap(requests.first)
        let arguments = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: String])
        XCTAssertEqual(arguments["workspace_id"], workspaceID)
        XCTAssertEqual(arguments["id"], id)
        XCTAssertEqual(arguments["expected_path"], selected.path)
        XCTAssertEqual(arguments["if_match_hash"], hostedRevision)
        XCTAssertEqual(arguments["markdown"], "Changed")
        XCTAssertEqual(arguments["idempotency_key"]?.count, 64)

        for (index, failure) in ["conflict", "malformed", "ambiguous"].enumerated() {
            outcome = failure
            let accepted = try await write(index + 4, path: selected.path, hash: selected.hash)
            XCTAssertFalse(accepted)
        }
        XCTAssertEqual(try store.read(path: selected.path).hash, selected.hash)
        XCTAssertEqual(try store.read(path: other.path).hash, other.hash)
    }

    @MainActor
    func testNativePassageFencesUTF16SelectionAndFrozenHostedRevision() async throws {
        let revision = String(repeating: "a", count: 64)
        let parsed = try XCTUnwrap(LocalVaultAgentPassageSelection.parse(
            ["field": "body", "start": 1, "end": 3, "text": "😀", "baseRevision": revision]))
        XCTAssertTrue(parsed.matches("A😀Z"))
        let split = try XCTUnwrap(LocalVaultAgentPassageSelection.parse(
            ["field": "body", "start": 2, "end": 3, "text": "\u{fffd}", "baseRevision": revision]))
        XCTAssertFalse(split.matches("A😀Z"))
        XCTAssertThrowsError(try LocalVaultAgentPassageSelection.parse(
            ["field": "body", "start": 1, "end": 2, "text": "😀", "baseRevision": revision]))
        let changed = LocalVaultAgentPassage(workspaceId: "workspace", accountId: "account", resolveRevision: { _, _, _ in
            String(repeating: "b", count: 64)
        }, send: { _ in XCTFail("Stale passage was dispatched."); return .failure(.notFound) },
           captureStop: { _ in { .failure(.notFound) } })
        let (root, controller, _) = try await fixture(connectedPassage: changed)
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        _ = try LocalVaultAgentFiles.perform("create_file", arguments: ["title": "Selection", "body": "A😀Z"],
            root: root, access: .folder(path: ""))
        do {
            _ = try await changed.prepare(selection: parsed, replacement: "Replacement", root: root,
                access: .item(path: "Selection.textpack"), retryKey: "call")
            XCTFail("An old editor revision was accepted.")
        } catch { XCTAssertTrue(error.localizedDescription.contains("Select it again")) }
        // Node createHash over the server's JSON.stringify of the exact actor and native key.
        let key = "native-passage:fixture-item:" + TextTextStableDigest.sha256Hex(Data("fixed-native-call".utf8))
        XCTAssertEqual(try LocalVaultAgentPassage.streamId(accountId: "11111111-1111-4111-8111-111111111111", key: key),
            "090c44134a287a50a328b3b918b94b0d22fb8262ec259969073e4850efaf88af")
        XCTAssertThrowsError(try controller.send(taskID: "folder", prompt: "Edit", folderPath: "", passage: parsed))
        XCTAssertThrowsError(try controller.send(taskID: "look", prompt: "Edit", path: "Selection.textpack", customizing: true, passage: parsed))
    }

    @MainActor
    func testNativePassageRetriesIdenticalBytesAndPanelStopsOnlyItsIssuedStream() async throws {
        let revision = String(repeating: "a", count: 64)
        let selection = try XCTUnwrap(LocalVaultAgentPassageSelection.parse(
            ["field": "body", "start": 1, "end": 3, "text": "😀", "baseRevision": revision]))
        var payloads: [String] = []
        var interruptedRequest: CheckedContinuation<Result<TextTextAgentCommandReply, TextTextSyncError>, Never>?
        var stops: [(String, String)] = []
        let adapter = LocalVaultAgentPassage(workspaceId: "workspace", accountId: "account", resolveRevision: { _, _, _ in revision },
            send: { request in
                payloads.append(request)
                if payloads.count == 1 { return .failure(.network("Response lost")) }
                if payloads.count == 2 {
                    let args = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: Any])
                    let key = try XCTUnwrap(args["idempotency_key"] as? String)
                    let stream = TextTextStableDigest.sha256Hex(try JSONEncoder().encode(["external-passage", "account", key]))
                    let result = try JSONSerialization.data(withJSONObject: ["streamId": stream, "originalRevision": revision,
                        "revision": revision, "state": "in_progress", "appliedChars": 1, "totalChars": 3])
                    return .success(.init(message: String(decoding: result, as: UTF8.self)))
                }
                return await withCheckedContinuation { interruptedRequest = $0 }
            }, captureStop: { run in {
                stops.append((run.itemId, run.streamId))
                if stops.count == 1 { return .failure(.network("Stop reply lost")) }
                interruptedRequest?.resume(returning: .failure(.network("Cancelled")))
                interruptedRequest = nil
                return .success(())
            } })
        let (root, controller, server) = try await fixture(connectedPassage: adapter)
        defer {
            interruptedRequest?.resume(returning: .failure(.network("Fixture stopped")))
            controller.stop()
            try? FileManager.default.removeItem(at: root)
        }
        _ = try LocalVaultAgentFiles.perform("create_file", arguments: ["title": "Selection", "body": "A😀Z"],
            root: root, access: .folder(path: ""))
        let file = try LocalVaultDocumentStore(root: root).read(path: "Selection.textpack")
        let itemId = try XCTUnwrap(MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId)
        try await start("native-passage", threadID: "edit-thread", turnID: "edit-turn",
            controller: controller, server: server, path: file.path, passage: selection)
        let recipe = try XCTUnwrap(server.requests("thread/start").first)
        let namespace = try XCTUnwrap((recipe.params["dynamicTools"] as? [[String: Any]])?.first)
        let tools = try XCTUnwrap(namespace["tools"] as? [[String: Any]])
        XCTAssertEqual(tools.compactMap { $0["name"] as? String }, ["read_file", "write_passage"])
        func write(_ tool: String, arguments: [String: Any], id: Int) {
            server.emitNotification("item/tool/call", params: ["threadId": "edit-thread", "turnId": "edit-turn",
                "namespace": "texttext", "tool": tool, "callId": "call-\(id)", "arguments": arguments], id: AnyHashable(id))
        }
        write("write_file", arguments: ["path": file.path, "hash": file.hash, "markdown": "Escalation"], id: 921)
        try await eventually { server.responses.first { $0.id == AnyHashable(921) }?.result["success"] as? Bool == false }
        write("write_passage", arguments: ["replacement_text": "A😀"], id: 922)
        try await eventually { interruptedRequest != nil }
        XCTAssertEqual(payloads.count, 3)
        XCTAssertEqual(Set(payloads).count, 1)
        let args = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(payloads[0].utf8)) as? [String: Any])
        XCTAssertEqual(args["id"] as? String, itemId)
        XCTAssertEqual(args["expected_path"] as? String, file.path)
        XCTAssertEqual(args["expected_text"] as? String, "😀")
        XCTAssertEqual(args["start"] as? Int, 1)
        XCTAssertEqual(args["end"] as? Int, 3)
        write("write_passage", arguments: ["replacement_text": "Another write"], id: 923)
        try await eventually { server.responses.first { $0.id == AnyHashable(923) }?.result["success"] as? Bool == false }
        XCTAssertThrowsError(try controller.cancel(taskID: "another-passage"))
        XCTAssertTrue(stops.isEmpty)
        try controller.cancel(taskID: "native-passage")
        try await eventually { controller.status["state"] as? String == "ready" }
        let key = try XCTUnwrap(args["idempotency_key"] as? String)
        let stream = TextTextStableDigest.sha256Hex(try JSONEncoder().encode(["external-passage", "account", key]))
        XCTAssertEqual(stops.map { $0.0 }, [itemId, itemId])
        XCTAssertEqual(stops.map { $0.1 }, [stream, stream])
        XCTAssertEqual(payloads.count, 3)
        XCTAssertEqual(try LocalVaultDocumentStore(root: root).read(path: file.path).hash, file.hash)
    }

    @MainActor
    func testNativePassageTeardownFencesUnderCapturedAccountBeforeLateWriteReturns() async throws {
        let revision = String(repeating: "a", count: 64)
        let selection = try XCTUnwrap(LocalVaultAgentPassageSelection.parse(
            ["field": "body", "start": 0, "end": 1, "text": "A", "baseRevision": revision]))
        var credential = "issued-account", usedCredential: String?, stopped: LocalVaultAgentPassage.Run?
        var heldWrite: CheckedContinuation<Result<TextTextAgentCommandReply, TextTextSyncError>, Never>?
        var stopReceipt: CheckedContinuation<Result<Void, TextTextSyncError>, Never>?
        let adapter = LocalVaultAgentPassage(workspaceId: "workspace", accountId: credential, resolveRevision: { _, _, _ in revision },
            send: { _ in await withCheckedContinuation { heldWrite = $0 } }, captureStop: { run in
                let captured = credential
                return {
                    usedCredential = captured
                    stopped = run
                    return await withCheckedContinuation { stopReceipt = $0 }
                }
            })
        let (root, controller, server) = try await fixture(connectedPassage: adapter)
        defer {
            heldWrite?.resume(returning: .failure(.network("Fixture stopped")))
            stopReceipt?.resume(returning: .failure(.network("Fixture stopped")))
            controller.stop()
            try? FileManager.default.removeItem(at: root)
        }
        _ = try LocalVaultAgentFiles.perform("create_file", arguments: ["title": "Selection", "body": "AZ"],
            root: root, access: .folder(path: ""))
        try await start("native-passage", threadID: "edit-thread", turnID: "edit-turn",
            controller: controller, server: server, path: "Selection.textpack", passage: selection)
        server.emitNotification("item/tool/call", params: ["threadId": "edit-thread", "turnId": "edit-turn",
            "namespace": "texttext", "tool": "write_passage", "callId": "write",
            "arguments": ["replacement_text": "New"]], id: AnyHashable(924))
        try await eventually { heldWrite != nil }
        credential = "replacement-account"
        var closeAcknowledged = false
        let close = Task { closeAcknowledged = await controller.fencePassageForExit() }
        try await eventually { stopReceipt != nil }
        controller.stop()
        XCTAssertFalse(closeAcknowledged)
        XCTAssertEqual(usedCredential, "issued-account")
        XCTAssertTrue(stopped?.key.hasPrefix("native-passage:" + (stopped?.itemId ?? "") + ":") == true)
        stopReceipt?.resume(returning: .success(()))
        stopReceipt = nil
        await close.value
        XCTAssertTrue(closeAcknowledged)
        XCTAssertNotNil(heldWrite, "The wire request can still be outstanding after the exact durable stop.")
        heldWrite?.resume(returning: .failure(.network("Late write unwound")))
        heldWrite = nil
    }

    @MainActor
    private func fixture(ownsProfile: Bool = false, accountEmail: String? = "writer@example.com",
                         cancellationTimeout: TimeInterval = 15,
                         feedProposal: LocalVaultAgentController.FeedProposal? = nil,
                         workspaceProposalTool: LocalVaultAgentController.WorkspaceProposalTool? = nil,
                         connectedWrite: LocalVaultAgentConnectedWrite? = nil,
                         connectedPassage: LocalVaultAgentPassage? = nil) async throws
        -> (URL, LocalVaultAgentController, VaultAgentTestServer) {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("texttext-agent-task-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let server = VaultAgentTestServer(accountEmail: accountEmail)
        let controller = LocalVaultAgentController(root: root, serverFactory: { server },
            ownsProfile: ownsProfile,
            cancellationTimeout: cancellationTimeout, feedProposal: feedProposal, workspaceProposalTool: workspaceProposalTool,
            connectedWrite: connectedWrite, connectedPassage: connectedPassage)
        try controller.connect()
        try await eventually { controller.status["state"] as? String == "ready" }
        return (root, controller, server)
    }

    @MainActor
    private func eventually(_ label: String = "native agent state", _ condition: @escaping () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("Timed out waiting for \(label)")
        throw Timeout()
    }

    @MainActor
    private func start(_ taskID: String, threadID: String, turnID: String,
                       controller: LocalVaultAgentController, server: VaultAgentTestServer, folderPath: String? = nil, path: String? = nil, passage: LocalVaultAgentPassageSelection? = nil) async throws {
        let threadIndex = server.requests("thread/start").count
        try controller.send(taskID: taskID, prompt: "List the current files", path: path, folderPath: folderPath, passage: passage)
        try await eventually { server.requests("thread/start").count == threadIndex + 1 }
        let thread = server.requests("thread/start")[threadIndex]
        server.emitResponse(thread, result: ["thread": ["id": threadID]])
        try await eventually { server.requests("turn/start").count == threadIndex + 1 }
        let turn = server.requests("turn/start")[threadIndex]
        server.emitResponse(turn, result: ["turn": ["id": turnID]])
        try await eventually { controller.activeTaskIdentifiers?.turnID == turnID }
    }

    @MainActor
    private func complete(threadID: String, turnID: String, server: VaultAgentTestServer) {
        server.emitNotification("turn/completed", params: [
            "threadId": threadID,
            "turn": ["id": turnID, "status": "completed", "items": []],
        ])
    }

    @MainActor
    func testEverySubmittedTaskStartsAFreshAppServerThread() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }

        try await start("task-one", threadID: "thread-one", turnID: "turn-one",
            controller: controller, server: server)
        complete(threadID: "thread-one", turnID: "turn-one", server: server)
        try await eventually { controller.status["state"] as? String == "ready" }

        try await start("task-two", threadID: "thread-two", turnID: "turn-two",
            controller: controller, server: server)

        XCTAssertEqual(server.requests("thread/start").count, 2)
        XCTAssertEqual(server.requests("turn/start").compactMap { $0.params["threadId"] as? String },
            ["thread-one", "thread-two"])
    }

    @MainActor
    func testEveryNonStatusEventCarriesTheActiveTaskID() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        var events: [[String: Any]] = []
        controller.onEvent = { events.append($0) }

        try await start("task-correlated", threadID: "thread-correlated", turnID: "turn-correlated",
            controller: controller, server: server)
        server.emitNotification("item/started", params: [
            "threadId": "thread-correlated", "turnId": "turn-correlated",
            "item": ["id": "answer", "type": "agentMessage", "text": "", "phase": "final_answer"],
        ])
        server.emitNotification("item/agentMessage/delta", params: [
            "threadId": "thread-correlated", "turnId": "turn-correlated",
            "itemId": "answer", "delta": "Hello",
        ])
        server.emitNotification("item/completed", params: [
            "threadId": "thread-correlated", "turnId": "turn-correlated",
            "item": ["id": "answer", "type": "agentMessage", "text": "Hello", "phase": "final_answer"],
        ])
        complete(threadID: "thread-correlated", turnID: "turn-correlated", server: server)

        try await eventually { events.contains { $0["type"] as? String == "turn-completed" } }
        let taskEvents = events.filter { $0["type"] as? String != "status" }
        XCTAssertEqual(taskEvents.compactMap { $0["type"] as? String },
            ["text-delta", "final-text", "turn-completed"])
        XCTAssertTrue(taskEvents.allSatisfy { $0["taskId"] as? String == "task-correlated" })
    }

    @MainActor
    func testProviderFailureIsClassifiedAndCarriesAnOpaqueDiagnosticReference() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        var events: [[String: Any]] = []
        controller.onEvent = { events.append($0) }

        try await start("task-failure", threadID: "thread-failure", turnID: "turn-failure",
            controller: controller, server: server)
        server.emitNotification("turn/completed", params: [
            "threadId": "thread-failure",
            "turn": ["id": "turn-failure", "status": "failed",
                "error": ["message": "billing quota exceeded bearer private-secret"]],
        ])

        try await eventually("classified task failure") { events.contains {
            $0["type"] as? String == "error" && $0["taskId"] as? String == "task-failure"
        } }
        let failure = try XCTUnwrap(events.first { $0["type"] as? String == "error" })
        XCTAssertEqual(failure["failureCode"] as? String, "quota")
        XCTAssertEqual(failure["recoveryAction"] as? String, "wait")
        XCTAssertFalse((failure["message"] as? String ?? "").contains("private-secret"))
        XCTAssertNotNil((failure["diagnosticId"] as? String)?.range(
            of: "^TT-[A-F0-9]{12}$", options: .regularExpression))
    }

    @MainActor
    func testStaleCancelAndLateToolCallFailClosed() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }

        try await start("task-current", threadID: "thread-current", turnID: "turn-current",
            controller: controller, server: server)
        XCTAssertThrowsError(try controller.cancel(taskID: "task-stale"))
        XCTAssertTrue(server.requests("turn/interrupt").isEmpty)

        server.emitNotification("item/tool/call", params: [
            "threadId": "thread-stale", "turnId": "turn-stale", "namespace": "texttext",
            "tool": "create_file", "arguments": ["title": "Must not exist", "body": "No"],
        ], id: AnyHashable(71))
        try await eventually { server.responses.contains { $0.id == AnyHashable(71) } }
        let response = try XCTUnwrap(server.responses.first { $0.id == AnyHashable(71) })
        XCTAssertEqual(response.result["success"] as? Bool, false)
        XCTAssertTrue(try LocalVaultDocumentStore(root: root).list().isEmpty)
    }

    @MainActor
    func testCancelBeforeThreadStartPreservesDraftAndNeverStartsTurn() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        var events: [[String: Any]] = []
        controller.onEvent = { events.append($0) }

        try controller.send(taskID: "task-pending", prompt: "Keep this draft")
        try await eventually { server.requests("thread/start").count == 1 }
        let pendingThread = server.requests("thread/start")[0]
        try controller.cancel(taskID: "task-pending")
        try await eventually { events.contains {
            $0["type"] as? String == "turn-cancelled" && $0["taskId"] as? String == "task-pending"
        } }
        server.emitResponse(pendingThread, result: ["thread": ["id": "late-thread"]])
        try await Task.sleep(for: .milliseconds(50))

        XCTAssertTrue(server.requests("turn/start").isEmpty)
        XCTAssertEqual(controller.status["state"] as? String, "ready")
        XCTAssertEqual(server.stopCount, 0)
    }

    @MainActor
    func testCurrentTaskCancelInterruptsAndKeepsAuthenticatedConnection() async throws {
        let (root, controller, server) = try await fixture(cancellationTimeout: 0.05)
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        var events: [[String: Any]] = []
        controller.onEvent = { events.append($0) }

        try await start("task-cancel", threadID: "thread-cancel", turnID: "turn-cancel",
            controller: controller, server: server)
        try controller.cancel(taskID: "task-cancel")
        try await eventually("turn interrupt") { server.requests("turn/interrupt").count == 1 }
        let interrupt = server.requests("turn/interrupt")[0]
        XCTAssertEqual(interrupt.params["threadId"] as? String, "thread-cancel")
        XCTAssertEqual(interrupt.params["turnId"] as? String, "turn-cancel")
        XCTAssertEqual(server.stopCount, 0)

        server.emitNotification("item/tool/call", params: [
            "threadId": "thread-cancel", "turnId": "turn-cancel", "namespace": "texttext",
            "tool": "create_file", "arguments": ["title": "Cancelled", "body": "No"],
        ], id: AnyHashable(72))
        try await eventually("cancelled tool rejection") { server.responses.contains { $0.id == AnyHashable(72) } }
        // A provider that accepts the interrupt but never reports completion
        // cannot hold the product task fence forever.
        try await eventually("cancellation deadline") { events.contains {
            $0["type"] as? String == "turn-cancelled" && $0["taskId"] as? String == "task-cancel"
        } }
        XCTAssertEqual(events.first { $0["type"] as? String == "turn-cancelled" }?["message"] as? String,
            "Stopped. Any save that already finished is preserved.")
        XCTAssertEqual(controller.status["state"] as? String, "ready")
        XCTAssertEqual(server.stopCount, 0)

        // The authenticated process is still usable without reconnecting.
        try controller.send(taskID: "task-next", prompt: "Continue")
        try await eventually("next private thread") { server.requests("thread/start").count == 2 }
        XCTAssertEqual(server.stopCount, 0)
    }

    @MainActor
    func testManagedProfileDisconnectLogsOutStopsAndCanReconnect() async throws {
        let (root, controller, server) = try await fixture(ownsProfile: true)
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }

        try controller.disconnect()
        try await eventually("managed account logout") { server.requests("account/logout").count == 1 }
        XCTAssertEqual(controller.status["state"] as? String, "connecting")
        XCTAssertEqual(server.stopCount, 0)

        server.emitResponse(server.requests("account/logout")[0], result: [:])
        try await eventually("disconnected state") {
            controller.status["state"] as? String == "disconnected"
        }
        XCTAssertNil(controller.status["accountEmail"])
        XCTAssertEqual(server.stopCount, 1)

        try controller.restoreConnectionIfNeeded()
        XCTAssertEqual(server.requests("initialize").count, 1)
        XCTAssertEqual(controller.status["state"] as? String, "disconnected")
        try controller.connect()
        try await eventually("reconnected state") { controller.status["state"] as? String == "ready" }
        XCTAssertEqual(server.requests("initialize").count, 2)
        XCTAssertEqual(controller.status["accountEmail"] as? String, "writer@example.com")
    }

    @MainActor
    func testManagedProfileDisconnectLogsOutWhenAccountHasNoEmail() async throws {
        let (root, controller, server) = try await fixture(ownsProfile: true, accountEmail: nil)
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        XCTAssertNil(controller.status["accountEmail"])

        try controller.disconnect()
        try await eventually("managed account logout") { server.requests("account/logout").count == 1 }
        XCTAssertEqual(controller.status["state"] as? String, "connecting")
        XCTAssertEqual(server.stopCount, 0)

        server.emitResponse(server.requests("account/logout")[0], result: [:])
        try await eventually("disconnected state") {
            controller.status["state"] as? String == "disconnected"
        }
        XCTAssertEqual(server.stopCount, 1)
    }

    @MainActor
    func testWindowStopNotifiesRetainedWebViewToEndAgentPresence() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        try await start("task-window", threadID: "thread-window", turnID: "turn-window", controller: controller, server: server)
        var events: [[String: Any]] = []
        controller.onEvent = { events.append($0) }
        controller.stop()
        XCTAssertEqual(events.last?["type"] as? String, "status")
        XCTAssertEqual(events.last?["state"] as? String, "disconnected")
        XCTAssertNil(controller.activeTaskIdentifiers)
    }

    @MainActor
    func testExternalProfileDisconnectStopsOnlyTextTextSession() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }

        try controller.disconnect()

        XCTAssertTrue(server.requests("account/logout").isEmpty)
        XCTAssertEqual(server.stopCount, 1)
        XCTAssertEqual(controller.status["state"] as? String, "disconnected")
        XCTAssertNil(controller.status["accountEmail"])
    }

    @MainActor
    func testInterruptAcknowledgementDoesNotReportTaskCompletion() async throws {
        let (root, controller, server) = try await fixture(cancellationTimeout: 1)
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        var events: [[String: Any]] = []
        controller.onEvent = { events.append($0) }

        try await start("task-interrupt", threadID: "thread-interrupt", turnID: "turn-interrupt",
            controller: controller, server: server)
        try controller.cancel(taskID: "task-interrupt")
        try await eventually("turn interrupt") { server.requests("turn/interrupt").count == 1 }
        server.emitResponse(server.requests("turn/interrupt")[0], result: [:])
        try await Task.sleep(for: .milliseconds(50))

        XCTAssertFalse(events.contains { $0["type"] as? String == "turn-cancelled" })
        XCTAssertEqual(controller.status["state"] as? String, "working")
        server.emitNotification("turn/completed", params: [
            "threadId": "thread-interrupt",
            "turn": ["id": "turn-interrupt", "status": "interrupted", "items": []],
        ])
        try await eventually("interrupted turn completion") { events.contains {
            $0["type"] as? String == "turn-cancelled" && $0["taskId"] as? String == "task-interrupt"
        } }
    }

    @MainActor
    func testAppServerInterruptedTurnEmitsCancellationWithoutLocalCancel() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        var events: [[String: Any]] = []
        controller.onEvent = { events.append($0) }

        try await start("task-provider-interrupt", threadID: "thread-provider-interrupt",
            turnID: "turn-provider-interrupt", controller: controller, server: server)
        server.emitNotification("turn/completed", params: [
            "threadId": "thread-provider-interrupt",
            "turn": ["id": "turn-provider-interrupt", "status": "interrupted", "items": []],
        ])

        try await eventually("provider interruption") { events.contains {
            $0["type"] as? String == "turn-cancelled"
                && $0["taskId"] as? String == "task-provider-interrupt"
        } }
        XCTAssertFalse(events.contains { $0["type"] as? String == "turn-completed" })
        XCTAssertEqual(controller.status["state"] as? String, "ready")
    }

    @MainActor
    func testStaleTaskCannotResolveCurrentTemplateProposal() async throws {
        let (root, controller, server) = try await fixture()
        defer { controller.stop(); try? FileManager.default.removeItem(at: root) }
        _ = try LocalVaultAgentFiles.perform("create_file", arguments: [
            "title": "Designed", "body": "Original",
        ], root: root, access: .folder(path: ""))
        let file = try LocalVaultDocumentStore(root: root).read(path: "Designed.textpack")
        let template = try XCTUnwrap(file.contents.templateJSON)
        var proposalID: String?
        controller.onEvent = { event in
            if event["type"] as? String == "template-proposal" {
                proposalID = event["proposalId"] as? String
            }
        }

        try controller.send(taskID: "task-design", prompt: "Change the look",
            path: file.path, customizing: true)
        try await eventually { server.requests("thread/start").count == 1 }
        server.emitResponse(server.requests("thread/start")[0],
            result: ["thread": ["id": "thread-design"]])
        try await eventually { server.requests("turn/start").count == 1 }
        server.emitResponse(server.requests("turn/start")[0],
            result: ["turn": ["id": "turn-design"]])
        server.emitNotification("item/tool/call", params: [
            "threadId": "thread-design", "turnId": "turn-design", "namespace": "texttext",
            "tool": "propose_template", "arguments": [
                "path": file.path, "hash": file.hash, "templateJSON": template,
            ],
        ], id: AnyHashable(73))
        try await eventually { proposalID != nil }
        let proposal = try XCTUnwrap(proposalID)

        XCTAssertThrowsError(try controller.proposalResult(taskID: "task-stale",
            proposalID: proposal, valid: false))
        XCTAssertNoThrow(try controller.proposalResult(taskID: "task-design",
            proposalID: proposal, valid: false, message: "Try again"))
        let response = try XCTUnwrap(server.responses.first { $0.id == AnyHashable(73) })
        XCTAssertEqual(response.result["success"] as? Bool, false)
    }
}
