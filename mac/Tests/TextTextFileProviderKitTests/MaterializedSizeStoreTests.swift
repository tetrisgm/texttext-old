import Foundation
import XCTest
@testable import TextTextFileProviderKit

final class MaterializedSizeStoreTests: XCTestCase {
    func testFetchedTextPackSizeSurvivesRestartWithoutCrossingRevisions() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("materialized-sizes-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        func item(id: String, hash: String, representation: TextTextFileRepresentation = .textpack) -> TextTextItem {
            let entry = TextTextManifestItem(
                file: "posts/fixture.textpack", representation: representation,
                kind: "note", slug: "fixture", title: "Fixture", status: "draft",
                hash: hash, id: id, date: nil, createdAt: nil, updatedAt: nil,
                url: nil, size: 4096, documentSize: 4096)
            return TextTextItemMapper.item(for: entry, inFolder: "notes",
                                           handle: "owner", readOnly: false)!
        }
        let original = item(id: "first", hash: "revision-a")
        let store = MaterializedSizeStore(directory: directory)
        XCTAssertEqual(store.itemWithExactSize(original).documentSize, 4096)
        store.record(original, exactSize: 2460)
        XCTAssertEqual(MaterializedSizeStore(directory: directory)
            .itemWithExactSize(original).documentSize, 2460)
        XCTAssertEqual(store.itemWithExactSize(item(id: "first", hash: "revision-b")).documentSize, 4096)
        XCTAssertEqual(store.itemWithExactSize(item(id: "second", hash: "revision-a")).documentSize, 4096)
        XCTAssertEqual(store.itemWithExactSize(item(id: "first", hash: "revision-a", representation: .markdown)).documentSize, 4096)
    }
}
