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
        try Data("<html><body>Isolated editor</body></html>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: directory,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let window = try XCTUnwrap(controller.window)
        let editor = try XCTUnwrap(window.contentView as? WKWebView)
        XCTAssertFalse(window.isVisible)
        var pendingSave: Bool?
        controller.flushForSignOut { pendingSave = $0 }
        controller.webViewWebContentProcessDidTerminate(editor)
        XCTAssertEqual(pendingSave, false)
        XCTAssertTrue(controller.rendererUnavailable)
        XCTAssertFalse(window.contentView === editor)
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
        XCTAssertEqual(try Data(contentsOf: entry), Data("<html><body>Isolated editor</body></html>".utf8))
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
        // The offscreen page is intentionally left alive while invoking the
        // real delegate: this exercises messages queued behind termination.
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
