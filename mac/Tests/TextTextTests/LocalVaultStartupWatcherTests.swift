import AppKit
import WebKit
import XCTest
import TextTextFileProviderKit
import TextTextWorkspaceCore
@testable import TextTextApp

final class LocalVaultStartupWatcherTests: XCTestCase {
    @MainActor
    func testSlowFolderWatcherDoesNotBlockFirstWindow() throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("startup-watcher-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let entry = root.appendingPathComponent("index.html")
        try "<html><body>Startup fixture</body></html>".write(to: entry, atomically: true, encoding: .utf8)
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "startup-fixture")
        try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
        let gate = DispatchSemaphore(value: 0)
        let entered = expectation(description: "Watcher creation started")
        var hooks = LocalVaultWindowController.TestDependencies()
        hooks.connectsAutomatically = false
        hooks.createWatcher = { _, _ in
            entered.fulfill()
            _ = gate.wait(timeout: .now() + 3)
            return nil
        }
        let started = Date()
        let controller = LocalVaultWindowController(entry: entry, root: root, websiteDataStore: .nonPersistent(), testDependencies: hooks)
        defer { gate.signal(); controller.shutdown(); controller.close() }
        XCTAssertNotNil(controller.window)
        XCTAssertLessThan(Date().timeIntervalSince(started), 1, "Folder watching must not stall the first window")
        wait(for: [entered], timeout: 2)
    }
}
