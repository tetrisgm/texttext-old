import WebKit
import XCTest
@testable import TextTextApp

@MainActor
final class NativePageBridgeTests: XCTestCase {
    func testReplacementRejectsPreviousEpochAndPreservesOtherUserScripts() {
        let controller = WKUserContentController()
        let unrelated = WKUserScript(source: "window.fixture=true", injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        controller.addUserScript(unrelated)
        let bridge = NativePageBridge()
        bridge.prepare(controller)
        let first = bridge.epoch
        let request: [String: Any] = ["nativePageEpoch": first, "method": "signIn"]
        // Identical input is accepted before testing a changed lifetime.
        XCTAssertTrue(bridge.accepts(request))
        XCTAssertTrue(bridge.accepts(request))
        XCTAssertFalse(bridge.accepts([:]))
        XCTAssertFalse(bridge.accepts(["nativePageEpoch": 1]))
        bridge.prepare(controller)
        XCTAssertNotEqual(bridge.epoch, first)
        XCTAssertFalse(bridge.accepts(request))
        XCTAssertTrue(bridge.accepts(["nativePageEpoch": bridge.epoch]))
        XCTAssertEqual(controller.userScripts.count, 2)
        XCTAssertTrue(controller.userScripts.contains { $0 === unrelated })
        XCTAssertEqual(controller.userScripts.last?.injectionTime, .atDocumentStart)
        XCTAssertEqual(controller.userScripts.last?.isForMainFrameOnly, true)
    }
}
