import AppKit

/// A damaged installation cannot safely open a workspace or act on its account.
final class WorkspaceRepairWindowController: NSWindowController {
    init() {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 500, height: 220),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: true
        )
        window.title = "Repair TextText"
        super.init(window: window)

        let headline = NSTextField(labelWithString: "This installation is incomplete")
        headline.font = .systemFont(ofSize: 22, weight: .semibold)
        let detail = NSTextField(wrappingLabelWithString:
            "Reinstall TextText to restore its app resources, then open it again. Your saved workspace and recovery copies remain on this Mac.")
        detail.font = .systemFont(ofSize: 14)
        detail.preferredMaxLayoutWidth = 440
        let stack = NSStackView(views: [headline, detail])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        window.contentView = NSView()
        if let content = window.contentView {
            content.addSubview(stack)
            NSLayoutConstraint.activate([
                stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 30),
                stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -30),
                stack.centerYAnchor.constraint(equalTo: content.centerYAnchor),
            ])
        }
        window.center()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

    func present() {
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
    }
}
