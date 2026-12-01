import Foundation
import XCTest
@testable import TextTextApp

@MainActor
final class WorkspaceConnectionExclusiveTests: XCTestCase {
    private final class Gate {
        var held = true
        var waiting = false
        private var continuation: CheckedContinuation<Void, Never>?
        func wait() async {
            guard held else { return }
            waiting = true
            await withCheckedContinuation { continuation = $0 }
        }
        func open() { held = false; let pending = continuation; continuation = nil; pending?.resume() }
    }
    private final class Log { var events: [String] = [] }
    private final class Connection: WorkspacePooledConnection {
        var status: [String: Any] = ["connected": false]
        var onChange: (([String: Any], Bool) -> Void)?
        var onServerManifestChange: (() -> Void)?
        let log: Log
        let stopGate = Gate()
        var stops = 0
        init(log: Log) { self.log = log }
        func connectAutomatically() {}
        func prepareForAttachment() async throws -> [String: Any] { status }
        func activate() {}
        func schedule() {}
        func credentialsChanged() {}
        func stopAndWait() async { stops += 1; log.events.append("stop-start"); await stopGate.wait(); log.events.append("stop-end") }
    }
    private typealias Pool = WorkspaceConnectionPoolCore<Connection>
    private func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }
    private func account(_ id: String = "fixture-account") -> LocalVaultAccountCredential {
        LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: "fixture-token", accountId: id)
    }
    private func settle(_ condition: () -> Bool) async {
        for _ in 0..<1000 { if condition() { return }; await Task.yield() }
        XCTFail("The bounded exclusive-transition fixture did not reach its expected state")
    }

    func testExclusiveMutationWaitsForRelayAndStopAndBlocksLateAcquisition() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let log = Log(), relay = Gate(), credential = account()
        let scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID())
        var creations = 0, accessStops = 0
        let resources = WorkspaceConnectionResources(startAccess: { _ in true }, stopAccess: { _ in accessStops += 1; log.events.append("scope-end") },
            createWatcher: { _, _, completion in completion(nil) }, usesFallbackTimer: false)
        let pool = Pool(credentials: { credential }, resources: resources) { _ in creations += 1; return Connection(log: log) }
        let lease = try await pool.acquire(root: root, accountScope: scope), connection = try lease.connection
        try lease.setRetirementHandler { log.events.append("relay-start"); await relay.wait(); log.events.append("relay-end") }
        let transition = Task { try await lease.performExclusiveRootTransition {
            XCTAssertEqual(accessStops, 0)
            XCTAssertEqual(creations, 1)
            log.events.append("mutation")
        } }
        await settle { relay.waiting }
        XCTAssertFalse(lease.isCurrent)
        XCTAssertEqual(connection.stops, 0)
        var acquireFinished = false
        let late = Task { let next = try await pool.acquire(root: root, accountScope: scope); acquireFinished = true; return next }
        await Task.yield()
        XCTAssertFalse(acquireFinished); XCTAssertEqual(creations, 1)
        relay.open()
        await settle { connection.stopGate.waiting }
        XCTAssertFalse(log.events.contains("mutation")); XCTAssertEqual(accessStops, 0)
        connection.stopGate.open()
        try await transition.value
        let replacement = try await late.value
        XCTAssertEqual(log.events, ["relay-start", "relay-end", "stop-start", "stop-end", "mutation", "scope-end"])
        XCTAssertEqual(creations, 2)
        XCTAssertNotEqual(replacement.entryGeneration, lease.entryGeneration)
        try replacement.connection.stopGate.open()
        await replacement.releaseAndWait()
        XCTAssertEqual(accessStops, 2)
    }

    func testPeerAttachmentRefusesWithoutStoppingOrMutating() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let credential = account(), log = Log(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID())
        let pool = Pool(credentials: { credential }, resources: .disabled) { _ in Connection(log: log) }
        let first = try await pool.acquire(root: root, accountScope: scope), second = try await pool.acquire(root: root, accountScope: scope)
        let connection = try first.connection
        var mutations = 0
        do { try await first.performExclusiveRootTransition { mutations += 1 }; XCTFail("A peer's workspace was retired") }
        catch WorkspaceConnectionPoolError.peerAttachments {}
        XCTAssertEqual(mutations, 0); XCTAssertEqual(connection.stops, 0)
        XCTAssertTrue(first.isCurrent); XCTAssertTrue(second.isCurrent)
        connection.stopGate.open(); await pool.retireAllAndWait()
    }

    func testCredentialReplacementDuringDrainPreventsMutation() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        var current = account()
        let scope = try WorkspaceAccountScope(account: current, legacyLifetime: UUID()), log = Log()
        let pool = Pool(credentials: { current }, resources: .disabled) { _ in Connection(log: log) }
        let lease = try await pool.acquire(root: root, accountScope: scope), connection = try lease.connection
        var mutations = 0
        let transition = Task { try await lease.performExclusiveRootTransition { mutations += 1 } }
        await settle { connection.stopGate.waiting }
        current = account("different-account")
        connection.stopGate.open()
        do { try await transition.value; XCTFail("An obsolete account mutated the workspace") }
        catch WorkspaceConnectionPoolError.accountChanged {}
        XCTAssertEqual(mutations, 0); XCTAssertEqual(connection.stops, 1)
        await pool.retireAllAndWait()
    }

    func testRootReplacementDuringDrainPreventsMutationAndKeepsOriginalBytes() async throws {
        let root = try fixture(), saved = root.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root); try? FileManager.default.removeItem(at: saved) }
        let bytes = Data("preserved fixture".utf8)
        try bytes.write(to: root.appendingPathComponent("original.dat"))
        let credential = account(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID()), log = Log()
        let pool = Pool(credentials: { credential }, resources: .disabled) { _ in Connection(log: log) }
        let lease = try await pool.acquire(root: root, accountScope: scope), connection = try lease.connection
        var mutations = 0
        let transition = Task { try await lease.performExclusiveRootTransition { mutations += 1 } }
        await settle { connection.stopGate.waiting }
        try FileManager.default.moveItem(at: root, to: saved)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        connection.stopGate.open()
        do { try await transition.value; XCTFail("The replacement root was mutated") }
        catch WorkspaceConnectionPoolError.rootChanged {}
        XCTAssertEqual(mutations, 0)
        XCTAssertEqual(try Data(contentsOf: saved.appendingPathComponent("original.dat")), bytes)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty)
        await pool.retireAllAndWait()
    }

    func testMutationFailureRemovesRetiredOwnerAndAllowsExplicitReacquisition() async throws {
        enum FixtureFailure: Error { case refused }
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let credential = account(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID()), log = Log()
        var creations = 0
        let pool = Pool(credentials: { credential }, resources: .disabled) { _ in creations += 1; return Connection(log: log) }
        let lease = try await pool.acquire(root: root, accountScope: scope)
        try lease.connection.stopGate.open()
        do { try await lease.performExclusiveRootTransition { throw FixtureFailure.refused }; XCTFail("Mutation failure was swallowed") }
        catch FixtureFailure.refused {}
        XCTAssertFalse(lease.isCurrent)
        let next = try await pool.acquire(root: root, accountScope: scope)
        XCTAssertEqual(creations, 2)
        try next.connection.stopGate.open(); await next.releaseAndWait()
    }

    func testConcurrentReleaseAndWholePoolRetirementAwaitTheSameMutation() async throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let credential = account(), scope = try WorkspaceAccountScope(account: credential, legacyLifetime: UUID()), log = Log()
        let pool = Pool(credentials: { credential }, resources: .disabled) { _ in Connection(log: log) }
        let lease = try await pool.acquire(root: root, accountScope: scope), connection = try lease.connection
        var mutations = 0, released = false, retired = false
        let transition = Task { try await lease.performExclusiveRootTransition { mutations += 1 } }
        await settle { connection.stopGate.waiting }
        let release = Task { await lease.releaseAndWait(); released = true }
        let retire = Task { await pool.retireAllAndWait(); retired = true }
        await Task.yield()
        XCTAssertFalse(released); XCTAssertFalse(retired); XCTAssertEqual(mutations, 0)
        connection.stopGate.open()
        try await transition.value; await release.value; await retire.value
        XCTAssertTrue(released); XCTAssertTrue(retired)
        XCTAssertEqual(mutations, 1); XCTAssertEqual(connection.stops, 1)
    }
}
