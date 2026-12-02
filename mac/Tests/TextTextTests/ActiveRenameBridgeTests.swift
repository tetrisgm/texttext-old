import AppKit
import WebKit
import XCTest
import TextTextSyncTestSupport
import TextTextWorkspaceCore
@testable import TextTextFileProviderKit
@testable import TextTextApp

/// Real native IPC and scheduled HTTP sync, with only fixture-owned files and
/// transport authority. No production account or visible window is involved.
final class ActiveRenameBridgeTests: XCTestCase {
    @MainActor
    func testClosedCleanOwnerRenamePublishesNewPathAndCanReacquire() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_VAULT_HTTP_TEST"] == "1",
              let bundlePath = ProcessInfo.processInfo.environment["TEXTTEXT_MIRROR_POLICY_BUNDLE"] else {
            throw XCTSkip("Requires explicit loopback and packaged mirror policy")
        }
        _ = NSApplication.shared
        var repository = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { repository.deleteLastPathComponent() }
        let fm = FileManager.default
        let temporary = fm.temporaryDirectory.appendingPathComponent("active-rename-wk-" + UUID().uuidString).resolvingSymlinksInPath()
        let root = temporary.appendingPathComponent("Workspace"), serverRoot = temporary.appendingPathComponent("server")
        let page = temporary.appendingPathComponent("page"), ready = temporary.appendingPathComponent("ready.json")
        let source = "Nested/Original.textpack", destination = "Nested/Renamed.textpack"
        let itemId = "b1234567-1234-4234-8234-123456789abc", accountId = "active-rename-fixture"
        for directory in [root, page, serverRoot.appendingPathComponent("contract-workspace/Nested")] {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        let previousDeviceState = LocalVaultDeviceState.exchangeConfiguredBase(temporary.appendingPathComponent("private-state"))
        defer { _ = LocalVaultDeviceState.exchangeConfiguredBase(previousDeviceState) }
        let builtin = try BuiltinTextPackDocument.create(title: "Rename fixture", body: "Exact saved rename body")
        let markdown = "---\ntextTextId: \"\(itemId)\"\ntitle: Rename fixture\n---\n\nExact saved rename body"
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: markdown,
            documentJSON: builtin.documentJSON, templateJSON: builtin.templateJSON, assets: [], sourceURL: nil, in: temporary)
        let archive = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: temporary)
        try fm.copyItem(at: archive, to: serverRoot.appendingPathComponent("contract-workspace/" + source))
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.currentDirectoryURL = repository
        process.arguments = ["node", "--import", "tsx", "scripts/vault-http-test-server.ts", serverRoot.path, ready.path]
        process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
        try process.run()
        defer {
            if process.isRunning { process.terminate(); process.waitUntilExit() }
            try? fm.removeItem(at: LocalVaultDeviceState.directory(root: root))
            try? fm.removeItem(at: temporary)
        }
        for _ in 0..<500 {
            if fm.fileExists(atPath: ready.path) || !process.isRunning { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        struct Ready: Decodable { let origin: URL }
        let endpoint = try JSONDecoder().decode(Ready.self, from: Data(contentsOf: ready)).origin
        let binding = try LocalVaultSyncBinding(origin: endpoint, workspaceId: "contract-workspace")
        let account = LocalVaultAccountCredential(origin: endpoint, token: "vault-http-fixture", accountId: accountId)
        try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
        try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: accountId)
        let transport = try HTTPLocalVaultSyncTransport(origin: endpoint, workspaceId: binding.workspaceId,
            token: account.token, accountId: accountId)
        let seed = try makeTestSync(root: root, binding: binding, transport: transport, accountId: accountId)
        _ = try await seed.sync()
        for filename in ["mirror-policy.js", "mirror-policy-native.js", "mirror-policy.json"] {
            try fm.copyItem(at: URL(fileURLWithPath: bundlePath).appendingPathComponent(filename), to: page.appendingPathComponent(filename))
        }
        let entry = page.appendingPathComponent("index.html")
        try Data("<!doctype html><script>window.replies={};window.addEventListener('texttext:vault-reply',e=>window.replies[e.detail.id]=e.detail);window.ready=true;window.texttextFlushForNativeClose=async()=>({ok:true,idle:true,durability:{outcome:'durable'}});</script>".utf8).write(to: entry)
        var completedSyncPasses = 0
        var syncDiagnostics: [String] = []
        var attachedConnection: LocalVaultConnectionController?
        let controller = LocalVaultWindowController(entry: entry, root: root, restoreLocation: false,
            websiteDataStore: .nonPersistent(), verifiedCredentials: { account },
            testDependencies: .init(syncPass: { engine in
                let report = try await engine.sync()
                completedSyncPasses += 1
                syncDiagnostics.append("pass \(completedSyncPasses): errors=\(report.errors), conflicts=\(report.conflicts), uploaded=\(report.uploaded), downloaded=\(report.downloaded), hasMore=\(report.hasMore)")
                return report
            }, observesFiles: ProcessInfo.processInfo.environment["TEXTTEXT_RENAME_OBSERVE_FILES"] == "1", connectsAutomatically: false, didCreateConnection: { attachedConnection = $0 }))
        do {
            try await controller.waitForWorkspaceAttachment()
            let connection = try XCTUnwrap(attachedConnection)
            _ = try await connection.prepareForAttachment()
            let view = try XCTUnwrap(controller.window?.contentView as? WKWebView)
            func wait(_ expression: String) async throws {
                for _ in 0..<500 {
                    if !view.isLoading, (try? await view.evaluateJavaScript(expression)) as? Bool == true { return }
                    try await Task.sleep(nanoseconds: 20_000_000)
                }
                XCTFail("Native rename page did not settle: \(expression)")
                throw CocoaError(.coderInvalidValue)
            }
            try await wait("window.ready===true")
            func rpc(_ method: String, _ params: [String: Any]) async throws -> [String: Any] {
                let id = UUID().uuidString
                let data = try JSONSerialization.data(withJSONObject: ["id": id, "method": method, "params": params])
                _ = try await view.evaluateJavaScript("webkit.messageHandlers.localVault.postMessage(\(String(decoding: data, as: UTF8.self)));true")
                try await wait("!!window.replies['\(id)']")
                let received = try await view.evaluateJavaScript("window.replies['\(id)']")
                let reply = try XCTUnwrap(received as? [String: Any])
                XCTAssertNil(reply["error"], "Native \(method) failed: \(reply)")
                return try XCTUnwrap(reply["result"] as? [String: Any])
            }
            let store = LocalVaultDocumentStore(root: root), original = try store.read(path: source)
            let opened = try await rpc("collaborationOpen", ["itemId": itemId, "path": source, "hash": original.hash])
            let token = try XCTUnwrap(opened["sessionToken"] as? String)
            let revision = try XCTUnwrap(opened["acknowledgedRevision"] as? String)
            // A clean durable projection still has a path-bound native journal,
            // which must survive the rename without retaining an active lease.
            let journal: [String: Any] = ["version": 1, "journalGeneration": 1, "accountId": accountId,
                "epoch": 1, "seq": 0, "revision": revision, "relativePath": source,
                "update": "AAA=", "pending": [], "batch": NSNull()]
            let saved = try await rpc("collaborationCheckpoint", ["itemId": itemId, "sessionToken": token,
                "hash": original.hash, "epoch": 1, "seq": 0, "revision": revision, "journalGeneration": 1,
                "journal": String(decoding: JSONSerialization.data(withJSONObject: journal), as: UTF8.self), "pending": false,
                "markdown": original.contents.markdown, "documentJSON": try XCTUnwrap(original.contents.documentJSON)])
            let savedHash = try XCTUnwrap(saved["hash"] as? String)
            _ = try await rpc("collaborationClose", ["itemId": itemId, "sessionToken": token])
            XCTAssertFalse(controller.ownsSharedItem(itemId: itemId, root: root))
            // Consume the close-triggered pass before renaming so that an old
            // scheduled close cannot stand in for the rename's own sync wake.
            for _ in 0..<500 {
                if completedSyncPasses > 0 { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            XCTAssertGreaterThan(completedSyncPasses, 0, "Close-triggered sync did not complete: \(connection.status)")
            let passesBeforeRename = completedSyncPasses
            let renamed = try await rpc("rename", ["path": source, "hash": savedHash, "newPath": destination])
            XCTAssertEqual(renamed["path"] as? String, destination)
            XCTAssertFalse(fm.fileExists(atPath: root.appendingPathComponent(source).path))
            let current = try store.read(path: destination)
            let reopened = try await rpc("collaborationOpen", ["itemId": itemId, "path": destination, "hash": current.hash])
            let newToken = try XCTUnwrap(reopened["sessionToken"] as? String)
            XCTAssertNotEqual(newToken, token)
            var published: LocalVaultRemoteItem?
            for _ in 0..<250 {
                published = try await transport.manifest().first { $0.itemId == itemId && !$0.isDeleted }
                if published?.relativePath == destination { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            let checkpoint = try await connection.collaborationEngine?.readSharedCheckpoint(itemId: itemId)
            let stateData = try Data(contentsOf: LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json"))
            let state = try XCTUnwrap(try JSONSerialization.jsonObject(with: stateData) as? [String: Any])
            let baseline = (state["baselines"] as? [String: Any])?[itemId]
            let diagnostics = "passes before rename=\(passesBeforeRename), after=\(completedSyncPasses); reports=\(syncDiagnostics.suffix(5)); status=\(connection.status); checkpoint=\(String(describing: checkpoint)); baseline=\(String(describing: baseline))"
            XCTAssertEqual(published?.relativePath, destination, "Rename completion must wake sync without a filesystem watcher or manual Sync action. \(diagnostics)")
            let downloaded = try await transport.download(itemId: itemId)
            XCTAssertEqual(downloaded.relativePath, destination)
            XCTAssertTrue(try store.read(path: destination).contents.markdown.contains("Exact saved rename body"))
            let remoteCopy = temporary.appendingPathComponent("RemoteReadback.textpack")
            try downloaded.data.write(to: remoteCopy)
            let remote = try LocalVaultDocumentStore(root: temporary).read(path: remoteCopy.lastPathComponent)
            XCTAssertEqual(MarkdownIdentityCodec.extract(from: remote.contents.markdown)?.itemId, itemId)
            XCTAssertTrue(remote.contents.markdown.contains("Exact saved rename body"))
            _ = try await rpc("collaborationClose", ["itemId": itemId, "sessionToken": newToken])
            XCTAssertFalse(controller.ownsSharedItem(itemId: itemId, root: root))
            // The next move follows an acknowledged rename and a fresh owner,
            // matching move-to-parent followed immediately by export/navigation.
            let beforeMove = try store.read(path: destination)
            let secondOpened = try await rpc("collaborationOpen", ["itemId": itemId, "path": destination, "hash": beforeMove.hash])
            let secondToken = try XCTUnwrap(secondOpened["sessionToken"] as? String)
            _ = try await rpc("collaborationClose", ["itemId": itemId, "sessionToken": secondToken])
            let parentPath = "Renamed.textpack"
            _ = try await rpc("rename", ["path": destination, "hash": beforeMove.hash, "newPath": parentPath])
            let moved = try store.read(path: parentPath)
            let movedOpened = try await rpc("collaborationOpen", ["itemId": itemId, "path": parentPath, "hash": moved.hash])
            let movedToken = try XCTUnwrap(movedOpened["sessionToken"] as? String)
            for _ in 0..<250 {
                published = try await transport.manifest().first { $0.itemId == itemId && !$0.isDeleted }
                if published?.relativePath == parentPath { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            XCTAssertEqual(published?.relativePath, parentPath, "A second move must preserve naming authority: \(syncDiagnostics.suffix(5)); \(connection.status)")
            let movedReadback = try await transport.download(itemId: itemId)
            XCTAssertEqual(movedReadback.relativePath, parentPath)
            try movedReadback.data.write(to: remoteCopy)
            let secondRemote = try LocalVaultDocumentStore(root: temporary).read(path: remoteCopy.lastPathComponent)
            XCTAssertEqual(MarkdownIdentityCodec.extract(from: secondRemote.contents.markdown)?.itemId, itemId)
            XCTAssertTrue(secondRemote.contents.markdown.contains("Exact saved rename body"))
            _ = try await rpc("collaborationClose", ["itemId": itemId, "sessionToken": movedToken])
            let closed = await withCheckedContinuation { continuation in controller.flushForSignOut { continuation.resume(returning: $0) } }
            XCTAssertTrue(closed, "A clean renamed item must not leave the window blocked by a phantom owner")
            XCTAssertFalse(controller.window?.isVisible ?? true)
            await controller.shutdownAndWait()
        } catch {
            await controller.shutdownAndWait()
            throw error
        }
    }
}
