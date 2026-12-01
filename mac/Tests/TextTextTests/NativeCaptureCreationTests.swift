import Foundation
import XCTest
import ZIPFoundation
import TextTextCLICore
import TextTextFileProviderKit
import TextTextWorkspaceCore
@testable import TextTextApp

final class NativeCaptureCreationTests: XCTestCase {
    private func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }
    private func request(_ root: URL, id: UUID = UUID(), title: String = "Captured note", body: String = "Exact café capture") -> NativeCaptureCreation.Request {
        .init(captureId: id, workspaceRoot: root.path, scope: "fixture-account/workspace", title: title, body: body)
    }
    private func entry(_ suffix: String, in file: URL) throws -> Data {
        let archive = try Archive(url: file, accessMode: .read)
        let matches = archive.filter { $0.path == suffix || $0.path.hasSuffix("/" + suffix) }
        let entry = try XCTUnwrap(matches.count == 1 ? matches.first : nil)
        var result = Data()
        _ = try archive.extract(entry) { result.append($0) }
        return result
    }
    func testLostAcknowledgmentRetryReturnsOneExactArchiveAndDistinctCapturesCanShareTitle() throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        var value = request(root)
        let asset = TextTextTextBundlePackage.MaterializedAsset(filename: "capture.bin", data: Data([0, 42, 255]), remoteURL: "assets/capture.bin")
        value.assets = [asset]
        let store = LocalVaultDocumentStore(root: root)
        let created = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: value)
        let bytes = try Data(contentsOf: root.appendingPathComponent(created.path))
        // Discard the result as if the renderer never received its reply.
        let retried = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: value)
        XCTAssertEqual(retried.path, created.path); XCTAssertEqual(retried.hash, created.hash)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(retried.path)), bytes)
        XCTAssertEqual(try entry("assets/capture.bin", in: root.appendingPathComponent(retried.path)), asset.data)
        XCTAssertEqual(try store.list(), [created.path])
        XCTAssertTrue(created.contents.markdown.contains("Exact café capture"))
        let other = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: request(root))
        XCTAssertNotEqual(other.path, created.path)
        XCTAssertNotEqual(MarkdownIdentityCodec.extract(from: other.contents.markdown)?.itemId,
            MarkdownIdentityCodec.extract(from: created.contents.markdown)?.itemId)
        XCTAssertEqual(try store.list().count, 2)
    }
    func testChangedPayloadOrScopeNeverOverwritesPreviouslyPublishedCapture() throws {
        let root = try fixture(), otherRoot = try fixture()
        defer { try? FileManager.default.removeItem(at: root); try? FileManager.default.removeItem(at: otherRoot) }
        let value = request(root)
        let created = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: value)
        let bytes = try Data(contentsOf: root.appendingPathComponent(created.path))
        var changed = value; changed.body = "Conflicting retry"
        XCTAssertThrowsError(try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: changed))
        XCTAssertThrowsError(try NativeCaptureCreation.create(root: root, currentScope: "different-account/workspace", request: value))
        let otherScope = NativeCaptureCreation.Request(captureId: value.captureId, workspaceRoot: root.path, scope: "different-account/workspace", title: value.title, body: value.body)
        XCTAssertThrowsError(try NativeCaptureCreation.create(root: root, currentScope: otherScope.scope, request: otherScope))
        XCTAssertThrowsError(try NativeCaptureCreation.create(root: otherRoot, currentScope: value.scope, request: value))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(created.path)), bytes)
        XCTAssertEqual(try LocalVaultDocumentStore(root: root).list(), [created.path])
        XCTAssertTrue(try LocalVaultDocumentStore(root: otherRoot).list().isEmpty)
    }
    func testCustomTemplateCloneRetryPreservesAssetsAuthoringAndOpaqueEntries() throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let asset = TextTextTextBundlePackage.MaterializedAsset(filename: "fixture.bin", data: Data([0, 1, 255, 42]), remoteURL: "assets/fixture.bin")
        let builtin = try BuiltinTextPackDocument.create(title: "Template capture", body: "Template body\n", assets: [asset])
        let authoring = "{\"fixture\":\"original authoring source\"}"
        let sourceId = UUID().uuidString.lowercased()
        let markdown = MarkdownIdentityCodec.inject(into: DocumentCreation.frontmatter(title: "Template capture", kind: "note") + "Template body\n",
            itemId: sourceId, folderId: nil, kind: "note")
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: markdown, documentJSON: builtin.documentJSON,
            templateJSON: builtin.templateJSON, templateAuthoringSourceJSON: authoring, assets: [asset], sourceURL: nil, in: root)
        defer { try? FileManager.default.removeItem(at: package.url) }
        try Data("unfamiliar opaque data".utf8).write(to: package.url.appendingPathComponent("future.dat"))
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: root)
        defer { try? FileManager.default.removeItem(at: pack) }
        let sourceBytes = try Data(contentsOf: pack), sourceURL = root.appendingPathComponent("Template.textpack")
        try sourceBytes.write(to: sourceURL)
        try FileManager.default.removeItem(at: pack)
        let store = LocalVaultDocumentStore(root: root), source = try store.read(path: "Template.textpack")
        var value = request(root, title: "Actual captured title", body: "Actual captured body")
        value.sourcePath = source.path; value.sourceHash = source.hash
        value.documentJSON = builtin.documentJSON; value.templateJSON = builtin.templateJSON
        value.templateAuthoringSourceJSON = authoring
        let created = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: value)
        let createdURL = root.appendingPathComponent(created.path), bytes = try Data(contentsOf: createdURL)
        let retried = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: value)
        XCTAssertEqual(created.path, retried.path); XCTAssertEqual(created.hash, retried.hash)
        XCTAssertEqual(try Data(contentsOf: createdURL), bytes)
        XCTAssertEqual(try entry("assets/fixture.bin", in: createdURL), asset.data)
        XCTAssertEqual(try entry("future.dat", in: createdURL), Data("unfamiliar opaque data".utf8))
        XCTAssertEqual(created.contents.templateJSON, builtin.templateJSON)
        XCTAssertEqual(created.contents.templateAuthoringSourceJSON, authoring)
        XCTAssertTrue(created.contents.markdown.contains("Actual captured body"))
        XCTAssertFalse(created.contents.markdown.contains("Template body"))
        let snapshot = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(try XCTUnwrap(created.contents.documentJSON).utf8)) as? [String: Any])
        let content = try XCTUnwrap(snapshot["content"] as? [String: Any])
        XCTAssertEqual(content["title"] as? String, "Actual captured title")
        XCTAssertEqual(content["body"] as? String, "Actual captured body\n")
        XCTAssertNotEqual(MarkdownIdentityCodec.extract(from: created.contents.markdown)?.itemId, sourceId)
        XCTAssertEqual(try Data(contentsOf: sourceURL), sourceBytes)
        var conflict = value; conflict.templateAuthoringSourceJSON = "{\"changed\":true}"
        XCTAssertThrowsError(try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: conflict))
        XCTAssertEqual(try Data(contentsOf: createdURL), bytes)
        XCTAssertEqual(try store.list().sorted(), ["Template.textpack", created.path].sorted())
    }
    func testRetriedCaptureDoesNotReplaceLaterHumanEdits() throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let value = request(root), store = LocalVaultDocumentStore(root: root)
        let created = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: value)
        let changed = try store.write(path: created.path, expectedHash: created.hash,
            markdown: created.contents.markdown.replacingOccurrences(of: "Exact café capture", with: "Later human edit"),
            documentJSON: created.contents.documentJSON, templateJSON: created.contents.templateJSON,
            templateAuthoringSourceJSON: created.contents.templateAuthoringSourceJSON)
        let bytes = try Data(contentsOf: root.appendingPathComponent(created.path))
        let retried = try NativeCaptureCreation.create(root: root, currentScope: value.scope, request: value)
        XCTAssertEqual(retried.hash, changed.hash)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(created.path)), bytes)
        XCTAssertTrue(retried.contents.markdown.contains("Later human edit"))
    }
    func testRawSnapshotBindingMatchesPlainTrimAndExactUnicodeWithoutAcceptingChangedText() throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let snapshot = NativeCaptureRecoveryStore.Snapshot(text: "\u{FEFF} e\u{301}\r\nsecond line \u{00A0}", title: " Title \n", mode: "mixed", folder: "")
        var value = request(root, title: "Title", body: "e\u{301}\r\nsecond line")
        XCTAssertNoThrow(try NativeCaptureCreation.validateSnapshot(snapshot, request: value))
        value.body = "é\r\nsecond line"
        XCTAssertThrowsError(try NativeCaptureCreation.validateSnapshot(snapshot, request: value))
        value.body = "other text"
        XCTAssertThrowsError(try NativeCaptureCreation.validateSnapshot(snapshot, request: value))
        let automatic = String(repeating: "😀", count: 51)
        let autoSnapshot = NativeCaptureRecoveryStore.Snapshot(text: automatic, title: "", mode: "mixed", folder: "")
        value = request(root, title: String(repeating: "😀", count: 50), body: automatic)
        XCTAssertNoThrow(try NativeCaptureCreation.validateSnapshot(autoSnapshot, request: value))
    }
    func testRawSnapshotBindingMatchesNormalizedLinksAndRejectsWrongModeOrCredentials() throws {
        let root = try fixture(); defer { try? FileManager.default.removeItem(at: root) }
        let cases = [("example.com", "https://example.com/", "example.com"),
            ("HTTPS://EXAMPLE.COM:443", "https://example.com/", "example.com"),
            ("http://localhost:80/a", "http://localhost/a", "localhost"),
            ("https://bücher.de", "https://xn--bcher-kva.de/", "xn--bcher-kva.de")]
        for (raw, normalized, title) in cases {
            let snapshot = NativeCaptureRecoveryStore.Snapshot(text: "  " + raw + " \n", title: "", mode: "bookmark", folder: "")
            var value = request(root, title: title, body: normalized); value.kind = "bookmark"; value.sourceURL = normalized
            XCTAssertNoThrow(try NativeCaptureCreation.validateSnapshot(snapshot, request: value), raw)
            value.body = "https://different.example/"
            XCTAssertThrowsError(try NativeCaptureCreation.validateSnapshot(snapshot, request: value))
        }
        var value = request(root, title: "plain", body: "plain")
        XCTAssertThrowsError(try NativeCaptureCreation.validateSnapshot(.init(text: "plain", title: "", mode: "bookmark", folder: ""), request: value))
        value.kind = "bookmark"; value.sourceURL = "https://example.com/"
        XCTAssertThrowsError(try NativeCaptureCreation.validateSnapshot(.init(text: "https://user:password@example.com", title: "", mode: "mixed", folder: ""), request: value))
    }
}
