import XCTest
@testable import TextTextApp

final class AppInstallationPolicyTests: XCTestCase {
    private var home: URL!
    private let files = FileManager.default

    override func setUpWithError() throws {
        home = files.temporaryDirectory.appendingPathComponent("texttext-install-policy-\(UUID())")
        try files.createDirectory(at: home, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try files.removeItem(at: home)
    }

    private func policy(_ app: String, environment: [String: String] = [:], loopback: Bool = false) -> AppInstallationPolicy {
        AppInstallationPolicy(bundleURL: home.appendingPathComponent(app), homeDirectory: home,
                              environment: environment, usesLoopbackServer: loopback)
    }

    private func makeHelper(_ app: AppInstallationPolicy) throws -> URL {
        let helper = app.bundleURL.appendingPathComponent("Contents/Helpers/texttext")
        try files.createDirectory(at: helper.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("fixture".utf8).write(to: helper)
        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: helper.path)
        return helper
    }

    func testIsolatedLaunchesNeverOfferToMoveOrInstallTheCLI() throws {
        let state = ["TEXTTEXT_STATE_DIR": home.appendingPathComponent("scratch").path]
        let scratch = policy("Downloads/TextText.app", environment: state)
        XCTAssertFalse(scratch.shouldOfferMove(interactive: false))
        XCTAssertFalse(scratch.shouldOfferMove(interactive: true))
        let isolatedInstalled = policy("Applications/TextText.app", environment: state)
        let localBuild = policy("Applications/Local TextText.app", loopback: true)
        for app in [scratch, isolatedInstalled, localBuild] {
            _ = try makeHelper(app)
            app.linkBundledCLIIfNeeded(fileManager: files)
        }
        XCTAssertFalse(files.fileExists(atPath: home.appendingPathComponent(".local").path))
        XCTAssertFalse(policy("Downloads/TextText.app", loopback: true).shouldOfferMove(interactive: false))
    }

    func testOrdinaryDownloadCanMoveAndInstalledCopyLinksItsCLI() throws {
        let download = policy("Downloads/TextText.app")
        XCTAssertTrue(download.shouldOfferMove(interactive: false))
        XCTAssertTrue(download.shouldOfferMove(interactive: true))
        let session = policy("Downloads/TextText.app", environment: ["TEXTTEXT_DEV_NO_MOVE": "1"])
        XCTAssertFalse(session.shouldOfferMove(interactive: false))
        XCTAssertTrue(session.shouldOfferMove(interactive: true))

        let installed = policy("Applications/TextText.app", environment: ["TEXTTEXT_STATE_DIR": ""])
        XCTAssertFalse(installed.shouldOfferMove(interactive: false))
        let helper = try makeHelper(installed)
        installed.linkBundledCLIIfNeeded(fileManager: files)
        let link = home.appendingPathComponent(".local/bin/texttext")
        XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), helper.resolvingSymlinksInPath().path)

        for app in [download, policy("Applications/TextText Copy.app")] {
            _ = try makeHelper(app)
            app.linkBundledCLIIfNeeded(fileManager: files)
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), helper.resolvingSymlinksInPath().path)
        }
    }
}
