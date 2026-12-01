import Foundation
import XCTest
import TextTextFileProviderKit
@testable import TextTextApp

@MainActor
final class WorkspaceConnectionPoolTests: XCTestCase {
    private final class Connection: WorkspacePooledConnection {
        var status: [String: Any] = ["connected": false]
        var onChange: (([String: Any], Bool) -> Void)?
        var onServerManifestChange: (() -> Void)?
        var starts = 0, activations = 0, schedules = 0, refreshes = 0, stops = 0, preparations = 0
        var holdPreparation = false
        var preparation: CheckedContinuation<[String: Any], Error>?
        let credentials: LocalVaultConnectionController.VerifiedCredentialsProvider
        init(_ configuration: WorkspaceConnectionPoolCore<Connection>.Configuration) { credentials = configuration.credentials }
        func connectAutomatically() { starts += 1 }
        func prepareForAttachment() async throws -> [String: Any] {
            preparations += 1
            if holdPreparation { return try await withCheckedThrowingContinuation { preparation = $0 } }
            status = ["connected": true, "workspaceId": "fixture"]
            return status
        }
        func finishPreparation() {
            status = ["connected": true, "workspaceId": "fixture"]
            let pending = preparation; preparation = nil; pending?.resume(returning: status)
        }
        func activate() { activations += 1 }
        func schedule() { schedules += 1 }
        func credentialsChanged() { refreshes += 1 }
        func stopAndWait() async {
            stops += 1
            let pending = preparation; preparation = nil; pending?.resume(throwing: CancellationError())
        }
    }
    private typealias Pool = WorkspaceConnectionPoolCore<Connection>
    private func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }
    private func account(_ id: String? = "fixture-account", token: String = "fixture-token") -> LocalVaultAccountCredential {
        LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: token, accountId: id)
    }
    private func settle(_ condition: () -> Bool) async {
        for _ in 0..<1000 { if condition() { return }; await Task.yield() }
        XCTFail("The bounded main-actor fixture did not reach its expected state")
    }

    func testSameRootAndSymlinkReuseExactConnectionAndOwnResourcesOnce() async throws {
        let root = try fixture(), alias = root.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: alias); try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: root)
        var creations = 0, starts = 0, stops = 0, watcherCreations = 0, watcherStops = 0
        var changed: (@Sendable () -> Void)?
        let resources = WorkspaceConnectionResources(startAccess: { _ in starts += 1; return true }, stopAccess: { _ in stops += 1 }, createWatcher: { _, callback, completion in
            watcherCreations += 1; changed = callback
            completion(WorkspaceConnectionWatcherHandle(started: true, stop: { watcherStops += 1 }))
        }, usesFallbackTimer: false)
        let credential = account(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID())
        let pool = Pool(credentials: { credential }, resources: resources) { configuration in creations += 1; return Connection(configuration) }
        let first = try await pool.acquire(root: root, accountScope: scope)
        let second = try await pool.acquire(root: alias, accountScope: scope)
        let connection = try first.connection
        XCTAssertTrue(try second.connection === connection)
        XCTAssertNotEqual(first.id, second.id); XCTAssertEqual(first.entryGeneration, second.entryGeneration)
        XCTAssertEqual(first.attachmentCount, 2); XCTAssertEqual(creations, 1); XCTAssertEqual(starts, 1)
        try first.startIfNeeded(); try second.startIfNeeded()
        XCTAssertEqual(connection.starts, 1); XCTAssertEqual(watcherCreations, 1)
        var firstChanges = 0, secondChanges = 0
        let a = try first.observe { if case .status(_, let changed) = $0, changed { firstChanges += 1 } }
        let b = try second.observe { if case .status(_, let changed) = $0, changed { secondChanges += 1 } }
        changed?()
        await settle { connection.schedules == 1 }
        XCTAssertEqual(firstChanges, 1); XCTAssertEqual(secondChanges, 1)
        a.cancel(); await first.releaseAndWait()
        XCTAssertEqual(connection.stops, 0); XCTAssertEqual(watcherStops, 0); XCTAssertEqual(stops, 0)
        XCTAssertEqual(second.attachmentCount, 1)
        connection.onChange?(connection.status, true)
        XCTAssertEqual(firstChanges, 1); XCTAssertEqual(secondChanges, 2)
        b.cancel(); await second.releaseAndWait(); await second.releaseAndWait()
        XCTAssertEqual(connection.stops, 1); XCTAssertEqual(watcherStops, 1); XCTAssertEqual(stops, 1)
    }

    func testInitialStatusAndManifestFanoutSurvivePeerCancellation() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let credential = account(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID())
        let pool = Pool(credentials: { credential }, resources: .disabled, factory: Connection.init)
        let first = try await pool.acquire(root: root, accountScope: scope), second = try await pool.acquire(root: root, accountScope: scope)
        var initial = 0, firstManifest = 0, secondManifest = 0, rootManifest = 0
        pool.onServerManifestChange = { _ in rootManifest += 1 }
        let a = try first.observe { if case .status = $0 { initial += 1 }; if case .serverManifestChanged = $0 { firstManifest += 1 } }
        let b = try second.observe { if case .serverManifestChanged = $0 { secondManifest += 1 } }
        XCTAssertEqual(initial, 1)
        a.cancel(); a.cancel()
        try first.connection.onServerManifestChange?()
        XCTAssertEqual(firstManifest, 0); XCTAssertEqual(secondManifest, 1); XCTAssertEqual(rootManifest, 1)
        b.cancel(); await pool.retireAllAndWait()
        XCTAssertFalse(first.isCurrent); XCTAssertFalse(second.isCurrent)
    }

    func testIndependentRootsAndWorkspaceMismatchDoNotDuplicateExistingOwner() async throws {
        let firstRoot = try fixture(), secondRoot = try fixture()
        defer { try? FileManager.default.removeItem(at: firstRoot); try? FileManager.default.removeItem(at: secondRoot) }
        let credential = account(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID())
        let binding = try LocalVaultSyncBinding(origin: credential.origin, workspaceId: "fixture")
        try PortableWorkspaceBinding.bindVerified(root: firstRoot, binding: binding)
        var creations = 0
        let pool = Pool(credentials: { credential }, resources: .disabled) { configuration in creations += 1; return Connection(configuration) }
        let first = try await pool.acquire(root: firstRoot, accountScope: scope, workspaceId: "fixture")
        let second = try await pool.acquire(root: secondRoot, accountScope: scope)
        XCTAssertFalse(try first.connection === second.connection); XCTAssertEqual(creations, 2)
        do { _ = try await pool.acquire(root: firstRoot, accountScope: scope, workspaceId: "other"); XCTFail("Mismatched workspace attached") }
        catch WorkspaceConnectionPoolError.workspaceChanged { }
        XCTAssertEqual(creations, 2); XCTAssertEqual(first.attachmentCount, 1)
        await pool.retireAllAndWait()
    }

    func testPreparationCoalescesAndActivationRunsOnceAcrossPeers() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let credential = account(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID())
        let pool = Pool(credentials: { credential }, resources: .disabled, factory: Connection.init)
        let first = try await pool.acquire(root: root, accountScope: scope), second = try await pool.acquire(root: root, accountScope: scope)
        let connection = try first.connection; connection.holdPreparation = true
        let a = Task { try await first.prepareIfNeeded() }, b = Task { try await second.prepareIfNeeded() }
        await settle { connection.preparation != nil }
        XCTAssertEqual(connection.preparations, 1)
        connection.finishPreparation()
        _ = try await a.value; _ = try await b.value
        try first.activateIfNeeded(); try second.activateIfNeeded(); try second.startIfNeeded()
        XCTAssertEqual(connection.activations, 1); XCTAssertEqual(connection.starts, 0)
        _ = try await first.prepareIfNeeded()
        XCTAssertEqual(connection.preparations, 1)
        await pool.retireAllAndWait()
    }

    func testVerifiedTokenRefreshKeepsConnectionButRevalidatesPreparation() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        var current = account()
        let scope = try WorkspaceAccountScope(account: current, legacyLifetime: UUID())
        let pool = Pool(credentials: { current }, resources: .disabled, factory: Connection.init)
        let lease = try await pool.acquire(root: root, accountScope: scope), connection = try lease.connection
        _ = try await lease.prepareIfNeeded()
        current = account(token: "rotated-fixture-token")
        pool.credentialsChanged()
        XCTAssertTrue(try lease.connection === connection); XCTAssertEqual(connection.refreshes, 1)
        _ = try await lease.prepareIfNeeded()
        XCTAssertEqual(connection.preparations, 2)
        XCTAssertTrue(connection.credentials()?.token == current.token)
        await pool.retireAllAndWait()
    }

    func testLegacyIdentityHydrationPreservesOpaqueLifetimeAndCannotMergeVerifiedScope() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        var current = account(nil)
        let legacy = try WorkspaceAccountScope(account: current, legacyLifetime: UUID())
        let pool = Pool(credentials: { current }, resources: .disabled, factory: Connection.init)
        let lease = try await pool.acquire(root: root, accountScope: legacy), connection = try lease.connection
        current = account()
        pool.credentialsChanged()
        XCTAssertTrue(try lease.connection === connection)
        XCTAssertNotNil(connection.credentials()); XCTAssertNil(connection.credentials()?.accountId)
        let verified = try WorkspaceAccountScope(account: current, legacyLifetime: UUID())
        do { _ = try await pool.acquire(root: root, accountScope: verified); XCTFail("Legacy recovery scope was relabeled") }
        catch WorkspaceConnectionPoolError.accountChanged { }
        XCTAssertEqual(lease.attachmentCount, 1)
        await pool.retireAllAndWait()
    }
}
