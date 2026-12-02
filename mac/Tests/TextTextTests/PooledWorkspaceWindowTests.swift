import AppKit
import WebKit
import XCTest
import TextTextSyncTestSupport
import TextTextFileProviderKit
import TextTextWorkspaceCore
@testable import TextTextApp

@MainActor
final class PooledWorkspaceWindowTests: XCTestCase {
    private var base: URL!
    private let origin = URL(string: "https://pooled-window.test")!
    private var account: LocalVaultAccountCredential { .init(origin: origin, token: "isolated-fixture", accountId: "account-a") }

    override func setUpWithError() throws {
        _ = NSApplication.shared
        base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        let html = """
        <script>
        window.fixtureReplies={};window.fixtureStatus=[];window.fixtureReady=true;
        window.fixtureDocumentID=crypto.randomUUID();
        window.addEventListener('texttext:vault-open',e=>window.fixtureOpened=e.detail);
        window.addEventListener('texttext:vault-reply',e=>{window.fixtureLastReply=e.detail;fixtureReplies[e.detail.id]=e.detail;});
        window.addEventListener('texttext:vault-operation-start',e=>window.fixtureLastOperation=e.detail);
        window.addEventListener('texttext:vault-sync-status',e=>fixtureStatus.push(e.detail));
        window.fixtureSend=(id,method,params)=>webkit.messageHandlers.localVault.postMessage({id,method,params});
        window.texttextFlushForNativeClose=async()=>({ok:true,idle:true,durability:{outcome:'durable'}});
        </script>
        """
        try Data(html.utf8).write(to: base.appendingPathComponent("index.html"))
    }
    override func tearDownWithError() throws {
        for name in ["A", "B"] {
            let root = base.appendingPathComponent(name)
            try? FileManager.default.removeItem(at: LocalVaultDeviceState.directory(root: root))
        }
        try? FileManager.default.removeItem(at: base)
    }
    private func prepareRoot(_ name: String, workspace: String) throws -> URL {
        let root = base.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let binding = try LocalVaultSyncBinding(origin: origin, workspaceId: workspace)
        try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
        try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: "account-a")
        return root
    }
    private func document(root: URL, id: String, title: String) throws -> LocalVaultDocumentStore.Document {
        let definition = try BuiltinTextPackDocument.create(title: title, body: "Original \(title)")
        let package = try TextTextTextBundlePackage.materialize(
            canonicalMarkdown: "---\ntextTextId: \"\(id)\"\ntitle: \"\(title)\"\n---\n\nOriginal \(title)",
            documentJSON: definition.documentJSON, templateJSON: definition.templateJSON, assets: [], sourceURL: nil, in: base)
        let archive = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: base)
        defer { try? FileManager.default.removeItem(at: archive) }
        try FileManager.default.copyItem(at: archive, to: root.appendingPathComponent("\(title).textpack"))
        return try LocalVaultDocumentStore(root: root).read(path: "\(title).textpack")
    }
    private func seed(root: URL, workspace: String) async throws {
        let engine = try makeTestSync(root: root, binding: LocalVaultSyncBinding(origin: origin, workspaceId: workspace),
            transport: PooledWindowSeedTransport(), accountId: "account-a")
        _ = try await engine.sync()
    }
    private func controller(root: URL, pool: WorkspaceConnectionPool, session: URLSession) -> LocalVaultWindowController {
        let owner = account
        return LocalVaultWindowController(entry: base.appendingPathComponent("index.html"), root: root, restoreLocation: false,
            connectionPool: pool, websiteDataStore: .nonPersistent(), verifiedCredentials: { owner },
            testDependencies: .init(session: session, observesFiles: false, connectsAutomatically: false))
    }
    private func editor(_ controller: LocalVaultWindowController) throws -> WKWebView {
        try XCTUnwrap(controller.window?.contentView as? WKWebView)
    }
    private func waitFor(_ expression: String, in editor: WKWebView) async throws {
        for _ in 0..<250 {
            if !editor.isLoading, (try? await editor.evaluateJavaScript(expression)) as? Bool == true,
               !editor.isLoading { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTFail("Offscreen page did not settle: \(expression)")
        throw PooledWindowFixtureError.timeout
    }
    private func request(_ method: String, params: [String: Any] = [:], in editor: WKWebView) async throws -> [String: Any] {
        try await waitFor("window.fixtureReady===true", in: editor)
        let id = UUID().uuidString
        let body: [String: Any] = ["id": id, "method": method, "params": params]
        let encoded = String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
        _ = try await editor.evaluateJavaScript("(()=>{const r=\(encoded);fixtureSend(r.id,r.method,r.params);return true;})()")
        do { try await waitFor("!!window.fixtureReplies['\(id)']", in: editor) }
        catch {
            let state = try? await editor.evaluateJavaScript("JSON.stringify({url:location.href,post:String(webkit.messageHandlers.localVault.postMessage),keys:Object.keys(fixtureReplies),lastReply:window.fixtureLastReply,lastOperation:window.fixtureLastOperation})")
            XCTFail("Native request \(method) timed out. WK URL: \(editor.url?.standardizedFileURL.absoluteString ?? "nil"); fixture entry: \(base.appendingPathComponent("index.html").standardizedFileURL.absoluteString); user scripts: \(editor.configuration.userContentController.userScripts.map(\.source)); page: \(String(describing: state))")
            throw error
        }
        let reply = try await editor.evaluateJavaScript("window.fixtureReplies['\(id)']")
        return try XCTUnwrap(reply as? [String: Any])
    }
    private func result(_ reply: [String: Any]) throws -> [String: Any] {
        XCTAssertNil(reply["error"], "Unexpected native reply: \(reply)")
        return try XCTUnwrap(reply["result"] as? [String: Any])
    }
    private func checkpoint(document: LocalVaultDocumentStore.Document, id: String, token: String, generation: Int, body: String,
        acknowledgedRevision: String? = nil) throws -> [String: Any] {
        var json = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(try XCTUnwrap(document.contents.documentJSON).utf8)) as? [String: Any])
        var content = try XCTUnwrap(json["content"] as? [String: Any]); content["body"] = body; json["content"] = content
        let title = try XCTUnwrap(content["title"] as? String)
        let revision = acknowledgedRevision ?? document.hash
        let journal: [String: Any] = ["version": 1, "journalGeneration": generation, "epoch": 1, "seq": 0,
            "revision": revision, "relativePath": document.path, "accountId": "account-a", "update": "AQ==", "pending": ["AQ=="], "batch": NSNull()]
        return ["itemId": id, "sessionToken": token, "hash": document.hash, "epoch": 1, "seq": 0,
            "revision": revision, "journalGeneration": generation,
            "journal": String(decoding: try JSONSerialization.data(withJSONObject: journal), as: UTF8.self), "pending": true,
            "markdown": "---\ntextTextId: \"\(id)\"\ntitle: \"\(title)\"\n---\n\n\(body)",
            "documentJSON": String(decoding: try JSONSerialization.data(withJSONObject: json), as: UTF8.self)]
    }

    func testTwoHiddenControllersShareOneEngineButOwnIndependentDocumentSessions() async throws {
        let root = try prepareRoot("A", workspace: "workspace-a")
        let idA = "a1111111-1111-4111-8111-111111111111", idB = "b2222222-2222-4222-8222-222222222222"
        let originalA = try document(root: root, id: idA, title: "First")
        let originalB = try document(root: root, id: idB, title: "Second")
        try await seed(root: root, workspace: "workspace-a")
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [PooledWindowBlockedNetwork.self]
        let session = URLSession(configuration: config)
        let owner = account
        var connections: [LocalVaultConnectionController] = []
        let pool = WorkspaceConnectionPool(credentials: { owner }, resources: .disabled) { configuration in
            let connection = LocalVaultConnectionController(root: configuration.root, workspaceId: configuration.workspaceId,
                session: session, verifiedCredentials: configuration.credentials,
                mirrorPolicyFactory: { binding, account in makeTestMirrorPolicy(workspaceId: binding.workspaceId, accountId: account.accountId) },
                syncPass: { _ in LocalVaultSyncReport() })
            connections.append(connection); return connection
        }
        let first = controller(root: root, pool: pool, session: session), second = controller(root: root, pool: pool, session: session)
        var existingItemRoutes = 0
        second.onFocusExistingItem = { requestedRoot, itemId in
            guard first.ownsSharedItem(itemId: itemId, root: requestedRoot) else { return false }
            existingItemRoutes += 1
            return true
        }
        do {
            try await first.waitForWorkspaceAttachment(); try await second.waitForWorkspaceAttachment()
            XCTAssertEqual(connections.count, 1)
            let engine = try XCTUnwrap(connections.first?.collaborationEngine)
            let pageA = try editor(first), pageB = try editor(second)
            let openedA = try result(await request("collaborationOpen", params: ["itemId": idA, "path": originalA.path, "hash": originalA.hash], in: pageA))
            let openedB = try result(await request("collaborationOpen", params: ["itemId": idB, "path": originalB.path, "hash": originalB.hash], in: pageB))
            let tokenA = try XCTUnwrap(openedA["sessionToken"] as? String), tokenB = try XCTUnwrap(openedB["sessionToken"] as? String)
            XCTAssertNotEqual(tokenA, tokenB)
            let routedRead = try result(await request("read", params: ["path": originalA.path, "openIntent": true], in: pageB))
            XCTAssertEqual(routedRead["focusedExisting"] as? Bool, true)
            XCTAssertEqual(routedRead["itemId"] as? String, idA)
            XCTAssertFalse(second.ownsSharedItem(itemId: idA, root: root), "A routed read must not leave an opening reservation in its initiating window")
            XCTAssertTrue(second.ownsSharedItem(itemId: idB, root: root), "Routing another item must preserve the sibling's existing owner")
            let duplicate = try await request("collaborationOpen", params: ["itemId": idA, "path": originalA.path, "hash": originalA.hash], in: pageB)
            XCTAssertEqual((duplicate["error"] as? [String: Any])?["code"] as? String, "local_open_elsewhere")
            XCTAssertEqual(existingItemRoutes, 2)
            _ = try result(await request("collaborationCheckpoint", params: checkpoint(document: originalA, id: idA, token: tokenA, generation: 1, body: "First durable edit"), in: pageA))
            _ = try result(await request("collaborationCheckpoint", params: checkpoint(document: originalB, id: idB, token: tokenB, generation: 1, body: "Second durable edit"), in: pageB))
            await first.shutdownAndWait()
            XCTAssertTrue(connections.first?.collaborationEngine === engine)
            let currentB = try LocalVaultDocumentStore(root: root).read(path: originalB.path)
            _ = try result(await request("collaborationCheckpoint", params: checkpoint(document: currentB, id: idB,
                token: tokenB, generation: 2, body: "Second keeps editing after first closes", acknowledgedRevision: originalB.hash), in: pageB))
            let reopenA = try result(await request("collaborationOpen", params: ["itemId": idA, "path": originalA.path,
                "hash": LocalVaultDocumentStore(root: root).read(path: originalA.path).hash], in: pageB))
            XCTAssertNotEqual(reopenA["sessionToken"] as? String, tokenA)
            let pathB = await engine.sharedSessionPath(sessionToken: tokenB, itemId: idB)
            XCTAssertEqual(pathB, originalB.path)
            XCTAssertTrue(try LocalVaultDocumentStore(root: root).read(path: originalA.path).contents.markdown.contains("First durable edit"))
            XCTAssertTrue(try LocalVaultDocumentStore(root: root).read(path: originalB.path).contents.markdown.contains("Second keeps editing after first closes"))
            XCTAssertFalse(first.window?.isVisible ?? true); XCTAssertFalse(second.window?.isVisible ?? true)
            await second.shutdownAndWait(); await pool.retireAllAndWait()
            XCTAssertNil(connections.first?.collaborationEngine)
            session.invalidateAndCancel()
        } catch {
            await first.shutdownAndWait(); await second.shutdownAndWait(); await pool.retireAllAndWait()
            session.invalidateAndCancel(); throw error
        }
    }

    func testFailedPersistPreservesOldAttachmentAndReturningRootRejectsRetiredCallbacks() async throws {
        let rootA = try prepareRoot("A", workspace: "workspace-a"), rootB = try prepareRoot("B", workspace: "workspace-b")
        try await seed(root: rootA, workspace: "workspace-a")
        try await seed(root: rootB, workspace: "workspace-b")
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [PooledWindowBlockedNetwork.self]
        let session = URLSession(configuration: config)
        let owner = account
        var connections: [LocalVaultConnectionController] = []
        let pool = WorkspaceConnectionPool(credentials: { owner }, resources: .disabled) { configuration in
            let connection = LocalVaultConnectionController(root: configuration.root, workspaceId: configuration.workspaceId,
                session: session, verifiedCredentials: configuration.credentials,
                mirrorPolicyFactory: { binding, account in makeTestMirrorPolicy(workspaceId: binding.workspaceId, accountId: account.accountId) },
                syncPass: { _ in LocalVaultSyncReport() })
            connections.append(connection); return connection
        }
        let window = controller(root: rootA, pool: pool, session: session)
        do {
            try await window.waitForWorkspaceAttachment()
            let page = try editor(window)
            try await waitFor("window.fixtureReady===true", in: page)
            let original = try XCTUnwrap(connections.first)
            let engine = try XCTUnwrap(original.collaborationEngine)
            let oldCallback = try XCTUnwrap(original.onChange)
            // The current callback is observed twice before retiring its entry.
            oldCallback(["fixtureMarker": "calibration"], false)
            try await waitFor("fixtureStatus.filter(s=>s.fixtureMarker==='calibration').length===1", in: page)
            oldCallback(["fixtureMarker": "calibration"], false)
            try await waitFor("fixtureStatus.filter(s=>s.fixtureMarker==='calibration').length===2", in: page)
            do {
                try await window.installRoot(rootB, persist: { throw PooledWindowFixtureError.persist })
                XCTFail("A failed location save replaced the original attachment")
            } catch PooledWindowFixtureError.persist { }
            XCTAssertTrue(original.collaborationEngine === engine)
            let oldListing = try result(await request("list", in: page))
            XCTAssertEqual(oldListing["root"] as? String, rootA.path)
            try await window.installRoot(rootB)
            let secondListing = try result(await request("list", in: page))
            XCTAssertEqual(secondListing["root"] as? String, rootB.path)
            XCTAssertNil(original.collaborationEngine)
            try await window.installRoot(rootA)
            let returnedListing = try result(await request("list", in: page))
            XCTAssertEqual(returnedListing["root"] as? String, rootA.path)
            oldCallback(["fixtureMarker": "retired-a"], true)
            // Evaluating after the queued callback's emit observes the page's
            // event queue without a duration-based absence assertion.
            let stale = try await page.evaluateJavaScript("fixtureStatus.filter(s=>s.fixtureMarker==='retired-a').length") as? Int
            XCTAssertEqual(stale, 0)
            XCTAssertFalse(window.window?.isVisible ?? true)
            await window.shutdownAndWait(); await pool.retireAllAndWait()
            XCTAssertTrue(connections.allSatisfy { $0.collaborationEngine == nil })
            session.invalidateAndCancel()
        } catch {
            await window.shutdownAndWait(); await pool.retireAllAndWait()
            session.invalidateAndCancel(); throw error
        }
    }

    func testRendererRecoveryReopensItsOwnSelectionAndPreservesPeerSession() async throws {
        let root = try prepareRoot("A", workspace: "workspace-a")
        let idA = "a1111111-1111-4111-8111-111111111111", idB = "b2222222-2222-4222-8222-222222222222"
        let originalA = try document(root: root, id: idA, title: "First")
        let originalB = try document(root: root, id: idB, title: "Second")
        try await seed(root: root, workspace: "workspace-a")
        let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [PooledWindowBlockedNetwork.self]
        let session = URLSession(configuration: configuration)
        let owner = account
        var connections: [LocalVaultConnectionController] = []
        let pool = WorkspaceConnectionPool(credentials: { owner }, resources: .disabled) { configuration in
            let connection = LocalVaultConnectionController(root: configuration.root, workspaceId: configuration.workspaceId,
                session: session, verifiedCredentials: configuration.credentials,
                mirrorPolicyFactory: { binding, account in makeTestMirrorPolicy(workspaceId: binding.workspaceId, accountId: account.accountId) },
                syncPass: { _ in LocalVaultSyncReport() })
            connections.append(connection); return connection
        }
        let first = controller(root: root, pool: pool, session: session), second = controller(root: root, pool: pool, session: session)
        do {
            try await first.waitForWorkspaceAttachment(); try await second.waitForWorkspaceAttachment()
            let pageA = try editor(first), pageB = try editor(second)
            let openedA = try result(await request("collaborationOpen", params: ["itemId": idA, "path": originalA.path, "hash": originalA.hash], in: pageA))
            let openedB = try result(await request("collaborationOpen", params: ["itemId": idB, "path": originalB.path, "hash": originalB.hash], in: pageB))
            let tokenA = try XCTUnwrap(openedA["sessionToken"] as? String), tokenB = try XCTUnwrap(openedB["sessionToken"] as? String)
            let engine = try XCTUnwrap(connections.first?.collaborationEngine)
            let originalPageValue = try await pageA.evaluateJavaScript("window.fixtureDocumentID")
            let originalPage = try XCTUnwrap(originalPageValue as? String)
            for (controller, page, itemId, document) in [(first, pageA, idA, originalA), (second, pageB, idB, originalB)] {
                let selection: [String: Any] = ["id": UUID().uuidString, "method": "finderSelection",
                    "params": ["workspaceRoot": root.path, "path": document.path, "itemId": itemId]]
                let json = String(decoding: try JSONSerialization.data(withJSONObject: selection), as: UTF8.self)
                _ = try await page.evaluateJavaScript("webkit.messageHandlers.localVault.postMessage(\(json));true")
                var accepted = false
                for _ in 0..<250 {
                    if controller.documentExportPromise() != nil { accepted = true; break }
                    try await Task.sleep(nanoseconds: 20_000_000)
                }
                XCTAssertTrue(accepted, "Native selection must be accepted before simulating renderer failure")
            }
            let store = LocalVaultDocumentStore(root: root)
            let body = "Exact offline edit — café 👋\nSecond line."
            let pending = try checkpoint(document: originalA, id: idA, token: tokenA, generation: 1, body: body)
            let pendingJournal = try XCTUnwrap(pending["journal"] as? String)
            _ = try result(await request("collaborationCheckpoint", params: pending, in: pageA))
            let saved = try store.read(path: originalA.path)
            XCTAssertEqual(saved.contents.markdown.components(separatedBy: body).count, 2)
            let archive = try store.url(for: saved.path)
            let savedBytes = try Data(contentsOf: archive)

            let releaseInput = try XCTUnwrap(first.acquireExitInputFence())
            defer { releaseInput() }
            if ProcessInfo.processInfo.environment["TEXTTEXT_TEST_REAL_RENDERER_EXIT"] == "1" {
                var reloadStarted = false
                let loading = pageA.observe(\.isLoading, options: [.new]) { _, change in
                    if change.newValue == true { reloadStarted = true }
                }
                defer { loading.invalidate() }
                try terminateTestWebContentProcess(pageA, preserving: pageB)
                for _ in 0..<250 {
                    if reloadStarted { break }
                    try await Task.sleep(nanoseconds: 20_000_000)
                }
                _ = try XCTUnwrap(reloadStarted ? pageA : nil, "Recovery did not start a reload.")
            } else {
                first.webViewWebContentProcessDidTerminate(pageA)
                XCTAssertTrue(first.rendererUnavailable)
                XCTAssertTrue(first.window?.contentView === pageA)
            }
            let quotedOldPage = String(decoding: try JSONSerialization.data(withJSONObject: originalPage, options: [.fragmentsAllowed]), as: UTF8.self)
            try await waitFor("window.fixtureDocumentID!==\(quotedOldPage)&&typeof window.texttextFlushForNativeClose==='function'", in: pageA)
            // Native didFinish removes this one-shot recovery script before attempting the open.
            for _ in 0..<250 {
                if !pageA.configuration.userContentController.userScripts.contains(where: { $0.source == "window.texttextFreshWindow = true;" }) { break }
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertFalse(pageA.configuration.userContentController.userScripts.contains { $0.source == "window.texttextFreshWindow = true;" })
            let openedWhileFenced = try await pageA.evaluateJavaScript("!!window.fixtureOpened") as? Bool
            XCTAssertEqual(openedWhileFenced, false)
            let prematurelySaved = await withCheckedContinuation { continuation in
                first.flushForQuit { continuation.resume(returning: $0) }
            }
            XCTAssertFalse(prematurelySaved, "An idle replacement page cannot acknowledge the deferred note.")
            XCTAssertNil(first.lastFlushDurability)
            releaseInput()
            try await waitFor("!!window.fixtureOpened", in: pageA)
            let restored = try await pageA.evaluateJavaScript("window.fixtureOpened") as? [String: Any]
            XCTAssertEqual(restored?["itemId"] as? String, idA)
            XCTAssertEqual(restored?["path"] as? String, originalA.path)
            XCTAssertFalse(first.rendererUnavailable)
            XCTAssertTrue(first.window?.contentView === pageA)
            XCTAssertEqual(try Data(contentsOf: archive), savedBytes)
            // Even after dispatch, the fixture reports idle until the exact selection is acknowledged.
            let receiptDuringOpen = Task { @MainActor in
                await withCheckedContinuation { continuation in
                    first.flushForQuit { continuation.resume(returning: $0) }
                }
            }
            // A reported selection of the other window's note cannot satisfy the wait.
            let wrongSelection = try JSONSerialization.data(withJSONObject: ["path": originalB.path, "itemId": idB, "workspaceRoot": root.path])
            _ = try await pageA.evaluateJavaScript("window.fixtureSend('wrong-selection','finderSelection',\(String(decoding: wrongSelection, as: UTF8.self)));true")
            let acknowledgedWrongSelection = await receiptDuringOpen.value
            XCTAssertFalse(acknowledgedWrongSelection)
            XCTAssertNil(first.lastFlushDurability)
            // The unconfirmed replacement reports a different selection, then crashes.
            // Manual reopening must still target the original pending note.
            let replacementPageValue = try await pageA.evaluateJavaScript("window.fixtureDocumentID")
            let replacementPage = try XCTUnwrap(replacementPageValue as? String)
            if ProcessInfo.processInfo.environment["TEXTTEXT_TEST_REAL_RENDERER_EXIT"] == "1" {
                try terminateTestWebContentProcess(pageA, preserving: pageB)
                for _ in 0..<250 {
                    if first.window?.contentView !== pageA { break }
                    try await Task.sleep(for: .milliseconds(20))
                }
            } else {
                first.webViewWebContentProcessDidTerminate(pageA)
            }
            XCTAssertFalse(first.window?.contentView === pageA)
            let panel = try XCTUnwrap(first.window?.contentView)
            let controls = try XCTUnwrap(panel.subviews.first as? NSStackView)
            let reopen = try XCTUnwrap(controls.arrangedSubviews.compactMap { $0 as? NSButton }.first { $0.title == "Reopen editor" })
            reopen.performClick(nil)
            let quotedReplacement = String(decoding: try JSONSerialization.data(withJSONObject: replacementPage, options: [.fragmentsAllowed]), as: UTF8.self)
            try await waitFor("window.fixtureDocumentID!==\(quotedReplacement)&&!!window.fixtureOpened", in: pageA)
            let restoredAgain = try await pageA.evaluateJavaScript("window.fixtureOpened") as? [String: Any]
            XCTAssertEqual(restoredAgain?["itemId"] as? String, idA)
            XCTAssertEqual(restoredAgain?["path"] as? String, originalA.path)
            XCTAssertEqual(try Data(contentsOf: archive), savedBytes)
            let exactSelection = try JSONSerialization.data(withJSONObject: ["path": originalA.path, "itemId": idA, "workspaceRoot": root.path])
            _ = try await pageA.evaluateJavaScript("window.fixtureSend('exact-selection','finderSelection',\(String(decoding: exactSelection, as: UTF8.self)));true")
            let acknowledgedExactSelection = await withCheckedContinuation { continuation in
                first.flushForQuit { continuation.resume(returning: $0) }
            }
            XCTAssertTrue(acknowledgedExactSelection)
            let fresh = try result(await request("collaborationOpen", params: ["itemId": idA, "path": saved.path, "hash": saved.hash], in: pageA))
            XCTAssertNotEqual(fresh["sessionToken"] as? String, tokenA)
            XCTAssertEqual(fresh["journal"] as? String, pendingJournal, "The replacement renderer must receive the exact pending journal.")
            let peerPath = await engine.sharedSessionPath(sessionToken: tokenB, itemId: idB)
            XCTAssertEqual(peerPath, originalB.path)
            _ = try result(await request("collaborationCheckpoint", params: checkpoint(document: originalB, id: idB,
                token: tokenB, generation: 1, body: "Peer keeps editing through renderer recovery"), in: pageB))
            XCTAssertTrue(try LocalVaultDocumentStore(root: root).read(path: originalB.path).contents.markdown.contains("Peer keeps editing through renderer recovery"))
            XCTAssertEqual(connections.count, 1)
            XCTAssertTrue(connections.first?.collaborationEngine === engine)
            XCTAssertFalse(first.window?.isVisible ?? true); XCTAssertFalse(second.window?.isVisible ?? true)
            XCTAssertNil(first.window?.attachedSheet)
            await first.shutdownAndWait(); await second.shutdownAndWait(); await pool.retireAllAndWait()
            session.invalidateAndCancel()
        } catch {
            await first.shutdownAndWait(); await second.shutdownAndWait(); await pool.retireAllAndWait()
            session.invalidateAndCancel(); throw error
        }
    }
}

private enum PooledWindowFixtureError: Error { case timeout, persist }
private final class PooledWindowBlockedNetwork: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
    override func stopLoading() {}
}
private actor PooledWindowSeedTransport: LocalVaultSyncTransport {
    private var items: [String: LocalVaultRemoteItem] = [:]
    private var bytes: [String: Data] = [:]
    func manifest() async throws -> [LocalVaultRemoteItem] { Array(items.values) }
    func download(itemId: String) async throws -> LocalVaultRemotePack {
        guard let item = items[itemId], let data = bytes[itemId] else { throw LocalVaultSyncFailure.invalidResponse }
        return .init(data: data, relativePath: item.relativePath, revision: item.revision)
    }
    func upload(itemId: String, path: String, data: Data, baseRevision: String?, operationId: String, nativeEditor: Bool) async throws -> String {
        let revision = TextTextStableDigest.sha256Hex(data)
        items[itemId] = .init(itemId: itemId, relativePath: path, revision: revision); bytes[itemId] = data
        return revision
    }
    func rename(itemId: String, from: String, to: String, baseRevision: String, operationId: String) async throws -> String { throw LocalVaultSyncFailure.invalidResponse }
    func delete(itemId: String, path: String, baseRevision: String, operationId: String) async throws { throw LocalVaultSyncFailure.invalidResponse }
}
