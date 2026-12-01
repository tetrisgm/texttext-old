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

    #if !TEXTTEXT_STORE
    @MainActor
    func testColdSetupURLDoesNotStartSignInBeforeApplicationFinishesLaunching() throws {
        let application = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: nil)
        let app = AppDelegate(store: store)
        let setupURL = try XCTUnwrap(URL(string: "texttext-app://setup-codex"))

        let callbackURL = try XCTUnwrap(URL(string: "texttext-app://callback?state=fixture&code=fixture"))
        let markdownURL = root.appendingPathComponent("Note.md")

        app.application(application, open: [setupURL, callbackURL])
        app.application(application, open: [markdownURL])

        XCTAssertEqual(app.pendingLaunchURLBatches, [[setupURL, callbackURL], [markdownURL]])
    }

    @MainActor
    func testCodexSetupLinkRevealsSignedOutGateWhenURLDeliveryIsReady() throws {
        let application = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: nil)
        var gateReveals = 0
        let app = AppDelegate(store: store, bundledVaultEntry: root.appendingPathComponent("index.html"),
                              revealCodexSetup: { _ in gateReveals += 1 })
        let setupURL = try XCTUnwrap(URL(string: "texttext-app://setup-codex"))

        app.application(application, open: [setupURL])
        XCTAssertEqual(gateReveals, 0)

        app.deliverPendingLaunchURLs()
        XCTAssertEqual(gateReveals, 1)

        app.application(application, open: [setupURL])
        XCTAssertEqual(gateReveals, 2)

        store.saveCredentials(Credentials(token: "fixture", serverOrigin: "https://texttext.test",
                                          tokenName: "Fixture", linkedAt: Date()))
        app.application(application, open: [setupURL])
        XCTAssertEqual(gateReveals, 2)
    }
    #endif
}
