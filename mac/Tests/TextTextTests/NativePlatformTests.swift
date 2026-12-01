import Foundation
import XCTest
@testable import TextTextApp

final class NativePlatformTests: XCTestCase {
    func testDropFiltersUnsupportedAndCredentialURLs() {
        for raw in ["https://example.test/page", "http://example.test"] { XCTAssertTrue(NativeItemDrop.accepts(URL(string: raw)!)) }
        for raw in ["javascript:alert(1)", "texttext-app://item/one", "https://user:pass@example.test", "file:///tmp/image.png"] { XCTAssertFalse(NativeItemDrop.accepts(URL(string: raw)!)) }
    }
}
