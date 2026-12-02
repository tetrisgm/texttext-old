import AppKit
import WebKit
import TextTextWorkspaceCore
import TextTextFileProviderKit
import XCTest
@testable import TextTextApp

@MainActor
final class NativeDocumentExportTests: XCTestCase {
    private func fixture() throws -> (base: URL, source: URL, destination: URL) {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        let source = base.appendingPathComponent("source"), output = base.appendingPathComponent("output")
        try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        return (base, source, output.appendingPathComponent("Note.textpack"))
    }
    func testActualFilePromiseCallbackCopiesBytesAndNeverOverwrites() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let original = Data([0, 1, 255, 42])
        try original.write(to: f.source.appendingPathComponent("Note.textpack"))
        let promise = try NativeDocumentFilePromise(fileName: "Note.textpack", root: f.source, isCurrent: { true }, prepare: { original })
        let provider = promise.provider()
        XCTAssertTrue(provider.userInfo as? NativeDocumentFilePromise === promise)
        XCTAssertEqual(promise.filePromiseProvider(provider, fileNameForType: provider.fileType), "Note.textpack")
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            promise.filePromiseProvider(provider, writePromiseTo: f.destination) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
        XCTAssertEqual(try Data(contentsOf: f.destination), original)
        XCTAssertEqual(try Data(contentsOf: f.source.appendingPathComponent("Note.textpack")), original)
        do { try await promise.fulfill(to: f.destination); XCTFail("Existing output was overwritten") } catch { }
        XCTAssertEqual(try Data(contentsOf: f.destination), original)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: f.destination.deletingLastPathComponent().path), ["Note.textpack"])
        do { try await promise.fulfill(to: f.source.appendingPathComponent("Duplicate.textpack")); XCTFail("Export created a duplicate identity inside the workspace") }
        catch NativeDocumentExportError.workspaceDestination { }
        XCTAssertFalse(FileManager.default.fileExists(atPath: f.source.appendingPathComponent("Duplicate.textpack").path))
    }
    func testChangedScopeAndSaveRefusalNeverPublish() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        var current = true
        let changed = try NativeDocumentFilePromise(fileName: "Note.textpack", root: f.source, isCurrent: { current }, prepare: { current = false; return Data([1]) })
        do { try await changed.fulfill(to: f.destination); XCTFail("Stale scope exported") } catch NativeDocumentExportError.changed { }
        let pending = try NativeDocumentFilePromise(fileName: "Note.textpack", root: f.source, isCurrent: { true }, prepare: { throw NativeDocumentExportError.pendingSave })
        do { try await pending.fulfill(to: f.destination); XCTFail("Refused save exported") } catch NativeDocumentExportError.pendingSave { }
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: f.destination.deletingLastPathComponent().path).isEmpty)
        XCTAssertThrowsError(try NativeDocumentFilePromise(fileName: "../Other.textpack", root: f.source, isCurrent: { true }, prepare: { Data() }))
    }
    func testReplacedDestinationDirectoryCannotRedirectExportIntoWorkspace() throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let parent = f.destination.deletingLastPathComponent()
        let retained = f.base.appendingPathComponent("retained-output")
        XCTAssertThrowsError(try NativeDocumentExportCopy.write(Data([42]), to: f.destination, outside: f.source, parentPinned: {
            try FileManager.default.moveItem(at: parent, to: retained)
            try FileManager.default.createSymbolicLink(at: parent, withDestinationURL: f.source)
        }))
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: f.source.path).isEmpty)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: retained.path).isEmpty)
    }
    func testTimeoutRejectsLatePreparationWithoutPublishing() async throws {
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        var expire: (@MainActor () -> Void)?
        var release: CheckedContinuation<Data, Error>?
        let promise = try NativeDocumentFilePromise(fileName: "Note.textpack", root: f.source, schedule: { _, timeout in expire = timeout; return {} }, isCurrent: { true }, prepare: {
            try await withCheckedThrowingContinuation { release = $0 }
        })
        let work = Task { try await promise.fulfill(to: f.destination) }
        for _ in 0..<250 { if release != nil { break }; try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertNotNil(release); XCTAssertNotNil(expire)
        expire?()
        do { try await work.value; XCTFail("Timed-out preparation exported") } catch NativeDocumentExportError.pendingSave { }
        release?.resume(returning: Data([42])); release = nil
        await Task.yield()
        XCTAssertFalse(FileManager.default.fileExists(atPath: f.destination.path))
    }
    func testWindowBridgeFlushesExactSelectionAndFencesCredentialChanges() async throws {
        _ = NSApplication.shared
        let f = try fixture(); defer { try? FileManager.default.removeItem(at: f.base) }
        let id = UUID().uuidString
        let document = try BuiltinTextPackDocument.create(title: "Native export", body: "Exact source")
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "---\ntextTextId: \"\(id)\"\n---\n\nExact source", documentJSON: document.documentJSON,
            templateJSON: document.templateJSON, assets: [.init(filename: "opaque.bin", data: Data([0, 1, 255]), remoteURL: "assets/opaque.bin")], sourceURL: nil, in: f.base)
        defer { try? FileManager.default.removeItem(at: package.url) }
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: f.base)
        defer { try? FileManager.default.removeItem(at: pack) }
        let bytes = try Data(contentsOf: pack)
        try bytes.write(to: f.source.appendingPathComponent("Note.textpack"))
        let receipt: [String: Any] = ["ok": true, "durability": ["outcome": "local-file-durable", "workspaceId": f.source.path,
            "itemId": id, "lifecycle": "fixture", "fileHash": TextTextStableDigest.sha256Hex(bytes)]]
        let json = String(decoding: try JSONSerialization.data(withJSONObject: receipt), as: UTF8.self)
        let entry = f.base.appendingPathComponent("index.html")
        try Data(("<script>window.failSave=false;window.flushes=0;window.texttextFlushForNativeClose=async()=>{throw new Error('Export must not flush the application');};window.texttextFlushForNativeExport=async()=>{flushes++;return failSave?{ok:false}:" + json + ";};window.ready=true;</script>").utf8).write(to: entry)
        let owner = LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: "fixture-owner", accountId: "owner")
        var account: LocalVaultAccountCredential? = owner
        let controller = LocalVaultWindowController(entry: entry, root: f.source, websiteDataStore: .nonPersistent(), verifiedCredentials: { account },
            testDependencies: .init(observesFiles: false, connectsAutomatically: false))
        defer { controller.shutdown() }
        let editor = try XCTUnwrap(controller.window?.contentView as? WKWebView)
        for _ in 0..<250 {
            if (try? await editor.evaluateJavaScript("window.ready===true")) as? Bool == true { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let selection: [String: Any] = ["id": "select", "method": "finderSelection", "params": ["workspaceRoot": f.source.path, "path": "Note.textpack", "itemId": id]]
        let message = String(decoding: try JSONSerialization.data(withJSONObject: selection), as: UTF8.self)
        _ = try await editor.evaluateJavaScript("webkit.messageHandlers.localVault.postMessage(" + message + ");true")
        var promise: NativeDocumentFilePromise?
        for _ in 0..<250 {
            promise = controller.documentExportPromise()
            if promise != nil { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let selected = try XCTUnwrap(promise)
        try await selected.fulfill(to: f.destination)
        XCTAssertEqual(try Data(contentsOf: f.destination), bytes)
        let flushes = try await editor.evaluateJavaScript("window.flushes") as? Int
        XCTAssertEqual(flushes, 1)
        XCTAssertFalse(controller.window?.isVisible ?? true)
        let another = f.destination.deletingLastPathComponent().appendingPathComponent("Other.textpack")
        _ = try await editor.evaluateJavaScript("window.failSave=true")
        do { try await selected.fulfill(to: another); XCTFail("Window save refusal exported") } catch NativeDocumentExportError.pendingSave { }
        XCTAssertFalse(FileManager.default.fileExists(atPath: another.path))
        account = LocalVaultAccountCredential(origin: owner.origin, token: "other-fixture", accountId: "other")
        XCTAssertNil(controller.documentExportPromise())
        controller.requestCapture(try XCTUnwrap(NativeCaptureLaunch(mode: .mixed, text: "Wrong account")))
        XCTAssertNil(controller.pendingCaptureLaunch)
        do { try await selected.fulfill(to: another); XCTFail("Credential replacement exported old selection") } catch NativeDocumentExportError.changed { }
        account = owner
        controller.shutdown()
        XCTAssertNil(controller.documentExportPromise())
        do { try await selected.fulfill(to: another); XCTFail("Shutdown did not fence the export") } catch NativeDocumentExportError.changed { }
        XCTAssertEqual(try Data(contentsOf: f.source.appendingPathComponent("Note.textpack")), bytes)
    }

}
