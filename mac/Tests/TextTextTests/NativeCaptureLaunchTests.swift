import AppKit
import WebKit
import XCTest
@testable import TextTextApp

@MainActor
final class NativeCaptureLaunchTests: XCTestCase {
    func testExitFenceRejectsLateNativeCaptureAndFileOpening() throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let entry = root.appendingPathComponent("fixture.html")
        try Data("<html></html>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: root, websiteDataStore: .nonPersistent(),
            testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let release = try XCTUnwrap(controller.acquireExitInputFence())
        let launch = try XCTUnwrap(NativeCaptureLaunch(mode: .mixed, text: "Late clipboard"))
        controller.requestCapture(launch)
        XCTAssertNil(controller.pendingCaptureLaunch)
        XCTAssertFalse(controller.openFile(root.appendingPathComponent("Note.textpack")))
        release()
        controller.requestCapture(launch)
        XCTAssertEqual(controller.pendingCaptureLaunch?.id, launch.id)
        XCTAssertFalse(controller.window?.isVisible ?? true)
    }
    func testClipboardBoundsNeverTruncateUnicode() throws {
        let text = String(repeating: "é", count: 500_000)
        XCTAssertEqual(try XCTUnwrap(NativeCaptureLaunch(mode: .mixed, text: text)).text, text)
        XCTAssertNil(NativeCaptureLaunch(mode: .mixed, text: text + "é"))
        XCTAssertEqual(NativeCaptureLaunch(mode: .bookmark, text: "https://example.test")?.payload["mode"] as? String, "bookmark")
    }
    func testFirstLaunchWaitsForReadyEditorAndShutdownCancelsUndeliveredText() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let entry = root.appendingPathComponent("index.html")
        try Data("<script>window.attempts=0;window.launches=[];window.acceptCapture=false;window.texttextCapture=r=>{attempts++;if(!acceptCapture)return false;launches.push(r);return true;};</script>".utf8).write(to: entry)
        let controller = LocalVaultWindowController(entry: entry, root: root,
            websiteDataStore: .nonPersistent(), testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let editor = try XCTUnwrap(controller.window?.contentView as? WKWebView)
        controller.requestCapture(try XCTUnwrap(NativeCaptureLaunch(mode: .mixed, text: "Exact café\nSecond line")))
        controller.requestCapture(try XCTUnwrap(NativeCaptureLaunch(mode: .bookmark, text: "Replacement")))
        var attempted = false
        for _ in 0..<250 {
            if (try? await editor.evaluateJavaScript("window.attempts>0")) as? Bool == true { attempted = true; break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertTrue(attempted)
        var mayClose: Bool?
        controller.flushForSignOut { mayClose = $0 }
        XCTAssertEqual(mayClose, false, "An undelivered clipboard draft cannot authorize native close")
        XCTAssertNil(controller.lastFlushDurability)
        _ = try await editor.evaluateJavaScript("window.acceptCapture=true")
        var launch: [String: Any]?
        for _ in 0..<250 {
            launch = (try? await editor.evaluateJavaScript("window.launches[0]||null")) as? [String: Any]
            if launch != nil { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(launch?["text"] as? String, "Exact café\nSecond line")
        XCTAssertEqual(launch?["mode"] as? String, "mixed")
        XCTAssertEqual(launch?["workspaceRoot"] as? String, root.path)
        let deliveredCount = try await editor.evaluateJavaScript("window.launches.length") as? Int
        XCTAssertEqual(deliveredCount, 1)
        XCTAssertFalse(controller.window?.isVisible ?? true)
        for _ in 0..<250 { if controller.pendingCaptureLaunch == nil { break }; try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertNil(controller.pendingCaptureLaunch)
        _ = try await editor.evaluateJavaScript("window.acceptCapture=false")
        controller.requestCapture(try XCTUnwrap(NativeCaptureLaunch(mode: .mixed, text: "Undelivered")))
        let pending = try XCTUnwrap(controller.pendingCaptureLaunch)
        XCTAssertFalse(controller.cancelPendingCapture(id: UUID()))
        XCTAssertEqual(controller.pendingCaptureLaunch?.id, pending.id)
        XCTAssertTrue(controller.cancelPendingCapture(id: pending.id))
        XCTAssertNil(controller.pendingCaptureLaunch)
        let next = try XCTUnwrap(NativeCaptureLaunch(mode: .mixed, text: "A newer capture"))
        controller.requestCapture(next)
        XCTAssertFalse(controller.cancelPendingCapture(id: pending.id))
        XCTAssertEqual(controller.pendingCaptureLaunch?.id, next.id)
        controller.webViewWebContentProcessDidTerminate(editor)
        controller.webViewWebContentProcessDidTerminate(editor)
        let stack = try XCTUnwrap(controller.window?.contentView?.subviews.first as? NSStackView)
        let cancel = try XCTUnwrap(stack.arrangedSubviews.last as? NSButton)
        XCTAssertEqual(cancel.title, "Cancel pending capture")
        cancel.performClick(nil)
        XCTAssertNil(controller.pendingCaptureLaunch)
        let newest = try XCTUnwrap(NativeCaptureLaunch(mode: .mixed, text: "Newest retained capture"))
        controller.requestCapture(newest)
        cancel.isEnabled = true
        cancel.performClick(nil)
        XCTAssertEqual(controller.pendingCaptureLaunch?.id, newest.id, "A stale recovery control must not cancel a new request")
        XCTAssertFalse(controller.window?.isVisible ?? true)
        controller.shutdown()
        XCTAssertNil(controller.pendingCaptureLaunch)
        _ = try await editor.evaluateJavaScript("window.acceptCapture=true")
        try await Task.sleep(nanoseconds: 150_000_000)
        let finalCount = try await editor.evaluateJavaScript("window.launches.length") as? Int
        XCTAssertEqual(finalCount, 1)
    }
}
