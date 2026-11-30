import XCTest
import TextTextWorkspaceCore
@testable import TextTextFileProviderKit

final class LocalVaultPagePromotionTests: XCTestCase {
    func testOrdinaryNotesPromoteUnderTemplatesAndRecovered() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = LocalVaultDocumentStore(root: root)
        let snapshot = try BuiltinTextPackDocument.create(title: "Note", body: "Portable note", kind: "note")
        let bundle = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "Portable note",
            documentJSON: snapshot.documentJSON, templateJSON: snapshot.templateJSON, assets: [], sourceURL: nil, in: root)
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: bundle.url, in: root)
        for folder in ["Templates", "Recovered"] {
            let note = try store.importFile(from: pack, newPath: "\(folder)/Normal note.textpack")
            let id = try XCTUnwrap(MarkdownIdentityCodec.extract(from: note.contents.markdown)?.itemId)
            let target = "\(folder)/Normal note"
            let promoted = try store.promoteUnboundPage(path: note.path, itemId: id, expectedHash: note.hash, folder: target)
            XCTAssertEqual(promoted.path, "\(target)/Folder page \(id).textpack")
            XCTAssertEqual(promoted.hash, note.hash)
        }
    }

    func testInterruptedPromotionPublishesOnlyAfterACompleteFolderIsAvailable() throws {
        enum Interrupt: Error { case processExited }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("InterruptedPagePromotion-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        let base = root.appendingPathComponent("Device")
        try LocalVaultDeviceState.withConfiguredBase(base) {
            let vault = root.appendingPathComponent("Vault")
            try FileManager.default.createDirectory(at: vault, withIntermediateDirectories: true)
            let snapshot = try BuiltinTextPackDocument.create(title: "Page", body: "Preserve exact bytes", kind: "note")
            let bundle = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "Preserve exact bytes",
                documentJSON: snapshot.documentJSON, templateJSON: snapshot.templateJSON, assets: [], sourceURL: nil, in: root)
            let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: bundle.url, in: root)
            for (stage, occupied) in [("pagePromotionPrepared", false), ("pagePromotionRetained", false), ("pagePromotionRetained", true)] {
                var interrupted = LocalVaultDocumentStore(root: vault)
                let proof = UUID().uuidString
                let original = try interrupted.importFile(from: pack, newPath: proof + ".textpack")
                let id = try XCTUnwrap(MarkdownIdentityCodec.extract(from: original.contents.markdown)?.itemId)
                let source = try interrupted.url(for: original.path)
                let folder = vault.appendingPathComponent(proof)
                let exact = try Data(contentsOf: source)
                interrupted.writeObservationForTesting = { if $0 == stage { throw Interrupt.processExited } }
                XCTAssertThrowsError(try interrupted.promoteUnboundPage(path: original.path, itemId: id, expectedHash: original.hash, folder: proof)) {
                    XCTAssertTrue($0 is Interrupt)
                }
                XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
                if occupied { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false) }
                let relaunched = LocalVaultDocumentStore(root: vault)
                try relaunched.resumeUnboundPagePromotions()
                if occupied {
                    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), [])
                    XCTAssertEqual(try Data(contentsOf: source), exact)
                } else {
                    let destination = proof + "/Folder page " + id + ".textpack"
                    XCTAssertEqual(try Data(contentsOf: relaunched.url(for: destination)), exact)
                    XCTAssertEqual(try relaunched.path(forItemId: id), destination)
                    XCTAssertEqual(try relaunched.readRevision(path: destination, hash: original.hash).hash, original.hash)
                    XCTAssertFalse(FileManager.default.fileExists(atPath: source.path))
                }
            }
        }
    }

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
