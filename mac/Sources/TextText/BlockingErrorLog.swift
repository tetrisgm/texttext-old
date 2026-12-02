import AppKit
import Foundation
import OSLog

enum BlockingErrorLog {
    private static let logger = Logger(subsystem: "app.texttext.mac", category: "dialog")

    #if TEXTTEXT_STRESS_ACTOR
    static let willShowModal = Notification.Name("TextTextWillShowLoggedModal")
    @MainActor private static var presentingWindow: NSWindow?

    @MainActor static func hasDiagnostic(forSheetOn window: NSWindow?) -> Bool {
        guard let window else { return false }
        return presentingWindow === window
    }
    #endif

    @MainActor static func showSheet(_ alert: NSAlert, on window: NSWindow, operation: StaticString,
                                    reason: String, error: Error? = nil,
                                    completion: ((NSApplication.ModalResponse) -> Void)? = nil) {
        record(operation, reason: reason, error: error)
        #if TEXTTEXT_STRESS_ACTOR
        let previous = presentingWindow
        presentingWindow = window
        defer { presentingWindow = previous }
        #endif
        alert.beginSheetModal(for: window, completionHandler: completion)
    }

    @MainActor static func showSheet(_ alert: NSAlert, on window: NSWindow, operation: StaticString,
                                    reason: String, error: Error? = nil) async -> NSApplication.ModalResponse {
        await withCheckedContinuation { continuation in
            showSheet(alert, on: window, operation: operation, reason: reason, error: error) {
                continuation.resume(returning: $0)
            }
        }
    }

    @MainActor @discardableResult
    static func showModal(_ alert: NSAlert, operation: StaticString, reason: String,
                          error: Error? = nil) -> NSApplication.ModalResponse {
        record(operation, reason: reason, error: error)
        #if TEXTTEXT_STRESS_ACTOR
        NotificationCenter.default.post(name: willShowModal, object: nil)
        #endif
        return alert.runModal()
    }

    /// Log only caller-defined labels and recognized system codes. Error text
    /// and custom error domains may contain paths, URLs, or private content.
    static func record(_ operation: StaticString, reason: String, error: Error? = nil) {
        let failure = error.map { $0 as NSError }
        let domain = failure?.domain
        let systemDomains: [String] = [NSCocoaErrorDomain, NSURLErrorDomain, NSPOSIXErrorDomain, "WKErrorDomain"]
        let systemDomain = domain.flatMap { systemDomains.contains($0) ? $0 : nil }
        if let systemDomain, let failure {
            logger.error("operation=\(operation.description, privacy: .public) reason=\(reason, privacy: .public) domain=\(systemDomain, privacy: .public) code=\(failure.code, privacy: .public)")
        } else {
            logger.error("operation=\(operation.description, privacy: .public) reason=\(reason, privacy: .public)")
        }
    }
}
