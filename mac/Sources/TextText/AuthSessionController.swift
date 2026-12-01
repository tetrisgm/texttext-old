import AppKit
import AuthenticationServices
import Foundation

/// Cancelling a browser session does not cancel its queued completion or token
/// exchange. Only the current attempt may update the account or its UI.
struct AuthSessionAttempts {
    private(set) var current: Int?
    private var sequence = 0

    mutating func begin() -> Int? {
        guard current == nil else { return nil }
        sequence += 1
        current = sequence
        return sequence
    }

    func isCurrent(_ attempt: Int) -> Bool { current == attempt }

    @discardableResult
    mutating func finish(_ attempt: Int) -> Bool {
        guard isCurrent(attempt) else { return false }
        current = nil
        return true
    }

    mutating func cancel() { current = nil }
}

protocol BrowserSignInSession: AnyObject {
    func start() -> Bool
    func cancel()
}

extension ASWebAuthenticationSession: BrowserSignInSession {}

/// Sign in the way an app on this platform is supposed to.
///
/// ASWebAuthenticationSession is a system browser sheet, not an embedded web
/// view. That distinction is the whole reason this exists: Google refuses OAuth
/// inside an embedded view (disallowed_useragent) and Apple restricts it, which
/// is why sign-in used to detour through the device-code flow and ask people to
/// confirm a code in an external browser. A sheet has neither problem, shares
/// the person's Safari session so they are usually already signed in, and hands
/// the result straight back to this app.
final class AuthSessionController: NSObject {
    typealias SessionFactory = (URL, ASWebAuthenticationPresentationContextProviding,
                                @escaping (URL?, Error?) -> Void) -> any BrowserSignInSession

    typealias ClaimCredentials = (URL, String) throws -> Credentials

    enum State {
        case idle
        case presenting
        case failed(String)
    }

    struct Presentation: Equatable {
        let headline: String
        let hint: String
        let failed: Bool
    }

    static func presentation(for state: State) -> Presentation? {
        switch state {
        case .idle: return nil
        case .presenting:
            return Presentation(headline: "Finish signing in", hint: "Complete sign-in in the browser, or cancel.", failed: false)
        case .failed(let message):
            return Presentation(headline: message, hint: "Try again to open a fresh sign-in.", failed: true)
        }
    }

    private(set) var state: State = .idle
    var onChange: (() -> Void)?              // main thread
    var onLinked: ((Credentials) -> Void)?   // main thread
    var onActivity: ((String) -> Void)?      // main thread

    /// The scheme this app registers in Info.plist. macOS delivers it only to
    /// the installed copy of TextText, which is what makes the callback safe to
    /// carry a secret.
    static let callbackScheme = "texttext-app"

    private let store: StateStore
    private let makeSession: SessionFactory
    private let claimCredentials: ClaimCredentials
    private let queue = DispatchQueue(label: "app.texttext.mac.authsession", qos: .userInitiated)
    private var session: (any BrowserSignInSession)?
    private var attempts = AuthSessionAttempts()
    private weak var anchorWindow: NSWindow?

    init(store: StateStore, makeSession: @escaping SessionFactory = AuthSessionController.systemSession,
         claimCredentials: @escaping ClaimCredentials = AuthSessionController.systemClaimCredentials) {
        self.store = store
        self.makeSession = makeSession
        self.claimCredentials = claimCredentials
    }

    private static func systemSession(url: URL, context: ASWebAuthenticationPresentationContextProviding,
                                      completion: @escaping (URL?, Error?) -> Void) -> any BrowserSignInSession {
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme,
                                                 completionHandler: completion)
        session.presentationContextProvider = context
        // Reuse the person's browser session so sign-in can continue from an existing account.
        session.prefersEphemeralWebBrowserSession = false
        return session
    }

    var isPresenting: Bool {
        if case .presenting = state { return true }
        return false
    }

    /// A URL-safe secret with enough entropy that guessing it is not a strategy.
    static func makeState() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        if SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) != errSecSuccess {
            bytes = (0..<32).map { _ in UInt8.random(in: 0...255) }
        }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func isCodexSetupURL(_ url: URL) -> Bool {
        url.absoluteString == "texttext-app://setup-codex"
    }

    static func authorizeURL(serverOrigin: URL, state: String, device: String) -> URL? {
        guard var components = URLComponents(url: serverOrigin, resolvingAgainstBaseURL: false) else {
            return nil
        }
        components.path = "/connect/app/native"
        components.queryItems = [
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "device", value: device),
        ]
        return components.url
    }

    /// The one-time secret out of a callback, or nil when the callback is not
    /// ours. Separated from the session so the checks are testable without a
    /// browser: an unexpected state, a missing code, and a foreign scheme all
    /// have to fail here.
    static func codeFromCallback(_ url: URL, expectedState: String?) -> String? {
        guard let expectedState, !expectedState.isEmpty else { return nil }
        guard url.scheme?.lowercased() == callbackScheme else { return nil }
        guard let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else {
            return nil
        }
        let value = { (name: String) in
            items.first { $0.name == name }?.value
        }
        guard let returnedState = value("state"), returnedState == expectedState else { return nil }
        guard let code = value("code"), !code.isEmpty else { return nil }
        return code
    }

    /// Open the sheet. Call on the main thread.
    func begin(serverOrigin: URL, presentationWindow: NSWindow? = nil) {
        guard let attempt = attempts.begin() else { return }
        let state = Self.makeState()
        let device = "TextText on \(Host.current().localizedName ?? "this Mac")"
        guard let url = Self.authorizeURL(serverOrigin: serverOrigin, state: state, device: device) else {
            finishFailed("Could not build the sign-in URL", attempt: attempt)
            return
        }

        anchorWindow = presentationWindow ?? NSApp?.keyWindow ?? NSApp?.mainWindow ?? NSApp?.windows.first(where: { $0.isVisible })
        let session = makeSession(url, self) { [weak self] callbackURL, error in
            DispatchQueue.main.async {
                guard let self, self.attempts.isCurrent(attempt) else { return }
                if let error = error as? ASWebAuthenticationSessionError,
                   error.code == .canceledLogin {
                    self.finishIdle(attempt: attempt)
                    return
                }
                if let error {
                    self.finishFailed("Sign-in did not complete: \(error.localizedDescription)", attempt: attempt)
                    return
                }
                guard let callbackURL,
                      let code = Self.codeFromCallback(callbackURL, expectedState: state) else {
                    self.finishFailed("The sign-in reply did not match this request", attempt: attempt)
                    return
                }
                self.claim(code: code, serverOrigin: serverOrigin, attempt: attempt)
            }
        }
        self.session = session
        setState(.presenting)
        guard attempts.isCurrent(attempt) else { return }

        if !session.start() {
            finishFailed("Could not open the sign-in sheet", attempt: attempt)
        }
    }

    func cancel() {
        attempts.cancel()
        session?.cancel()
        session = nil
        anchorWindow = nil
        setState(.idle)
    }

    /// Exchange the one-time secret for the API token. This is the existing
    /// device-link claim, which already mints exactly once: a second attempt
    /// gets "expired" rather than a second token.
    private struct ClaimFailure: LocalizedError {
        let errorDescription: String? = "TextText could not confirm sign-in. Try again."
    }

    private static func systemClaimCredentials(origin: URL, code: String) throws -> Credentials {
        let client = ServerClient(origin: origin, token: nil)
        guard case .success(let reply) = client.pollLink(pollToken: code),
              reply.status == "approved", let token = reply.token, !token.isEmpty else { throw ClaimFailure() }
        let authenticated = ServerClient(origin: origin, token: token)
        return Credentials(token: token, serverOrigin: origin.absoluteString,
            tokenName: reply.tokenName ?? "TextText", linkedAt: Date(),
            accountId: try? authenticated.accountIdentity())
    }

    private func claim(code: String, serverOrigin: URL, attempt: Int) {
        queue.async { [weak self] in
            guard let self else { return }
            do {
                let credentials = try self.claimCredentials(serverOrigin, code)
                DispatchQueue.main.async {
                    guard self.attempts.isCurrent(attempt) else { return }
                    guard self.store.saveCredentials(credentials) else {
                        self.finishFailed("Sign-in succeeded, but TextText could not save the session on this Mac.", attempt: attempt)
                        return
                    }
                    guard self.attempts.finish(attempt) else { return }
                    self.session = nil
                    self.anchorWindow = nil
                    self.state = .idle
                    self.onChange?()
                    self.onActivity?("Signed in")
                    self.onLinked?(credentials)
                }
            } catch {
                self.finishFailed("TextText could not confirm sign-in. Try again.", attempt: attempt)
            }
        }
    }

    private func finishIdle(attempt: Int) {
        DispatchQueue.main.async {
            guard self.attempts.finish(attempt) else { return }
            self.session = nil
            self.anchorWindow = nil
            self.setState(.idle)
        }
    }

    private func finishFailed(_ message: String, attempt: Int) {
        DispatchQueue.main.async {
            guard self.attempts.finish(attempt) else { return }
            self.session = nil
            self.anchorWindow = nil
            self.setState(.failed(message))
            self.onActivity?(message)
        }
    }

    private func setState(_ next: State) {
        state = next
        onChange?()
    }
}

extension AuthSessionController: ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchorWindow ?? NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first(where: { $0.isVisible }) ?? ASPresentationAnchor()
    }
}
