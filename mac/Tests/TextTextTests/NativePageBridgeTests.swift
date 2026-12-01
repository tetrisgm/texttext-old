import WebKit
import JavaScriptCore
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
        let request: [String: Any] = ["nativePageEpoch": first, "method": "signIn", "id": first + ":same-id"]
        // Identical input is accepted before testing a changed lifetime.
        XCTAssertTrue(bridge.accepts(request))
        XCTAssertTrue(bridge.accepts(request))
        XCTAssertFalse(bridge.accepts([:]))
        XCTAssertFalse(bridge.accepts(["nativePageEpoch": 1]))
        for event in ["texttext:vault-reply", "texttext:vault-operation-start", "texttext:vault-picker-open"] {
            XCTAssertEqual(bridge.event(event, value: ["id": first + ":same-id"])?["id"] as? String, "same-id")
        }
        bridge.prepare(controller)
        for event in ["texttext:vault-reply", "texttext:vault-operation-start", "texttext:vault-picker-open"] {
            XCTAssertNil(bridge.event(event, value: ["id": first + ":same-id"]))
            XCTAssertEqual(bridge.event(event, value: ["id": bridge.epoch + ":same-id"])?["id"] as? String, "same-id")
        }
        XCTAssertNil(bridge.originalRequestID(bridge.epoch + ":" + String(repeating: "x", count: 101)))
        XCTAssertEqual(bridge.originalRequestID(bridge.epoch + ":" + String(repeating: "x", count: 100))?.count, 100)
        XCTAssertEqual(bridge.event("texttext:vault-changed", value: ["changed": true])?["changed"] as? Bool, true)
        XCTAssertNotEqual(bridge.epoch, first)
        XCTAssertFalse(bridge.accepts(request))
        XCTAssertTrue(bridge.accepts(["nativePageEpoch": bridge.epoch, "id": bridge.epoch + ":same-id"]))
        XCTAssertEqual(controller.userScripts.count, 2)
        XCTAssertTrue(controller.userScripts.contains { $0 === unrelated })
        XCTAssertEqual(controller.userScripts.last?.injectionTime, .atDocumentStart)
        XCTAssertEqual(controller.userScripts.last?.isForMainFrameOnly, true)
    }
    func testWrapperScopesCancellationAndOverridesSuppliedEnvelope() throws {
        let controller = WKUserContentController()
        let bridge = NativePageBridge()
        bridge.prepare(controller)
        let context = try XCTUnwrap(JSContext())
        context.evaluateScript("var sent=[]; var window={webkit:{messageHandlers:{localVault:{postMessage:body=>sent.push(body)}}}};")
        context.evaluateScript(try XCTUnwrap(controller.userScripts.last).source)
        XCTAssertNil(context.exception)
        context.evaluateScript("window.webkit.messageHandlers.localVault.postMessage({id:'cancel',nativePageEpoch:'foreign',method:'collaborationCancel',params:{requestId:'same-id'}})")
        let body = try XCTUnwrap(context.evaluateScript("sent[0]")?.toDictionary() as? [String: Any])
        XCTAssertTrue(bridge.accepts(body))
        XCTAssertEqual(body["id"] as? String, bridge.epoch + ":cancel")
        XCTAssertEqual((body["params"] as? [String: Any])?["requestId"] as? String, bridge.epoch + ":same-id")
        XCTAssertEqual(bridge.originalRequestID(body["id"] as? String ?? ""), "cancel")
    }

}
