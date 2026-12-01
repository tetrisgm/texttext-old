import AppKit
import XCTest
@testable import TextTextApp

final class AccountGateStartupTests: XCTestCase {
    @MainActor
    func testAccountGateCanWarmBeforeApplicationFinishesLaunching() throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: nil)
        XCTAssertNil(store.loadCredentials())

        let app = AppDelegate(store: store)
        let controller = app.makeAccountGateWindow()
        let window = try XCTUnwrap(controller.window)

        XCTAssertEqual(window.title, "Sign in · TextText")
        XCTAssertFalse(window.isVisible)
        XCTAssertNotNil(controller.onSignIn)
    }
}
