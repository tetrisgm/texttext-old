import TextTextSyncTestSupport
import XCTest
import ZIPFoundation
@testable import TextTextFileProviderKit

final class LocalVaultSyncTests: XCTestCase {
    private var root: URL!
    private let itemId = "e1111111-1111-4111-8111-111111111111"
    private let path = "Notes/Note.textpack"
    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

    func testMissingPolicyPreservesJournalAndSkipsDiscovery() async throws {
        let bytes = try pack("Keep local work")
        try putLocal(bytes)
        let transport = FakeVaultTransport()
        let sync = try LocalVaultSync(root: root,
            binding: LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace"), transport: transport)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let before = try? Data(contentsOf: stateURL)
        do { _ = try await sync.sync(); XCTFail("Missing policy must refuse sync") }
        catch LocalVaultMirrorPolicy.Failure.stale { }
        let discoveries = await transport.manifestCalls
        XCTAssertEqual(discoveries, 0)
        let operations = await transport.operations()
        XCTAssertTrue(operations.isEmpty)
        XCTAssertEqual(try? Data(contentsOf: stateURL), before)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), bytes)
    }

    func testInitialLifecycleKeepsCleanDownloadsRemovableAfterRemoteTrash() async throws {
        let transport = FakeVaultTransport()
        let fixtures = [
            (itemId, "Root.textpack"),
            ("e2222222-2222-4222-8222-222222222222", "Notes/Child.textpack"),
            ("e3333333-3333-4333-8333-333333333333", "Notes/Moved.textpack"),
        ]
        var installed: [Data] = []
        for (index, fixture) in fixtures.enumerated() {
            let generation = "create-\(index)"
            let incoming = try pack("New note", id: fixture.0)
            let archive = try Archive(data: incoming, accessMode: .update)
            let marker = Data(#"{"version":1,"generation":"\#(generation)"}"#.utf8)
            try archive.addEntry(with: "texttext-lifecycle.json", type: .file, uncompressedSize: Int64(marker.count)) {
                position, size in marker.subdata(in: Int(position)..<Int(position) + size)
            }
            let bytes = try XCTUnwrap(archive.data)
            installed.append(bytes)
            // The fake publishes the same active manifest shape for any positive generation.
            await transport.restore(itemId: fixture.0, path: fixture.1, data: bytes, lifecycle: generation)
        }
        let first = try await engine(transport).sync()
        XCTAssertEqual(first.downloaded, fixtures.count)
        for (index, fixture) in fixtures.enumerated() {
            XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(fixture.1)), installed[index])
            try await transport.delete(itemId: fixture.0, path: fixture.1,
                baseRevision: TextTextStableDigest.sha256Hex(installed[index]), operationId: "trash-\(index)")
        }
        let report = try await engine(transport).sync()
        XCTAssertEqual(report.downloaded, fixtures.count)
        XCTAssertTrue(report.conflicts.isEmpty)
        XCTAssertTrue(report.errors.isEmpty)
        for (_, path) in fixtures {
            XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
        }
    }

    func testUnauthorizedPendingUploadStopsPassAndRetainsExactOperation() async throws {
        try putLocal(pack("Pending work"))
        let remote = FakeVaultTransport()
        await remote.rejectNextUpload(status: 401)
        let sync = try engine(remote)
        do { _ = try await sync.sync(); XCTFail("Unauthorized upload must stop the pass") }
        catch LocalVaultSyncFailure.httpStatus(401) { }
        let first = await remote.operations()
        XCTAssertEqual(first.count, 1)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let outbox = try XCTUnwrap(state["outbox"] as? [String: [String: Any]])
        XCTAssertEqual(outbox[itemId]?["operationId"] as? String, first.first)
        _ = try await engine(remote).sync()
        let retried = await remote.operations()
        XCTAssertEqual(retried, [first[0], first[0]], "Authenticated restart replays the exact durable operation")
    }

    func testInvalidCatalogFolderHoldsItsScopeWithoutStoppingIndependentItems() async throws {
        let transport = FakeVaultTransport()
        let remoteId = "e2222222-2222-4222-8222-222222222222"
        let remotePath = "Research/Remote.textpack"
        let localBytes = try pack("independent local")
        let remoteBytes = try pack("independent remote", id: remoteId)
        try putLocal(localBytes)
        await transport.setFolders(["Notes", "Research", "Bad "], authoritative: true)
        await transport.set(itemId: remoteId, path: remotePath, data: remoteBytes)
        let report = try await engine(transport).sync()
        XCTAssertEqual(report.uploaded, 1)
        XCTAssertEqual(report.downloaded, 1)
        XCTAssertTrue(report.errors.contains { $0.contains("Bad ") })
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(remotePath)), remoteBytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("Bad ").path))
        let restarted = try await engine(transport).sync()
        XCTAssertEqual(restarted.uploaded, 0)
        XCTAssertTrue(restarted.errors.contains { $0.contains("Bad ") })
        let uploads = await transport.operations()
        XCTAssertEqual(uploads.count, 1)
    }

    func testCatalogQuarantinePreservesAliasBytesAndManagedTopology() async throws {
        let transport = FakeVaultTransport()
        await transport.setFolders(["Managed"], authoritative: true)
        _ = try await engine(transport).sync()
        let aliasID = "e3333333-3333-4333-8333-333333333333"
        let aliasPath = "Bad/Local.textpack"
        let aliasBytes = try pack("held alias work", id: aliasID)
        try FileManager.default.createDirectory(at: root.appendingPathComponent("Bad"), withIntermediateDirectories: true)
        try aliasBytes.write(to: root.appendingPathComponent(aliasPath))
        try putLocal(pack("independent local"))
        let remoteID = "e4444444-4444-4444-8444-444444444444"
        await transport.set(itemId: remoteID, path: "Bad /Remote.textpack", data: try pack("held remote", id: remoteID))
        await transport.setFolders(["Notes", "Bad", "Bad /Child"], authoritative: true)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let before = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let report = try await engine(transport).sync()
        XCTAssertEqual(report.uploaded, 1)
        XCTAssertEqual(report.downloaded, 0)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(aliasPath)), aliasBytes)
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("Managed").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("Bad ").path))
        let after = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        XCTAssertEqual(before["managedFolders"] as? [String], after["managedFolders"] as? [String])
        _ = try await engine(transport).sync()
        let uploads = await transport.operations()
        XCTAssertEqual(uploads.count, 1)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(aliasPath)), aliasBytes)
    }

    func testCatalogQuarantineRetainsExactPendingOperationAcrossRestart() async throws {
        let transport = FakeVaultTransport()
        try putLocal(pack("pending note"))
        await transport.failNextUploadBeforeCommit()
        _ = try await engine(transport).sync()
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let before = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let pending = try XCTUnwrap(before["outbox"] as? NSDictionary)
        XCTAssertEqual(pending.count, 1)
        let callsBefore = await transport.operations()
        await transport.setFolders(["Notes", "Notes ", "Research"], authoritative: true)
        let remoteID = "e5555555-5555-4555-8555-555555555555"
        await transport.set(itemId: remoteID, path: "Research/Other.textpack", data: try pack("other remote", id: remoteID))
        let report = try await engine(transport).sync()
        XCTAssertEqual(report.downloaded, 1)
        XCTAssertEqual(report.uploaded, 0)
        XCTAssertEqual(report.catalogIssues, [.init(path: "Notes ")])
        _ = try await engine(transport).sync()
        let after = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        XCTAssertEqual(pending, after["outbox"] as? NSDictionary)
        let callsAfter = await transport.operations()
        XCTAssertEqual(callsBefore, callsAfter)
    }

    func testNonlocalizableCatalogStillRefusesBeforeIndependentMutation() async throws {
        let transport = FakeVaultTransport()
        let bytes = try pack("must remain local")
        try putLocal(bytes)
        await transport.setFolders(["Notes", "../Bad "], authoritative: true)
        do { _ = try await engine(transport).sync(); XCTFail("Traversal is not a quarantinable ordinary name") } catch {}
        let operations = await transport.operations()
        XCTAssertTrue(operations.isEmpty)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), bytes)
    }

    func testAuthoritativeFolderCatalogPrunesOnlyEmptyTrackedTreesAcrossRestart() async throws {
        let transport = FakeVaultTransport()
        await transport.setFolders(["Before", "Before/Empty", "Keep", "Placeholder", "UnknownParent"], authoritative: true)
        _ = try await engine(transport).sync()
        try Data("local content".utf8).write(to: root.appendingPathComponent("Keep/readme.txt"))
        try FileManager.default.createDirectory(at: root.appendingPathComponent("UnknownParent/Local child"), withIntermediateDirectories: false)
        try Data().write(to: root.appendingPathComponent(".Placeholder.icloud"))
        await transport.setFolders([], authoritative: false)
        _ = try await engine(transport).sync()
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("Before/Empty").path))
        await transport.setFolders(["After", "After/Empty"], authoritative: true)
        _ = try await engine(transport).sync()
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("Before").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("After/Empty").path))
        XCTAssertEqual(try String(contentsOf: root.appendingPathComponent("Keep/readme.txt"), encoding: .utf8), "local content")
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("UnknownParent/Local child").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("Placeholder").path))
        try FileManager.default.removeItem(at: root.appendingPathComponent("Keep/readme.txt"))
        try FileManager.default.removeItem(at: root.appendingPathComponent(".Placeholder.icloud"))
        _ = try await engine(transport).sync()
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("Keep").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("Placeholder").path))
    }

    func testAuthoritativeEmptyFolderCaseChangePreservesExactNewCatalogAcrossRestart() async throws {
        try LocalVaultAccountRootOwnership.open(root: root, binding: LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace"), accountId: "account-a")
        let transport = FakeVaultTransport()
        await transport.setFolders(["Before", "Before/Empty"], authoritative: true)
        _ = try await engine(transport).sync()
        await transport.setFolders(["before", "before/empty"], authoritative: true)
        _ = try await engine(transport).sync()
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: root.path).contains("before"))
        XCTAssertFalse(try FileManager.default.contentsOfDirectory(atPath: root.path).contains("Before"))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("before").path), ["empty"])
        _ = try await engine(transport).sync()
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("before").path), ["empty"])
    }

    func testContradictoryFolderCatalogAliasesRefuseBeforeCreatingOtherFolders() throws {
        let store = LocalVaultDocumentStore(root: root)
        try store.ensureFolders(["Before"])
        let before = try FileManager.default.attributesOfItem(atPath: root.appendingPathComponent("Before").path)[.systemFileNumber] as? NSNumber
        XCTAssertThrowsError(try store.ensureFolders(["Unrelated", "Before", "before"]))
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("Unrelated").path))
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: root.appendingPathComponent("Before").path)[.systemFileNumber] as? NSNumber, before)
    }

    func testRevokedPendingWriteIsRetainedWithoutRetryLoop() async throws {
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: try pack("before"))
        let sync = try engine(transport)
        _ = try await sync.sync()
        try pack("offline edit").write(to: root.appendingPathComponent(path), options: .atomic)
        await transport.loseNextReply()
        _ = try await sync.sync()
        let before = await transport.operations().count
        await transport.setWritable(false)
        let report = try await sync.sync()
        let after = await transport.operations().count
        XCTAssertEqual(before, after)
        XCTAssertFalse(report.hasMore)
        XCTAssertTrue(report.errors.isEmpty)
        XCTAssertTrue(try LocalVaultDocumentStore(root: root).read(path: path).contents.markdown.contains("offline edit"))
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        XCTAssertNotNil((state["outbox"] as? [String: Any])?[itemId])
    }

    func testRestoreDuringLifecycleRPCPreservesOriginalPendingJournal() async throws {
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: try pack("original"))
        let initial = try engine(transport); _ = try await initial.sync()
        let localBytes = try pack("local pending"); try putLocal(localBytes); await transport.failNextUploadBeforeCommit()
        _ = try await initial.sync()
        await transport.restore(itemId: itemId, path: path, data: try pack("first restore"), lifecycle: "first")
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let before = try Data(contentsOf: stateURL)
        let second = try pack("second restore"), id = itemId, remotePath = path
        let policy = makeTestMirrorPolicy(workspaceId: "workspace") { script in
            if script.contains(".lifecycle(") { await transport.restore(itemId: id, path: remotePath, data: second, lifecycle: "second") }
        }
        let sync = try LocalVaultSync(root: root, binding: LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace"), transport: transport, mirrorPolicy: policy)
        do { _ = try await sync.sync(); XCTFail("A second restore must invalidate the decision") }
        catch LocalVaultSyncFailure.changed {}
        XCTAssertEqual(try Data(contentsOf: stateURL), before)
        XCTAssertTrue(try LocalVaultDocumentStore(root: root).read(path: path).contents.markdown.contains("local pending"))
        let recovered = try await engine(transport).sync()
        XCTAssertEqual(Set(recovered.conflicts).count, 2, "Fresh retry retains both local staged bytes and the latest restored bytes")
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(recovered.conflicts[0])), localBytes)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(recovered.conflicts[1])), second)
    }

    func testRestoreDuringLifecycleRPCDoesNotRetireOldDeletionIntent() async throws {
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: try pack("original"))
        let initial = try engine(transport); _ = try await initial.sync()
        let store = LocalVaultDocumentStore(root: root)
        let file = try store.read(path: path); try store.delete(path: path, expectedHash: file.hash)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        var state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let baseline = try XCTUnwrap((state["baselines"] as? [String: [String: Any]])?[itemId])
        state["outbox"] = [itemId: ["itemId": itemId, "path": path, "hash": file.hash, "baseRevision": baseline["revision"]!, "operationId": "de111111-1111-4111-8111-111111111111", "action": "delete"]]
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL, options: .atomic)
        let before = try Data(contentsOf: stateURL)
        let intent = try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: itemId)
        await transport.restore(itemId: itemId, path: path, data: try pack("first"), lifecycle: "first")
        let second = try pack("second"), id = itemId, remotePath = path
        let policy = makeTestMirrorPolicy(workspaceId: "workspace") { script in
            if script.contains(".lifecycle(") { await transport.restore(itemId: id, path: remotePath, data: second, lifecycle: "second") }
        }
        let sync = try LocalVaultSync(root: root, binding: LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace"), transport: transport, mirrorPolicy: policy)
        do { _ = try await sync.sync(); XCTFail("Fresh manifest must fence old deletion retirement") }
        catch LocalVaultSyncFailure.changed {}
        XCTAssertEqual(try Data(contentsOf: stateURL), before)
        XCTAssertEqual(try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: itemId), intent)
        let remote = await transport.manifest(); XCTAssertFalse(try XCTUnwrap(remote.first).isDeleted)
    }

    func testRestoreDuringLifecycleConflictDownloadKeepsOriginalOperation() async throws {
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: try pack("original"))
        let initial = try engine(transport); _ = try await initial.sync()
        let local = try pack("local staged edit"); try putLocal(local); await transport.failNextUploadBeforeCommit()
        _ = try await initial.sync()
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let before = try Data(contentsOf: stateURL)
        await transport.restore(itemId: itemId, path: path, data: try pack("first"), lifecycle: "first")
        let second = try pack("second")
        await transport.raceDownload(data: second, lifecycle: "second")
        do { _ = try await engine(transport).sync(); XCTFail("Changed download must retain staged operation") }
        catch LocalVaultSyncFailure.changed {}
        XCTAssertEqual(try Data(contentsOf: stateURL), before)
        let recovered = try await engine(transport).sync()
        XCTAssertEqual(Set(recovered.conflicts).count, 2)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(recovered.conflicts[0])), local)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(recovered.conflicts[1])), second)
    }

    func testMissingOrCorruptLifecyclePayloadNeverRetiresPendingOperation() async throws {
        let originalRoot = root!; defer { root = originalRoot }
        for corrupt in [false, true] {
            let transport = FakeVaultTransport()
            await transport.set(itemId: itemId, path: path, data: try pack("original"))
            let initial = try engine(transport); _ = try await initial.sync()
            try putLocal(pack("pending recovery")); await transport.failNextUploadBeforeCommit()
            _ = try await initial.sync()
            let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
            let before = try Data(contentsOf: stateURL)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: before) as? [String: Any])
            let pending = try XCTUnwrap((object["outbox"] as? [String: [String: Any]])?[itemId])
            let operation = try XCTUnwrap(pending["operationId"] as? String)
            let payload = stateURL.deletingLastPathComponent().appendingPathComponent("outbox/" + operation + ".textpack")
            let original = try Data(contentsOf: payload)
            if corrupt { try Data("corrupt".utf8).write(to: payload) } else { try FileManager.default.removeItem(at: payload) }
            await transport.restore(itemId: itemId, path: path, data: try pack("restored"), lifecycle: "restored")
            do { _ = try await engine(transport).sync(); XCTFail("Unavailable payload must retain the original operation") } catch {}
            XCTAssertEqual(try Data(contentsOf: stateURL), before)
            XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(".texttext/conflicts/" + operation).path))
            try original.write(to: payload)
            let recovered = try await engine(transport).sync()
            XCTAssertEqual(Set(recovered.conflicts).count, 2)
            // A distinct local workspace for the second case, preserving the first recovery until teardown.
            if !corrupt {
                let next = root.appendingPathComponent("second-case")
                try FileManager.default.createDirectory(at: next, withIntermediateDirectories: true)
                root = next
            }
        }
    }

    func testPassiveRestoreRetiresOldDeletionButHonorsNewDeletion() async throws {
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: try pack("before"))
        let sync = try engine(transport)
        _ = try await sync.sync()
        let store = LocalVaultDocumentStore(root: root)
        try store.delete(path: path, expectedHash: store.read(path: path).hash)
        await transport.restore(itemId: itemId, path: path, data: try pack("restored"), lifecycle: "restore-one")
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        var state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let baseline = try XCTUnwrap((state["baselines"] as? [String: [String: Any]])?[itemId])
        state["outbox"] = [itemId: ["itemId": itemId, "path": path, "hash": baseline["localHash"]!, "baseRevision": baseline["revision"]!, "operationId": UUID().uuidString, "action": "delete"]]
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL, options: .atomic)
        let resumed = try engine(transport)
        let restored = try await resumed.sync()
        XCTAssertTrue(restored.errors.isEmpty)
        XCTAssertTrue(try store.read(path: path).contents.markdown.contains("restored"))
        let firstManifest = await transport.manifest()
        XCTAssertFalse(try XCTUnwrap(firstManifest.first).isDeleted)
        try await resumed.reconcileRestored(itemId: itemId, path: path, lifecycle: "restore-one")
        do { try await resumed.reconcileRestored(itemId: itemId, path: path, lifecycle: "wrong"); XCTFail("Wrong restore generation accepted") } catch {}
        try store.delete(path: path, expectedHash: store.read(path: path).hash)
        var migrated = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        migrated.removeValue(forKey: "lifecycles")
        try JSONSerialization.data(withJSONObject: migrated).write(to: stateURL, options: .atomic)
        _ = try await engine(transport).sync()
        let secondManifest = await transport.manifest()
        XCTAssertTrue(try XCTUnwrap(secondManifest.first).isDeleted)
    }

    func testDownloadRaceBindsInstalledLifecycleAndPreservesNewDelete() async throws {
        let transport = FakeVaultTransport()
        await transport.restore(itemId: itemId, path: path, data: try pack("first"), lifecycle: "first")
        let archive = try Archive(data: pack("second"), accessMode: .update)
        let marker = Data(#"{"version":1,"generation":"second"}"#.utf8)
        try archive.addEntry(with: "texttext-lifecycle.json", type: .file, uncompressedSize: Int64(marker.count)) { position, size in marker.subdata(in: Int(position)..<Int(position) + size) }
        await transport.raceDownload(data: try XCTUnwrap(archive.data), lifecycle: "second")
        let sync = try engine(transport)
        _ = try await sync.sync()
        let store = LocalVaultDocumentStore(root: root)
        XCTAssertTrue(try store.read(path: path).contents.markdown.contains("second"))
        try store.delete(path: path, expectedHash: store.read(path: path).hash)
        _ = try await sync.sync()
        let manifest = await transport.manifest()
        XCTAssertTrue(try XCTUnwrap(manifest.first).isDeleted)
    }

    func testRemoteEmptyFoldersAreAdditiveAndRejectUnsafePaths() async throws {
        let transport = FakeVaultTransport()
        await transport.setFolders(["Feeds", "Research/Empty"])
        let sync = try engine(transport)
        _ = try await sync.sync()
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("Research/Empty").path))
        await transport.setFolders([])
        _ = try await sync.sync()
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("Feeds").path))
        let store = LocalVaultDocumentStore(root: root)
        for path in ["../escape", ".texttext/cache", "Notes//bad", "Fake.textpack/child"] { XCTAssertThrowsError(try store.ensureFolders([path])) }
        try Data("keep".utf8).write(to: root.appendingPathComponent("Occupied"))
        XCTAssertThrowsError(try store.ensureFolders(["Occupied/child"]))
        await transport.setFolders(["Occupied/child", "Another empty"])
        await transport.set(itemId: itemId, path: path, data: try pack("remote survives folder collision"))
        let collisionReport = try await sync.sync()
        XCTAssertFalse(collisionReport.errors.isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("Another empty").path))
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("Linked"), withDestinationURL: root.appendingPathComponent("Feeds"))
        XCTAssertThrowsError(try store.ensureFolders(["Linked/child"]))
        try Data().write(to: root.appendingPathComponent(".Pending.icloud"))
        XCTAssertThrowsError(try store.ensureFolders(["Pending"]))
    }

    private func pack(_ body: String, id: String? = nil) throws -> Data {
        let temporary = root.appendingPathComponent(".fixture-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let document = try BuiltinTextPackDocument.create(title: "Note", body: body)
        let package = try TextTextTextBundlePackage.materialize(
            canonicalMarkdown: "---\ntextTextId: \"\(id ?? itemId)\"\ntitle: \"Note\"\n---\n\n\(body)",
            documentJSON: document.documentJSON, templateJSON: document.templateJSON,
            assets: [], sourceURL: nil, in: temporary)
        return try Data(contentsOf: TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: temporary))
    }
    private func withAsset(_ pack: Data, bytes: Data) throws -> Data {
        let archive = try Archive(data: pack, accessMode: .update)
        if let old = archive["assets/data.txt"] { try archive.remove(old) }
        let source = root.appendingPathComponent(".asset-\(UUID().uuidString)")
        try bytes.write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }
        try archive.addEntry(with: "assets/data.txt", fileURL: source, compressionMethod: .deflate)
        return try XCTUnwrap(archive.data)
    }
    private func putLocal(_ data: Data) throws {
        let url = root.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
    func testAccountBoundaryRefusesForeignAndUnboundOutboxBeforeReplay() async throws {
        let transport = FakeVaultTransport()
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        try putLocal(pack("Original account A"))
        let a = try makeTestSync(root: root, binding: binding, transport: transport, accountId: "account-a")
        _ = try await a.sync()
        let pending = try pack("Retained account A offline edit")
        try putLocal(pending)
        await transport.failNextUploadBeforeCommit()
        _ = try await a.sync()
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let saved = try Data(contentsOf: stateURL)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: saved) as? [String: Any])
        let outbox = try XCTUnwrap(object["outbox"] as? [String: [String: Any]])
        XCTAssertEqual(object["accountId"] as? String, "account-a")
        XCTAssertEqual(outbox.count, 1)
        let operation = try XCTUnwrap(outbox[itemId]?["operationId"] as? String)
        let requests = await transport.uploads().count
        XCTAssertThrowsError(try makeTestSync(root: root, binding: binding, transport: transport, accountId: "account-b"))
        XCTAssertEqual(try Data(contentsOf: stateURL), saved)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), pending)
        let afterRefusal = await transport.uploads().count
        XCTAssertEqual(afterRefusal, requests)
        let resumed = try makeTestSync(root: root, binding: binding, transport: transport, accountId: "account-a")
        _ = try await resumed.sync()
        let uploaded = await transport.uploads()
        XCTAssertEqual(uploaded.last?.operationId, operation)
        let remote = try await transport.download(itemId: itemId)
        XCTAssertEqual(remote.data, pending)
        var legacy = object; legacy.removeValue(forKey: "accountId")
        let unbound = try JSONSerialization.data(withJSONObject: legacy)
        try unbound.write(to: stateURL, options: .atomic)
        XCTAssertThrowsError(try makeTestSync(root: root, binding: binding, transport: transport, accountId: "account-a"))
        XCTAssertEqual(try Data(contentsOf: stateURL), unbound)
    }

    func testFutureSyncStateIsRefusedUnchangedAndUnversionedStateRemainsReadable() async throws {
        let transport = FakeVaultTransport()
        _ = try engine(transport)
        let target = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: target)) as? [String: Any])
        object["version"] = 999
        let future = try JSONSerialization.data(withJSONObject: object)
        try future.write(to: target, options: .atomic)
        XCTAssertThrowsError(try engine(transport))
        XCTAssertEqual(try Data(contentsOf: target), future)
        object.removeValue(forKey: "version")
        try JSONSerialization.data(withJSONObject: object).write(to: target, options: .atomic)
        let reopened = try engine(transport)
        let report = try await reopened.sync()
        XCTAssertTrue(report.errors.isEmpty)
    }

    private func engine(_ transport: FakeVaultTransport) throws -> LocalVaultSync {
        try makeTestSync(root: root,
            binding: LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace"),
            transport: transport, accountId: queuedFixtureAccount)
    }

    func testRebindArchivesPreviousJournalAndKeepsLocalPack() throws {
        let bytes = try pack("Keep this note")
        try putLocal(bytes)
        _ = try engine(FakeVaultTransport())
        let device = LocalVaultDeviceState.directory(root: root)
        let oldState = try Data(contentsOf: device.appendingPathComponent("sync/state.json"))
        let newBinding = try LocalVaultSyncBinding(
            origin: URL(string: "https://texttext.app")!, workspaceId: "newWorkspace")

        try LocalVaultSync.archiveAndRebind(root: root, to: newBinding)

        XCTAssertEqual(try LocalVaultSync.binding(root: root), newBinding)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), bytes)
        let archives = try FileManager.default.contentsOfDirectory(
            at: device.appendingPathComponent("sync-archives"), includingPropertiesForKeys: nil)
        XCTAssertEqual(archives.count, 1)
        XCTAssertEqual(try Data(contentsOf: archives[0].appendingPathComponent("state.json")), oldState)
    }

    func testUploadThenIdlePassDoesNotUploadOrDownloadAgain() async throws {
        let bytes = try pack("First")
        try putLocal(bytes)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        let first = try await sync.sync()
        XCTAssertEqual(first.uploaded, 1)
        XCTAssertTrue(first.errors.isEmpty)
        let second = try await sync.sync()
        XCTAssertEqual(second.uploaded, 0)
        XCTAssertEqual(second.downloaded, 0)
        let counts = await transport.counts()
        XCTAssertEqual(counts.upload, 1)
        XCTAssertEqual(counts.download, 0)
    }

    func testLostReplyReusesDurableOperationAfterRestart() async throws {
        try putLocal(pack("First"))
        let transport = FakeVaultTransport()
        await transport.loseNextReply()
        let first = try await engine(transport).sync()
        XCTAssertEqual(first.errors.count, 1)
        let second = try await engine(transport).sync()
        XCTAssertTrue(second.errors.isEmpty)
        let operations = await transport.operations()
        XCTAssertEqual(operations.count, 2)
        XCTAssertEqual(operations[0], operations[1])
        let state = try String(contentsOf: root.appendingPathComponent(".texttext/sync/state.json"), encoding: .utf8)
        XCTAssertFalse(state.contains("token"))
        XCTAssertFalse(state.contains("Bearer"))
    }

    func testMissingRemoteWithoutTombstoneRecreatesCurrentLocalPack() async throws {
        let original = try pack("Original")
        try putLocal(original)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        let initial = try await sync.sync()
        XCTAssertEqual(initial.uploaded, 1)
        await transport.forgetWithoutTombstone(itemId: itemId)
        let restored = try await sync.sync()
        XCTAssertTrue(restored.errors.isEmpty)
        XCTAssertEqual(restored.uploaded, 1)
        let remote = try await transport.download(itemId: itemId)
        XCTAssertEqual(remote.data, original)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), original)
    }

    func testNativeEditorRevisionIsAttributedAfterOfflineSaves() async throws {
        let original = try pack("First")
        try putLocal(original)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()

        let journal = LocalVaultEditOriginJournal(root: root)
        _ = try journal.recordingNativeSave {
            try putLocal(pack("Human one"))
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        _ = try journal.recordingNativeSave {
            try putLocal(pack("Human two"))
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        let resumed = try engine(transport)
        let report = try await resumed.sync()
        let origins = await transport.uploadOrigins()
        XCTAssertEqual(report.uploaded, 1)
        XCTAssertEqual(origins, [false, true])
    }

    func testAgentRestoreOfConsumedNativeRevisionIsNotAttributedToHuman() async throws {
        try putLocal(pack("Original"))
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()

        let journal = LocalVaultEditOriginJournal(root: root)
        let nativeBytes = try pack("Native edit")
        let native = try journal.recordingNativeSave {
            try putLocal(nativeBytes)
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        let uploaded = try await sync.sync()
        XCTAssertEqual(uploaded.uploaded, 1)
        XCTAssertFalse(try journal.isNativeSave(path: path, hash: native.hash))

        await transport.set(itemId: itemId, path: path, data: try pack("Remote change"))
        let downloaded = try await sync.sync()
        XCTAssertEqual(downloaded.downloaded, 1)
        try putLocal(nativeBytes) // An agent restores the old bytes after the baseline advanced.
        let restored = try await sync.sync()
        let origins = await transport.uploadOrigins()
        XCTAssertEqual(restored.uploaded, 1)
        XCTAssertEqual(origins, [false, true, false])
    }

    func testAgentUploadConsumesOlderNativeMarkerBeforeLaterRestore() async throws {
        try putLocal(pack("Original"))
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()

        let journal = LocalVaultEditOriginJournal(root: root)
        let nativeBytes = try pack("Unsynced native edit")
        let native = try journal.recordingNativeSave {
            try putLocal(nativeBytes)
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        try putLocal(pack("Agent edit"))
        let agentUpload = try await sync.sync()
        XCTAssertEqual(agentUpload.uploaded, 1)
        XCTAssertFalse(try journal.isNativeSave(path: path, hash: native.hash))

        await transport.set(itemId: itemId, path: path, data: try pack("Remote change"))
        let downloaded = try await sync.sync()
        XCTAssertEqual(downloaded.downloaded, 1)
        try putLocal(nativeBytes)
        let restored = try await sync.sync()
        let origins = await transport.uploadOrigins()
        XCTAssertEqual(restored.uploaded, 1)
        XCTAssertEqual(origins, [false, false, false])
    }

    func testAgentRevisionAfterNativeSaveUsesExternalAttribution() async throws {
        let original = try pack("First")
        try putLocal(original)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()

        let journal = LocalVaultEditOriginJournal(root: root)
        _ = try journal.recordingNativeSave {
            try putLocal(pack("Human"))
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        let agent = try pack("Human and agent")
        try putLocal(agent)
        let report = try await sync.sync()
        let origins = await transport.uploadOrigins()
        XCTAssertEqual(report.uploaded, 1)
        XCTAssertEqual(origins, [false, false])
    }

    func testNativeSaveAfterAgentEditUsesNativeAttribution() async throws {
        try putLocal(pack("First"))
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try putLocal(pack("Agent"))
        _ = try LocalVaultEditOriginJournal(root: root).recordingNativeSave {
            try putLocal(pack("Agent, then human"))
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        let report = try await sync.sync()
        let origins = await transport.uploadOrigins()
        XCTAssertEqual(report.uploaded, 1)
        XCTAssertEqual(origins, [false, true])
    }

    func testNativeOriginSurvivesLostReplyAndRestart() async throws {
        let journal = LocalVaultEditOriginJournal(root: root)
        let native = try journal.recordingNativeSave {
            try putLocal(pack("Human offline create"))
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        let transport = FakeVaultTransport()
        await transport.loseNextReply()
        let first = try await engine(transport).sync()
        XCTAssertFalse(try journal.isNativeSave(path: path, hash: native.hash))
        let second = try await engine(transport).sync()
        let origins = await transport.uploadOrigins()
        XCTAssertEqual(first.errors.count, 1)
        XCTAssertTrue(second.errors.isEmpty)
        XCTAssertEqual(origins, [true, true])
    }

    func testFailedOutboxStageKeepsNativeOriginMarker() async throws {
        let journal = LocalVaultEditOriginJournal(root: root)
        let native = try journal.recordingNativeSave {
            try putLocal(pack("Human offline create"))
            return try LocalVaultDocumentStore(root: root).read(path: path)
        }
        let sync = try engine(FakeVaultTransport())
        let stateURL = root.appendingPathComponent(".texttext/sync/state.json")
        try FileManager.default.removeItem(at: stateURL)
        try FileManager.default.createDirectory(at: stateURL, withIntermediateDirectories: false)
        do {
            _ = try await sync.sync()
            XCTFail("Staging should fail when its durable state cannot be written")
        } catch {
            XCTAssertTrue(try journal.isNativeSave(path: path, hash: native.hash))
        }
    }

    func testRemoteOnlyChangeDownloadsAndPreservesPriorPack() async throws {
        let first = try pack("Remote first")
        let second = try pack("Remote second")
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: first)
        let sync = try engine(transport)
        let initial = try await sync.sync()
        XCTAssertEqual(initial.downloaded, 1)
        await transport.set(itemId: itemId, path: path, data: second)
        let changed = try await sync.sync()
        XCTAssertEqual(changed.downloaded, 1)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), second)
        let history = root.appendingPathComponent(".texttext/history/\(TextTextStableDigest.sha256Hex(first)).textpack")
        XCTAssertEqual(try Data(contentsOf: history), first)
    }

    func testConflictKeepsBothPacksAndDoesNotRepeatUpload() async throws {
        let initial = try pack("Initial")
        let local = try pack("Local branch")
        let remote = try pack("Remote branch")
        try putLocal(initial)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try putLocal(local)
        await transport.set(itemId: itemId, path: path, data: remote)
        let conflict = try await sync.sync()
        XCTAssertEqual(conflict.conflicts.count, 2)
        XCTAssertEqual(conflict.attentionPaths, Set([path]))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), local)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(conflict.conflicts[0])), local)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(conflict.conflicts[1])), remote)
        let prior = await transport.counts()
        let repeated = try await sync.sync()
        XCTAssertEqual(repeated.attentionPaths, Set([path]))
        let after = await transport.counts()
        XCTAssertEqual(prior.upload, after.upload)
    }

    func testReviewRemovedConflictPreservesBytesAndRejectsChangedScope() async throws {
        let (previous, device) = try prepareQueuedOwnedFixture()
        defer { queuedFixtureAccount = nil; _ = LocalVaultDeviceState.exchangeConfiguredBase(previous); try? FileManager.default.removeItem(at: device) }
        let bytes = try pack("Keep the historical body")
        try putLocal(bytes)
        let transport = FakeVaultTransport()
        await transport.setArchiveOwner(true)
        let sync = try engine(transport)
        _ = try await sync.sync()
        let hash = TextTextStableDigest.sha256Hex(bytes)
        try await transport.delete(itemId: itemId, path: path, baseRevision: hash, operationId: "server-trash")
        let conflict = try await sync.sync()
        XCTAssertEqual(conflict.attentionPaths, [path])
        let location = try XCTUnwrap(conflict.conflicts.first)
        let preserved = root.appendingPathComponent(location)
        XCTAssertEqual(try Data(contentsOf: preserved), bytes)
        let archivedOriginal = device.appendingPathComponent("historical.textpack")
        try FileManager.default.moveItem(at: root.appendingPathComponent(path), to: archivedOriginal)
        let copies = try await sync.retainedConflictCopies(path: path)
        XCTAssertEqual(copies.map(\.hash), [hash])
        let store = LocalVaultDocumentStore(root: root)
        XCTAssertEqual(try store.recoveryList(path: path, retainedConflicts: copies).entries.count, 1)
        XCTAssertEqual(try store.recoveryRead(id: XCTUnwrap(copies.first?.id)).data, bytes)

        let review = try await sync.reviewConflictArchive(beforeAcknowledge: {})
        XCTAssertEqual(review.paths, [path])
        try LocalVaultDeviceState.recordDeletion(root: root, itemId: itemId, path: path, hash: hash)
        let pendingDelete = try await sync.reviewConflictArchive(beforeAcknowledge: {})
        XCTAssertEqual(pendingDelete.paths, [])
        XCTAssertEqual(pendingDelete.ineligible, 1)
        try LocalVaultDeviceState.clearDeletion(root: root, itemId: itemId)
        try putLocal(bytes)
        do {
            _ = try await sync.reviewConflictArchive(expectedRevision: review.revision, beforeAcknowledge: {})
            XCTFail("A live file must invalidate an archive review")
        } catch LocalVaultSyncFailure.changed {}
        try FileManager.default.removeItem(at: root.appendingPathComponent(path))
        try pack("Wrong recovery bytes").write(to: preserved, options: .atomic)
        let mismatch = try await sync.reviewConflictArchive(beforeAcknowledge: {})
        XCTAssertTrue(mismatch.paths.isEmpty)
        XCTAssertEqual(mismatch.ineligible, 1)
        try bytes.write(to: preserved, options: .atomic)

        await transport.setArchiveOwner(false)
        do {
            _ = try await sync.reviewConflictArchive(expectedRevision: review.revision, beforeAcknowledge: {})
            XCTFail("Owner authority is required")
        } catch LocalVaultSharedFailure.account {}
        await transport.setArchiveOwner(true)
        let newReview = try await sync.reviewConflictArchive(beforeAcknowledge: {})
        let completed = try await sync.reviewConflictArchive(expectedRevision: newReview.revision, beforeAcknowledge: {})
        XCTAssertEqual(completed.paths, [path])
        let settled = try await sync.sync()
        XCTAssertTrue(settled.attentionPaths.isEmpty)
        XCTAssertTrue(settled.conflicts.isEmpty)
        XCTAssertEqual(try Data(contentsOf: preserved), bytes)
        XCTAssertEqual(try Data(contentsOf: archivedOriginal), bytes)

        await transport.replaceArchiveTombstone(id: itemId, path: path, revision: String(repeating: "a", count: 64))
        let changed = try await sync.reviewConflictArchive(beforeAcknowledge: {})
        XCTAssertEqual(changed.ineligible, 1)
        XCTAssertEqual(changed.paths, [])
        let response = try await sync.sync()
        XCTAssertEqual(try Data(contentsOf: preserved), bytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
        XCTAssertEqual(response.uploaded, 0)
        XCTAssertEqual(response.attentionPaths, [path])
        await transport.restore(itemId: itemId, path: path, data: bytes, lifecycle: "restored-generation")
        let restored = try await sync.sync()
        XCTAssertEqual(restored.attentionPaths, [path])
        XCTAssertEqual(restored.uploaded, 0)
        let manifest = await transport.manifest()
        XCTAssertEqual(manifest.first?.isDeleted, false)
        XCTAssertEqual(try Data(contentsOf: preserved), bytes)
    }

    func testDivergentRemovedConflictRequiresExactIndividualReview() async throws {
        let (previous, device) = try prepareQueuedOwnedFixture()
        defer { queuedFixtureAccount = nil; _ = LocalVaultDeviceState.exchangeConfiguredBase(previous); try? FileManager.default.removeItem(at: device) }
        let original = try pack("Uploaded baseline")
        let edited = try pack("Unique retained change")
        try putLocal(original)
        let transport = FakeVaultTransport()
        await transport.setArchiveOwner(true)
        let sync = try engine(transport)
        _ = try await sync.sync()
        let store = LocalVaultDocumentStore(root: root)
        _ = try store.replaceExact(path: path, expectedHash: TextTextStableDigest.sha256Hex(original), bytes: edited)
        try await transport.delete(itemId: itemId, path: path, baseRevision: TextTextStableDigest.sha256Hex(original), operationId: "server-trash")
        let conflict = try await sync.sync()
        XCTAssertEqual(conflict.attentionPaths, [path])
        let preserved = root.appendingPathComponent(try XCTUnwrap(conflict.conflicts.first))
        let savedOriginal = device.appendingPathComponent("removed.textpack")
        try FileManager.default.moveItem(at: root.appendingPathComponent(path), to: savedOriginal)
        let otherPath = "Earlier removed file.textpack"
        let otherURL = root.appendingPathComponent(otherPath)
        let otherId = UUID().uuidString.lowercased()
        let otherOriginal = try pack("Earlier original", id: otherId)
        let otherEdited = try pack("Earlier replacement", id: otherId)
        try otherOriginal.write(to: otherURL)
        _ = try store.replaceExact(path: otherPath, expectedHash: TextTextStableDigest.sha256Hex(otherOriginal), bytes: otherEdited)
        try FileManager.default.moveItem(at: otherURL, to: device.appendingPathComponent(otherPath))
        let bulk = try await sync.reviewConflictArchive(beforeAcknowledge: {})
        XCTAssertEqual(bulk.paths, [])
        XCTAssertEqual(bulk.individualPaths, [path])
        let wrong = try await sync.reviewConflictArchive(path: path, copyId: "wrong-copy", beforeAcknowledge: {})
        XCTAssertEqual(wrong.paths, [])
        let copies = try await sync.retainedConflictCopies(path: path)
        let copy = try XCTUnwrap(copies.first)
        XCTAssertEqual(copy.hash, TextTextStableDigest.sha256Hex(edited))
        XCTAssertEqual(try store.recoveryList(path: path, retainedConflicts: copies).entries.map(\.id), [copy.id])
        XCTAssertEqual(try store.recoveryRead(id: copy.id).data, edited)
        let exact = try await sync.reviewConflictArchive(path: path, copyId: copy.id, beforeAcknowledge: {})
        XCTAssertEqual(exact.paths, [path])
        _ = try await sync.reviewConflictArchive(expectedRevision: exact.revision, path: path, copyId: copy.id, beforeAcknowledge: {})
        let settled = try await sync.sync()
        XCTAssertTrue(settled.attentionPaths.isEmpty)
        XCTAssertEqual(try Data(contentsOf: preserved), edited)
        XCTAssertEqual(try Data(contentsOf: savedOriginal), edited)

        try original.write(to: preserved, options: .atomic)
        let changed = try await sync.sync()
        XCTAssertEqual(changed.attentionPaths, [path])
        XCTAssertEqual(changed.uploaded, 0)
        XCTAssertEqual(try Data(contentsOf: savedOriginal), edited)
    }

    func testRestoredAndRemovedConflictRequiresFreshLinkedIndividualReview() async throws {
        let (previous, device) = try prepareQueuedOwnedFixture()
        defer { queuedFixtureAccount = nil; _ = LocalVaultDeviceState.exchangeConfiguredBase(previous); try? FileManager.default.removeItem(at: device) }
        let baseline = try pack("Last synced restored version")
        let formerCloud = try pack("Cloud version before its first deletion")
        let edited = try pack("Retained local edits")
        let baselineRevision = TextTextStableDigest.sha256Hex(baseline)
        let formerRevision = TextTextStableDigest.sha256Hex(formerCloud)
        let lifecycle = String(repeating: "a", count: 64)
        try putLocal(baseline)
        let transport = FakeVaultTransport()
        await transport.setArchiveOwner(true)
        let sync = try engine(transport)
        _ = try await sync.sync()
        try putLocal(edited)
        await transport.set(itemId: itemId, path: path, data: formerCloud)
        try await transport.delete(itemId: itemId, path: path, baseRevision: formerRevision, operationId: "first-trash")
        let conflict = try await sync.sync()
        let preserved = root.appendingPathComponent(try XCTUnwrap(conflict.conflicts.first))
        let sidecar = preserved.deletingLastPathComponent().appendingPathComponent("remote-deletion.json")
        let originalTombstone = try Data(contentsOf: sidecar)
        try FileManager.default.moveItem(at: root.appendingPathComponent(path), to: device.appendingPathComponent("removed.textpack"))
        let copies = try await sync.retainedConflictCopies(path: path)
        let copy = try XCTUnwrap(copies.first)
        let originalReview = try await sync.reviewConflictArchive(path: path, copyId: copy.id, beforeAcknowledge: {})
        _ = try await sync.reviewConflictArchive(expectedRevision: originalReview.revision, path: path, copyId: copy.id, beforeAcknowledge: {})

        await transport.restore(itemId: itemId, path: path, data: baseline, lifecycle: lifecycle)
        let restored = try await sync.sync()
        XCTAssertEqual(restored.attentionPaths, [path])
        try await transport.delete(itemId: itemId, path: path, baseRevision: baselineRevision, operationId: "second-trash")
        await transport.replaceArchiveTombstone(id: itemId, path: path, revision: baselineRevision,
            lifecycle: lifecycle, restoreFromRevision: String(repeating: "b", count: 64))
        let reopened = try await sync.sync()
        XCTAssertEqual(reopened.attentionPaths, [path])
        let unrelated = try await sync.reviewConflictArchive(path: path, copyId: copy.id, beforeAcknowledge: {})
        XCTAssertEqual(unrelated.paths, [])
        XCTAssertEqual(unrelated.ineligible, 1)

        await transport.replaceArchiveTombstone(id: itemId, path: path, revision: baselineRevision,
            lifecycle: lifecycle, restoreFromRevision: formerRevision)
        let bulk = try await sync.reviewConflictArchive(beforeAcknowledge: {})
        XCTAssertEqual(bulk.paths, [])
        XCTAssertEqual(bulk.individualPaths, [path])
        let exact = try await sync.reviewConflictArchive(path: path, copyId: copy.id, beforeAcknowledge: {})
        XCTAssertEqual(exact.paths, [path])
        XCTAssertEqual(exact.reDeletedPaths, [path])
        XCTAssertNotEqual(exact.revision, originalReview.revision)

        await transport.replaceArchiveTombstone(id: itemId, path: path, revision: baselineRevision,
            lifecycle: String(repeating: "c", count: 64), restoreFromRevision: formerRevision)
        do {
            _ = try await sync.reviewConflictArchive(expectedRevision: exact.revision, path: path, copyId: copy.id, beforeAcknowledge: {})
            XCTFail("Accepting a newer lifecycle requires fresh inspection")
        } catch LocalVaultSyncFailure.changed {}
        await transport.replaceArchiveTombstone(id: itemId, path: path, revision: baselineRevision,
            lifecycle: lifecycle, restoreFromRevision: formerRevision)
        _ = try await sync.reviewConflictArchive(expectedRevision: exact.revision, path: path, copyId: copy.id, beforeAcknowledge: {})
        let settled = try await sync.sync()
        XCTAssertTrue(settled.attentionPaths.isEmpty)
        XCTAssertEqual(try Data(contentsOf: sidecar), originalTombstone)
        XCTAssertEqual(try Data(contentsOf: preserved), edited)

        await transport.replaceArchiveTombstone(id: itemId, path: path, revision: baselineRevision,
            lifecycle: lifecycle, restoreFromRevision: String(repeating: "d", count: 64))
        let changed = try await sync.sync()
        XCTAssertEqual(changed.attentionPaths, [path])
        XCTAssertEqual(changed.uploaded, 0)
    }

    func testRemovedConflictReviewRefusesPendingDocumentAndBinaryWork() async throws {
        let (previous, device) = try prepareQueuedOwnedFixture()
        defer { queuedFixtureAccount = nil; _ = LocalVaultDeviceState.exchangeConfiguredBase(previous); try? FileManager.default.removeItem(at: device) }
        let bytes = try pack("Retained baseline")
        let hash = TextTextStableDigest.sha256Hex(bytes)
        try putLocal(bytes)
        let transport = FakeVaultTransport()
        await transport.setArchiveOwner(true)
        let preview: LocalVaultSync.ConflictArchiveReview
        do {
            let sync = try engine(transport)
            _ = try await sync.sync()
            try await transport.delete(itemId: itemId, path: path, baseRevision: hash, operationId: "server-trash")
            _ = try await sync.sync()
            try FileManager.default.moveItem(at: root.appendingPathComponent(path), to: device.appendingPathComponent("removed.textpack"))
            preview = try await sync.reviewConflictArchive(beforeAcknowledge: {})
            XCTAssertEqual(preview.paths, [path])
        }
        let journal = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let original = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: journal)) as? [String: Any])
        let document = ["itemId": itemId, "path": path, "hash": hash, "baseRevision": hash, "operationId": UUID().uuidString]
        let binary: [String: Any] = ["itemId": itemId, "path": path, "entryPath": "assets/pending.png", "payloadHash": hash, "operationId": UUID().uuidString, "conflicted": false]
        for (queue, operation) in [("outbox", document), ("binaryOutbox", binary)] {
            var fixture = original
            fixture[queue] = [itemId: operation]
            let before = try JSONSerialization.data(withJSONObject: fixture, options: [.sortedKeys])
            try before.write(to: journal, options: .atomic)
            let sync = try engine(transport)
            let blocked = try await sync.reviewConflictArchive(beforeAcknowledge: {})
            XCTAssertEqual(blocked.ineligible, 1, queue)
            do {
                _ = try await sync.reviewConflictArchive(expectedRevision: preview.revision, beforeAcknowledge: {})
                XCTFail("Archive confirmation must refuse pending work in " + queue)
            } catch LocalVaultSyncFailure.changed {}
            XCTAssertEqual(try Data(contentsOf: journal), before, queue)
        }
    }

    func testCoherentSaveAfterConflictIsOfferedAgainstAttestedBase() async throws {
        let initial = try pack("Initial")
        let local = try pack("Local branch")
        let remote = try pack("Remote branch")
        let localV2 = try pack("Local branch v2")
        let remoteV2 = try pack("Remote branch v2")
        let localV3 = try pack("Local branch v3")
        try putLocal(initial)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        let seeded = await transport.uploads().count
        try putLocal(local)
        await transport.set(itemId: itemId, path: path, data: remote)
        let conflict = try await sync.sync()
        XCTAssertEqual(conflict.conflicts.count, 2)
        XCTAssertTrue(conflict.errors.isEmpty)
        let firstConflictFolder = root.appendingPathComponent(conflict.conflicts[0]).deletingLastPathComponent()
        let afterFirst = await transport.uploads()
        XCTAssertEqual(afterFirst.count, seeded + 1)
        let firstOperation = try XCTUnwrap(afterFirst.last)
        XCTAssertEqual(firstOperation.baseRevision, TextTextStableDigest.sha256Hex(initial))

        // Unchanged conflicted bytes stay fenced: no retry.
        _ = try await sync.sync()
        let unchanged = await transport.uploads()
        XCTAssertEqual(unchanged.count, seeded + 1)
        XCTAssertFalse(try LocalVaultSync.collaborationReady(root: root, path: path, itemId: itemId,
            localHash: TextTextStableDigest.sha256Hex(local)))

        // Remote advances again before the coherent save; renewed conflict stays safe.
        await transport.set(itemId: itemId, path: path, data: remoteV2)
        try putLocal(localV2)
        let renewed = try await sync.sync()
        XCTAssertTrue(renewed.errors.isEmpty)
        XCTAssertEqual(renewed.conflicts.count, 2)
        let second = await transport.uploads()
        XCTAssertEqual(second.count, seeded + 2)
        let secondOperation = try XCTUnwrap(second.last)
        XCTAssertEqual(secondOperation.baseRevision, TextTextStableDigest.sha256Hex(initial))
        XCTAssertNotEqual(secondOperation.operationId, firstOperation.operationId)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), localV2)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(renewed.conflicts[0])), localV2)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(renewed.conflicts[1])), remoteV2)
        XCTAssertNotEqual(root.appendingPathComponent(renewed.conflicts[0]).deletingLastPathComponent(), firstConflictFolder)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(conflict.conflicts[0])), local)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(conflict.conflicts[1])), remote)
        let served = try await transport.download(itemId: itemId)
        XCTAssertEqual(served.data, remoteV2)

        // Unchanged v2 bytes against the same remote: still no retry.
        _ = try await sync.sync()
        let stillFenced = await transport.uploads()
        XCTAssertEqual(stillFenced.count, seeded + 2)

        // Server returns to the attested base; a new coherent save lands and clears the fence.
        await transport.set(itemId: itemId, path: path, data: initial)
        try putLocal(localV3)
        let landed = try await sync.sync()
        XCTAssertTrue(landed.errors.isEmpty)
        XCTAssertEqual(landed.uploaded, 1)
        let third = await transport.uploads()
        XCTAssertEqual(third.count, seeded + 3)
        let thirdOperation = try XCTUnwrap(third.last)
        XCTAssertEqual(thirdOperation.baseRevision, TextTextStableDigest.sha256Hex(initial))
        XCTAssertNotEqual(thirdOperation.operationId, secondOperation.operationId)
        let final = try await transport.download(itemId: itemId)
        XCTAssertEqual(final.data, localV3)
        XCTAssertTrue(try LocalVaultSync.collaborationReady(root: root, path: path, itemId: itemId,
            localHash: TextTextStableDigest.sha256Hex(localV3)))
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        XCTAssertTrue((state["conflicts"] as? [String: Any])?.isEmpty ?? true)
        XCTAssertNil((state["outbox"] as? [String: Any])?[itemId])
        XCTAssertTrue(FileManager.default.fileExists(atPath: firstConflictFolder.path))
    }

    func testServerMergeReplacesOnlyTheUploadedLocalRevision() async throws {
        try putLocal(pack("Original"))
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try putLocal(pack("Local edit"))
        let merged = try pack("Local edit plus web edit")
        await transport.mergeNextUpload(with: merged)
        let report = try await sync.sync()
        XCTAssertEqual(report.uploaded, 1)
        XCTAssertTrue(report.errors.isEmpty)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), merged)
    }

    func testLocalRenameAndDeletionReachServer() async throws {
        try putLocal(pack("Initial"))
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        let renamed = "Notes/Renamed.textpack"
        try FileManager.default.moveItem(at: root.appendingPathComponent(path), to: root.appendingPathComponent(renamed))
        let renameReport = try await sync.sync()
        XCTAssertTrue(renameReport.errors.isEmpty)
        XCTAssertTrue(renameReport.conflicts.isEmpty)
        let moved = try await transport.download(itemId: itemId)
        XCTAssertEqual(moved.relativePath, renamed)
        try FileManager.default.removeItem(at: root.appendingPathComponent(renamed))
        let deleteReport = try await sync.sync()
        XCTAssertTrue(deleteReport.errors.isEmpty)
        let manifest = await transport.manifest()
        XCTAssertTrue(manifest.first?.isDeleted == true)
    }

    func testCloudProviderAbsenceDoesNotDeleteRemoteItem() async throws {
        let originalRoot = root!
        root = originalRoot.appendingPathComponent("CloudStorage/Workspace")
        defer { root = originalRoot }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        XCTAssertTrue(LocalVaultDeviceState.isCloudManaged(root: root))
        try putLocal(pack("Initial"))
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try FileManager.default.removeItem(at: root.appendingPathComponent(path))
        let absent = try await sync.sync()
        XCTAssertEqual(absent.uploaded, 0)
        XCTAssertTrue(absent.errors.isEmpty)
        let manifest = await transport.manifest()
        XCTAssertEqual(manifest.first?.isDeleted, false)
    }

    func testTextTextTrashStillDeletesFromCloudWorkspace() async throws {
        let originalRoot = root!
        root = originalRoot.appendingPathComponent("CloudStorage/Workspace")
        defer { root = originalRoot }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let bytes = try pack("Initial")
        try putLocal(bytes)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try LocalVaultDocumentStore(root: root).delete(path: path, expectedHash: TextTextStableDigest.sha256Hex(bytes))
        XCTAssertTrue(try LocalVaultDeviceState.hasDeletion(root: root, itemId: itemId,
                                                            path: path, hash: TextTextStableDigest.sha256Hex(bytes)))
        let deleted = try await sync.sync()
        XCTAssertEqual(deleted.uploaded, 1)
        let manifest = await transport.manifest()
        XCTAssertEqual(manifest.first?.isDeleted, true)
        XCTAssertFalse(try LocalVaultDeviceState.hasDeletion(root: root, itemId: itemId,
                                                             path: path, hash: TextTextStableDigest.sha256Hex(bytes)))
    }

    func testRestoredCloudFileCancelsDeletionIntent() async throws {
        let originalRoot = root!
        root = originalRoot.appendingPathComponent("CloudStorage/Workspace")
        defer { root = originalRoot }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let bytes = try pack("Initial")
        try putLocal(bytes)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try LocalVaultDocumentStore(root: root).delete(path: path, expectedHash: TextTextStableDigest.sha256Hex(bytes))
        try putLocal(bytes)
        _ = try await sync.sync()
        try FileManager.default.removeItem(at: root.appendingPathComponent(path))
        let absent = try await sync.sync()
        XCTAssertEqual(absent.uploaded, 0)
        let manifest = await transport.manifest()
        XCTAssertEqual(manifest.first?.isDeleted, false)
    }

    func testRemoteRenameAndDeletionPreserveHistory() async throws {
        let archive = try Archive(data: pack("Initial"), accessMode: .update)
        let marker = Data(#"{"version":1,"generation":"history-generation"}"#.utf8)
        try archive.addEntry(with: "texttext-lifecycle.json", type: .file, uncompressedSize: Int64(marker.count)) { position, size in marker.subdata(in: Int(position)..<Int(position) + size) }
        let bytes = try XCTUnwrap(archive.data)
        let transport = FakeVaultTransport()
        await transport.restore(itemId: itemId, path: path, data: bytes, lifecycle: "history-generation")
        let sync = try engine(transport)
        _ = try await sync.sync()
        let renamed = "Moved/Note.textpack"
        let revision = TextTextStableDigest.sha256Hex(bytes)
        _ = try await transport.rename(itemId: itemId, from: path, to: renamed,
            baseRevision: revision, operationId: UUID().uuidString)
        let moved = try await sync.sync()
        XCTAssertTrue(moved.errors.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(renamed)), bytes)
        try await transport.delete(itemId: itemId, path: renamed, baseRevision: revision, operationId: UUID().uuidString)
        _ = try await sync.sync()
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(renamed).path))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(".texttext/history/" + revision + ".textpack")), bytes)
    }

    func testRemoteFolderMoveCarriesConcurrentLocalEditAcrossRestart() async throws {
        let original = try pack("Initial")
        let edited = try pack("Offline agent edit")
        try putLocal(original)
        let transport = FakeVaultTransport()
        _ = try await engine(transport).sync()
        let movedPath = "Archive/One/Note.textpack"
        _ = try await transport.rename(itemId: itemId, from: path, to: movedPath,
            baseRevision: TextTextStableDigest.sha256Hex(original), operationId: UUID().uuidString)
        try putLocal(edited)
        let report = try await engine(transport).sync()
        XCTAssertTrue(report.errors.isEmpty)
        XCTAssertTrue(report.conflicts.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(movedPath)), edited)
        let remote = try await transport.download(itemId: itemId)
        XCTAssertEqual(remote.relativePath, movedPath)
        XCTAssertEqual(remote.data, edited)
        let count = await transport.operations().count
        _ = try await engine(transport).sync()
        let after = await transport.operations().count
        XCTAssertEqual(after, count)
    }

    private var queuedFixtureAccount: String?
    private func prepareQueuedOwnedFixture() throws -> (URL?, URL) {
        let device = FileManager.default.temporaryDirectory.appendingPathComponent("queued-positive-device-" + UUID().uuidString)
        let previous = LocalVaultDeviceState.exchangeConfiguredBase(device)
        do { try LocalVaultAccountRootOwnership.open(root: root, binding: .init(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace"), accountId: "account-a") }
        catch { _ = LocalVaultDeviceState.exchangeConfiguredBase(previous); try? FileManager.default.removeItem(at: device); throw error }
        queuedFixtureAccount = "account-a"
        return (previous, device)
    }
    private func queuedPack(_ body: String) throws -> Data {
        let archive = try Archive(data: pack(body), accessMode: .update)
        let marker = Data(#"{"version":1,"generation":"queued-generation"}"#.utf8)
        try archive.addEntry(with: "texttext-lifecycle.json", type: .file, uncompressedSize: Int64(marker.count)) { position, size in marker.subdata(in: Int(position)..<Int(position)+size) }
        return try XCTUnwrap(archive.data)
    }
    private func queuedRetainedSnapshot() throws -> [String: Data] {
        let device = LocalVaultDeviceState.directory(root: root), raw = try JSONSerialization.jsonObject(with: Data(contentsOf: device.appendingPathComponent("sync/state.json"))) as! [String: Any]
        var target: [String: Any] = [:]
        for key in ["outbox", "baselines", "lifecycles", "conflicts", "binaryOutbox", "binaryBaselines", "binaryRevisions", "sharedRenames", "sharedDownloads"] { target[key] = (raw[key] as? [String: Any])?[itemId] ?? NSNull() }
        for key in ["binding", "accountId", "folderCaseCommand"] { target[key] = raw[key] ?? NSNull() }
        var value = ["targetState": try JSONSerialization.data(withJSONObject: target, options: [.sortedKeys])]
        let pending = (raw["outbox"] as? [String: [String: Any]])?[itemId]
        if let operation = pending?["operationId"] as? String { value["payload"] = try Data(contentsOf: device.appendingPathComponent("sync/outbox/\(operation).textpack")) }
        value["payloadNames"] = try JSONSerialization.data(withJSONObject: (try? FileManager.default.contentsOfDirectory(atPath: device.appendingPathComponent("sync/outbox").path).sorted()) ?? [])
        for path in [self.path, "Archive/Queued/Note.textpack"] { let url = root.appendingPathComponent(path); if FileManager.default.fileExists(atPath: url.path) { value["projection:"+path] = try Data(contentsOf: url) } }
        for name in ["checkpoint.json", "intent.json", "move-intent.json", "binary-intent.json", "projection.textpack", "binary-next.textpack"] { let url = device.appendingPathComponent("shared-editing/\(itemId)/\(name)"); if FileManager.default.fileExists(atPath: url.path) { value["shared:"+name] = try Data(contentsOf: url) } }
        value["owner"] = try Data(contentsOf: device.appendingPathComponent(LocalVaultAccountRootOwnership.fileName))
        if let deletion = try LocalVaultDeviceState.deletionSnapshot(root: root, itemId: itemId) { value["deletion"] = deletion }
        return value
    }
    func testPersistedUploadFollowsRemoteFolderMoveWithLaterEdit() async throws {
        let (previous, device) = try prepareQueuedOwnedFixture()
        defer { queuedFixtureAccount = nil; _ = LocalVaultDeviceState.exchangeConfiguredBase(previous); try? FileManager.default.removeItem(at: device) }
        let original = try queuedPack("Initial")
        let queued = try queuedPack("Queued edit")
        let later = try queuedPack("Queued edit plus later edit")
        try putLocal(original)
        let transport = FakeVaultTransport(scope: .init(origin: "https://texttext.test", workspaceId: "workspace", accountId: "account-a"))
        await transport.restore(itemId: itemId, path: path, data: original, lifecycle: "queued-generation")
        _ = try await engine(transport).sync()
        try putLocal(queued)
        await transport.failNextUploadBeforeCommit()
        let offline = try await engine(transport).sync()
        XCTAssertFalse(offline.errors.isEmpty)
        let movedPath = "Archive/Queued/Note.textpack"
        _ = try await transport.rename(itemId: itemId, from: path, to: movedPath,
            baseRevision: TextTextStableDigest.sha256Hex(original), operationId: UUID().uuidString)
        try putLocal(later)
        let report = try await engine(transport).sync()
        try await queuedLegacyEvidence("later-edit", transport: transport)
        XCTAssertTrue(report.errors.isEmpty)
        XCTAssertTrue(report.conflicts.isEmpty)
        let remote = try await transport.download(itemId: itemId)
        XCTAssertEqual(remote.relativePath, movedPath)
        XCTAssertEqual(remote.data, later)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(movedPath)), later)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
        let count = await transport.operations().count
        _ = try await engine(transport).sync()
        let after = await transport.operations().count
        XCTAssertEqual(after, count)
    }

    private func queuedLegacyEvidence(_ name: String, transport: FakeVaultTransport) async throws {
        guard let folder = ProcessInfo.processInfo.environment["TEXTTEXT_QUEUED_LEGACY_EVIDENCE"] else { return }
        let device = LocalVaultDeviceState.directory(root: root)
        let state = try JSONSerialization.jsonObject(with: Data(contentsOf: device.appendingPathComponent("sync/state.json"))) as! [String: Any]
        let remote = await transport.manifest().first { $0.itemId == itemId }
        let pending = (state["outbox"] as? [String: [String: Any]])?[itemId]
        var value: [String: Any] = ["pending": pending ?? [:], "baseline": (state["baselines"] as? [String: [String: Any]])?[itemId] ?? [:],
            "localLifecycle": (state["lifecycles"] as? [String: String])?[itemId] ?? NSNull(),
            "remoteLifecycle": remote?.lifecycle as Any? ?? NSNull(), "remoteRevision": remote?.revision as Any? ?? NSNull(),
            "remotePath": remote?.relativePath as Any? ?? NSNull(), "accountId": state["accountId"] ?? NSNull(),
            "ownerPresent": FileManager.default.fileExists(atPath: device.appendingPathComponent(LocalVaultAccountRootOwnership.fileName).path)]
        if let operation = pending?["operationId"] as? String {
            let bytes = try Data(contentsOf: device.appendingPathComponent("sync/outbox/\(operation).textpack"))
            value["stagedHash"] = TextTextStableDigest.sha256Hex(bytes)
        }
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys,.prettyPrinted]).write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".json"), options: .withoutOverwriting)
    }

    private func verifyQueuedMoveOrdering(_ ordering: String) async throws {
        let (previous, device) = try prepareQueuedOwnedFixture()
        defer { queuedFixtureAccount = nil; _ = LocalVaultDeviceState.exchangeConfiguredBase(previous); try? FileManager.default.removeItem(at: device) }
        let original = try queuedPack("Initial")
        let queued = try queuedPack("Queued edit")
        try putLocal(original)
        let transport = FakeVaultTransport(scope: .init(origin: "https://texttext.test", workspaceId: "workspace", accountId: "account-a"))
        await transport.restore(itemId: itemId, path: path, data: original, lifecycle: "queued-generation")
        await transport.setFolders(["Notes", "Notes/Empty"], authoritative: true)
        _ = try await engine(transport).sync()
        try putLocal(queued)
        if ordering == "lost-ack" { await transport.loseNextReply() }
        else { await transport.failNextUploadBeforeCommit() }
        let offline = try await engine(transport).sync()
        XCTAssertFalse(offline.errors.isEmpty)
        let movedPath = "Archive/Queued/Note.textpack"
        let base = TextTextStableDigest.sha256Hex(ordering == "lost-ack" ? queued : original)
        _ = try await transport.rename(itemId: itemId, from: path, to: movedPath,
            baseRevision: base, operationId: UUID().uuidString)
        await transport.setFolders(["Archive", "Archive/Queued", "Archive/Queued/Empty"], authoritative: true)
        if ordering == "interrupted" {
            try FileManager.default.createDirectory(at: root.appendingPathComponent("Archive/Queued"), withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: root.appendingPathComponent(path), to: root.appendingPathComponent(movedPath))
        }
        if ordering == "denied" { await transport.setWritable(false) }
        let retainedBefore = ordering == "lost-ack" ? try queuedRetainedSnapshot() : nil
        let operationsBefore = await transport.operations()
        let report = try await engine(transport).sync()
        try await queuedLegacyEvidence(ordering, transport: transport)
        if let retainedBefore {
            // Same bytes are not a terminal receipt for the old upload after a
            // peer path change. Keep its immutable request for review.
            XCTAssertTrue(report.errors.contains("A queued file update needs review before its path can change. Your file is kept on this device."))
            XCTAssertFalse(report.hasMore)
            XCTAssertEqual(try queuedRetainedSnapshot(), retainedBefore)
            _ = try await engine(transport).sync()
            XCTAssertEqual(try queuedRetainedSnapshot(), retainedBefore)
            let operationsAfter = await transport.operations(); XCTAssertEqual(operationsAfter, operationsBefore)
            XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), queued)
            XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(movedPath).path))
            return
        }
        if ordering == "denied" { XCTAssertTrue(report.errors.contains("A queued file update needs review before its path can change. Your file is kept on this device.")) }
        else { XCTAssertTrue(report.errors.isEmpty) }
        XCTAssertTrue(report.conflicts.isEmpty)
        if ordering == "denied" {
            XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), queued)
            let untouched = try await transport.download(itemId: itemId)
            XCTAssertEqual(untouched.data, original)
            await transport.setWritable(true)
            _ = try await engine(transport).sync()
        }
        let remote = try await transport.download(itemId: itemId)
        XCTAssertEqual(remote.relativePath, movedPath)
        XCTAssertEqual(remote.data, queued)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("Notes").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("Archive/Queued/Empty").path))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(movedPath)), queued)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
    }

    func testQueuedMoveRecoversInterruptedLocalAdoption() async throws { try await verifyQueuedMoveOrdering("interrupted") }
    func testQueuedMoveDefersUntilFreshPermissionReturns() async throws { try await verifyQueuedMoveOrdering("denied") }
    func testQueuedMoveRetainsLostAcknowledgementAfterPeerPathMove() async throws { try await verifyQueuedMoveOrdering("lost-ack") }

    func testRemoteMoveDefersWhileSharedEditorOwnsFile() async throws {
        let original = try pack("Initial")
        try putLocal(original)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        let session = try await sync.beginSharedEditing(itemId: itemId, path: path,
            expectedHash: TextTextStableDigest.sha256Hex(original))
        let movedPath = "Archive/Active/Note.textpack"
        _ = try await transport.rename(itemId: itemId, from: path, to: movedPath,
            baseRevision: TextTextStableDigest.sha256Hex(original), operationId: UUID().uuidString)
        let before = await transport.operations().count
        let held = try await sync.sync()
        XCTAssertTrue(held.errors.isEmpty)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), original)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(movedPath).path))
        let during = await transport.operations().count
        XCTAssertEqual(during, before)
        try await sync.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
        let released = try await sync.sync()
        XCTAssertTrue(released.errors.isEmpty)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(movedPath)), original)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path))
        _ = try await engine(transport).sync()
        let after = await transport.operations().count
        XCTAssertEqual(after, before)
    }

    func testBinaryQueuePolicyRevocationRetainsExactAssetForRestart() async throws {
        try await verifyBinaryQueueFence(unavailable: false)
    }
    func testBinaryQueueUnavailablePolicyRetainsExactAssetForRestart() async throws {
        try await verifyBinaryQueueFence(unavailable: true)
    }
    private func verifyBinaryQueueFence(unavailable: Bool) async throws {
        let original = try withAsset(pack("Text"), bytes: Data("first".utf8))
        try putLocal(original)
        let transport = FakeVaultTransport()
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        let witness = BinaryQueueWitness()
        let policy = makeTestMirrorPolicy(workspaceId: binding.workspaceId) { script in
            if script.contains(".queue("), script.contains("\"lane\":\"binary\"") {
                await witness.record(script.contains("\"editorOwned\":true"))
                if unavailable { throw LocalVaultMirrorPolicy.Failure.stale }
                await transport.setWritable(false)
            }
        }
        var sync: LocalVaultSync? = try LocalVaultSync(root: root, binding: binding, transport: transport, mirrorPolicy: policy)
        _ = try await sync!.sync()
        _ = try await sync!.beginSharedEditing(itemId: itemId, path: path, expectedHash: TextTextStableDigest.sha256Hex(original))
        try putLocal(withAsset(original, bytes: Data("second".utf8)))
        _ = try await sync!.sync()
        let observed = await witness.count
        let ownership = await witness.editorOwned
        XCTAssertTrue(ownership, "Binary selection must report the actual text editor lease")
        XCTAssertGreaterThan(observed, 0, "Actual binary CAS must consult the shared queue before transport")
        let attempts = await transport.binaryRequests()
        XCTAssertTrue(attempts.isEmpty, "Revoked or unavailable shared policy must prevent even an attempted binary send")
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let pending = try XCTUnwrap((state["binaryOutbox"] as? [String: [String: Any]])?[itemId])
        let operation = try XCTUnwrap(pending["operationId"] as? String)
        let payload = stateURL.deletingLastPathComponent().appendingPathComponent("outbox/" + operation + ".asset")
        XCTAssertEqual(try Data(contentsOf: payload), Data("second".utf8))
        sync = nil
        await transport.setWritable(true)
        _ = try await engine(transport).sync()
        let replay = await transport.binaryRequests()
        XCTAssertEqual(replay.count, 1)
        XCTAssertEqual(replay.first?.operationId, operation)
        XCTAssertEqual(replay.first?.bytes, Data("second".utf8))
    }

    func testOpenEditorSendsDirectAssetEditAndReplaysLostReplyAfterRestart() async throws {
        let original = try withAsset(pack("Text"), bytes: Data("first".utf8))
        try putLocal(original)
        let transport = FakeVaultTransport()
        var sync: LocalVaultSync? = try engine(transport)
        _ = try await sync!.sync()
        _ = try await sync!.beginSharedEditing(itemId: itemId, path: path,
            expectedHash: TextTextStableDigest.sha256Hex(original))
        try putLocal(withAsset(original, bytes: Data("second".utf8)))
        await transport.loseNextBinaryReply()
        let interrupted = try await sync!.sync()
        XCTAssertEqual(interrupted.errors.count, 1)
        let firstRequests = await transport.binaryRequests()
        XCTAssertEqual(firstRequests.count, 1)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        XCTAssertNotNil((state["binaryOutbox"] as? [String: Any])?[itemId])
        // A restart must release the old actor, not leave its editor running
        // beside a second background writer. Separate process death is tested
        // by LocalVaultSharedEditingTests' controlled child process.
        weak var previous = sync
        sync = nil
        XCTAssertNil(previous)
        let restarted = try engine(transport)
        let replay = try await restarted.sync()
        XCTAssertTrue(replay.errors.isEmpty, "\(replay.errors)")
        let requests = await transport.binaryRequests()
        XCTAssertEqual(requests.count, 2)
        let first = try XCTUnwrap(requests.first)
        let second = try XCTUnwrap(requests.dropFirst().first)
        XCTAssertEqual(first.operationId, second.operationId)
        XCTAssertEqual(first.bytes, Data("second".utf8))
        XCTAssertEqual(first.expectedHash, TextTextStableDigest.sha256Hex(Data("first".utf8)))
    }

    func testCompletedPageReportsOnlyTheUnvisitedSuffixWithBlockedAndHealthyItems() async throws {
        let laterID = "zz-unvisited", laterPath = "Notes/Unvisited.textpack"
        let first = try pack("Already saved"), later = try pack("Already saved later", id: laterID)
        try putLocal(first)
        try later.write(to: root.appendingPathComponent(laterPath))
        let transport = FakeVaultTransport(), sync = try engine(transport)
        _ = try await sync.sync()
        let initialOperations = await transport.operations()

        let identicalFirst = try await sync.sync(maxItems: 1)
        let identicalLast = try await sync.sync(maxItems: 1)
        XCTAssertEqual([identicalFirst.unvisitedItemCount, identicalLast.unvisitedItemCount], [1, 0])
        XCTAssertEqual(identicalFirst.uploaded + identicalLast.uploaded, 0)
        let identicalOperations = await transport.operations()
        XCTAssertEqual(identicalOperations, initialOperations)

        try first.write(to: root.appendingPathComponent("Notes/Duplicate.textpack"))
        try pack("Independent saved update", id: laterID).write(to: root.appendingPathComponent(laterPath))
        let blockedFirst = try await sync.sync(maxItems: 1)
        XCTAssertEqual(blockedFirst.unvisitedItemCount, 1)
        XCTAssertEqual(blockedFirst.failureOutcomes, [.storage])
        XCTAssertEqual(blockedFirst.uploaded, 0)
        let afterBlocked = await transport.operations()
        XCTAssertEqual(afterBlocked, initialOperations)
        let healthyLast = try await sync.sync(maxItems: 1)
        XCTAssertEqual(healthyLast.unvisitedItemCount, 0)
        XCTAssertEqual(healthyLast.uploaded, 1)
        let afterHealthy = await transport.operations()
        XCTAssertEqual(afterHealthy.count, initialOperations.count + 1)
    }

    func testIdleActorReloadsNewBaselinesBeforeItsBoundedPass() async throws {
        try putLocal(pack("First"))
        let transport = FakeVaultTransport(), first = try engine(transport)
        _ = try await first.sync()
        let idle = try engine(transport)
        let secondId = "zz-new-baseline", secondPath = "Notes/Second.textpack"
        let second = try pack("Created after idle actor", id: secondId)
        try second.write(to: root.appendingPathComponent(secondPath))
        _ = try await first.sync()
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let before = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let beforeBaselines = try XCTUnwrap(before["baselines"] as? [String: [String: String]])
        XCTAssertNotNil(beforeBaselines[secondId])
        // The second item is outside this pass's budget. A stale cached state
        // would silently remove its baseline when the first item is persisted.
        _ = try await idle.sync(maxItems: 1)
        let after = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let afterBaselines = try XCTUnwrap(after["baselines"] as? [String: [String: String]])
        XCTAssertEqual(afterBaselines[secondId], beforeBaselines[secondId])
    }

    func testOpenEditorDefersCombinedExternalTextAndAssetEdit() async throws {
        let original = try withAsset(pack("Text"), bytes: Data("first".utf8))
        try putLocal(original)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        let session = try await sync.beginSharedEditing(itemId: itemId, path: path,
            expectedHash: TextTextStableDigest.sha256Hex(original))
        let baseline = try LocalVaultDocumentStore(root: root).read(path: path)
        let journal: [String: Any] = ["version": 1, "journalGeneration": 1, "epoch": 1, "seq": 0,
            "revision": baseline.hash, "relativePath": path, "update": "AQ==", "pending": [], "batch": NSNull()]
        let encodedJournal = String(decoding: try JSONSerialization.data(withJSONObject: journal), as: UTF8.self)
        _ = try await sync.materializeSharedEditing(sessionToken: session.sessionToken, itemId: itemId,
            expectedHash: baseline.hash, epoch: 1, seq: 0, acknowledgedRevision: baseline.hash,
            journalGeneration: 1, journal: encodedJournal, pending: false,
            markdown: baseline.contents.markdown, documentJSON: try XCTUnwrap(baseline.contents.documentJSON))
        let archive = try Archive(data: withAsset(original, bytes: Data("second".utf8)), accessMode: .update)
        let markdown = try XCTUnwrap(archive.first { $0.path == "text.md" || $0.path.hasSuffix("/text.md") })
        var text = Data(); _ = try archive.extract(markdown) { text.append($0) }
        try archive.remove(markdown)
        let source = root.appendingPathComponent(".combined-\(UUID().uuidString)")
        try (text + Data("External text\n".utf8)).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }
        try archive.addEntry(with: markdown.path, fileURL: source, compressionMethod: .deflate)
        try putLocal(try XCTUnwrap(archive.data))
        let result = try await sync.sync()
        XCTAssertTrue(result.errors.isEmpty, "\(result.errors)")
        let requests = await transport.binaryRequests()
        XCTAssertTrue(requests.isEmpty)
        let current = try LocalVaultDocumentStore(root: root).read(path: path)
        XCTAssertTrue(current.contents.markdown.contains("External text"))
        try await sync.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
    }
    func testSameEntryBinaryConflictRetainsBothPacksAndAdoptsServerAsset() async throws {
        let original = try withAsset(pack("Text"), bytes: Data("first".utf8))
        try putLocal(original)
        let transport = FakeVaultTransport(), sync = try engine(transport)
        _ = try await sync.sync()
        let session = try await sync.beginSharedEditing(itemId: itemId, path: path,
            expectedHash: TextTextStableDigest.sha256Hex(original))
        let local = try withAsset(original, bytes: Data("local".utf8))
        let remote = try withAsset(original, bytes: Data("remote".utf8))
        try putLocal(local)
        await transport.conflictNextBinaryPatch(with: remote)
        let result = try await sync.sync()
        XCTAssertTrue(result.errors.isEmpty, "\(result.errors)")
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        XCTAssertNil((state["binaryOutbox"] as? [String: Any])?[itemId])
        XCTAssertNil((state["conflicts"] as? [String: Any])?[itemId])
        let folder = try XCTUnwrap(FileManager.default.contentsOfDirectory(
            at: root.appendingPathComponent(".texttext/conflicts"), includingPropertiesForKeys: nil).first)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("local.textpack")), local)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("remote.textpack")), remote)
        let current = try Archive(data: Data(contentsOf: root.appendingPathComponent(path)), accessMode: .read)
        let entry = try XCTUnwrap(current["assets/data.txt"])
        var currentAsset = Data(); _ = try current.extract(entry) { currentAsset.append($0) }
        XCTAssertEqual(currentAsset, Data("remote".utf8))
        try await sync.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
    }
    func testBinaryRecoveryFaultRetainsOriginalStagedAssetAndOperation() async throws {
        let parent = root!
        for damage in ["missing", "corrupt", "recovery", "provenance", "journal"] {
            root = parent.appendingPathComponent(damage)
            defer { root = parent }
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            let workspace = root!, original = try withAsset(pack("Text"), bytes: Data("first".utf8))
            try putLocal(original)
            let transport = FakeVaultTransport(), sync = try engine(transport)
            _ = try await sync.sync()
            let session = try await sync.beginSharedEditing(itemId: itemId, path: path, expectedHash: TextTextStableDigest.sha256Hex(original))
            let submitted = Data("submitted asset".utf8)
            let local = try withAsset(original, bytes: submitted), remote = try withAsset(original, bytes: Data("remote winner".utf8))
            try putLocal(local)
            await transport.beforeNextBinaryPatch { operation in
                let staged = LocalVaultDeviceState.directory(root: workspace).appendingPathComponent("sync/outbox/" + operation + ".asset")
                if damage == "missing" { try FileManager.default.removeItem(at: staged) }
                else if damage == "corrupt" { try Data("corrupt".utf8).write(to: staged) }
                else if damage == "journal" {
                    let state = LocalVaultDeviceState.directory(root: workspace).appendingPathComponent("sync/state.json")
                    try FileManager.default.moveItem(at: state, to: state.appendingPathExtension("fixture-retained"))
                    try FileManager.default.createDirectory(at: state, withIntermediateDirectories: false)
                } else {
                    let copy = workspace.appendingPathComponent(".texttext/conflicts/" + operation + (damage == "provenance" ? "/asset-provenance.json" : "/local.textpack"))
                    try FileManager.default.createDirectory(at: copy.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try Data("corrupt recovery".utf8).write(to: copy)
                }
            }
            await transport.conflictNextBinaryPatch(with: remote)
            var refused = LocalVaultSyncReport()
            var journalFailure: Error?
            do { refused = try await sync.sync() }
            catch { if damage == "journal" { journalFailure = error } else { throw error } }
            XCTAssertTrue(!refused.errors.isEmpty || journalFailure != nil)
            let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
            if damage == "journal" {
                if FileManager.default.fileExists(atPath: stateURL.path) { try FileManager.default.removeItem(at: stateURL) }
                try FileManager.default.moveItem(at: stateURL.appendingPathExtension("fixture-retained"), to: stateURL)
            }
            let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
            let pending = try XCTUnwrap((state["binaryOutbox"] as? [String: [String: Any]])?[itemId])
            let operation = try XCTUnwrap(pending["operationId"] as? String)
            XCTAssertEqual(pending["conflicted"] as? Bool, false)
            XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), local)
            try submitted.write(to: stateURL.deletingLastPathComponent().appendingPathComponent("outbox/" + operation + ".asset"))
            if damage == "recovery" || damage == "provenance" {
                let copy = workspace.appendingPathComponent(".texttext/conflicts/" + operation + (damage == "provenance" ? "/asset-provenance.json" : "/local.textpack"))
                XCTAssertEqual(try Data(contentsOf: copy), Data("corrupt recovery".utf8))
                try FileManager.default.moveItem(at: copy, to: copy.appendingPathExtension("fixture-quarantine"))
            }
            await transport.conflictNextBinaryPatch(with: remote)
            let recovered = try await sync.sync()
            XCTAssertTrue(recovered.errors.isEmpty, "\(recovered.errors)")
            let requests = await transport.binaryRequests()
            XCTAssertEqual(requests.map(\.operationId), [operation, operation])
            let retained = workspace.appendingPathComponent(".texttext/conflicts/" + operation)
            XCTAssertEqual(try Data(contentsOf: retained.appendingPathComponent("local-asset.bin")), submitted)
            let provenance = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: retained.appendingPathComponent("asset-provenance.json"))) as? [String: Any])
            XCTAssertEqual(provenance["operationId"] as? String, operation)
            XCTAssertEqual(provenance["itemId"] as? String, itemId)
            XCTAssertEqual(provenance["entryPath"] as? String, "assets/data.txt")
            XCTAssertEqual(provenance["rawFilename"] as? String, "local-asset.bin")
            XCTAssertEqual(provenance["payloadHash"] as? String, TextTextStableDigest.sha256Hex(submitted))
            XCTAssertEqual(provenance["rawHash"] as? String, TextTextStableDigest.sha256Hex(submitted))
            XCTAssertEqual(try Data(contentsOf: retained.appendingPathComponent("remote.textpack")), remote)
            try await sync.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
        }
    }

    func testRetainedBinaryConflictDoesNotFenceTextCheckpoint() async throws {
        let original = try withAsset(pack("Text"), bytes: Data("first".utf8))
        try putLocal(original)
        let transport = FakeVaultTransport()
        _ = try await engine(transport).sync()
        let document = try LocalVaultDocumentStore(root: root).read(path: path)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        var state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let baseline = try XCTUnwrap((state["baselines"] as? [String: [String: Any]])?[itemId])
        state["conflicts"] = [itemId: ["localHash": document.hash,
            "remoteRevision": baseline["revision"] as? String ?? "", "paths": [], "remotePath": path]]
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL, options: .atomic)
        do {
            _ = try await engine(transport).beginSharedEditing(itemId: itemId, path: path, expectedHash: document.hash)
            XCTFail("A full-pack conflict must still block a new editor")
        } catch LocalVaultSyncFailure.busy { }

        let lifecycle = (state["lifecycles"] as? [String: String])?[itemId]
        var binaryPending: [String: Any] = ["itemId": itemId, "path": path,
            "entryPath": "assets/data.txt", "expectedHash": TextTextStableDigest.sha256Hex(Data("first".utf8)),
            "lifecycle": "different-lifecycle", "payloadHash": TextTextStableDigest.sha256Hex(Data("local".utf8)),
            "operationId": UUID().uuidString.lowercased(), "conflicted": true]
        state["binaryOutbox"] = [itemId: binaryPending]
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL, options: .atomic)
        do {
            _ = try await engine(transport).beginSharedEditing(itemId: itemId, path: path, expectedHash: document.hash)
            XCTFail("A conflict from another lifecycle must still block the editor")
        } catch LocalVaultSyncFailure.busy { }
        binaryPending["lifecycle"] = lifecycle as Any? ?? NSNull()
        state["binaryOutbox"] = [itemId: binaryPending]
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL, options: .atomic)
        let resumed = try engine(transport)
        let session = try await resumed.beginSharedEditing(itemId: itemId, path: path, expectedHash: document.hash)
        let journal: [String: Any] = ["version": 1, "journalGeneration": 1, "epoch": 1, "seq": 0,
            "revision": document.hash, "relativePath": path, "update": "AQ==", "pending": [], "batch": NSNull()]
        let edited = try BuiltinTextPackDocument.create(title: "Note", body: "Text while asset conflict is retained")
        let saved = try await resumed.materializeSharedEditing(sessionToken: session.sessionToken, itemId: itemId,
            expectedHash: document.hash, epoch: 1, seq: 0, acknowledgedRevision: document.hash,
            journalGeneration: 1, journal: String(decoding: try JSONSerialization.data(withJSONObject: journal), as: UTF8.self),
            pending: true, markdown: "---\ntextTextId: \"\(itemId)\"\ntitle: \"Note\"\n---\n\nText while asset conflict is retained",
            documentJSON: edited.documentJSON)
        XCTAssertTrue(saved.document.contents.markdown.contains("Text while asset conflict is retained"))
        let archive = try Archive(data: Data(contentsOf: root.appendingPathComponent(path)), accessMode: .read)
        let asset = try XCTUnwrap(archive["assets/data.txt"])
        var bytes = Data(); _ = try archive.extract(asset) { bytes.append($0) }
        XCTAssertEqual(bytes, Data("first".utf8))
        try await resumed.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
    }
    func testPendingAssetUploadPreservesBothPacksAcrossRestore() async throws {
        let original = try withAsset(pack("Text"), bytes: Data("first".utf8))
        try putLocal(original)
        let transport = FakeVaultTransport(), sync = try engine(transport)
        _ = try await sync.sync()
        let session = try await sync.beginSharedEditing(itemId: itemId, path: path,
            expectedHash: TextTextStableDigest.sha256Hex(original))
        let local = try withAsset(original, bytes: Data("local".utf8))
        try putLocal(local)
        await transport.loseNextBinaryReply()
        let interrupted = try await sync.sync()
        XCTAssertEqual(interrupted.errors.count, 1)
        let remote = try withAsset(original, bytes: Data("restored".utf8))
        await transport.restore(itemId: itemId, path: path, data: remote, lifecycle: "new-generation")
        let result = try await sync.sync()
        XCTAssertTrue(result.errors.isEmpty, "\(result.errors)")
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        let conflict = try XCTUnwrap((state["conflicts"] as? [String: Any])?[itemId] as? [String: Any])
        let paths = try XCTUnwrap(conflict["paths"] as? [String])
        XCTAssertEqual(paths.count, 3)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(paths[0])), local)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(paths[1])), remote)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(paths[2])), Data("local".utf8))
        try await sync.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
    }
    func testOpenEditorReceivesRemoteAssetWithoutReplacingTextOrSession() async throws {
        let first = Data("first".utf8), second = Data("second".utf8)
        let original = try withAsset(pack("Human text"), bytes: first)
        try putLocal(original)
        let transport = FakeVaultTransport(), sync = try engine(transport)
        await transport.set(itemId: itemId, path: path, data: original)
        _ = try await sync.sync()
        let initial = try LocalVaultDocumentStore(root: root).read(path: path)
        let archiveBefore = try Archive(data: Data(contentsOf: root.appendingPathComponent(path)), accessMode: .read)
        XCTAssertNotNil(archiveBefore["assets/data.txt"])
        let session = try await sync.beginSharedEditing(itemId: itemId, path: path, expectedHash: initial.hash)
        let stateBefore = try JSONSerialization.jsonObject(with: Data(contentsOf: LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json"))) as? [String: Any]
        XCTAssertEqual(((stateBefore?["binaryBaselines"] as? [String: Any])?[itemId] as? [String: String])?["assets/data.txt"], TextTextStableDigest.sha256Hex(first))
        await transport.set(itemId: itemId, path: path, data: try withAsset(original, bytes: second))
        let result = try await sync.sync()
        XCTAssertTrue(result.errors.isEmpty, "\(result.errors)")
        XCTAssertEqual(result.downloaded, 1)
        let received = try LocalVaultDocumentStore(root: root).read(path: path)
        XCTAssertEqual(received.contents.markdown, initial.contents.markdown)
        let archiveAfter = try Archive(data: Data(contentsOf: root.appendingPathComponent(path)), accessMode: .read)
        let assetEntry = try XCTUnwrap(archiveAfter["assets/data.txt"])
        var receivedAsset = Data(); _ = try archiveAfter.extract(assetEntry) { receivedAsset.append($0) }
        XCTAssertEqual(receivedAsset, second)
        try await sync.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
    }

    func testOpenEditorPreservesBothAssetsWhenSameEntryChangedOnTwoDevices() async throws {
        let first = Data("first".utf8), local = Data("mac candidate".utf8), remote = Data("pc candidate".utf8)
        let original = try withAsset(pack("Human text"), bytes: first)
        try putLocal(original)
        let transport = FakeVaultTransport(), sync = try engine(transport)
        await transport.set(itemId: itemId, path: path, data: original)
        _ = try await sync.sync()
        let initial = try LocalVaultDocumentStore(root: root).read(path: path)
        let session = try await sync.beginSharedEditing(itemId: itemId, path: path, expectedHash: initial.hash)
        try putLocal(try withAsset(original, bytes: local))
        let remotePack = try withAsset(original, bytes: remote)
        await transport.set(itemId: itemId, path: path, data: remotePack)
        await transport.conflictNextBinaryPatch(with: remotePack)
        let result = try await sync.sync()
        XCTAssertTrue(result.errors.isEmpty, "\(result.errors)")
        let requests = await transport.binaryRequests()
        XCTAssertEqual(requests.count, 1)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        XCTAssertNil((state["binaryOutbox"] as? [String: Any])?[itemId])
        XCTAssertNil((state["conflicts"] as? [String: Any])?[itemId])
        let current = try Archive(data: Data(contentsOf: root.appendingPathComponent(path)), accessMode: .read)
        let entry = try XCTUnwrap(current["assets/data.txt"])
        var currentAsset = Data(); _ = try current.extract(entry) { currentAsset.append($0) }
        XCTAssertEqual(currentAsset, remote)
        let conflictRoot = root.appendingPathComponent(".texttext/conflicts")
        let folder = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: conflictRoot,
            includingPropertiesForKeys: nil).first)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("local-asset.bin")), local)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("remote.textpack")), remotePack)
        try await sync.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
    }

    func testRemoteAssetSurvivesDocumentCheckpointRevisionRace() async throws {
        let first = Data("first".utf8), second = Data("second".utf8)
        let original = try withAsset(pack("Human text"), bytes: first)
        try putLocal(original)
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: original)
        let initial = try engine(transport)
        _ = try await initial.sync()
        let initialDocument = try LocalVaultDocumentStore(root: root).read(path: path)
        let session = try await initial.beginSharedEditing(itemId: itemId, path: path, expectedHash: initialDocument.hash)
        try await initial.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
        let changed = try withAsset(original, bytes: second)
        await transport.set(itemId: itemId, path: path, data: changed)
        let revision = TextTextStableDigest.sha256Hex(changed)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        var state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        var baselines = try XCTUnwrap(state["baselines"] as? [String: [String: Any]])
        baselines[itemId]?["revision"] = revision
        state["baselines"] = baselines
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL, options: .atomic)
        let restarted = try engine(transport)
        let reopened = try await restarted.beginSharedEditing(itemId: itemId, path: path, expectedHash: initialDocument.hash)
        let result = try await restarted.sync()
        XCTAssertTrue(result.errors.isEmpty, "\(result.errors)")
        let archive = try Archive(data: Data(contentsOf: root.appendingPathComponent(path)), accessMode: .read)
        let entry = try XCTUnwrap(archive["assets/data.txt"])
        var received = Data(); _ = try archive.extract(entry) { received.append($0) }
        XCTAssertEqual(received, second)
        try await restarted.endSharedEditing(sessionToken: reopened.sessionToken, itemId: itemId)
    }

    func testRemoteAssetArrivesAfterCheckpointAndEditorCloses() async throws {
        let first = Data("first".utf8), second = Data("second".utf8)
        let original = try withAsset(pack("Human text"), bytes: first)
        try putLocal(original)
        let transport = FakeVaultTransport()
        await transport.set(itemId: itemId, path: path, data: original)
        let initial = try engine(transport)
        _ = try await initial.sync()
        let initialDocument = try LocalVaultDocumentStore(root: root).read(path: path)
        let session = try await initial.beginSharedEditing(itemId: itemId, path: path, expectedHash: initialDocument.hash)
        try await initial.endSharedEditing(sessionToken: session.sessionToken, itemId: itemId)
        let changed = try withAsset(original, bytes: second)
        await transport.set(itemId: itemId, path: path, data: changed)
        let revision = TextTextStableDigest.sha256Hex(changed)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        var state = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as? [String: Any])
        var baselines = try XCTUnwrap(state["baselines"] as? [String: [String: Any]])
        baselines[itemId]?["revision"] = revision
        state["baselines"] = baselines
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL, options: .atomic)
        let restarted = try engine(transport)
        let result = try await restarted.sync()
        XCTAssertTrue(result.errors.isEmpty, "\(result.errors)")
        let archive = try Archive(data: Data(contentsOf: root.appendingPathComponent(path)), accessMode: .read)
        let entry = try XCTUnwrap(archive["assets/data.txt"])
        var received = Data(); _ = try archive.extract(entry) { received.append($0) }
        XCTAssertEqual(received, second)
    }

    func testRemoteDeletionCannotEraseAnOfflineEdit() async throws {
        let original = try pack("Initial")
        let edited = try pack("Offline edit")
        try putLocal(original)
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try putLocal(edited)
        try await transport.delete(itemId: itemId, path: path,
            baseRevision: TextTextStableDigest.sha256Hex(original), operationId: UUID().uuidString)
        let conflict = try await sync.sync()
        XCTAssertTrue(conflict.errors.isEmpty)
        XCTAssertFalse(conflict.conflicts.isEmpty)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), edited)
    }

    func testLocalDeletionCannotEraseConcurrentWebEdit() async throws {
        try putLocal(pack("Initial"))
        let transport = FakeVaultTransport()
        let sync = try engine(transport)
        _ = try await sync.sync()
        try FileManager.default.removeItem(at: root.appendingPathComponent(path))
        let web = try pack("Web edit")
        await transport.set(itemId: itemId, path: path, data: web)
        let conflict = try await sync.sync()
        XCTAssertTrue(conflict.errors.isEmpty)
        XCTAssertFalse(conflict.conflicts.isEmpty)
        let retained = try await transport.download(itemId: itemId)
        XCTAssertEqual(retained.data, web)
    }

    func testBindingCannotSilentlyChangeWorkspace() async throws {
        _ = try engine(FakeVaultTransport())
        XCTAssertThrowsError(try makeTestSync(root: root,
            binding: LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "other"),
            transport: FakeVaultTransport()))
    }
}

actor FakeVaultTransport: LocalVaultSyncTransport {
    nonisolated let protectedRenameBinding: LocalVaultProtectedRenameScope?
    init(scope: LocalVaultProtectedRenameScope? = nil) { protectedRenameBinding = scope }
    private var writable = true
    private var archiveOwner = false
    func setArchiveOwner(_ value: Bool) { archiveOwner = value }
    func finderCatalog() -> LocalVaultFinderCatalog {
        .init(items: manifest(), folders: [], identities: [], structureRevision: archiveOwner ? String(repeating: "a", count: 64) : nil)
    }
    func replaceArchiveTombstone(id: String, path: String, revision: String, lifecycle: String? = nil, restoreFromRevision: String? = nil) {
        tombstones[id] = .init(itemId: id, relativePath: path, revision: revision, deleted: true,
                               lifecycle: lifecycle, restoreFromRevision: restoreFromRevision)
    }
    func setWritable(_ value: Bool) { writable = value }
    func canWrite(itemId: String, path: String, existing: Bool) async -> Bool { writable }
    func canOrganize() async -> Bool { writable }

    private var racedDownload: (Data, String)?
    func raceDownload(data: Data, lifecycle: String) { racedDownload = (data, lifecycle) }
    private var lifecycles: [String: String] = [:]
    func restore(itemId: String, path: String, data: Data, lifecycle: String) { set(itemId: itemId, path: path, data: data); tombstones.removeValue(forKey: itemId); lifecycles[itemId] = lifecycle }
    private var remoteFolders: [String] = []
    func folders() -> [String] { remoteFolders }
    private var authoritativeCatalog = false
    func authoritativeFolders() -> [String]? { authoritativeCatalog && writable ? remoteFolders : nil }
    func setFolders(_ value: [String], authoritative: Bool = false) { remoteFolders = value; authoritativeCatalog = authoritative }
    private var items: [String: LocalVaultRemotePack] = [:]
    private var receipts: [String: String] = [:]
    private var tombstones: [String: LocalVaultRemoteItem] = [:]
    private var uploadedOperations: [String] = []
    private var nativeOrigins: [Bool] = []
    private var uploadTrace: [(operationId: String, baseRevision: String?)] = []
    func uploads() -> [(operationId: String, baseRevision: String?)] { uploadTrace }
    private var downloads = 0
    private var uploadRejection: Int?
    func rejectNextUpload(status: Int) { uploadRejection = status }
    private var failBeforeCommit = false
    func failNextUploadBeforeCommit() { failBeforeCommit = true }
    private var loseReply = false
    private var loseBinaryReply = false
    private var nextBinaryConflict: Data?
    private var binaryHook: (@Sendable (String) throws -> Void)?
    private var binaryTrace: [(operationId: String, expectedHash: String?, bytes: Data?)] = []
    func loseNextBinaryReply() { loseBinaryReply = true }
    func conflictNextBinaryPatch(with data: Data) { nextBinaryConflict = data }
    func beforeNextBinaryPatch(_ hook: @escaping @Sendable (String) throws -> Void) { binaryHook = hook }
    func binaryRequests() -> [(operationId: String, expectedHash: String?, bytes: Data?)] { binaryTrace }
    func binaryPatch(itemId: String, operationId: String, entryPath: String, expectedHash: String?, expectedLifecycle: String?, bytes: Data?) throws -> String {
        binaryTrace.append((operationId, expectedHash, bytes))
        guard entryPath == "assets/data.txt", items[itemId] != nil else { throw LocalVaultSyncFailure.invalidResponse }
        let hook = binaryHook; binaryHook = nil; try hook?(operationId)
        if let changed = nextBinaryConflict {
            nextBinaryConflict = nil
            set(itemId: itemId, path: items[itemId]!.relativePath, data: changed)
            throw LocalVaultSyncFailure.conflict
        }
        let revision = TextTextStableDigest.sha256Hex(Data((operationId + "binary").utf8))
        if loseBinaryReply { loseBinaryReply = false; throw URLError(.networkConnectionLost) }
        return revision
    }
    func binaryManifest(itemId: String) throws -> LocalVaultBinaryManifest {
        guard let item = items[itemId] else { throw LocalVaultSyncFailure.invalidResponse }
        let archive = try Archive(data: item.data, accessMode: .read)
        var entries: [LocalVaultBinaryManifest.Entry] = []
        for entry in archive where entry.path.hasPrefix("assets/") {
            var bytes = Data(); _ = try archive.extract(entry) { bytes.append($0) }
            entries.append(.init(path: entry.path, sha256: TextTextStableDigest.sha256Hex(bytes), size: bytes.count))
        }
        return .init(revision: item.revision, entries: entries)
    }
    func binaryRead(itemId: String, entryPath: String) throws -> Data {
        guard let item = items[itemId], let entry = try Archive(data: item.data, accessMode: .read)[entryPath] else { throw LocalVaultSyncFailure.invalidResponse }
        let archive = try Archive(data: item.data, accessMode: .read)
        var bytes = Data(); _ = try archive.extract(entry) { bytes.append($0) }
        return bytes
    }
    private var merged: Data?
    func set(itemId: String, path: String, data: Data) {
        items[itemId] = .init(data: data, relativePath: path, revision: TextTextStableDigest.sha256Hex(data))
    }
    func loseNextReply() { loseReply = true }
    func forgetWithoutTombstone(itemId: String) { items.removeValue(forKey: itemId) }
    func mergeNextUpload(with data: Data) { merged = data }
    func operations() -> [String] { uploadedOperations }
    func uploadOrigins() -> [Bool] { nativeOrigins }
    func counts() -> (upload: Int, download: Int) { (uploadedOperations.count, downloads) }
    private(set) var manifestCalls = 0
    func manifest() -> [LocalVaultRemoteItem] {
        manifestCalls += 1
        return items.map { .init(itemId: $0.key, relativePath: $0.value.relativePath, revision: $0.value.revision, lifecycle: lifecycles[$0.key]) } + Array(tombstones.values)
    }
    func download(itemId: String) throws -> LocalVaultRemotePack {
        if let raced = racedDownload, let current = items[itemId] { racedDownload = nil; restore(itemId: itemId, path: current.relativePath, data: raced.0, lifecycle: raced.1) }
        downloads += 1
        guard let item = items[itemId] else { throw LocalVaultSyncFailure.invalidResponse }
        return item
    }
    func upload(itemId: String, path: String, data: Data, baseRevision: String?, operationId: String, nativeEditor: Bool) throws -> String {
        uploadedOperations.append(operationId)
        nativeOrigins.append(nativeEditor)
        uploadTrace.append((operationId, baseRevision))
        if let status = uploadRejection { uploadRejection = nil; throw LocalVaultSyncFailure.httpStatus(status) }
        if failBeforeCommit { failBeforeCommit = false; throw URLError(.notConnectedToInternet) }
        if let receipt = receipts[operationId] { return receipt }
        if let merged {
            self.merged = nil
            set(itemId: itemId, path: path, data: merged)
        } else {
            guard tombstones[itemId] == nil, items[itemId]?.revision == baseRevision,
                  items[itemId] == nil || items[itemId]?.relativePath == path else { throw LocalVaultSyncFailure.conflict }
            set(itemId: itemId, path: path, data: data)
        }
        let revision = items[itemId]!.revision
        receipts[operationId] = revision
        if loseReply { loseReply = false; throw URLError(.networkConnectionLost) }
        return revision
    }
    func rename(itemId: String, from: String, to: String, baseRevision: String, operationId: String) throws -> String {
        uploadedOperations.append(operationId)
        if let receipt = receipts[operationId] { return receipt }
        guard let item = items[itemId], item.revision == baseRevision, item.relativePath == from,
              !items.values.contains(where: { $0.relativePath == to }) else { throw LocalVaultSyncFailure.conflict }
        items[itemId] = .init(data: item.data, relativePath: to, revision: item.revision)
        receipts[operationId] = item.revision
        return item.revision
    }
    func delete(itemId: String, path: String, baseRevision: String, operationId: String) throws {
        uploadedOperations.append(operationId)
        if receipts[operationId] != nil { return }
        guard let item = items[itemId], item.revision == baseRevision, item.relativePath == path else { throw LocalVaultSyncFailure.conflict }
        items.removeValue(forKey: itemId)
        tombstones[itemId] = .init(itemId: itemId, relativePath: path, revision: baseRevision, deleted: true, lifecycle: lifecycles[itemId])
        receipts[operationId] = baseRevision
    }

}

private actor BinaryQueueWitness {
    private(set) var count = 0
    private(set) var editorOwned = false
    func record(_ owned: Bool) { count += 1; editorOwned = editorOwned || owned }
}
