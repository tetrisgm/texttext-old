import AppKit
import XCTest
@testable import TextTextApp

@MainActor
final class WorkspaceWindowRegistryTests: XCTestCase {
    private final class Session: WorkspaceWindowSession {
        var window: NSWindow?
        var fences = 0
        var shutdowns = 0
        var mayFence = true
        var onFlush: (() -> Void)?
        var finish: ((Bool) -> Void)?
        var holdShutdown = false
        var finishShutdown: (() -> Void)?
        func acquireExitInputFence() -> (() -> Void)? {
            guard mayFence else { return nil }
            fences += 1
            return { self.fences -= 1 }
        }
        func flushForSignOut(_ completion: @escaping (Bool) -> Void) { finish = completion; onFlush?() }
        func shutdown() { shutdowns += 1 }
        func shutdownAndWait() async {
            if holdShutdown { await withCheckedContinuation { continuation in finishShutdown = { continuation.resume() } } }
        }
    }

    func testSessionsStayIndependentAndClosingActiveFallsBack() {
        let registry = WorkspaceWindowRegistry<Session>(), first = Session(), second = Session()
        registry.add(first); registry.add(second)
        XCTAssertTrue(registry.active === second)
        registry.activate(first)
        XCTAssertTrue(registry.active === first)
        registry.remove(first)
        XCTAssertEqual(first.shutdowns, 1)
        XCTAssertEqual(second.shutdowns, 0)
        XCTAssertTrue(registry.active === second)
        registry.removeAll()
        XCTAssertNil(registry.active)
        XCTAssertEqual(second.shutdowns, 1)
    }

    func testAllWindowsAreFencedBeforeFlushAndReleasedAfterFailedDecision() {
        let registry = WorkspaceWindowRegistry<Session>(), first = Session(), second = Session()
        registry.add(first); registry.add(second)
        first.onFlush = { XCTAssertEqual(second.fences, 1) }
        second.onFlush = { XCTAssertEqual(first.fences, 1) }
        var decisions = 0
        registry.flushAll { saved, failed in
            decisions += 1
            XCTAssertFalse(saved); XCTAssertTrue(failed === second)
            XCTAssertEqual(first.fences, 1); XCTAssertEqual(second.fences, 1)
        }
        first.finish?(true)
        XCTAssertEqual(decisions, 0)
        second.finish?(false)
        XCTAssertEqual(decisions, 1)
        XCTAssertEqual(first.fences, 0); XCTAssertEqual(second.fences, 0)
        second.finish?(true)
        XCTAssertEqual(decisions, 1, "A duplicate renderer callback cannot authorize exit")
    }

    func testSuccessfulDecisionKeepsAllInputFencedThroughCredentialChange() {
        let registry = WorkspaceWindowRegistry<Session>(), first = Session(), second = Session()
        registry.add(first); registry.add(second)
        var accepted = false
        registry.flushAll { saved, failed in
            XCTAssertTrue(saved); XCTAssertNil(failed)
            XCTAssertEqual(first.fences, 1); XCTAssertEqual(second.fences, 1)
            registry.removeAll()
            accepted = true
        }
        second.finish?(true); first.finish?(true)
        XCTAssertTrue(accepted)
        XCTAssertEqual(first.fences, 0); XCTAssertEqual(second.fences, 0)
        XCTAssertEqual(first.shutdowns, 1); XCTAssertEqual(second.shutdowns, 1)
    }

    func testChangedWindowSetCannotApproveStaleWholeAppDecision() {
        let registry = WorkspaceWindowRegistry<Session>(), first = Session(), second = Session()
        registry.add(first)
        var accepted: Bool?
        registry.flushAll { accepted = $0; _ = $1 }
        registry.add(second)
        first.finish?(true)
        XCTAssertEqual(accepted, false)
        XCTAssertEqual(first.fences, 0)
    }

    func testFenceRefusalReleasesEarlierWindowsAndDoesNotFlush() {
        let registry = WorkspaceWindowRegistry<Session>(), first = Session(), second = Session()
        second.mayFence = false
        registry.add(first); registry.add(second)
        var accepted: Bool?
        registry.flushAll { accepted = $0; XCTAssertTrue($1 === second) }
        XCTAssertEqual(accepted, false)
        XCTAssertEqual(first.fences, 0)
        XCTAssertNil(first.finish); XCTAssertNil(second.finish)
    }

    func testRemovedLastSessionRemainsPendingUntilItsCleanupFinishes() async {
        let registry = WorkspaceWindowRegistry<Session>(), session = Session()
        session.holdShutdown = true
        registry.add(session); registry.remove(session)
        XCTAssertNil(registry.active)
        XCTAssertTrue(registry.hasPendingWork)
        for _ in 0..<1000 { if session.finishShutdown != nil { break }; await Task.yield() }
        XCTAssertNotNil(session.finishShutdown)
        var drained = false
        let drain = Task { await registry.drainRemovedAndWait(); drained = true }
        await Task.yield()
        XCTAssertFalse(drained)
        session.finishShutdown?(); session.finishShutdown = nil
        await drain.value
        XCTAssertFalse(registry.hasPendingWork)
        XCTAssertEqual(session.shutdowns, 1)
    }

    func testAsynchronousTransactionKeepsAllFencesUntilExplicitRelease() {
        let registry = WorkspaceWindowRegistry<Session>(), first = Session(), second = Session()
        registry.add(first); registry.add(second)
        var release: (() -> Void)?
        registry.flushAllHolding { saved, failed, token in
            XCTAssertTrue(saved); XCTAssertNil(failed)
            release = token
        }
        first.finish?(true); second.finish?(true)
        XCTAssertEqual(first.fences, 1); XCTAssertEqual(second.fences, 1)
        registry.flushAll { saved, _ in XCTAssertFalse(saved) }
        XCTAssertEqual(first.fences, 1); XCTAssertEqual(second.fences, 1)
        release?(); release?()
        XCTAssertEqual(first.fences, 0); XCTAssertEqual(second.fences, 0)
        XCTAssertEqual(first.shutdowns, 0); XCTAssertEqual(second.shutdowns, 0)
    }
}
