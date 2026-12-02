import AppKit
import WebKit
import XCTest
import TextTextCLICore
import TextTextFileProviderKit
import TextTextWorkspaceCore
@testable import TextTextApp

final class LocalVaultWindowTests: XCTestCase {
    @MainActor
    func testUnboundListingAllowsLocalFilesAndDeniesMissingHostedPermissions() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-unbound-listing-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let files = DocumentStore(root: root)
        let note = try files.create(title: "Local note", body: "Existing local contents.")

        func listing() throws -> [String: Any] {
            LocalVaultWindowController.withCapabilities(try LocalVaultWindowController.list(root: root), nil)
        }
        let local = try listing()
        XCTAssertEqual(local["localOnly"] as? Bool, true)
        XCTAssertEqual(local["fullAccess"] as? Bool, true)
        XCTAssertEqual(local["canCreateContent"] as? Bool, true)
        XCTAssertEqual((local["items"] as? [[String: Any]])?.first?["canEditContent"] as? Bool, true)
        XCTAssertEqual(try files.readMarkdown(at: note).contains("Existing local contents."), true)

        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "offline-fixture")
        try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
        let bound = try listing()
        XCTAssertEqual(bound["localOnly"] as? Bool, false)
        XCTAssertEqual(bound["fullAccess"] as? Bool, false)
        XCTAssertEqual(bound["canCreateContent"] as? Bool, false)
        XCTAssertEqual((bound["items"] as? [[String: Any]])?.first?["canEditContent"] as? Bool, false)

        try Data("unreadable binding".utf8).write(to: root.appendingPathComponent(".texttext/workspace-binding.json"), options: .atomic)
        let unreadable = try listing()
        XCTAssertEqual(unreadable["localOnly"] as? Bool, false)
        XCTAssertEqual(unreadable["canCreateContent"] as? Bool, false)
        XCTAssertTrue(FileManager.default.fileExists(atPath: note.path))
    }

    func testUnboundFolderIntroductionFencesReplacementAndReplaysOnlyItsOwnArchive() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-unbound-intro-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = LocalVaultDocumentStore(root: root)
        try store.createFolder("Notes")
        let oldId = try store.localFolderIntroductionIdentity("Notes")
        try FileManager.default.moveItem(at: root.appendingPathComponent("Notes"), to: root.appendingPathComponent("Previous"))
        try store.createFolder("Notes")
        let currentId = try store.localFolderIntroductionIdentity("Notes")
        let operation = UUID()
        let itemId = operation.uuidString.lowercased()
        XCTAssertNotEqual(currentId, oldId)
        XCTAssertThrowsError(try store.createUnboundFolderIntroduction(folder: "Notes", folderId: oldId, operation: operation))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("Notes").path), [])
        let first = try store.createUnboundFolderIntroduction(folder: "Notes", folderId: currentId, operation: operation)
        XCTAssertEqual(first.path, "Notes/Folder page \(itemId).textpack")
        XCTAssertEqual(MarkdownIdentityCodec.extract(from: first.contents.markdown)?.itemId, itemId)
        XCTAssertEqual(try store.createUnboundFolderIntroduction(folder: "Notes", folderId: currentId, operation: operation).hash, first.hash)
        XCTAssertThrowsError(try store.createUnboundFolderIntroduction(folder: "Notes", folderId: currentId, operation: UUID()))
        try store.delete(path: first.path, expectedHash: first.hash)
        XCTAssertThrowsError(try store.createUnboundFolderIntroduction(folder: "Notes", folderId: currentId, operation: operation))
    }

    @MainActor
    func testSelectingEmptyAccountFolderDoesNotSeedLocalTemplatesOrDocuments() throws {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-no-local-seed-\(UUID().uuidString)")
        let root = temporary.appendingPathComponent("Workspace")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let entry = temporary.appendingPathComponent("index.html")
        try Data("<!doctype html><p>Fixture</p>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: root,
            websiteDataStore: .nonPersistent(), credentials: { nil })
        defer { controller.close() }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), [],
            "Folder selection waits for authoritative account provisioning, even when offline.")
    }

    @MainActor
    func testSignedInBundledEditorReadsWritesAndObservesRealFilesWhileOffline() async throws {
        _ = NSApplication.shared
        let repository = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let bundle = ProcessInfo.processInfo.environment["TEXTTEXT_VAULT_WINDOW_TEST_BUNDLE"]
            .map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? repository.appendingPathComponent("mac/build/LocalVault")
        let entry = bundle.appendingPathComponent("index.html")
        guard FileManager.default.fileExists(atPath: entry.path) else {
            throw XCTSkip("Run node scripts/build-local-vault.mjs before the native editor integration test")
        }
        for name in ["app.js", "app.css", "mirror-policy.js", "mirror-policy.json"] {
            XCTAssertTrue(FileManager.default.fileExists(atPath: bundle.appendingPathComponent(name).path),
                "Rebuild the complete current local UI before the native integration test: missing \(name)")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-native-vault-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let binding = try LocalVaultSyncBinding(origin: URL(string: "http://127.0.0.1:1")!, workspaceId: "offline-fixture")
        let account = LocalVaultAccountCredential(origin: binding.origin,
            token: "offline-test-fixture", accountId: "offline-fixture-account")
        try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
        // Provision the verified profile before any document/helper state exists.
        // A legacy tuple or accountless cache must not grant this window writes.
        try LocalVaultAccountRootOwnership.open(root: root, binding: binding,
            accountId: try XCTUnwrap(account.accountId))
        let files = DocumentStore(root: root)
        let target = try files.create(title: "Integration", body: "Original body.")
        let itemId = try XCTUnwrap(files.itemId(at: target))
        let capabilities = try JSONDecoder().decode(LocalVaultSyncCapabilities.self,
            from: JSONSerialization.data(withJSONObject: [
                "fullAccess": true, "canCreateContent": true, "writableFolders": [],
                "writableItems": [itemId], "knownPaths": [target.lastPathComponent],
                "writablePaths": [target.lastPathComponent],
                "pathIdentities": [target.lastPathComponent: itemId]
            ]))
        try LocalVaultCapabilityCache.write(capabilities, root: root, binding: binding,
            accountId: account.accountId)
        XCTAssertNil(try LocalVaultCapabilityCache.read(root: root, binding: binding),
            "An account-bound permission cache must not authorize a legacy identity.")
        let controller = LocalVaultWindowController(entry: entry, root: root,
            websiteDataStore: .nonPersistent(), verifiedCredentials: { account })
        defer { controller.shutdown(); controller.close() }
        let view = try XCTUnwrap(controller.window?.contentView as? WKWebView)
        let accountToggle = "document.querySelector('.vault-account-toggle')"
        let signedInMenu = """
            Array.from(document.querySelectorAll('.vault-account-menu button')).some(button => button.textContent.trim() === 'Log out')
            """
        try await until(view: view) {
            (try? await view.evaluateJavaScript("!!(\(accountToggle))") as? Bool) == true
        }
        _ = try await view.evaluateJavaScript("\(accountToggle).click()")
        try await until(view: view) {
            (try? await view.evaluateJavaScript(signedInMenu) as? Bool) == true
        }
        _ = try await view.evaluateJavaScript("\(accountToggle).click()")
        XCTAssertTrue(controller.openFile(target), "The native bridge should open a file inside its selected local root.")
        try await until(view: view) {
            (try? await view.evaluateJavaScript("document.querySelector('[aria-label=\"Note card\"]')?.innerText.includes('Original body.') === true && document.querySelector('button[aria-label=\"Edit card\"]') !== null") as? Bool) == true
        }
        _ = try await view.evaluateJavaScript("document.querySelector('button[aria-label=\"Edit card\"]').click()")
        try await until(view: view) {
            (try? await view.evaluateJavaScript("document.querySelector('[aria-label=\"Document body\"]')?.textContent?.trim()") as? String) == "Original body."
        }
        let editableOffline = (try? await view.evaluateJavaScript("document.querySelector('[aria-label=\"Document body\"]')?.isContentEditable")) as? Bool
        XCTAssertEqual(editableOffline, true,
            "Verified offline permissions must mount the actual writable editor.")
        _ = try await view.evaluateJavaScript("\(accountToggle).click()")
        let signedInRemains = (try? await view.evaluateJavaScript(signedInMenu) as? Bool) == true
        XCTAssertTrue(signedInRemains,
            "A signed-in account must retain local editing while the server is offline.")
        _ = try await view.evaluateJavaScript("\(accountToggle).click()")
        _ = try await view.evaluateJavaScript("const body=document.querySelector('[aria-label=\"Document body\"]'); body.focus(); body.textContent='Human edited the real file.'; body.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));")
        try await until(view: view) { (try? files.readMarkdown(at: target).contains("Human edited the real file.")) == true }
        // Simulate an external editor atomically replacing text.md inside the
        // actual ZIP, without any app command, HTTP call, or database mutation.
        let temporary = root.appendingPathComponent(".external-edit")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        let before = try TextTextTextBundlePackage.read(from: target, in: temporary)
        let package = try TextTextTextBundlePackage.materialize(
            canonicalMarkdown: before.markdown.replacingOccurrences(of: "Human edited the real file.", with: "Agent edited the file directly."),
            documentJSON: before.documentJSON, templateJSON: before.templateJSON,
            assets: [], sourceURL: nil, in: temporary)
        let changed = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: temporary)
        try Data(contentsOf: changed).write(to: target, options: .atomic)
        try await until(view: view) {
            (try? await view.evaluateJavaScript("document.querySelector('[aria-label=\"Document body\"]')?.textContent?.trim()") as? String) == "Agent edited the file directly."
        }
        XCTAssertTrue(try files.readMarkdown(at: target).contains("Agent edited the file directly."))
        XCTAssertEqual(view.url?.standardizedFileURL, entry.standardizedFileURL)
    }

    @MainActor
    private func until(view: WKWebView, _ condition: () async throws -> Bool) async throws {
        for _ in 0..<240 {
            if try await condition() { return }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        let rendered = (try? await view.evaluateJavaScript("document.body.innerText")) ?? "No page"
        let buttons = (try? await view.evaluateJavaScript("Array.from(document.querySelectorAll('button[aria-label]')).map(button => button.getAttribute('aria-label'))")) ?? "No button labels"
        let state = (try? await view.evaluateJavaScript("JSON.stringify({url: location.href, hash: location.hash, folders: !!document.querySelector('nav[aria-label=\\\"Folders\\\"]'), connection: document.querySelector('[aria-label=\\\"Web connection\\\"]')?.innerText, buttons: Array.from(document.querySelectorAll('button[aria-label]')).map(button => button.getAttribute('aria-label')), locations: Object.keys(localStorage).filter(key => key.startsWith('texttext:vault-location:')).map(key => [key, localStorage.getItem(key)])})")) ?? "No page state"
        XCTFail("The native file editor did not reach the expected state: \(rendered)\nButtons: \(buttons)\nState: \(state)")
        throw CocoaError(.coderInvalidValue)
    }
}
