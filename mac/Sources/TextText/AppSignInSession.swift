import AppKit

/// One owner for provider selection, cancellation and sign-in presentation.
/// Providers retain their checked persistence and stale-callback fences; this
/// owner never starts authorization except through an explicit begin call.
final class AppSignInSession {
    private let browser: AuthSessionController
    #if TEXTTEXT_STORE
    private let apple: NativeAppleSignInController
    #endif
    private var updating = false
    var onChange: (() -> Void)?
    var onLinked: ((Credentials) -> Void)?
    var onActivity: ((String) -> Void)?

    init(store: StateStore, browser: AuthSessionController? = nil) {
        self.browser = browser ?? AuthSessionController(store: store)
        #if TEXTTEXT_STORE
        apple = NativeAppleSignInController(store: store)
        #endif
        wireProviders()
    }

    #if TEXTTEXT_STORE
    init(browser: AuthSessionController, apple: NativeAppleSignInController) {
        self.browser = browser
        self.apple = apple
        wireProviders()
    }
    #endif

    var state: AuthSessionController.State {
        #if TEXTTEXT_STORE
        switch apple.state {
        case .presenting: return .presenting
        case .failed(let message): return .failed(message)
        case .idle: break
        }
        #endif
        return browser.state
    }

    var isPresenting: Bool {
        if case .presenting = state { return true }
        return false
    }

    var presentation: AuthSessionController.Presentation? {
        #if TEXTTEXT_STORE
        if apple.isPresenting {
            return .init(headline: "Finish signing in with Apple", hint: "Complete sign-in in the Apple sheet, or cancel.", failed: false)
        }
        #endif
        return AuthSessionController.presentation(for: state)
    }

    func begin(origin: URL, window: NSWindow?, preferNativeApple: Bool = true, providerHost: String? = nil) {
        guard !isPresenting else { return }
        update {
            #if TEXTTEXT_STORE
            if preferNativeApple && (providerHost == nil || providerHost?.lowercased() == "appleid.apple.com") {
                browser.cancel()
                apple.begin(serverOrigin: origin, presentationWindow: window)
                return
            }
            apple.cancel()
            #endif
            browser.begin(serverOrigin: origin, presentationWindow: window)
        }
    }

    func cancel() {
        update {
            browser.cancel()
            #if TEXTTEXT_STORE
            apple.cancel()
            #endif
        }
    }

    func cancelIfActive() { if isPresenting { cancel() } }

    private func update(_ operation: () -> Void) {
        updating = true
        defer { updating = false; onChange?() }
        operation()
    }

    private func wireProviders() {
        browser.onChange = { [weak self] in self?.changed() }
        browser.onActivity = { [weak self] in self?.onActivity?($0) }
        browser.onLinked = { [weak self] in self?.onLinked?($0) }
        #if TEXTTEXT_STORE
        apple.onChange = { [weak self] in self?.changed() }
        apple.onActivity = { [weak self] in self?.onActivity?($0) }
        apple.onLinked = { [weak self] in self?.onLinked?($0) }
        #endif
    }

    private func changed() { if !updating { onChange?() } }
}
