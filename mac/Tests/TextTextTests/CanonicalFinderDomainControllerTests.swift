import XCTest
@testable import TextTextApp

final class CanonicalFinderDomainControllerTests: XCTestCase {
    func testNewAccountsHaveStableDistinctFinderMountNames() {
        let first = "texttext-vault-" + String(repeating: "a", count: 64)
        let second = "texttext-vault-" + String(repeating: "b", count: 64)
        XCTAssertEqual(CanonicalFinderDomainController.newDomainDisplayName(for: first), "TextText Workspace aaaaaaaaaaaa")
        XCTAssertEqual(CanonicalFinderDomainController.newDomainDisplayName(for: second), "TextText Workspace bbbbbbbbbbbb")
    }
}
