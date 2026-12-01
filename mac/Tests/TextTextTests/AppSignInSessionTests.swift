import AppKit
import XCTest
#if TEXTTEXT_STORE
import AuthenticationServices
#endif
@testable import TextTextApp

final class AppSignInSessionTests: XCTestCase {
    private final class FakeBrowser: BrowserSignInSession {
        var starts = 0, cancellations = 0
        let completion: (URL?, Error?) -> Void
        init(_ completion: @escaping (URL?, Error?) -> Void) { self.completion = completion }
        func start() -> Bool { starts += 1; return true }
        func cancel() { cancellations += 1 }
    }
    private func fixture() -> (URL, StateStore) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        return (root, StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: nil))
    }
    @MainActor
    private func buttons(_ gate: AccountGateWindowController) throws -> [NSButton] {
        let content = try XCTUnwrap(gate.window?.contentView)
        let stack = try XCTUnwrap(content.subviews.compactMap { $0 as? NSStackView }.first)
        return stack.arrangedSubviews.compactMap { $0 as? NSButton }
    }

    @MainActor
    func testOwnerCoalescesBeginAndPublishesOnlyFinalProviderTransitions() async throws {
        _ = NSApplication.shared
        let (root, store) = fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        var sessions: [FakeBrowser] = []
        let browser = AuthSessionController(store: store, makeSession: { _, _, completion in
            let session = FakeBrowser(completion); sessions.append(session); return session
        })
        let owner = AppSignInSession(store: store, browser: browser)
        var changes = 0
        owner.onChange = { changes += 1 }
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil, preferNativeApple: false)
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil, preferNativeApple: false)
        XCTAssertEqual(sessions.count, 1)
        XCTAssertEqual(sessions.first?.starts, 1)
        XCTAssertEqual(changes, 1)
        owner.cancel()
        XCTAssertEqual(sessions.first?.cancellations, 1)
        XCTAssertEqual(changes, 2)
        sessions.first?.completion(nil, NSError(domain: "LateFake", code: 1))
        for _ in 0..<2 {
            await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
        }
        XCTAssertFalse(owner.isPresenting)
        XCTAssertNil(owner.presentation)
        XCTAssertEqual(changes, 2)
        XCTAssertNil(store.loadCredentials())
    }

    @MainActor
    func testActualOffscreenGateTracksAndCancelsTheOwnedBrowserSession() throws {
        _ = NSApplication.shared
        let (root, store) = fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        var sessions: [FakeBrowser] = []
        let browser = AuthSessionController(store: store, makeSession: { _, _, completion in
            let session = FakeBrowser(completion); sessions.append(session); return session
        })
        let owner = AppSignInSession(store: store, browser: browser)
        let app = AppDelegate(store: store, bundledVaultEntry: root.appendingPathComponent("index.html"), signInSession: owner)
        app.warmMainWindow()
        let gate = try XCTUnwrap(app.accountGateWindow)
        XCTAssertFalse(try XCTUnwrap(gate.window).isVisible)
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil, preferNativeApple: false)
        XCTAssertEqual(try buttons(gate).filter { !$0.isHidden }.map(\.title), ["Cancel"])
        gate.onCancelSignIn?()
        XCTAssertEqual(sessions.first?.cancellations, 1)
        XCTAssertFalse(owner.isPresenting)
        XCTAssertFalse(try XCTUnwrap(gate.window).isVisible)
        XCTAssertTrue(try buttons(gate).contains { !$0.isHidden && $0.title.hasPrefix("Continue") })
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil, preferNativeApple: false)
        XCTAssertEqual(sessions.count, 2)
        gate.close()
        XCTAssertEqual(sessions.last?.cancellations, 1)
        XCTAssertFalse(owner.isPresenting)
        gate.close()
        XCTAssertEqual(sessions.last?.cancellations, 1)
    }

    #if TEXTTEXT_STORE
    private final class FakeApple: ASAuthorizationController {
        var starts = 0, cancellations = 0
        override func performRequests() { starts += 1 }
        override func cancel() { cancellations += 1 }
    }

    @MainActor
    func testStoreGateCancelsAppleAndPreventsParallelBrowserAuthorization() throws {
        _ = NSApplication.shared
        let (root, store) = fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        var browserSessions: [FakeBrowser] = [], appleSessions: [FakeApple] = []
        let browser = AuthSessionController(store: store, makeSession: { _, _, completion in
            let session = FakeBrowser(completion); browserSessions.append(session); return session
        })
        let apple = NativeAppleSignInController(store: store, makeController: { requests in
            let session = FakeApple(authorizationRequests: requests); appleSessions.append(session); return session
        })
        let owner = AppSignInSession(browser: browser, apple: apple)
        let app = AppDelegate(store: store, bundledVaultEntry: root.appendingPathComponent("index.html"), signInSession: owner)
        app.warmMainWindow()
        let gate = try XCTUnwrap(app.accountGateWindow)
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil)
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil, preferNativeApple: false)
        XCTAssertEqual(appleSessions.count, 1)
        XCTAssertTrue(browserSessions.isEmpty)
        XCTAssertEqual(try buttons(gate).filter { !$0.isHidden }.map(\.title), ["Cancel"])
        XCTAssertTrue(owner.presentation?.hint.contains("Apple sheet") == true)
        gate.onCancelSignIn?()
        XCTAssertEqual(appleSessions.first?.cancellations, 1)
        XCTAssertFalse(owner.isPresenting)
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil, preferNativeApple: false)
        owner.begin(origin: URL(string: "https://texttext.test")!, window: nil)
        XCTAssertEqual(browserSessions.count, 1)
        XCTAssertEqual(appleSessions.count, 1)
        gate.onCancelSignIn?()
        XCTAssertEqual(browserSessions.first?.cancellations, 1)
        XCTAssertFalse(try XCTUnwrap(gate.window).isVisible)
    }
    #endif
}
