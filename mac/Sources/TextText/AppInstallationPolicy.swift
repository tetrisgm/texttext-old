import Foundation
import TextTextCLICore

struct AppInstallationPolicy {
    let bundleURL: URL
    let homeDirectory: URL
    let environment: [String: String]
    let usesLoopbackServer: Bool

    var isInstalled: Bool {
        let path = bundleURL.standardizedFileURL.path
        let userApplications = homeDirectory.appendingPathComponent("Applications").standardizedFileURL.path
        return path.hasPrefix("/Applications/") || path.hasPrefix(userApplications + "/")
    }

    private var isIsolated: Bool {
        usesLoopbackServer || environment["TEXTTEXT_STATE_DIR"]?.isEmpty == false
    }

    func shouldOfferMove(interactive: Bool) -> Bool {
        !isIsolated && !isInstalled && bundleURL.pathExtension == "app" &&
            (interactive || environment["TEXTTEXT_DEV_NO_MOVE"] != "1")
    }

    func linkBundledCLIIfNeeded(fileManager: FileManager = .default) {
        guard isInstalled, !isIsolated else { return }

        let helper = bundleURL.appendingPathComponent("Contents/Helpers/texttext")
        guard fileManager.isExecutableFile(atPath: helper.path) else { return }

        let link = homeDirectory.appendingPathComponent(".local/bin/texttext")
        if (try? fileManager.destinationOfSymbolicLink(atPath: link.path)) == helper.path { return }
        // Share the explicit CLI install command's ownership check so another
        // installed copy cannot displace an existing command.
        try? CLIInstaller.install(source: helper, destination: link, fileManager: fileManager)
    }
}
