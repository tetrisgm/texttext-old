import AppKit
import WebKit
import XCTest
@testable import TextTextApp

@MainActor
final class LocalVaultRendererRecoveryTests: XCTestCase {
    func testTerminatedRendererCannotAcknowledgeSaveOrOpenModal() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let entry = directory.appendingPathComponent("index.html")
        let html = "<html><script>window.fixtureLoadId=crypto.randomUUID()</script><body>Isolated editor</body></html>"
        try Data(html.utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: directory,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let window = try XCTUnwrap(controller.window)
        let editor = try XCTUnwrap(window.contentView as? WKWebView)
        XCTAssertFalse(window.isVisible)
        var initialLoad: String?
        for _ in 0..<250 {
            initialLoad = try? await editor.evaluateJavaScript("window.fixtureLoadId||null") as? String
            if initialLoad != nil { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertNotNil(initialLoad)
        var pendingSave: Bool?
        controller.flushForSignOut { pendingSave = $0 }
        controller.webViewWebContentProcessDidTerminate(editor)
        XCTAssertEqual(pendingSave, false)
        XCTAssertTrue(controller.rendererUnavailable)
        XCTAssertTrue(window.contentView === editor)
        XCTAssertFalse(window.isVisible)
        XCTAssertNil(window.attachedSheet)
        var result: Bool?
        controller.flushForSignOut { result = $0 }
        XCTAssertEqual(result, false)
        XCTAssertNil(controller.lastFlushDurability)
        // A delayed navigation completion must not revive the failed page.
        controller.webView(editor, didFinish: nil)
        XCTAssertTrue(controller.rendererUnavailable)
        controller.presentSaveFailure()
        XCTAssertFalse(window.isVisible)
        XCTAssertNil(window.attachedSheet)
        for _ in 0..<100 {
            if !controller.rendererUnavailable { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertFalse(controller.rendererUnavailable)
        XCTAssertTrue(window.contentView === editor)
        var automaticallyReloaded = false
        for _ in 0..<250 {
            if let current = (try? await editor.evaluateJavaScript("window.fixtureLoadId||null")) as? String,
               current != initialLoad {
                automaticallyReloaded = true
                initialLoad = current
                break
            }
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        XCTAssertTrue(automaticallyReloaded)

        // A second termination in quick succession must offer explicit recovery.
        controller.webViewWebContentProcessDidTerminate(editor)
        XCTAssertTrue(controller.rendererUnavailable)
        XCTAssertFalse(window.contentView === editor)
        let panel = try XCTUnwrap(window.contentView)
        let stack = try XCTUnwrap(panel.subviews.first as? NSStackView)
        let reopen = try XCTUnwrap(stack.arrangedSubviews.last as? NSButton)
        reopen.performClick(nil)
        reopen.performClick(nil)
        for _ in 0..<100 {
            if !controller.rendererUnavailable { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertFalse(controller.rendererUnavailable)
        XCTAssertTrue(window.contentView === editor)
        XCTAssertFalse(window.isVisible)
        XCTAssertNil(window.attachedSheet)
        var reopenedSignIns = 0
        controller.onSignIn = { reopenedSignIns += 1 }
        for _ in 0..<250 {
            if let current = (try? await editor.evaluateJavaScript("window.fixtureLoadId||null")) as? String, current != initialLoad { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        _ = try await editor.evaluateJavaScript("webkit.messageHandlers.localVault.postMessage({id:'reopened-auth',method:'signIn',params:{}});true")
        for _ in 0..<250 {
            if reopenedSignIns > 0 { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(reopenedSignIns, 1, "Explicit recovery must install a usable replacement bridge")
        XCTAssertEqual(try Data(contentsOf: entry), Data(html.utf8))
    }
    func testFailedPageCannotStartQueuedSignIn() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let entry = directory.appendingPathComponent("index.html")
        try Data("<html><script>window.replies={};addEventListener('texttext:vault-reply',e=>replies[e.detail.id]=e.detail);window.ready=true;</script></html>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: directory,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let editor = try XCTUnwrap(controller.window?.contentView as? WKWebView)
        var ready = false
        for _ in 0..<250 {
            if (try? await editor.evaluateJavaScript("window.ready===true")) as? Bool == true { ready = true; break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertTrue(ready)
        var signIns = 0
        controller.onSignIn = { signIns += 1 }
        _ = try await editor.evaluateJavaScript("webkit.messageHandlers.localVault.postMessage({id:'current-auth',method:'signIn',params:{},nativePageEpoch:'forged'});true")
        for _ in 0..<250 {
            if (try await editor.evaluateJavaScript("replies['current-auth']||null")) is [String: Any] { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(signIns, 1, "The current page wrapper must attach its captured epoch, overriding supplied data")
        signIns = 0
        // The offscreen page is intentionally left alive while invoking the
        // real delegate: this exercises messages queued behind termination.
        controller.webViewWebContentProcessDidTerminate(editor)
        controller.webViewWebContentProcessDidTerminate(editor)
        _ = try await editor.evaluateJavaScript("webkit.messageHandlers.localVault.postMessage({id:'late-auth',method:'signIn',params:{}});true")
        var response: [String: Any]?
        for _ in 0..<250 {
            response = try await editor.evaluateJavaScript("replies['late-auth']||null") as? [String: Any]
            if response != nil { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertNotNil(response)
        XCTAssertEqual(signIns, 0)
        XCTAssertNotNil(response?["error"])
        XCTAssertFalse(controller.window?.isVisible ?? true)
    }

}
