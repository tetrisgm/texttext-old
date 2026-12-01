import XCTest
import TextTextFileProviderKit
@testable import TextTextApp

@MainActor
final class WorkspaceConnectionPoolRaceTests: XCTestCase {
    private var fixture: URL!
    private var root: URL { fixture.appendingPathComponent("Workspace") }
    private let origin = URL(string: "https://texttext.test")!
    override func setUpWithError() throws {
        fixture = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: fixture) }
    private func account(_ id: String) -> LocalVaultAccountCredential {
        .init(origin: origin, token: "fixture-\(id)", accountId: id)
    }
    private func scope(_ account: LocalVaultAccountCredential) throws -> WorkspaceAccountScope {
        try .init(account: account, legacyLifetime: UUID())
    }

    func testReacquireWaitsForDelayedRetirementAndDropsOldDelivery() async throws {
        let credential = account("account-a"), principal = try scope(credential)
        var created: [PoolRaceConnection] = []
        let pool = WorkspaceConnectionPoolCore<PoolRaceConnection>(credentials: { credential }, resources: .disabled) { config in
            let connection = PoolRaceConnection(provider: config.credentials)
            created.append(connection); return connection
        }
        let first = try await pool.acquire(root: root, accountScope: principal)
        let old = try first.connection
        var deliveries = 0
        let observation = try first.observe { if case .status = $0 { deliveries += 1 } }
        XCTAssertEqual(deliveries, 1)
        let lateDelivery = old.onChange
        old.holdStop = true
        let cleanupEntered = PoolRaceLatch(), cleanupFinished = PoolRaceLatch()
        var cleanups = 0
        try first.setRetirementHandler {
            cleanups += 1
            cleanupEntered.signal()
            await cleanupFinished.wait()
        }
        let release = Task { await first.releaseAndWait() }
        await cleanupEntered.wait()
        XCTAssertEqual(old.stops, 0, "Connection must outlive document-session cleanup")
        let entered = PoolRaceLatch()
        var reacquireCompleted = false
        let reacquire = Task<Result<WorkspaceConnectionLeaseCore<PoolRaceConnection>, Error>, Never> { @MainActor in
            entered.signal()
            do {
                let lease = try await pool.acquire(root: self.root, accountScope: principal)
                reacquireCompleted = true
                return Result.success(lease)
            } catch {
                reacquireCompleted = true
                return Result<WorkspaceConnectionLeaseCore<PoolRaceConnection>, Error>.failure(error)
            }
        }
        await entered.wait()
        XCTAssertEqual(created.count, 1)
        lateDelivery?(["late": true], true)
        XCTAssertEqual(deliveries, 1)
        if reacquireCompleted {
            // Fail without leaving the gated tasks hanging on the broken path.
            cleanupFinished.signal(); old.finishStop()
            await release.value
            let early = await reacquire.value
            if case .success(let lease) = early { await lease.releaseAndWait() }
            await pool.retireAllAndWait()
            XCTFail("Reacquire completed before the last attachment's cleanup")
            return
        }
        cleanupFinished.signal()
        await old.waitForStop()
        XCTAssertEqual(cleanups, 1)
        old.finishStop()
        await release.value
        let nextResult = await reacquire.value
        let next = try nextResult.get()
        XCTAssertEqual(created.count, 2)
        XCTAssertFalse(try next.connection === old)
        XCTAssertFalse(first.isCurrent)
        XCTAssertEqual(old.stops, 1)
        observation.cancel()
        await next.releaseAndWait()
        await pool.retireAllAndWait()
        XCTAssertEqual(created.map(\.stops), [1, 1])
    }

    func testAccountFlipReacquiresOnlyAfterOldConnectionStops() async throws {
        var credential = account("account-a")
        let scopeA = try scope(credential)
        var created: [PoolRaceConnection] = []
        let pool = WorkspaceConnectionPoolCore<PoolRaceConnection>(credentials: { credential }, resources: .disabled) { config in
            let connection = PoolRaceConnection(provider: config.credentials)
            created.append(connection); return connection
        }
        let first = try await pool.acquire(root: root, accountScope: scopeA)
        let old = try first.connection
        old.holdStop = true
        var retired = 0, deliveries = 0
        let observer = try first.observe {
            if case .retired = $0 { retired += 1 }
            if case .status = $0 { deliveries += 1 }
        }
        let staleCallback = old.onChange
        credential = account("account-b")
        let scopeB = try scope(credential)
        pool.credentialsChanged()
        await old.waitForStop()
        XCTAssertNil(old.provider())
        XCTAssertFalse(first.isCurrent)
        XCTAssertEqual(retired, 1)
        let entered = PoolRaceLatch()
        let acquireB = Task<Result<WorkspaceConnectionLeaseCore<PoolRaceConnection>, Error>, Never> { @MainActor in
            entered.signal()
            do { return Result.success(try await pool.acquire(root: self.root, accountScope: scopeB)) }
            catch { return Result<WorkspaceConnectionLeaseCore<PoolRaceConnection>, Error>.failure(error) }
        }
        await entered.wait()
        XCTAssertEqual(created.count, 1)
        staleCallback?(["foreign": true], true)
        XCTAssertEqual(deliveries, 1)
        old.finishStop()
        let secondResult = await acquireB.value
        let second = try secondResult.get()
        XCTAssertEqual(created.count, 2)
        XCTAssertEqual(try second.connection.provider()?.accountId, "account-b")
        await first.releaseAndWait()
        XCTAssertTrue(second.isCurrent)
        observer.cancel()
        await second.releaseAndWait()
        await pool.retireAllAndWait()
        XCTAssertEqual(created.map(\.stops), [1, 1])
    }

    func testRootReplacementImmediatelyFencesCredentialAndStatusDelivery() async throws {
        let credential = account("account-a"), principal = try scope(credential)
        var created: [PoolRaceConnection] = []
        let pool = WorkspaceConnectionPoolCore<PoolRaceConnection>(credentials: { credential }, resources: .disabled) { config in
            let connection = PoolRaceConnection(provider: config.credentials)
            created.append(connection); return connection
        }
        let first = try await pool.acquire(root: root, accountScope: principal)
        let old = try first.connection
        var deliveries = 0
        let observer = try first.observe { if case .status = $0 { deliveries += 1 } }
        let staleCallback = old.onChange
        try FileManager.default.moveItem(at: root, to: fixture.appendingPathComponent("Retained original"))
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        XCTAssertFalse(first.isCurrent)
        XCTAssertNil(old.provider(), "A replaced root must not retain an authenticated connection provider")
        staleCallback?(["replacement": true], true)
        XCTAssertEqual(deliveries, 1)
        observer.cancel()
        await first.releaseAndWait()
        let second = try await pool.acquire(root: root, accountScope: principal)
        XCTAssertEqual(created.count, 2)
        XCTAssertFalse(try second.connection === old)
        await second.releaseAndWait()
        await pool.retireAllAndWait()
        XCTAssertEqual(created.map(\.stops), [1, 1])
    }

    func testDelayedPreparationCannotDeliverAcrossAccountRetirement() async throws {
        var credential = account("account-a")
        var created: [PoolRaceConnection] = []
        let pool = WorkspaceConnectionPoolCore<PoolRaceConnection>(credentials: { credential }, resources: .disabled) { config in
            let connection = PoolRaceConnection(provider: config.credentials)
            created.append(connection); return connection
        }
        let first = try await pool.acquire(root: root, accountScope: scope(credential))
        let old = try first.connection
        old.holdPreparation = true
        let preparation = Task<Result<[String: Any], Error>, Never> { @MainActor in
            do { return Result.success(try await first.prepareIfNeeded()) }
            catch { return Result<[String: Any], Error>.failure(error) }
        }
        await old.waitForPreparation()
        credential = account("account-b")
        pool.credentialsChanged()
        await old.waitForStop()
        old.finishPreparation()
        let staleResult = await preparation.value
        if case .success = staleResult { XCTFail("Old-account preparation reached its attachment") }
        await first.releaseAndWait()
        let second = try await pool.acquire(root: root, accountScope: scope(credential))
        let freshStatus = try await second.prepareIfNeeded()
        XCTAssertEqual(freshStatus["account"] as? String, "account-b")
        XCTAssertEqual(created.count, 2)
        XCTAssertEqual(created.map(\.preparations), [1, 1])
        await second.releaseAndWait()
        await pool.retireAllAndWait()
        XCTAssertEqual(created.map(\.stops), [1, 1])
    }

    func testRetirementAwaitsCanceledAndReplacementPreparations() async throws {
        var credential = account("account-a")
        let principal = try scope(credential)
        var created: [PoolRaceConnection] = []
        let pool = WorkspaceConnectionPoolCore<PoolRaceConnection>(credentials: { credential }, resources: .disabled) { config in
            let connection = PoolRaceConnection(provider: config.credentials)
            created.append(connection); return connection
        }
        let lease = try await pool.acquire(root: root, accountScope: principal)
        let connection = try lease.connection
        connection.holdPreparation = true
        let first = Task<Result<[String: Any], Error>, Never> { @MainActor in
            do { return .success(try await lease.prepareIfNeeded()) }
            catch { return .failure(error) }
        }
        await connection.waitForPreparation(attempt: 1)
        credential = .init(origin: origin, token: "fixture-account-a-renewed", accountId: "account-a")
        pool.credentialsChanged()
        let second = Task<Result<[String: Any], Error>, Never> { @MainActor in
            do { return .success(try await lease.prepareIfNeeded()) }
            catch { return .failure(error) }
        }
        await connection.waitForPreparation(attempt: 2)
        XCTAssertEqual(connection.preparations, 2)
        var retired = false
        let retirement = Task { @MainActor in
            await pool.retireAllAndWait()
            retired = true
        }
        await connection.waitForStop()
        XCTAssertFalse(retired)
        XCTAssertNil(connection.provider())
        do {
            _ = try await pool.acquire(root: root, accountScope: principal)
            XCTFail("A new connection overlapped canceled-but-draining preparation")
        } catch WorkspaceConnectionPoolError.retiring { }
        catch { XCTFail("Unexpected reacquire failure: \(error)") }
        XCTAssertEqual(created.count, 1)
        // The newer attempt finishes first. Cancellation intentionally does
        // not resume either fake preparation, exposing a discarded old task.
        connection.finishPreparation(attempt: 2)
        let secondResult = await second.value
        if case .success = secondResult { XCTFail("Retired replacement preparation reached its attachment") }
        // Let already-runnable main-actor continuations drain. No duration or
        // background polling controls this check; attempt 1 remains held.
        for _ in 0..<16 { await Task.yield() }
        XCTAssertFalse(retired, "Retirement must also await the canceled original attempt")
        connection.finishPreparation(attempt: 1)
        let firstResult = await first.value
        if case .success = firstResult { XCTFail("Canceled original preparation reached its attachment") }
        await retirement.value
        XCTAssertTrue(retired)
        await lease.releaseAndWait()
        XCTAssertEqual(connection.stops, 1)
    }
}

@MainActor
private final class PoolRaceLatch {
    private var signaled = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    func signal() {
        signaled = true
        let pending = waiters; waiters.removeAll()
        pending.forEach { $0.resume() }
    }
    func wait() async {
        if signaled { return }
        await withCheckedContinuation { waiters.append($0) }
    }
}

@MainActor
private final class PoolRaceConnection: WorkspacePooledConnection {
    let provider: LocalVaultConnectionController.VerifiedCredentialsProvider
    var status: [String: Any] { ["account": provider()?.accountId ?? "none"] }
    var onChange: (([String: Any], Bool) -> Void)?
    var onServerManifestChange: (() -> Void)?
    var holdStop = false, holdPreparation = false
    private(set) var stops = 0, preparations = 0
    private let stopEntered = PoolRaceLatch()
    private var preparationEntered: [Int: PoolRaceLatch] = [:]
    private var stopContinuation: CheckedContinuation<Void, Never>?
    private var preparationContinuations: [Int: CheckedContinuation<Void, Never>] = [:]
    init(provider: @escaping LocalVaultConnectionController.VerifiedCredentialsProvider) { self.provider = provider }
    func connectAutomatically() {}
    func activate() {}
    func schedule() {}
    func credentialsChanged() {}
    func waitForStop() async { await stopEntered.wait() }
    private func preparationLatch(_ attempt: Int) -> PoolRaceLatch {
        if let latch = preparationEntered[attempt] { return latch }
        let latch = PoolRaceLatch(); preparationEntered[attempt] = latch; return latch
    }
    func waitForPreparation(attempt: Int = 1) async { await preparationLatch(attempt).wait() }
    func finishStop() { holdStop = false; stopContinuation?.resume(); stopContinuation = nil }
    func finishPreparation(attempt: Int) { preparationContinuations.removeValue(forKey: attempt)?.resume() }
    func finishPreparation() {
        holdPreparation = false
        let pending = preparationContinuations.values; preparationContinuations.removeAll()
        pending.forEach { $0.resume() }
    }
    func prepareForAttachment() async throws -> [String: Any] {
        preparations += 1
        let attempt = preparations
        let captured = status
        preparationLatch(attempt).signal()
        if holdPreparation { await withCheckedContinuation { preparationContinuations[attempt] = $0 } }
        return captured
    }
    func stopAndWait() async {
        stops += 1
        stopEntered.signal()
        if holdStop { await withCheckedContinuation { stopContinuation = $0 } }
    }
}
