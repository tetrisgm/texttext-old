import AppKit

/// The local editor is unavailable until this installation has an account.
/// A returning account may still work offline with its saved device credential.
final class AccountGateWindowController: NSWindowController, NSWindowDelegate {
    var onSignIn: (() -> Void)?
    var onOtherSignIn: (() -> Void)?
    var onCancelSignIn: (() -> Void)?

    #if TEXTTEXT_STORE
    private lazy var continueButton = NSButton(title: "Continue with Apple", target: self, action: #selector(beginSignIn))
    private lazy var otherButton = NSButton(title: "Other sign-in methods", target: self, action: #selector(beginOtherSignIn))
    #else
    private lazy var continueButton = NSButton(title: "Continue to sign in", target: self, action: #selector(beginSignIn))
    #endif
    private lazy var cancelButton = NSButton(title: "Cancel", target: self, action: #selector(cancelSignIn))
    private let status = NSTextField(wrappingLabelWithString: "")
    private var signInPending = false

    init() {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 900, height: 620),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Sign in · TextText"
        window.minSize = NSSize(width: 560, height: 400)
        window.center()
        super.init(window: window)
        window.delegate = self

        guard let content = window.contentView else { return }
        let brand = NSTextField(labelWithString: "TextText")
        brand.font = .systemFont(ofSize: 16, weight: .semibold)
        brand.textColor = .secondaryLabelColor

        let title = NSTextField(labelWithString: "Sign in to TextText")
        title.font = .systemFont(ofSize: 30, weight: .bold)

        let explanation = NSTextField(wrappingLabelWithString:
            "Sign in to open your workspace on this Mac. Your TextPack files stay in your chosen folder and remain available offline after sign-in.")
        explanation.font = .systemFont(ofSize: 14)
        explanation.textColor = .secondaryLabelColor

        var buttons = [continueButton]
        #if TEXTTEXT_STORE
        buttons.append(otherButton)
        #endif
        buttons.append(cancelButton)
        for button in buttons { button.bezelStyle = .rounded }

        status.font = .systemFont(ofSize: 12)
        setSignInState(.idle)

        var views: [NSView] = [brand, title, explanation]
        views.append(contentsOf: buttons)
        views.append(status)
        let stack = NSStackView(views: views)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 18
        stack.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: content.centerYAnchor),
            stack.widthAnchor.constraint(equalToConstant: 400),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: content.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: content.trailingAnchor, constant: -32),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }

    func present() {
        NSApp.activate(ignoringOtherApps: true)
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
    }

    func setSignInState(_ state: AuthSessionController.State, presentation suppliedPresentation: AuthSessionController.Presentation? = nil) {
        let pending: Bool
        if case .presenting = state { pending = true } else { pending = false }
        signInPending = pending
        continueButton.isHidden = pending
        continueButton.keyEquivalent = pending ? "" : "\r"
        #if TEXTTEXT_STORE
        otherButton.isHidden = pending
        #endif
        cancelButton.isHidden = !pending

        let presentation = suppliedPresentation ?? AuthSessionController.presentation(for: state)
        status.stringValue = presentation.map { "\($0.headline)\n\($0.hint)" } ?? ""
        status.textColor = presentation?.failed == true ? .systemRed : .secondaryLabelColor
        status.isHidden = presentation == nil
    }

    func windowWillClose(_ notification: Notification) {
        if signInPending { onCancelSignIn?() }
    }

    @objc private func beginSignIn() { onSignIn?() }
    @objc private func beginOtherSignIn() { onOtherSignIn?() }
    @objc private func cancelSignIn() { onCancelSignIn?() }
}
