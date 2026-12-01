import XCTest
import TextTextFileProviderKit
@testable import TextTextApp

@MainActor
final class NativeSaveBarrierTests: XCTestCase {
    @MainActor
    func testDeniedAndOfflinePassageStopsNeverClaimConfirmation() async {
        for error in [TextTextSyncError.http(401, "Revoked"), .http(403, "No edit access"),
                      .http(404, "Item removed"), .network("Offline"), .http(503, "Busy")] {
            var calls = 0
            let stop = LocalVaultAgentPassage.StopHandle { calls += 1; return .failure(error) }
            async let first = stop.start().value
            async let second = stop.start().value
            let results = await (first, second)
            XCTAssertFalse(results.0)
            XCTAssertFalse(results.1)
            let retries: Bool
            switch error { case .network, .http(503, _): retries = true; default: retries = false }
            XCTAssertEqual(calls, retries ? 4 : 1)
            XCTAssertEqual(NativePassageExitDecision.afterSave(true, remoteStopConfirmed: results.0), .confirmLocalExit)
        }
    }

    func testUnconfirmedPassageExitNeedsLocalSaveAndExplicitConsent() {
        XCTAssertEqual(NativePassageExitDecision.afterSave(false, remoteStopConfirmed: true), .stayOpen)
        XCTAssertFalse(NativePassageExitDecision.afterSave(false, remoteStopConfirmed: false).mayLeave(localExitConfirmed: true))
        XCTAssertTrue(NativePassageExitDecision.afterSave(true, remoteStopConfirmed: true).mayLeave())
        let unconfirmed = NativePassageExitDecision.afterSave(true, remoteStopConfirmed: false)
        XCTAssertEqual(unconfirmed, .confirmLocalExit)
        XCTAssertFalse(unconfirmed.mayLeave())
        XCTAssertFalse(unconfirmed.mayLeave(localExitConfirmed: false))
        XCTAssertTrue(unconfirmed.mayLeave(localExitConfirmed: true))
    }

    func testConcurrentCloseRequestsShareOnePersistenceOperation() {
        var expire: (@MainActor () -> Void)?
        let barrier = NativeSaveBarrier(schedule: { _, action in expire = action; return {} })
        var finish: NativeSaveBarrier.Finish?
        var results: [Bool] = []
        barrier.request(operation: { finish = $0 }, completion: { results.append($0) })
        barrier.request(operation: { _ in XCTFail("A pending save must be shared") }, completion: { results.append($0) })
        XCTAssertTrue(results.isEmpty)
        XCTAssertTrue(finish?(true) == true)
        XCTAssertEqual(results, [true, true])
        XCTAssertFalse(finish?(false) == true)
        expire?()
        XCTAssertEqual(results, [true, true])
    }

    func testTimeoutRejectsLateReceiptAndAllowsAnIndependentRetry() {
        var expire: (@MainActor () -> Void)?
        let barrier = NativeSaveBarrier(schedule: { _, action in expire = action; return {} })
        var first: NativeSaveBarrier.Finish?, second: NativeSaveBarrier.Finish?
        var results: [Bool] = []
        barrier.request(operation: { first = $0 }, completion: { results.append($0) })
        expire?()
        XCTAssertEqual(results, [false])
        barrier.request(operation: { second = $0 }, completion: { results.append($0) })
        XCTAssertFalse(first?(true) == true)
        XCTAssertEqual(results, [false])
        XCTAssertTrue(second?(true) == true)
        XCTAssertEqual(results, [false, true])
    }

    func testFailedOrCancelledSaveNeverAuthorizesClose() {
        let barrier = NativeSaveBarrier(schedule: { _, _ in {} })
        var finish: NativeSaveBarrier.Finish?
        var results: [Bool] = []
        barrier.request(operation: { finish = $0 }, completion: { results.append($0) })
        barrier.cancel()
        XCTAssertEqual(results, [false])
        XCTAssertFalse(finish?(true) == true)
        barrier.request(operation: { _ = $0(false) }, completion: { results.append($0) })
        XCTAssertEqual(results, [false, false])
    }
}
