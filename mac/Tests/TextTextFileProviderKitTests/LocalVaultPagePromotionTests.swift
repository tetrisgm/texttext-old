import XCTest
import TextTextWorkspaceCore
@testable import TextTextFileProviderKit

final class LocalVaultPagePromotionTests: XCTestCase {
    func testUnboundPromotionPreservesIdentityAndExactArchiveThroughRetry() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PagePromotion-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        let vault = root.appendingPathComponent("Vault")
        try FileManager.default.createDirectory(at: vault, withIntermediateDirectories: false)
        let store = LocalVaultDocumentStore(root: vault)
        let snapshot = try BuiltinTextPackDocument.create(title: "Context", body: "Original content 🦊", kind: "note")
        let bundle = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "Original content 🦊",
            documentJSON: snapshot.documentJSON, templateJSON: snapshot.templateJSON,
            assets: [], sourceURL: nil, in: root)
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: bundle.url, in: root)
        let source = try store.importFile(from: pack, newPath: "Research/Context.textpack")
        let item = try XCTUnwrap(MarkdownIdentityCodec.extract(from: source.contents.markdown)?.itemId)
        let bytes = try Data(contentsOf: store.url(for: source.path))
        let folder = "Research/Context"
        XCTAssertThrowsError(try store.promoteUnboundPage(path: source.path, itemId: item, expectedHash: String(repeating: "0", count: 64), folder: folder))
        XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent(folder).path))
        try store.createFolder("Research/Occupied")
        XCTAssertThrowsError(try store.promoteUnboundPage(path: source.path, itemId: item, expectedHash: source.hash, folder: "Research/Occupied"))
        XCTAssertEqual(try Data(contentsOf: store.url(for: source.path)), bytes)
        let promoted = try store.promoteUnboundPage(path: source.path, itemId: item, expectedHash: source.hash, folder: folder)
        let destination = folder + "/Folder page " + item + ".textpack"
        XCTAssertEqual(promoted.path, destination)
        XCTAssertEqual(promoted.hash, source.hash)
        XCTAssertEqual(try store.path(forItemId: item), destination)
        XCTAssertEqual(try Data(contentsOf: store.url(for: destination)), bytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try store.url(for: source.path).path))
        XCTAssertEqual(try store.promoteUnboundPage(path: source.path, itemId: item, expectedHash: source.hash, folder: folder).hash, source.hash)
    }
}
