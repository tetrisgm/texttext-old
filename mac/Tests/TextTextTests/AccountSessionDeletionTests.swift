import AppKit
import XCTest
@testable import TextTextApp

final class AccountSessionDeletionTests: XCTestCase {
    private func fixture() throws -> (URL, StateStore, URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let handoff = root.appendingPathComponent("cli/credentials.json")
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: handoff)
        return (root, store, handoff)
    }
    private func credential(_ token: String) -> Credentials {
        Credentials(token: token, serverOrigin: "https://texttext.test", tokenName: "Fixture", linkedAt: Date(timeIntervalSince1970: 42))
    }

    func testUnknownDirectoryAtAnySessionPathIsPreservedBeforeAnyDeletion() throws {
        for blocked in ["account", "handoff", "credential"] {
            let (root, store, handoff) = try fixture()
            defer { try? FileManager.default.removeItem(at: root) }
            XCTAssertTrue(store.saveCredentials(credential("fixture")))
            store.cacheWorkspace(Data("retained account cache".utf8))
            let path = blocked == "account" ? store.accountURL : blocked == "handoff" ? handoff : store.credentialsURL
            try FileManager.default.removeItem(at: path)
            try FileManager.default.createDirectory(at: path, withIntermediateDirectories: true)
            let sentinel = path.appendingPathComponent("must-keep.txt")
            try Data("unknown directory contents".utf8).write(to: sentinel)
            let originals = try [store.accountURL, handoff, store.credentialsURL].filter { $0.standardizedFileURL.path != path.standardizedFileURL.path }
                .map { ($0, try Data(contentsOf: $0)) }
            XCTAssertFalse(store.deleteCredentials())
            XCTAssertEqual(try Data(contentsOf: sentinel), Data("unknown directory contents".utf8))
            for (file, data) in originals { XCTAssertEqual(try Data(contentsOf: file), data) }
        }
    }

    func testHandoffRefreshCannotRecursivelyDeleteAnUnknownDirectory() throws {
        let (root, store, handoff) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        XCTAssertTrue(store.saveCredentials(credential("fixture")))
        try FileManager.default.removeItem(at: handoff)
        try FileManager.default.createDirectory(at: handoff, withIntermediateDirectories: true)
        let sentinel = handoff.appendingPathComponent("must-keep.txt")
        try Data("kept".utf8).write(to: sentinel)
        XCTAssertEqual(store.loadCredentials()?.token, "fixture")
        XCTAssertEqual(try String(contentsOf: sentinel, encoding: .utf8), "kept")
    }

    func testLateSignOutCannotDeleteAnotherAccountOrANewSignIn() throws {
        let (root, store, handoff) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let first = credential("fixture-first"), second = credential("fixture-second")
        XCTAssertTrue(store.saveCredentials(first))
        XCTAssertTrue(store.saveCredentials(second))
        XCTAssertFalse(store.deleteCredentials(ifMatches: first))
        XCTAssertFalse(store.deleteCredentials(ifMatches: nil))
        XCTAssertEqual(store.loadCredentials()?.token, second.token)
        XCTAssertEqual(try Data(contentsOf: handoff), try Data(contentsOf: store.credentialsURL))
        let document = root.appendingPathComponent("person.textpack")
        let bytes = Data("local document is not session data".utf8)
        try bytes.write(to: document)
        XCTAssertTrue(store.deleteCredentials(ifMatches: second))
        for path in [store.credentialsURL, store.accountURL, handoff] {
            XCTAssertFalse(FileManager.default.fileExists(atPath: path.path))
        }
        XCTAssertEqual(try Data(contentsOf: document), bytes)
        XCTAssertTrue(store.deleteCredentials())
    }

    func testSignOutRemovesOnlyASymlinkNotItsTarget() throws {
        let (root, store, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let target = root.appendingPathComponent("unrelated-original.json")
        let bytes = Data("unrelated original".utf8)
        try bytes.write(to: target)
        try FileManager.default.createSymbolicLink(at: store.credentialsURL, withDestinationURL: target)
        XCTAssertTrue(store.deleteCredentials())
        XCTAssertEqual(try Data(contentsOf: target), bytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.credentialsURL.path))
    }

    @MainActor
    func testAppReportsFailureWithoutStartingSignInOrReplacingTheAccount() throws {
        _ = NSApplication.shared
        let (root, store, handoff) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        XCTAssertTrue(store.saveCredentials(credential("fixture")))
        try FileManager.default.removeItem(at: handoff)
        try FileManager.default.createDirectory(at: handoff, withIntermediateDirectories: true)
        var signInStarts = 0
        let auth = AuthSessionController(store: store, makeSession: { _, _, _ in
            signInStarts += 1
            fatalError("Sign-out must not start a browser")
        })
        let app = AppDelegate(store: store, bundledVaultEntry: root.appendingPathComponent("index.html"), signInSession: AppSignInSession(store: store, browser: auth))
        var result: Result<Void, Error>?
        app.signOut { result = $0 }
        guard case .failure = result else { return XCTFail("App acknowledged a failed deletion") }
        XCTAssertEqual(store.loadCredentials()?.token, "fixture")
        XCTAssertEqual(signInStarts, 0)
        let menu = NSMenu()
        app.menuNeedsUpdate(menu)
        XCTAssertFalse(try XCTUnwrap(menu.item(withTitle: "Sign-out needs attention")).isEnabled)
        XCTAssertNotNil(menu.item(withTitle: "Sign out"))
    }
}
