import XCTest
import TextTextWorkspaceCore
@testable import TextTextFileProviderKit

final class CanonicalExportSnapshotTests: XCTestCase {
    private func write(_ root: URL, id: String) throws -> Data {
        let document = try BuiltinTextPackDocument.create(title: "Export fixture", body: "Exact café\nSecond line")
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "---\ntextTextId: \"\(id)\"\ntitle: Export fixture\n---\n\nExact café\nSecond line", documentJSON: document.documentJSON,
            templateJSON: document.templateJSON, assets: [.init(filename: "opaque.bin", data: Data([0, 1, 255]), remoteURL: "assets/opaque.bin")], sourceURL: nil, in: root)
        defer { try? FileManager.default.removeItem(at: package.url) }
        try Data("unfamiliar original bytes".utf8).write(to: package.url.appendingPathComponent("future.dat"))
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: root)
        defer { try? FileManager.default.removeItem(at: pack) }
        let bytes = try Data(contentsOf: pack)
        try bytes.write(to: root.appendingPathComponent("Note.textpack"), options: .atomic)
        return bytes
    }
    func testExactArchiveSurvivesExportWithoutSourceHistoryOrAssetRewrite() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let id = UUID().uuidString, original = try write(root, id: id), store = LocalVaultDocumentStore(root: root)
        let before = try FileManager.default.subpathsOfDirectory(atPath: root.path).sorted()
        let first = try store.exportSnapshot(path: "Note.textpack", expectedItemId: id)
        let identical = try store.exportSnapshot(path: "Note.textpack", expectedItemId: id, expectedHash: TextTextStableDigest.sha256Hex(original))
        XCTAssertEqual(first, original)
        XCTAssertEqual(identical, first)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("Note.textpack")), original)
        XCTAssertEqual(try FileManager.default.subpathsOfDirectory(atPath: root.path).sorted(), before)
        XCTAssertThrowsError(try store.exportSnapshot(path: "Note.textpack", expectedItemId: id, expectedHash: String(repeating: "0", count: 64)))
        let replacement = try write(root, id: UUID().uuidString)
        XCTAssertThrowsError(try store.exportSnapshot(path: "Note.textpack", expectedItemId: id))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("Note.textpack")), replacement)
    }
    func testOutsideAndSymlinkPathsCannotBecomeExports() throws {
        let parent = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let root = parent.appendingPathComponent("source")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: parent) }
        let id = UUID().uuidString, bytes = try write(root, id: id)
        let outside = parent.appendingPathComponent("Outside.textpack")
        try bytes.write(to: outside)
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("Link.textpack"), withDestinationURL: outside)
        let store = LocalVaultDocumentStore(root: root)
        for path in ["../Outside.textpack", "Link.textpack", ".texttext/Note.textpack"] {
            XCTAssertThrowsError(try store.exportSnapshot(path: path, expectedItemId: id))
        }
        XCTAssertEqual(try Data(contentsOf: outside), bytes)
    }
}
