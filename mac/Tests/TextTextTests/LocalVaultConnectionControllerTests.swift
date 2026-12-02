import TextTextSyncTestSupport
import XCTest
@testable import TextTextApp
import TextTextFileProviderKit

final class LocalVaultConnectionControllerTests: XCTestCase {
    @MainActor
    private func testConnection(root: URL, workspaceId: String? = nil, session: URLSession = .shared,
        credentials: @escaping LocalVaultConnectionController.CredentialsProvider = { nil },
        verifiedCredentials: LocalVaultConnectionController.VerifiedCredentialsProvider? = nil,
        syncPass: (@MainActor (LocalVaultSync) async throws -> LocalVaultSyncReport)? = nil) -> LocalVaultConnectionController {
        LocalVaultConnectionController(root: root, workspaceId: workspaceId, session: session,
            credentials: credentials, verifiedCredentials: verifiedCredentials,
            mirrorPolicyFactory: { binding, account in makeTestMirrorPolicy(workspaceId: binding.workspaceId, accountId: account.accountId) }, syncPass: syncPass)
    }
    @MainActor
    func testCompletedMirrorPassSignalsOnlyPendingNoteMoves() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        let account = LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!,
            token: "fixture-before", accountId: "account-a")
        var pass = 0
        let connection = testConnection(root: root, session: session, verifiedCredentials: { account }, syncPass: { _ in
            pass += 1
            var report = LocalVaultSyncReport()
            report.downloaded = 1
            report.movedPendingReplay = pass == 2
            return report
        })
        defer { connection.stop() }
        _ = try await connection.connect(startSync: false)
        for expected in [false, true, false] {
            let completed = expectation(description: "The mirror pass delivered its file change")
            connection.onChange = { status, filesChanged in
                guard filesChanged else { return }
                XCTAssertEqual(status["movedPendingReplay"] as? Bool ?? false, expected)
                XCTAssertEqual(status["accountId"] as? String, account.accountId)
                completed.fulfill()
            }
            connection.schedule()
            await fulfillment(of: [completed], timeout: 3)
            XCTAssertNil(connection.status["movedPendingReplay"], "The wake-up must not persist in later connection snapshots")
        }
        XCTAssertEqual(pass, 3)
    }

    @MainActor
    func testCatalogIssuesRemainVisibleWithoutClaimingHealthyAndClearOnAccountChange() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        var credential = LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: "fixture-before", accountId: "account-a")
        let completed = expectation(description: "scoped warning delivered")
        completed.assertForOverFulfill = false
        let connection = testConnection(root: root, session: session, verifiedCredentials: { credential }, syncPass: { _ in
            var report = LocalVaultSyncReport()
            report.catalogIssues = [.init(path: "Bad ")]
            report.attentionPaths = ["Fixture.textpack"]
            report.errors = ["A folder needs attention"]
            return report
        })
        defer { connection.stop() }
        XCTAssertNil(connection.status["accountId"])
        _ = try await connection.connect(startSync: false)
        XCTAssertEqual(connection.status["accountId"] as? String, "account-a")
        connection.onChange = { status, _ in
            if (status["catalogIssues"] as? [[String: String]])?.first?["path"] == "Bad " { completed.fulfill() }
        }
        connection.schedule()
        await fulfillment(of: [completed], timeout: 3)
        XCTAssertFalse(connection.status["onlineReady"] as? Bool ?? true)
        XCTAssertEqual((connection.status["catalogIssues"] as? [[String: String]])?.first?["reason"], "nonportable-name")
        XCTAssertEqual(connection.status["attentionPaths"] as? [String], ["Fixture.textpack"])
        credential = LocalVaultAccountCredential(origin: credential.origin, token: "fixture-other", accountId: "account-b")
        XCTAssertNil(connection.status["accountId"])
        connection.credentialsChanged()
        XCTAssertNil(connection.status["accountId"])
        XCTAssertEqual((connection.status["catalogIssues"] as? [[String: String]])?.count, 0)
        XCTAssertEqual(connection.status["attentionPaths"] as? [String], [])
    }

    @MainActor
    func testItemFailureDoesNotParkARealSuffixAndTerminalFailureDoesNotRepeat() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        let credential = LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: "fixture-before", accountId: "account-a")
        let suffix = expectation(description: "independent suffix ran")
        let repeated = expectation(description: "terminal failure must not restart a sweep")
        repeated.isInverted = true
        var pages = 0
        let connection = testConnection(root: root, session: session, verifiedCredentials: { credential }, syncPass: { _ in
            pages += 1
            var report = LocalVaultSyncReport()
            if pages == 1 {
                report.errors = ["Retained file needs review"]
                report.failureOutcomes = [.storage]
                report.attentionPaths = ["Blocked.textpack"]
                report.unvisitedItemCount = 1
                report.hasMore = true
            } else if pages == 2 {
                // A healthy suffix can finish while retry debt remains elsewhere.
                report.uploaded = 1
                report.hasMore = true
            } else { repeated.fulfill() }
            return report
        })
        defer { connection.stop() }
        _ = try await connection.connect(startSync: false)
        connection.onServerManifestChange = { suffix.fulfill() }
        connection.schedule()
        await fulfillment(of: [suffix], timeout: 3)
        await fulfillment(of: [repeated], timeout: 0.8)
        XCTAssertEqual(pages, 2)
        XCTAssertEqual(connection.status["attentionPaths"] as? [String], ["Blocked.textpack"])
        XCTAssertFalse(connection.status["onlineReady"] as? Bool ?? true)
        XCTAssertTrue(connection.status["mirrorPending"] as? Bool ?? false)
        await connection.stopAndWait()
    }

    @MainActor
    func testTransientPageAttentionClearsOnTheNextHealthyPage() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        let credential = LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: "fixture-before", accountId: "account-a")
        let retried = expectation(description: "a healthy page clears transient attention")
        var pages = 0
        let connection = testConnection(root: root, session: session, verifiedCredentials: { credential }, syncPass: { _ in
            pages += 1
            var report = LocalVaultSyncReport()
            if pages == 1 {
                report.errors = ["Transient reply unavailable"]
                report.failureOutcomes = [.transient]
                report.attentionPaths = ["Saved note.textpack"]
                report.unvisitedItemCount = 1
                report.hasMore = true
            }
            return report
        })
        defer { connection.stop() }
        _ = try await connection.connect(startSync: false)
        connection.onChange = { status, _ in
            if pages == 2, status["onlineReady"] as? Bool == true,
               status["mirrorPending"] as? Bool == false { retried.fulfill() }
        }
        connection.schedule()
        await fulfillment(of: [retried], timeout: 5)
        XCTAssertEqual(pages, 2)
        XCTAssertEqual(connection.status["attentionPaths"] as? [String], [])
        await connection.stopAndWait()
    }

    @MainActor
    func testCancelledPassCannotClearReplacementAfterTokenRefresh() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        let passes = ControlledSyncPass()
        defer { passes.releaseAll() }
        var token = "fixture-before"
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        let connection = testConnection(root: root, session: session,
            verifiedCredentials: { LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: token, accountId: "account-a") },
            syncPass: { _ in try await passes.run() })
        defer { connection.stop() }
        _ = try await connection.connect(startSync: false)
        connection.schedule()
        try await passes.waitFor(1)
        token = "fixture-after"; CredentialRefreshProtocol.setExpectedToken("Bearer fixture-after")
        connection.credentialsChanged()
        try await passes.waitFor(2)
        passes.release(1, error: LocalVaultSyncFailure.httpStatus(401))
        try await Task.sleep(nanoseconds: 50_000_000)
        connection.schedule()
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(passes.count, 2, "Cancelled completion cannot clear the replacement pass handle")
        XCTAssertEqual(connection.status["authenticationRequired"] as? Bool, false, "Old token failure cannot park current credentials")
        passes.release(2)
        await connection.stopAndWait()
    }

    @MainActor
    func testUnauthorizedDiscoveryParksUntilDifferentCredentials() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        AuthScheduleProtocol.reset()
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [AuthScheduleProtocol.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        var token = "expired"
        let connection = testConnection(root: root, session: session,
            verifiedCredentials: { LocalVaultAccountCredential(origin: URL(string: "https://schedule.test")!, token: token, accountId: "account-a") })
        defer { connection.stop() }
        connection.connectAutomatically()
        let deadline = Date().addingTimeInterval(3)
        while connection.status["authenticationRequired"] as? Bool != true && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(connection.status["authenticationRequired"] as? Bool, true)
        let denied = AuthScheduleProtocol.count
        connection.credentialsChanged(); connection.schedule(); connection.connectAutomatically()
        try await Task.sleep(nanoseconds: 2_200_000_000)
        XCTAssertEqual(AuthScheduleProtocol.count, denied, "Same credentials and file wakes cannot restart401 retries")
        token = "renewed"; connection.credentialsChanged()
        let resumed = Date().addingTimeInterval(3)
        while connection.status["connected"] as? Bool != true && Date() < resumed { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(connection.status["connected"] as? Bool, true)
        XCTAssertEqual(connection.status["authenticationRequired"] as? Bool, false)
        AuthScheduleProtocol.rejectWatch()
        connection.activate()
        let watchDeadline = Date().addingTimeInterval(3)
        while connection.status["authenticationRequired"] as? Bool != true && Date() < watchDeadline { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(connection.status["authenticationRequired"] as? Bool, true, "Watch401 must use the same account fence")
        let watchDenied = AuthScheduleProtocol.count
        connection.schedule()
        try await Task.sleep(nanoseconds: 2_200_000_000)
        XCTAssertEqual(AuthScheduleProtocol.count, watchDenied, "Watch401 cannot retain a generic retry loop")
    }

    func testAccountReviewRequiresFreshMatchingProfileAndWorkspacePermission() async throws {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [AdoptionReviewProtocol.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        let account = LocalVaultAccountCredential(origin: URL(string: "https://review.test")!, token: "fixture", accountId: "account-a")
        let accepted = try await LocalVaultAccountReview.load(account: account, binding: LocalVaultSyncBinding(origin: account.origin, workspaceId: "accepted"), session: session)
        XCTAssertEqual(accepted.email, "fixture@example.test")
        for workspace in ["foreign", "denied", "bademail", "malformed"] {
            do {
                _ = try await LocalVaultAccountReview.load(account: account, binding: LocalVaultSyncBinding(origin: account.origin, workspaceId: workspace), session: session)
                XCTFail("Review should refuse \(workspace)")
            } catch { }
        }
    }
    @MainActor
    func testRetirementReleasesTheCachedNativeWriter() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        let connection = testConnection(root: root, session: session, credentials: { (URL(string: "https://texttext.test")!, "fixture-before") })
        _ = try await connection.connect(startSync: false)
        weak var engine = connection.collaborationEngine
        XCTAssertNotNil(engine)
        await connection.stopAndWait()
        XCTAssertNil(connection.collaborationEngine); XCTAssertNil(engine)
        let binding = try XCTUnwrap(LocalVaultSync.binding(root: root))
        XCTAssertFalse(try LocalVaultAccountStateAdoption.adoptAfterExplicitReview(root: root, binding: binding, accountId: "account-a").alreadyBound)
        await connection.stopAndWait()
    }
    func testWorkspacePreparationRejectsForeignAndUnboundContent() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace-one")
        let selected = root.appendingPathComponent("workspace-one")
        try LocalVaultWorkspaceSelection.prepareFolder(selected, binding: binding)
        let note = selected.appendingPathComponent("keep.txt")
        try Data("preserve".utf8).write(to: note)
        XCTAssertThrowsError(try LocalVaultWorkspaceSelection.prepareFolder(selected, binding: binding))
        XCTAssertEqual(try String(contentsOf: note, encoding: .utf8), "preserve")
        try PortableWorkspaceBinding.bindVerified(root: selected, binding: binding)
        try LocalVaultWorkspaceSelection.prepareFolder(selected, binding: binding)
        let other = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "other")
        XCTAssertThrowsError(try LocalVaultWorkspaceSelection.prepareFolder(selected, binding: other))
        let link = root.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: selected)
        XCTAssertThrowsError(try LocalVaultWorkspaceSelection.prepareFolder(link, binding: binding))

    }

    @MainActor
    func testCapabilityOnlyCompletionRefreshesListingWithoutDownloads() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [NotificationProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let connection = testConnection(root: root, workspaceId: "shared", session: session,
            credentials: { (URL(string: "https://notification.test")!, "fixture") })
        defer { connection.stop() }
        _ = try await connection.connect(startSync: false)
        XCTAssertFalse(try XCTUnwrap(connection.capabilities).canCreateContent)
        let changed = expectation(description: "permission-only listing refresh")
        connection.onChange = { _, filesChanged in if filesChanged { changed.fulfill() } }
        connection.schedule()
        await fulfillment(of: [changed], timeout: 3)
        connection.onChange = nil
        XCTAssertTrue(try XCTUnwrap(connection.capabilities).canCreateContent)
        XCTAssertEqual(try LocalVaultDocumentStore(root: root).list(), [])
    }

    @MainActor
    func testSharedWorkspacePreparationUsesSelectedIdentityAndCanRemainDormant() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CapabilityProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let connection = testConnection(root: root, workspaceId: "shared", session: session,
            credentials: { (URL(string: "https://capability.test")!, "fixture") })
        defer { connection.stop() }
        _ = try await connection.connect(startSync: false)
        XCTAssertEqual(connection.status["workspaceId"] as? String, "shared")
        XCTAssertNotNil(connection.collaborationEngine)
        XCTAssertEqual(try LocalVaultSync.binding(root: root)?.workspaceId, "shared")
        XCTAssertEqual(try LocalVaultDocumentStore(root: root).list(), [])
    }

    @MainActor
    func testVerifiedFolderRestoresLocalEngineBeforeFailedDiscovery() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let onlineConfig = URLSessionConfiguration.ephemeral
        onlineConfig.protocolClasses = [CapabilityProtocol.self]
        let onlineSession = URLSession(configuration: onlineConfig)
        defer { onlineSession.invalidateAndCancel() }
        let online = testConnection(root: root, workspaceId: "shared", session: onlineSession,
            credentials: { (URL(string: "https://capability.test")!, "fixture") })
        _ = try await online.connect(startSync: false)
        online.stop()

        let offlineConfig = URLSessionConfiguration.ephemeral
        offlineConfig.protocolClasses = [OfflineDiscoveryProtocol.self]
        let offlineSession = URLSession(configuration: offlineConfig)
        defer { offlineSession.invalidateAndCancel() }
        let reopened = testConnection(root: root, workspaceId: "shared", session: offlineSession,
            credentials: { (URL(string: "https://capability.test")!, "fixture") })
        defer { reopened.stop() }
        XCTAssertNotNil(reopened.collaborationEngine, "The verified local journal must be ready before any network request")
        let anotherWorkspace = testConnection(root: root, workspaceId: "another", session: offlineSession,
            credentials: { (URL(string: "https://capability.test")!, "fixture") })
        defer { anotherWorkspace.stop() }
        XCTAssertNil(anotherWorkspace.collaborationEngine, "A different requested workspace must not inherit this journal")
        do {
            _ = try await reopened.connect(startSync: false)
            XCTFail("Discovery should fail in this fixture")
        } catch {
            XCTAssertNotNil(reopened.collaborationEngine, "The verified local journal must be available before discovery")
        }
    }

    func testTransportCapabilityOnlyChangeAndExistingItemAbsence() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CapabilityProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPLocalVaultSyncTransport(origin: URL(string: "https://capability.test")!, workspaceId: "workspace", token: "fixture", session: session)
        _ = try await transport.manifest()
        let initial = await transport.canWrite(itemId: "new", path: "Notes/New.textpack", existing: false)
        XCTAssertFalse(initial)
        let changed = try await transport.waitForChange()
        XCTAssertTrue(changed, "An empty workspace permission change must invalidate the listing")
        let newAllowed = await transport.canWrite(itemId: "new", path: "Notes/New.textpack", existing: false)
        let knownDenied = await transport.canWrite(itemId: "known", path: "Notes/Old.textpack", existing: true)
        XCTAssertTrue(newAllowed)
        XCTAssertFalse(knownDenied, "A hidden known file is not a new upload")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://capability.test")!, workspaceId: "workspace")
        var capability = await transport.capabilities()
        capability.knownPaths.insert("Notes/Hidden.textpack")
        try LocalVaultCapabilityCache.write(capability, root: root, binding: binding)
        let restored = try XCTUnwrap(LocalVaultCapabilityCache.read(root: root, binding: binding))
        XCTAssertTrue(restored.canEdit(path: "Notes/Offline new.textpack"))
        XCTAssertFalse(restored.canEdit(path: "Notes/Hidden.textpack"))
        let foreign = try LocalVaultSyncBinding(origin: URL(string: "https://capability.test")!, workspaceId: "other")
        XCTAssertNil(try LocalVaultCapabilityCache.read(root: root, binding: foreign))
        _ = try await transport.manifest() // Revocation replaces last-known permissions.
        try LocalVaultCapabilityCache.write(await transport.capabilities(), root: root, binding: binding)
        XCTAssertFalse(try XCTUnwrap(LocalVaultCapabilityCache.read(root: root, binding: binding)).canEdit(path: "Notes/Offline new.textpack"))

    }

    func testCapabilityCacheCannotPassWritePermissionsToAnotherAccount() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        let permissions = try JSONDecoder().decode(LocalVaultSyncCapabilities.self, from: Data(#"{"fullAccess":true,"canCreateContent":true,"writableFolders":[],"writableItems":[],"knownPaths":[],"writablePaths":[]}"#.utf8))
        try LocalVaultCapabilityCache.write(permissions, root: root, binding: binding, accountId: "account-a")
        XCTAssertEqual(try LocalVaultCapabilityCache.read(root: root, binding: binding, accountId: "account-a"), permissions)
        XCTAssertNil(try LocalVaultCapabilityCache.read(root: root, binding: binding, accountId: "account-b"))
        XCTAssertNil(try LocalVaultCapabilityCache.read(root: root, binding: binding))
        try LocalVaultCapabilityCache.write(permissions, root: root, binding: binding)
        XCTAssertNil(try LocalVaultCapabilityCache.read(root: root, binding: binding, accountId: "account-a"))
        let target = LocalVaultDeviceState.directory(root: root).appendingPathComponent("workspace-capabilities.json")
        var future = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: target)) as? [String: Any]); future["version"] = 999
        let retained = try JSONSerialization.data(withJSONObject: future); try retained.write(to: target, options: .atomic)
        XCTAssertThrowsError(try LocalVaultCapabilityCache.read(root: root, binding: binding))
        XCTAssertEqual(try Data(contentsOf: target), retained)
    }

    @MainActor
    func testCredentialRefreshKeepsSyncActorAndUsesNewToken() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        var token = "fixture-before"
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        let connection = testConnection(root: root, session: session,
            verifiedCredentials: { LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: token, accountId: "account-a") })
        defer { connection.stop() }
        _ = try await connection.connect()
        let engine = try XCTUnwrap(connection.collaborationEngine)
        token = "fixture-after"
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-after")
        let refreshed = expectation(description: "credentials refreshed")
        connection.onChange = { status, _ in
            if status["connecting"] as? Bool == false { refreshed.fulfill() }
        }
        connection.credentialsChanged()
        await fulfillment(of: [refreshed], timeout: 3)
        connection.onChange = nil
        XCTAssertTrue(connection.collaborationEngine === engine, "Credential renewal must preserve active shared editing sessions")
        // The real transport rejects the old token after discovery of the new
        // token. A successful manifest proves the existing actor was updated.
        let report = try await engine.sync()
        XCTAssertTrue(report.errors.isEmpty, report.errors.joined(separator: ", "))
    }

    @MainActor
    func testReplacementAccountCannotRetokenExistingSyncActor() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [CredentialRefreshProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        CredentialRefreshProtocol.setExpectedToken("Bearer fixture-before")
        var credential = LocalVaultAccountCredential(origin: URL(string: "https://texttext.test")!, token: "fixture-before", accountId: "account-a")
        let connection = testConnection(root: root, session: session, verifiedCredentials: { credential })
        defer { connection.stop() }
        _ = try await connection.connect(startSync: false)
        let engine = try XCTUnwrap(connection.collaborationEngine)
        let stateURL = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync/state.json")
        let saved = try Data(contentsOf: stateURL)
        credential = LocalVaultAccountCredential(origin: credential.origin, token: "fixture-other", accountId: "account-b")
        connection.credentialsChanged()
        XCTAssertNil(connection.collaborationEngine)
        XCTAssertNil(connection.capabilities, "Another account cannot inherit cached write permissions")
        XCTAssertFalse(connection.status["onlineReady"] as? Bool ?? true)
        do { _ = try await connection.connect(startSync: false); XCTFail("Replacement acquired the retained actor") }
        catch { XCTAssertTrue(error.localizedDescription.contains("original account")) }
        XCTAssertEqual(try Data(contentsOf: stateURL), saved)
        credential = LocalVaultAccountCredential(origin: credential.origin, token: "fixture-before", accountId: "account-a")
        _ = try await connection.connect(startSync: false)
        XCTAssertNotNil(connection.collaborationEngine)
        XCTAssertEqual(connection.collaborationEngine?.accountId, engine.accountId)
    }

    @MainActor
    func testSuccessfulIdleWatchClearsOnlyWatchFailureOnce() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let connection = testConnection(root: root, credentials: { nil })
        let retry = "Changes are saved on this Mac. The web connection will retry."
        var notices: [String?] = []
        connection.onChange = { status, changed in
            XCTAssertFalse(changed)
            notices.append(status["message"] as? String)
        }

        connection.watchDidFail()
        connection.watchDidFail()
        XCTAssertEqual(connection.message, retry)
        XCTAssertEqual(notices, [retry])
        connection.watchDidSucceed() // A 304 unchanged wait is still a successful connection.
        connection.watchDidSucceed()
        XCTAssertNil(connection.message)
        XCTAssertEqual(notices, [retry, nil])

        connection.recordSyncMessage("A sync error")
        connection.watchDidFail()
        connection.watchDidSucceed()
        XCTAssertEqual(connection.message, "A sync error")
        XCTAssertEqual(notices.count, 2)
        connection.recordSyncMessage("Conflicting edits were kept in recovery copies.")
        connection.watchDidSucceed()
        XCTAssertEqual(connection.message, "Conflicting edits were kept in recovery copies.")
        connection.recordSyncMessage(retry) // The sync failure can use the same copy.
        connection.watchDidSucceed()
        XCTAssertEqual(connection.message, retry)
        XCTAssertEqual(notices.count, 2)

        connection.recordSyncMessage(nil)
        connection.watchDidFail()
        connection.watchDidSucceed()
        XCTAssertEqual(notices, [retry, nil, retry, nil])
    }
}

private final class CredentialRefreshProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var expectedToken = "Bearer fixture-before"
    static func setExpectedToken(_ value: String) {
        lock.lock(); expectedToken = value; lock.unlock()
    }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "texttext.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let token = request.value(forHTTPHeaderField: "Authorization")
        let discovery = request.url?.path == "/api/vault"
        Self.lock.lock()
        let authorized = token == Self.expectedToken
        Self.lock.unlock()
        if request.url?.query?.contains("wait=") == true {
            client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: authorized ? 200 : 401, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((discovery ? "{\"workspaceId\":\"workspace\"}" : "{\"items\":[]}").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class CapabilityProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "capability.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let writable = request.url?.query?.contains("wait=") == true
        let body = "{\"items\":[],\"fullAccess\":true,\"canCreateContent\":\(writable ? "true" : "false"),\"writableFolders\":[]}"
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class OfflineDiscoveryProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "capability.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
    override func stopLoading() {}
}

private final class NotificationProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var requests = 0
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "notification.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); Self.requests += 1; let writable = Self.requests > 2; Self.lock.unlock()
        let body = "{\"items\":[],\"fullAccess\":true,\"canCreateContent\":\(writable ? "true" : "false"),\"writableFolders\":[]}"
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class AdoptionReviewProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "review.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path
        let authorized = request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture" && request.value(forHTTPHeaderField: "X-TextText-Account") == "account-a"
        let status = !authorized || (path.contains("/denied/") && path.hasSuffix("/items")) ? 403 : 200
        let body: [String: Any]
        if path.hasSuffix("/account") { body = ["accountId": path.contains("/foreign/") ? "account-b" : "account-a", "email": path.contains("/bademail/") ? "bad\nemail" : "fixture@example.test"] }
        else { body = path.contains("/malformed/") ? ["unexpected": []] : ["items": []] }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class AuthScheduleProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var requests = 0
    nonisolated(unsafe) private static var rejectedWatch = false
    static func reset() { lock.lock(); requests = 0; rejectedWatch = false; lock.unlock() }
    static func rejectWatch() { lock.lock(); rejectedWatch = true; lock.unlock() }
    static var count: Int { lock.lock(); defer { lock.unlock() }; return requests }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "schedule.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); Self.requests += 1; let rejectWatch = Self.rejectedWatch; Self.lock.unlock()
        let isWatch = request.url?.query?.contains("wait=") == true
        if isWatch && !rejectWatch {
            client?.urlProtocol(self, didFailWithError: URLError(.timedOut)); return
        }
        let authorized = request.value(forHTTPHeaderField: "Authorization") == "Bearer renewed" && !(isWatch && rejectWatch)
        let body = request.url?.path == "/api/vault" ? "{\"workspaceId\":\"workspace\"}" : "{\"items\":[]}"
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: authorized ? 200 : 401, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor
private final class ControlledSyncPass {
    private(set) var count = 0
    private var pending: [Int: CheckedContinuation<LocalVaultSyncReport, Error>] = [:]
    func run() async throws -> LocalVaultSyncReport {
        count += 1; let id = count
        // Deliberately ignores cancellation until released, modeling a late I/O completion.
        return try await withCheckedThrowingContinuation { pending[id] = $0 }
    }
    func release(_ id: Int, error: Error? = nil) {
        guard let continuation = pending.removeValue(forKey: id) else { return }
        if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: LocalVaultSyncReport()) }
    }
    func releaseAll() { for id in Array(pending.keys) { release(id, error: CancellationError()) } }
    func waitFor(_ expected: Int) async throws {
        let deadline = Date().addingTimeInterval(5)
        while count < expected && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        guard count >= expected else { throw LocalVaultSyncFailure.busy }
    }
}
