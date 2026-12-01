import AppKit
import XCTest
@testable import TextTextApp

/// The callback check is the only thing standing between this app and a token
/// minted by a session somebody else started, so every way of getting it wrong
/// is pinned here.
final class AuthSessionCallbackTests: XCTestCase {
    private let state = "s0Zx8Kq1LmNpQrTuVwXy"

    @MainActor
    func testAccountGateOffersOnlyCancelWhileBrowserSignInIsPending() throws {
        let gate = AccountGateWindowController()
        let stack = try XCTUnwrap(gate.window?.contentView?.subviews.compactMap { $0 as? NSStackView }.first)
        let buttons = stack.arrangedSubviews.compactMap { $0 as? NSButton }
        let initial = try XCTUnwrap(buttons.first { $0.title.hasPrefix("Continue") })
        let cancel = try XCTUnwrap(buttons.first { $0.title == "Cancel" })
        var actions: [String] = []
        gate.onSignIn = { actions.append("continue") }
        gate.onCancelSignIn = { actions.append("cancel") }

        XCTAssertFalse(initial.isHidden)
        XCTAssertTrue(cancel.isHidden)
        XCTAssertTrue(initial.sendAction(initial.action, to: initial.target))

        gate.setSignInState(.presenting)
        XCTAssertTrue(initial.isHidden)
        XCTAssertEqual(initial.keyEquivalent, "")
        XCTAssertFalse(cancel.isHidden)
        XCTAssertEqual(buttons.filter { !$0.isHidden }.map(\.title), ["Cancel"])
        XCTAssertTrue(stack.arrangedSubviews.compactMap { $0 as? NSTextField }
            .contains { $0.stringValue.contains("Complete sign-in in the browser, or cancel.") })
        XCTAssertTrue(cancel.sendAction(cancel.action, to: cancel.target))
        XCTAssertEqual(actions, ["continue", "cancel"])

        gate.setSignInState(.idle)
        XCTAssertFalse(initial.isHidden)
        XCTAssertEqual(initial.keyEquivalent, "\r")
        XCTAssertTrue(cancel.isHidden)
    }

    private func callback(_ string: String) -> URL {
        URL(string: string)!
    }

    func testOnlyAllowsTheExactFixedCodexSetupLink() {
        XCTAssertTrue(AuthSessionController.isCodexSetupURL(callback("texttext-app://setup-codex")))
        for url in ["texttext-app://setup-codex?origin=https://other.example",
                    "texttext-app://setup-codex/extra", "https://texttext-app/setup-codex",
                    "texttext-app://auth?code=anything"] {
            XCTAssertFalse(AuthSessionController.isCodexSetupURL(callback(url)))
        }
    }

    func testAcceptsItsOwnCallback() {
        let url = callback("texttext-app://auth?code=poll-secret&state=\(state)")
        XCTAssertEqual(AuthSessionController.codeFromCallback(url, expectedState: state), "poll-secret")
    }

    func testRejectsAStateThisAppDidNotIssue() {
        let url = callback("texttext-app://auth?code=poll-secret&state=somebody-elses-state")
        XCTAssertNil(AuthSessionController.codeFromCallback(url, expectedState: state))
    }

    func testRejectsACallbackWhenNothingIsPending() {
        let url = callback("texttext-app://auth?code=poll-secret&state=\(state)")
        XCTAssertNil(AuthSessionController.codeFromCallback(url, expectedState: nil))
        XCTAssertNil(AuthSessionController.codeFromCallback(url, expectedState: ""))
    }

    func testRejectsAForeignScheme() {
        for scheme in ["https", "texttext", "texttext-app-evil", "javascript"] {
            let url = callback("\(scheme)://auth?code=poll-secret&state=\(state)")
            XCTAssertNil(AuthSessionController.codeFromCallback(url, expectedState: state),
                         "\(scheme) must not be accepted")
        }
    }

    func testRejectsAMissingOrEmptyCode() {
        XCTAssertNil(AuthSessionController.codeFromCallback(
            callback("texttext-app://auth?state=\(state)"), expectedState: state))
        XCTAssertNil(AuthSessionController.codeFromCallback(
            callback("texttext-app://auth?code=&state=\(state)"), expectedState: state))
    }

    func testStateIsUnguessableAndURLSafe() {
        let allowed = CharacterSet(charactersIn:
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        var seen = Set<String>()
        for _ in 0..<200 {
            let value = AuthSessionController.makeState()
            XCTAssertGreaterThanOrEqual(value.count, 40)
            XCTAssertNil(value.rangeOfCharacter(from: allowed.inverted),
                         "state must survive a URL unescaped: \(value)")
            XCTAssertFalse(seen.contains(value), "state repeated")
            seen.insert(value)
        }
    }

    func testAuthorizeURLTargetsTheServerAndCarriesTheState() throws {
        let url = try XCTUnwrap(AuthSessionController.authorizeURL(
            serverOrigin: URL(string: "https://texttext.app")!,
            state: state,
            device: "TextText on Ramine's Mac"))
        let components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(components.scheme, "https")
        XCTAssertEqual(components.host, "texttext.app")
        XCTAssertEqual(components.path, "/connect/app/native")
        XCTAssertEqual(components.queryItems?.first { $0.name == "state" }?.value, state)
        XCTAssertEqual(components.queryItems?.first { $0.name == "device" }?.value,
                       "TextText on Ramine's Mac")
    }

    private final class FakeBrowserSession: BrowserSignInSession {
        let completion: (URL?, Error?) -> Void
        private(set) var starts = 0
        private(set) var cancellations = 0

        init(completion: @escaping (URL?, Error?) -> Void) {
            self.completion = completion
        }

        func start() -> Bool { starts += 1; return true }
        func cancel() { cancellations += 1 }
    }

    @MainActor
    func testRepeatedBeginsShareOneBrowserSessionUntilExplicitCancel() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: nil)
        let origin = try XCTUnwrap(URL(string: "https://texttext.test"))
        var sessions: [FakeBrowserSession] = []
        let controller = AuthSessionController(store: store, makeSession: { _, _, completion in
            let session = FakeBrowserSession(completion: completion)
            sessions.append(session)
            return session
        })

        for _ in 0..<8 { controller.begin(serverOrigin: origin) }
        XCTAssertEqual(sessions.map(\.starts), [1])
        XCTAssertTrue(controller.isPresenting)

        controller.cancel()
        XCTAssertFalse(controller.isPresenting)
        XCTAssertEqual(sessions.map(\.cancellations), [1])

        controller.begin(serverOrigin: origin)
        XCTAssertEqual(sessions.map(\.starts), [1, 1])
        let browserFailure = NSError(domain: "FakeBrowserSession", code: 1)
        sessions[0].completion(nil, browserFailure)
        // The completion and its possible state update each hop to the main queue.
        for _ in 0..<2 {
            await withCheckedContinuation { continuation in
                DispatchQueue.main.async { continuation.resume() }
            }
        }
        XCTAssertTrue(controller.isPresenting)
        XCTAssertNil(store.loadCredentials())

        let failed = expectation(description: "Current browser failure is shown")
        controller.onChange = {
            if case .failed = controller.state { failed.fulfill() }
        }
        sessions[1].completion(nil, browserFailure)
        await fulfillment(of: [failed], timeout: 2)
        controller.onChange = nil
        XCTAssertEqual(sessions.map(\.starts), [1, 1])

        controller.begin(serverOrigin: origin)
        XCTAssertEqual(sessions.map(\.starts), [1, 1, 1])
        controller.cancel()
    }

    func testCancelOrSignOutRejectsQueuedTokenReply() throws {
        var attempts = AuthSessionAttempts()
        let cancelled = try XCTUnwrap(attempts.begin())
        attempts.cancel()
        XCTAssertFalse(attempts.finish(cancelled), "Sign-out must not be reversed by a late token reply")
        let next = try XCTUnwrap(attempts.begin())
        XCTAssertFalse(attempts.finish(cancelled))
        XCTAssertTrue(attempts.isCurrent(next))
    }

    @MainActor
    func testDelegateTerminationCancelsBrowserSignInAndIgnoresLateCompletion() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: nil)
        var sessions: [FakeBrowserSession] = []
        let controller = AuthSessionController(store: store, makeSession: { _, _, completion in
            let session = FakeBrowserSession(completion: completion)
            sessions.append(session)
            return session
        })
        let app = AppDelegate(store: store, bundledVaultEntry: nil, authSession: controller)
        controller.onChange = nil // Keep the fake callback offscreen even if cancellation regresses.
        controller.begin(serverOrigin: try XCTUnwrap(URL(string: "https://texttext.test")))
        XCTAssertTrue(controller.isPresenting)
        app.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
        let started = try XCTUnwrap(sessions.first)
        XCTAssertEqual(started.cancellations, 1)
        started.completion(nil, NSError(domain: "LateFakeBrowserCompletion", code: 1))
        for _ in 0..<2 {
            await withCheckedContinuation { continuation in
                DispatchQueue.main.async { continuation.resume() }
            }
        }
        guard case .idle = controller.state else { return XCTFail("Late browser completion changed the terminated session") }
        XCTAssertNil(store.loadCredentials())
    }

    func testNativeSessionStatusAndFailureAreVisible() throws {
        XCTAssertNil(AuthSessionController.presentation(for: .idle))
        let pending = try XCTUnwrap(AuthSessionController.presentation(for: .presenting))
        XCTAssertFalse(pending.failed)
        XCTAssertTrue(pending.hint.contains("cancel"))
        let failed = try XCTUnwrap(AuthSessionController.presentation(for: .failed("Could not open the sign-in sheet")))
        XCTAssertTrue(failed.failed)
        XCTAssertEqual(failed.headline, "Could not open the sign-in sheet")
        XCTAssertTrue(failed.hint.contains("Try again"))
    }
}
