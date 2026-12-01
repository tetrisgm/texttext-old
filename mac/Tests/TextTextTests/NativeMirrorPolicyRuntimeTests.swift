import Foundation
import XCTest
import TextTextFileProviderKit
@testable import TextTextApp

final class NativeMirrorPolicyRuntimeTests: XCTestCase {
    private func resources() throws -> URL {
        guard let path = ProcessInfo.processInfo.environment["TEXTTEXT_NATIVE_POLICY_BUNDLE"] ?? ProcessInfo.processInfo.environment["TEXTTEXT_MIRROR_POLICY_BUNDLE"] else {
            throw XCTSkip("Requires explicit native policy bundle")
        }
        return URL(fileURLWithPath: path)
    }
    private func json(_ text: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    }
    private func canonical(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    func testIncompleteBundleChoosesRepairWithoutCreatingAWindow() throws {
        let base = try resources()
        XCTAssertNotNil(LocalVaultWindowController.bundledEntry(in: base))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.copyItem(at: base, to: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let native = root.appendingPathComponent("mirror-policy-native.js")
        try FileManager.default.removeItem(at: native)
        XCTAssertNil(LocalVaultWindowController.bundledEntry(in: root))
        try FileManager.default.createDirectory(at: native, withIntermediateDirectories: true)
        XCTAssertNil(LocalVaultWindowController.bundledEntry(in: root))
    }

    func testAllSharedGoldenVectorsInThePackagedNativeRealm() async throws {
        let base = try resources(), runtime = NativeMirrorPolicyRuntime(resources: base)
        let identity = try json(await runtime.evaluate("window.texttextMirrorPolicy.handshake()"))
        let scope: [String: Any] = ["accountId": "account-a", "workspaceId": "workspace", "lifecycle": "native-a"]
        let binding = String(decoding: try canonical(["scope": scope, "generation": 0]), as: UTF8.self)
        _ = try await runtime.evaluate("window.texttextMirrorPolicy.bind(\(binding))")
        var repository = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while repository.path != "/" && !FileManager.default.fileExists(atPath: repository.appendingPathComponent("sync/fixtures").path) { repository.deleteLastPathComponent() }
        let groups = [("policy", "evaluate", 8), ("schedule", "schedule", 17), ("lifecycle", "lifecycle", 17),
                      ("queue", "queue", 13), ("shared-path", "sharedPath", 27), ("tombstone", "tombstone", 20),
                      ("saved-rename", "savedRename", 31), ("generation-rename", "savedRename", 12), ("queued-upload-path", "queuedUploadPath", 38), ("folder", "folder", 32)]
        var count = 0
        for (file, method, expectedCount) in groups {
            let data = try Data(contentsOf: repository.appendingPathComponent("sync/fixtures/mirror-\(file).json"))
            let rows = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
            XCTAssertEqual(rows.count, expectedCount)
            for (index, row) in rows.enumerated() {
                var request = identity
                request["scope"] = scope; request["generation"] = 1
                request["requestId"] = "native-\(count)"; request["observed"] = try XCTUnwrap(row["observed"])
                let argument = String(decoding: try canonical(request), as: UTF8.self)
                let reply = try json(await runtime.evaluate("window.texttextMirrorPolicy.\(method)(\(argument))"))
                let field = method == "evaluate" ? "disposition" : "decision"
                if index == 0 {
                    let identical = try json(await runtime.evaluate("window.texttextMirrorPolicy.\(method)(\(argument))"))
                    XCTAssertEqual(try canonical(reply), try canonical(identical), "Identical-request calibration: " + method)
                }
                XCTAssertEqual(try canonical(XCTUnwrap(reply[field])), try canonical(XCTUnwrap(row[field])), row["name"] as? String ?? file)
                XCTAssertEqual(reply["requestId"] as? String, "native-\(count)")
                XCTAssertEqual(try canonical(XCTUnwrap(reply["scope"])), try canonical(scope))
                count += 1
            }
        }
        XCTAssertEqual(count, 215)
        var stale: [String: Any] = identity
        stale["scope"] = scope; stale["generation"] = 0; stale["requestId"] = "stale"
        stale["observed"] = ["outcome": "success", "consecutiveFailures": 0, "hasEligiblePending": false, "rerun": false]
        var admitted = stale; admitted["generation"] = 1
        let valid = String(decoding: try canonical(admitted), as: UTF8.self)
        _ = try await runtime.evaluate("window.texttextMirrorPolicy.schedule(\(valid))")
        let invalid = String(decoding: try canonical(stale), as: UTF8.self)
        do { _ = try await runtime.evaluate("window.texttextMirrorPolicy.schedule(\(invalid))"); XCTFail("Stale generation accepted") } catch {}
        stale["generation"] = 1
        stale["scope"] = ["accountId": "other-account", "workspaceId": "workspace", "lifecycle": "native-a"]
        let foreign = String(decoding: try canonical(stale), as: UTF8.self)
        do { _ = try await runtime.evaluate("window.texttextMirrorPolicy.schedule(\(foreign))"); XCTFail("Foreign account accepted") } catch {}
        let separate = NativeMirrorPolicyRuntime(resources: base)
        let other = try json(await separate.evaluate("window.texttextMirrorPolicy.handshake()"))
        XCTAssertNotEqual(identity["pageId"] as? String, other["pageId"] as? String)
    }

    func testUnknownScriptsAndCancelledCallsCannotPoisonTheRealm() async throws {
        let runtime = NativeMirrorPolicyRuntime(resources: try resources())
        for script in ["process.exit()", "window.texttextMirrorPolicy.handshake();throw 1", "window.texttextMirrorPolicy.bind({});throw 1)", "window.texttextMirrorPolicy.retire()"] {
            do { _ = try await runtime.evaluate(script); XCTFail("Unknown script accepted") } catch {}
        }
        let cancelled = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await runtime.evaluate("window.texttextMirrorPolicy.handshake()")
        }
        do { _ = try await cancelled.value; XCTFail("Cancelled call accepted") } catch is CancellationError {}
        let reply = try json(await runtime.evaluate("window.texttextMirrorPolicy.handshake()"))
        XCTAssertEqual(reply["version"] as? Int, 1)
    }

    func testProductionFactorySyncsBothDirectionsWithoutAWindow() async throws {
        let resources = try resources()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let id = "f1111111-1111-4111-8111-111111111111", file = root.appendingPathComponent("Note.textpack")
        func pack(_ body: String) throws -> Data {
            let scratch = root.appendingPathComponent(".fixture-" + UUID().uuidString)
            try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: scratch) }
            let document = try BuiltinTextPackDocument.create(title: "Note", body: body)
            let bundle = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "---\ntextTextId: \"\(id)\"\ntitle: Note\n---\n\(body)", documentJSON: document.documentJSON, templateJSON: document.templateJSON, assets: [], sourceURL: nil, in: scratch)
            return try Data(contentsOf: TextTextTextBundlePackage.zipToTextPack(packageURL: bundle.url, in: scratch))
        }
        let initial = try pack("Original"); try initial.write(to: file)
        let transport = MirrorFixtureTransport(itemId: id, data: initial)
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://policy.test")!, workspaceId: "workspace")
        let policy = try NativeMirrorPolicyRuntime.makePolicy(resources: resources, scope: .init(accountId: "account-a", workspaceId: "workspace", lifecycle: UUID().uuidString))
        let engine = try LocalVaultSync(root: root, binding: binding, transport: transport, mirrorPolicy: policy)
        let first = try await engine.sync(); XCTAssertTrue(first.errors.isEmpty, "\(first.errors)")
        let local = try pack("Local edit"); try local.write(to: file, options: .atomic)
        var report = try await engine.sync(); XCTAssertTrue(report.errors.isEmpty, "\(report.errors)")
        let uploaded = await transport.snapshot(); XCTAssertEqual(uploaded, local)
        let remote = try pack("Remote edit"); await transport.set(remote)
        report = try await engine.sync(); XCTAssertTrue(report.errors.isEmpty, "\(report.errors)")
        XCTAssertEqual(try Data(contentsOf: file), remote)
        await policy.retire()
        do { try await policy.ready(); XCTFail("Retired policy resumed") } catch {}
    }
}
