import AppKit

/// Everything the status window shows, computed by the AppDelegate.
struct StatusModel {
    var accountLine: String
    var signInHint: String?
    var signedIn: Bool
    var signingIn: Bool
    var signInFailed: Bool
    var isDefaultForMarkdown: Bool
}

/// A small native status window for account sign-in and file association.
final class StatusWindowController: NSWindowController {
    struct Actions {
        var signIn: () -> Void = {}
        var cancelSignIn: () -> Void = {}
        var makeDefaultMarkdown: () -> Void = {}
    }

    private let actions: Actions

    private let accountLabel = NSTextField(labelWithString: "")
    private let signInHintLabel = NSTextField(labelWithString: "")
    private let accountButton = NSButton(title: "Sign In", target: nil, action: nil)
    private let markdownLabel = NSTextField(labelWithString: "Open .md files with TextText")
    private let markdownButton = NSButton(title: "Use TextText", target: nil, action: nil)

    private var signingIn = false

    init(actions: Actions) {
        self.actions = actions
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 460, height: 240),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered, defer: false
        )
        window.title = appName
        super.init(window: window)
        window.center()
        buildContent()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    // MARK: Layout

    private func buildContent() {
        guard let content = window?.contentView else { return }

        accountLabel.font = .systemFont(ofSize: 15, weight: .semibold)
        signInHintLabel.font = .systemFont(ofSize: 11)
        signInHintLabel.textColor = .secondaryLabelColor
        signInHintLabel.alignment = .center

        accountButton.target = self
        accountButton.action = #selector(accountAction)
        markdownLabel.font = .systemFont(ofSize: 12)
        markdownButton.target = self
        markdownButton.action = #selector(markdownAction)

        let accountRow = NSStackView(views: [accountLabel, NSView(), accountButton])
        accountRow.orientation = .horizontal

        let markdownRow = NSStackView(views: [markdownLabel, NSView(), markdownButton])
        markdownRow.orientation = .horizontal

        let stack = NSStackView(views: [
            accountRow, signInHintLabel,
            separator(), sectionTitle("Files"), markdownRow,
        ])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        stack.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: content.topAnchor),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            accountRow.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -32),
            markdownRow.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -32),
            signInHintLabel.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -32),
        ])
    }

    private func sectionTitle(_ text: String) -> NSTextField {
        let label = NSTextField(labelWithString: text.uppercased())
        label.font = .systemFont(ofSize: 10, weight: .semibold)
        label.textColor = .tertiaryLabelColor
        return label
    }

    private func separator() -> NSBox {
        let box = NSBox()
        box.boxType = .separator
        return box
    }

    // MARK: Refresh

    func refresh(_ model: StatusModel) {
        signingIn = model.signingIn

        accountLabel.stringValue = model.accountLine
        accountLabel.textColor = model.signInFailed ? .systemRed : .labelColor
        signInHintLabel.stringValue = model.signInHint ?? ""
        signInHintLabel.isHidden = model.signInHint == nil
        accountButton.isHidden = model.signedIn && !model.signingIn && !model.signInFailed

        if model.signingIn {
            accountButton.title = "Cancel"
        } else if model.signInFailed {
            accountButton.title = "Try Again"
        } else {
            accountButton.title = "Sign In"
        }

        if model.isDefaultForMarkdown {
            markdownLabel.stringValue = "TextText opens .md files"
            markdownButton.title = "Default"
            markdownButton.isEnabled = false
        } else {
            markdownLabel.stringValue = "Open .md files with TextText"
            markdownButton.title = "Use TextText"
            markdownButton.isEnabled = true
        }

    }

    // MARK: Actions

    @objc private func accountAction() {
        if signingIn { actions.cancelSignIn() }
        else { actions.signIn() }
    }

    @objc private func markdownAction() { actions.makeDefaultMarkdown() }
}
