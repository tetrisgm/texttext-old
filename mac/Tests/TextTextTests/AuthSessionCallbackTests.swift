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
        let app = AppDelegate(store: store, bundledVaultEntry: nil, signInSession: AppSignInSession(store: store, browser: controller))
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

extension AuthSessionCallbackTests {
    @MainActor
    func testClaimCannotReportLinkedWhenAuthoritativeCredentialWriteFails() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let handoff = root.appendingPathComponent("cli/credentials.json")
        try FileManager.default.createDirectory(at: handoff.deletingLastPathComponent(), withIntermediateDirectories: true)
        let priorHandoff = Data("prior handoff stays unchanged".utf8)
        try priorHandoff.write(to: handoff)
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: handoff)
        // An occupied directory makes the real atomic writer fail without
        // relying on chmod, root privileges or a fake persistence result.
        try FileManager.default.createDirectory(at: store.credentialsURL, withIntermediateDirectories: true)
        var browser: FakeBrowserSession?, opened: URL?
        let failed = expectation(description: "Persistence failure reaches the gate")
        var linked = 0
        let controller = AuthSessionController(store: store, makeSession: { url, _, completion in
            opened = url
            let session = FakeBrowserSession(completion: completion); browser = session; return session
        }, claimCredentials: { _, _ in
            Credentials(token: "fixture-new", serverOrigin: "https://texttext.test", tokenName: "Fixture", linkedAt: Date())
        })
        controller.onLinked = { _ in linked += 1 }
        controller.onChange = { if case .failed = controller.state { failed.fulfill() } }
        controller.begin(serverOrigin: URL(string: "https://texttext.test")!)
        let state = try XCTUnwrap(URLComponents(url: XCTUnwrap(opened), resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "state" }?.value)
        try XCTUnwrap(browser).completion(URL(string: "texttext-app://auth?state=\(state)&code=fixture-code"), nil)
        await fulfillment(of: [failed], timeout: 3)
        XCTAssertEqual(linked, 0)
        XCTAssertNil(store.loadCredentials())
        XCTAssertEqual(try Data(contentsOf: handoff), priorHandoff)
        guard case .failed(let message) = controller.state else { return XCTFail("Missing visible persistence failure") }
        XCTAssertTrue(message.contains("could not save the session"))
        XCTAssertEqual(browser?.starts, 1)
    }

    @MainActor
    func testClaimPublishesOnlyAfterTheAppAndCLICredentialAreDurable() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let handoff = root.appendingPathComponent("cli/credentials.json")
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: handoff)
        var browser: FakeBrowserSession?, opened: URL?
        let linked = expectation(description: "Durable account linked")
        let credential = Credentials(token: "fixture-new", serverOrigin: "https://texttext.test", tokenName: "Fixture", linkedAt: Date(), accountId: "fixture-account")
        let controller = AuthSessionController(store: store, makeSession: { url, _, completion in
            opened = url
            let session = FakeBrowserSession(completion: completion); browser = session; return session
        }, claimCredentials: { _, _ in credential })
        controller.onLinked = { received in
            XCTAssertEqual(received.accountId, "fixture-account")
            XCTAssertEqual(store.loadCredentials()?.token, credential.token)
            XCTAssertEqual(try? Data(contentsOf: store.credentialsURL), try? Data(contentsOf: handoff))
            linked.fulfill()
        }
        controller.begin(serverOrigin: URL(string: "https://texttext.test")!)
        let state = try XCTUnwrap(URLComponents(url: XCTUnwrap(opened), resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "state" }?.value)
        try XCTUnwrap(browser).completion(URL(string: "texttext-app://auth?state=\(state)&code=fixture-code"), nil)
        await fulfillment(of: [linked], timeout: 3)
        XCTAssertEqual((try FileManager.default.attributesOfItem(atPath: store.credentialsURL.path)[.posixPermissions] as? NSNumber)?.intValue, 0o600)
    }
}
