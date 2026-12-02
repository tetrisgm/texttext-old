import AppKit
import WebKit
import XCTest
@testable import TextTextApp

@MainActor
final class LocalVaultRendererRecoveryTests: XCTestCase {
    func testRealWebContentProcessExitRecoversOffscreen() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_TEST_REAL_RENDERER_EXIT"] == "1" else {
            throw XCTSkip("Set TEXTTEXT_TEST_REAL_RENDERER_EXIT=1 to terminate an isolated WebKit process.")
        }
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let entry = directory.appendingPathComponent("index.html")
        try Data("<script>window.loadId=crypto.randomUUID()</script>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: directory,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let window = try XCTUnwrap(controller.window)
        let editor = try XCTUnwrap(window.contentView as? WKWebView)
        var initialLoad: String?
        for _ in 0..<250 {
            if !editor.isLoading { initialLoad = (try? await editor.evaluateJavaScript("window.loadId||null")) as? String }
            if initialLoad != nil { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let loadedID = try XCTUnwrap(initialLoad)
        var reloadStarted = false
        let loading = editor.observe(\.isLoading, options: [.new]) { _, change in
            if change.newValue == true { reloadStarted = true }
        }
        defer { loading.invalidate() }
        try terminateTestWebContentProcess(editor)
        var replacementLoad: String?
        for _ in 0..<250 {
            if reloadStarted, !editor.isLoading,
               let load = (try? await editor.evaluateJavaScript("window.loadId||null")) as? String, load != loadedID {
                replacementLoad = load
                break
            }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertNotNil(replacementLoad)
        XCTAssertFalse(controller.rendererUnavailable)
        XCTAssertTrue(window.contentView === editor)
        XCTAssertFalse(window.isVisible)
        XCTAssertNil(window.attachedSheet)
    }

    func testQuitWaitsForTheReplacementPagesDurabilityHook() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let entry = directory.appendingPathComponent("index.html")
        try Data("<body>Original</body>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: directory,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let window = try XCTUnwrap(controller.window)
        let editor = try XCTUnwrap(window.contentView as? WKWebView)
        for _ in 0..<250 {
            if !editor.isLoading, editor.url == entry { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(editor.url, entry)
        try Data("""
            <script>setTimeout(() => {
                window.texttextFlushForNativeClose = async () => ({ok:true,idle:true,durability:{outcome:'durable'}});
            }, 300)</script>
            """.utf8).write(to: entry)
        controller.webViewWebContentProcessDidTerminate(editor)
        for _ in 0..<250 {
            if !controller.rendererUnavailable { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(controller.rendererUnavailable)
        let saved = await withCheckedContinuation { continuation in
            controller.flushForQuit { continuation.resume(returning: $0) }
        }
        XCTAssertTrue(saved)
        XCTAssertEqual(controller.lastFlushDurability?["outcome"] as? String, "durable")
        XCTAssertFalse(window.isVisible)
        XCTAssertNil(window.attachedSheet)
    }

    func testStalledRecoveryNavigationOffersManualReopen() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let entry = directory.appendingPathComponent("index.html")
        try Data("<body>Ready</body>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: directory,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false,
                recoveryLoadDeadline: .milliseconds(100)))
        defer { controller.shutdown() }
        let window = try XCTUnwrap(controller.window)
        let editor = try XCTUnwrap(window.contentView as? WKWebView)
        for _ in 0..<250 {
            if !editor.isLoading, editor.url == entry { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(editor.url, entry)
        // Block the replacement page's load without touching any other process.
        try Data("<script>const end=Date.now()+1500;while(Date.now()<end){}</script>".utf8).write(to: entry)
        controller.webViewWebContentProcessDidTerminate(editor)
        for _ in 0..<100 {
            if window.contentView !== editor { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(controller.rendererUnavailable)
        let stack = try XCTUnwrap(window.contentView?.subviews.first as? NSStackView)
        XCTAssertTrue(stack.arrangedSubviews.contains { ($0 as? NSButton)?.title == "Reopen editor" })
        XCTAssertFalse(window.isVisible)
        XCTAssertNil(window.attachedSheet)
    }

    func testFailedRecoveryNavigationOffersManualReopen() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let entry = directory.appendingPathComponent("index.html")
        try Data("<body>Recovery fixture</body>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: directory,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let window = try XCTUnwrap(controller.window)
        let editor = try XCTUnwrap(window.contentView as? WKWebView)
        for _ in 0..<250 {
            if !editor.isLoading, editor.url == entry { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(editor.url, entry)
        try FileManager.default.removeItem(at: entry)
        controller.webViewWebContentProcessDidTerminate(editor)
        for _ in 0..<250 {
            if window.contentView !== editor { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertTrue(controller.rendererUnavailable)
        let stack = try XCTUnwrap(window.contentView?.subviews.first as? NSStackView)
        let reopen = try XCTUnwrap(stack.arrangedSubviews.compactMap { $0 as? NSButton }.first { $0.title == "Reopen editor" })
        XCTAssertFalse(window.isVisible)
        XCTAssertNil(window.attachedSheet)
        try Data("<body>Restored fixture</body>".utf8).write(to: entry)
        reopen.performClick(nil)
        var contents: String?
        for _ in 0..<250 {
            if window.contentView === editor, !editor.isLoading {
                contents = (try? await editor.evaluateJavaScript("document.body.textContent")) as? String
                if contents == "Restored fixture" { break }
            }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(contents, "Restored fixture")
        XCTAssertFalse(controller.rendererUnavailable)
    }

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
        #if TEXTTEXT_STRESS_ACTOR
        XCTAssertTrue(controller.stressShowsStoppedEditor)
        #endif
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
        #if TEXTTEXT_STRESS_ACTOR
        XCTAssertFalse(controller.stressShowsStoppedEditor)
        #endif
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


// These views use test-owned nonpersistent data stores. Read their PIDs
// directly so this never targets a renderer by name or touches another app.
@MainActor
func terminateTestWebContentProcess(_ editor: WKWebView, preserving peer: WKWebView? = nil) throws {
    let selector = NSSelectorFromString("_webProcessIdentifier")
    guard editor.responds(to: selector) else {
        throw XCTSkip("This WebKit version does not expose the renderer process identifier test hook.")
    }
    typealias ReadPID = @convention(c) (AnyObject, Selector) -> pid_t
    let readPID = unsafeBitCast(editor.method(for: selector), to: ReadPID.self)
    let pid = readPID(editor, selector)
    let peerPID = peer.map { readPID($0, selector) }
    let target = try XCTUnwrap(pid > 1 && pid != getpid() && pid != peerPID ? pid : nil,
        "The test WebView must own a distinct renderer.")
    XCTAssertEqual(kill(target, SIGKILL), 0)
}
