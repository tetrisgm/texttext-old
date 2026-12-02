import Foundation
import OSLog

enum BlockingErrorLog {
    private static let logger = Logger(subsystem: "app.texttext.mac", category: "dialog")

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
