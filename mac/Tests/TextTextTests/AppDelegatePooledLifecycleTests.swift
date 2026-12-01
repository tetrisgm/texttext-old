import AppKit
import XCTest
@testable import TextTextApp

@MainActor
final class AppDelegatePooledLifecycleTests: XCTestCase {
    private func fixture() throws -> (URL, StateStore, URL, Credentials) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let handoff = root.appendingPathComponent("cli/credentials.json")
        let store = StateStore(fileManager: StateStoreTestFileManager(root: root), groupContainer: root, cliCredentialsURL: handoff)
        let credential = Credentials(token: "fixture", serverOrigin: "https://lifecycle.test", tokenName: "Fixture", linkedAt: Date(timeIntervalSince1970: 42), accountId: "account-a")
        XCTAssertTrue(store.saveCredentials(credential))
        return (root, store, handoff, credential)
    }
    private func pool(_ root: URL, _ store: StateStore, session: URLSession) -> WorkspaceConnectionPool {
        WorkspaceConnectionPool(credentials: {
            store.loadCredentials().map { .init(origin: resolveServerOrigin(credentials: $0), token: $0.token, accountId: $0.accountId) }
        }, resources: .disabled) { configuration in
            LocalVaultConnectionController(root: configuration.root, session: session, verifiedCredentials: configuration.credentials)
        }
    }
    private func blockedSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [LifecycleNoNetwork.self]
        return URLSession(configuration: configuration)
    }

    func testSignOutCompletionAndReopenWaitForSharedOwnerCleanup() async throws {
        _ = NSApplication.shared
        let (root, store, _, credential) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = blockedSession(); defer { session.invalidateAndCancel() }
        let shared = pool(root, store, session: session)
        let account = LocalVaultAccountCredential(origin: resolveServerOrigin(credentials: credential), token: credential.token, accountId: credential.accountId)
        let lease = try await shared.acquire(root: root, accountScope: WorkspaceAccountScope(account: account, legacyLifetime: UUID()))
        var finishCleanup: (() -> Void)?
        var cleanups = 0, completions = 0, presentations = 0
        try lease.setRetirementHandler {
            cleanups += 1
            await withCheckedContinuation { continuation in finishCleanup = { continuation.resume() } }
        }
        let app = AppDelegate(store: store, bundledVaultEntry: root.appendingPathComponent("index.html"), connectionPool: shared,
            presentSignedOut: { _ in presentations += 1 })
        var outcome: Result<Void, Error>?
        app.signOut { outcome = $0; completions += 1 }
        for _ in 0..<1000 { if finishCleanup != nil { break }; await Task.yield() }
        XCTAssertNotNil(finishCleanup)
        XCTAssertNil(store.loadCredentials())
        XCTAssertNil(outcome); XCTAssertEqual(completions, 0); XCTAssertEqual(presentations, 0)
        XCTAssertEqual(app.applicationShouldTerminate(NSApplication.shared), .terminateCancel)
        XCTAssertFalse(app.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: false))
        app.warmMainWindow()
        XCTAssertNil(app.accountGateWindow)
        var secondRejected = false
        app.signOut { if case .failure = $0 { secondRejected = true } }
        XCTAssertTrue(secondRejected)
        finishCleanup?(); finishCleanup = nil
        for _ in 0..<1000 { if outcome != nil { break }; await Task.yield() }
        guard case .success = outcome else { return XCTFail("Sign-out did not finish after its owner drained") }
        XCTAssertEqual(cleanups, 1); XCTAssertEqual(completions, 1); XCTAssertEqual(presentations, 1)
        XCTAssertFalse(app.accountGateWindow?.window?.isVisible ?? true)
        app.accountGateWindow?.close()
        await shared.retireAllAndWait()
    }

    func testFailedCheckedDeletionRetainsTheOriginalAttachment() async throws {
        _ = NSApplication.shared
        let (root, store, handoff, credential) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = blockedSession(); defer { session.invalidateAndCancel() }
        let shared = pool(root, store, session: session)
        let account = LocalVaultAccountCredential(origin: resolveServerOrigin(credentials: credential), token: credential.token, accountId: credential.accountId)
        let lease = try await shared.acquire(root: root, accountScope: WorkspaceAccountScope(account: account, legacyLifetime: UUID()))
        let connection = try lease.connection
        var cleanups = 0
        try lease.setRetirementHandler { cleanups += 1 }
        try FileManager.default.removeItem(at: handoff)
        try FileManager.default.createDirectory(at: handoff, withIntermediateDirectories: true)
        var presentations = 0
        let app = AppDelegate(store: store, bundledVaultEntry: root.appendingPathComponent("index.html"), connectionPool: shared,
            presentSignedOut: { _ in presentations += 1 })
        var outcome: Result<Void, Error>?
        app.signOut { outcome = $0 }
        guard case .failure = outcome else { return XCTFail("Failed credential deletion was acknowledged") }
        XCTAssertEqual(store.loadCredentials()?.token, credential.token)
        XCTAssertTrue(lease.isCurrent); XCTAssertTrue(try lease.connection === connection)
        XCTAssertEqual(cleanups, 0); XCTAssertEqual(presentations, 0)
        await lease.releaseAndWait()
        await shared.retireAllAndWait()
        XCTAssertEqual(cleanups, 1)
    }
}

private final class LifecycleNoNetwork: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.cancelled)) }
    override func stopLoading() {}
}
