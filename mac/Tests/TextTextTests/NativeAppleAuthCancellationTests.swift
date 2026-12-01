#if TEXTTEXT_STORE
import AppKit
import AuthenticationServices
import XCTest
@testable import TextTextApp

final class NativeAppleAuthCancellationTests: XCTestCase {
    private final class FakeAuthorizationController: ASAuthorizationController {
        var requests = 0
        var cancellations = 0
        override func performRequests() { requests += 1 }
        override func cancel() { cancellations += 1 }
    }

    @MainActor
    func testCancelTellsTheActiveSystemControllerAndRejectsItsLateDelegate() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: nil)
        var sessions: [FakeAuthorizationController] = []
        let signIn = NativeAppleSignInController(store: store, makeController: { requests in
            let session = FakeAuthorizationController(authorizationRequests: requests)
            sessions.append(session)
            return session
        })
        signIn.begin(serverOrigin: URL(string: "https://texttext.test")!, presentationWindow: nil)
        signIn.begin(serverOrigin: URL(string: "https://texttext.test")!, presentationWindow: nil)
        XCTAssertEqual(sessions.count, 1)
        let first = try XCTUnwrap(sessions.first)
        XCTAssertEqual(first.requests, 1)
        signIn.cancel()
        XCTAssertEqual(first.cancellations, 1)
        signIn.authorizationController(controller: first, didCompleteWithError: NSError(domain: "LateFake", code: 1))
        for _ in 0..<2 {
            await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
        }
        guard case .idle = signIn.state else { return XCTFail("Canceled Apple delegate changed state") }
        XCTAssertNil(store.loadCredentials())
        signIn.cancel()
        XCTAssertEqual(first.cancellations, 1)
    }
}
#endif
