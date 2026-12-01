import XCTest
import TextTextFileProviderKit
import TextTextWorkspaceCore
@testable import TextTextApp

/// The two editions must land on the same bytes. These pin the resolution order
/// and the one-time carry-forward, both of which decide whether installing the
/// same app a different way signs you out.
final class StateStoreLocationTests: XCTestCase {
    private var root: URL!
    private var fixtureFileManager: StateStoreTestFileManager!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("statestore-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        fixtureFileManager = StateStoreTestFileManager(root: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testCredentialIdentityUpgradePreservesLegacySignInAndRoundTrips() throws {
        let encoder = JSONEncoder(), decoder = JSONDecoder()
        let legacy = Credentials(token: "fixture", serverOrigin: "https://texttext.test", tokenName: "Saved", linkedAt: Date(timeIntervalSince1970: 42))
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoder.encode(legacy)) as? [String: Any])
        object.removeValue(forKey: "accountId")
        var upgraded = try decoder.decode(Credentials.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(upgraded.accountId)
        XCTAssertEqual(upgraded.token, legacy.token)
        XCTAssertEqual(upgraded.linkedAt, legacy.linkedAt)
        upgraded.accountId = "account-a"
        let restored = try decoder.decode(Credentials.self, from: encoder.encode(upgraded))
        XCTAssertEqual(restored.accountId, "account-a")
        XCTAssertEqual(restored.token, legacy.token)
        XCTAssertEqual(restored.serverOrigin, legacy.serverOrigin)
        XCTAssertEqual(restored.tokenName, legacy.tokenName)
    }

    func testLateIdentityAndWorkspaceResponsesCannotReplaceANewerSignIn() throws {
        let store = StateStore(fileManager: fixtureFileManager, groupContainer: try makeContainer(), cliCredentialsURL: nil)
        let a = Credentials(token: "fixture-a", serverOrigin: "https://texttext.test", tokenName: "A", linkedAt: Date(timeIntervalSince1970: 42))
        let b = Credentials(token: "fixture-b", serverOrigin: "https://texttext.test", tokenName: "B", linkedAt: Date(timeIntervalSince1970: 43))
        store.saveCredentials(a)
        XCTAssertTrue(store.cacheVerifiedAccountId("account-a", for: a))
        XCTAssertEqual(store.loadCredentials()?.accountId, "account-a")
        XCTAssertFalse(store.cacheVerifiedAccountId("account-b", for: a))
        store.saveCredentials(b)
        XCTAssertFalse(store.cacheVerifiedAccountId("account-a", for: a))
        XCTAssertFalse(store.cacheWorkspace(Data("old workspace".utf8), for: a))
        XCTAssertEqual(store.loadCredentials()?.token, "fixture-b")
        XCTAssertNil(store.loadCredentials()?.accountId)
        store.deleteCredentials()
        XCTAssertFalse(store.cacheVerifiedAccountId("account-b", for: b))
        XCTAssertFalse(store.cacheWorkspace(Data("late workspace".utf8), for: b))
        XCTAssertNil(store.loadCredentials())
    }

    private func makeContainer() throws -> URL {
        let container = root.appendingPathComponent("Group Containers/52WM463HR2.group.app.texttext",
                                                    isDirectory: true)
        try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
        return container
    }

    func testUsesGroupContainerWhenOneExists() throws {
        let container = try makeContainer()
        let store = StateStore(fileManager: fixtureFileManager, groupContainer: container, cliCredentialsURL: nil)
        XCTAssertEqual(store.baseDir, container.appendingPathComponent("TextText", isDirectory: true))
    }

    func testFallsBackToApplicationSupportWithoutAContainer() {
        let store = StateStore(fileManager: fixtureFileManager, groupContainer: nil, cliCredentialsURL: nil)
        XCTAssertEqual(store.baseDir, StateStore.legacyBaseDir(fileManager: fixtureFileManager))
    }

    func testEnvironmentOverrideStillWins() throws {
        let container = try makeContainer()
        let override = root.appendingPathComponent("explicit", isDirectory: true)
        let previous = ProcessInfo.processInfo.environment["TEXTTEXT_STATE_DIR"]
        setenv("TEXTTEXT_STATE_DIR", override.path, 1)
        defer {
            if let previous { setenv("TEXTTEXT_STATE_DIR", previous, 1) }
            else { unsetenv("TEXTTEXT_STATE_DIR") }
        }
        let store = StateStore(fileManager: fixtureFileManager, groupContainer: container, cliCredentialsURL: nil)
        XCTAssertEqual(store.baseDir.standardizedFileURL, override.standardizedFileURL)
        XCTAssertEqual(store.legacyCaptureBaseDirs, [store.baseDir])
    }

    func testConstructorMigratesOwnedLegacyCredentialsAndCacheWithoutOverwritingNewerState() throws {
        let fm = try XCTUnwrap(fixtureFileManager)
        let legacy = StateStore.legacyBaseDir(fileManager: fm)
        try fm.createDirectory(at: legacy, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let credential = Credentials(token: "fixture", serverOrigin: "https://texttext.test",
            tokenName: "Owned fixture", linkedAt: Date(timeIntervalSince1970: 42))
        let credentialBytes = try encoder.encode(credential)
        let cacheBytes = Data("owned workspace cache".utf8)
        let sources = ["credentials.json": credentialBytes, "account.json": cacheBytes]
        for (name, bytes) in sources { try bytes.write(to: legacy.appendingPathComponent(name)) }
        try fm.setAttributes([.posixPermissions: 0o644],
            ofItemAtPath: legacy.appendingPathComponent("credentials.json").path)
        let queriesBefore = fm.applicationSupportQueryCount
        let container = try makeContainer()
        let store = StateStore(fileManager: fm, groupContainer: container, cliCredentialsURL: nil, stateOrigin: nil)
        XCTAssertGreaterThan(fm.applicationSupportQueryCount, queriesBefore)
        XCTAssertEqual(store.baseDir, container.appendingPathComponent("TextText", isDirectory: true))
        XCTAssertEqual(store.loadCredentials()?.token, credential.token)
        for (name, bytes) in sources {
            XCTAssertEqual(try Data(contentsOf: legacy.appendingPathComponent(name)), bytes)
            XCTAssertEqual(try Data(contentsOf: store.baseDir.appendingPathComponent(name)), bytes)
        }
        let mode = try fm.attributesOfItem(atPath: store.credentialsURL.path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(mode?.int16Value, 0o600)
        let sourceMode = try fm.attributesOfItem(atPath: legacy.appendingPathComponent("credentials.json").path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(sourceMode?.int16Value, 0o644)

        let newerCredential = Credentials(token: "newer-fixture", serverOrigin: credential.serverOrigin,
            tokenName: "Newer fixture", linkedAt: Date(timeIntervalSince1970: 43))
        let newerBytes = try encoder.encode(newerCredential), newerCache = Data("newer cache".utf8)
        try newerBytes.write(to: store.credentialsURL)
        try newerCache.write(to: store.accountURL)
        let reopened = StateStore(fileManager: fm, groupContainer: container, cliCredentialsURL: nil, stateOrigin: nil)
        XCTAssertEqual(reopened.loadCredentials()?.token, newerCredential.token)
        XCTAssertEqual(try Data(contentsOf: reopened.accountURL), newerCache)
        for (name, bytes) in sources { XCTAssertEqual(try Data(contentsOf: legacy.appendingPathComponent(name)), bytes) }
    }

    func testOccupiedGroupKeepsTheCompleteVerifiedLegacyProfileAcrossSignOut() throws {
        let fm = try XCTUnwrap(fixtureFileManager)
        let fixture = try makeLegacyJournal()
        let container = try makeContainer()
        let group = container.appendingPathComponent("TextText", isDirectory: true)
        let otherJournal = group.appendingPathComponent("VaultDeviceState/another-root/sync/state.json")
        try fm.createDirectory(at: otherJournal.deletingLastPathComponent(), withIntermediateDirectories: true)
        let groupCredentials = group.appendingPathComponent("credentials.json")
        let occupiedCredential = try credentialBytes(token: "older-group", account: "account-b")
        try occupiedCredential.write(to: groupCredentials)
        try Data("unrelated recovery".utf8).write(to: otherJournal)

        let legacyCredentials = fixture.base.appendingPathComponent("credentials.json")
        let originalCredential = try Data(contentsOf: legacyCredentials)
        let originalConfig = try Data(contentsOf: fixture.base.appendingPathComponent("vault.json"))
        let store = StateStore(fileManager: fm, groupContainer: container, cliCredentialsURL: legacyCredentials, stateOrigin: nil)
        XCTAssertEqual(store.baseDir, fixture.base)
        XCTAssertEqual(store.loadCredentials()?.token, "active-legacy")
        XCTAssertEqual(try Data(contentsOf: legacyCredentials), originalCredential)
        XCTAssertEqual(try Data(contentsOf: fixture.base.appendingPathComponent("vault.json")), originalConfig)
        XCTAssertEqual(try Data(contentsOf: fixture.journal), fixture.contents)
        XCTAssertFalse(fm.fileExists(atPath: LocalVaultDeviceState.directory(root: fixture.workspace, base: group).path))

        store.deleteCredentials()
        let signedOut = StateStore(fileManager: fm, groupContainer: container, cliCredentialsURL: legacyCredentials, stateOrigin: nil)
        XCTAssertEqual(signedOut.baseDir, fixture.base)
        XCTAssertNil(signedOut.loadCredentials())
        XCTAssertFalse(fm.fileExists(atPath: legacyCredentials.path))
        XCTAssertEqual(try Data(contentsOf: groupCredentials), occupiedCredential)
        XCTAssertEqual(try Data(contentsOf: otherJournal), Data("unrelated recovery".utf8))
        XCTAssertEqual(try Data(contentsOf: fixture.journal), fixture.contents)
    }

    func testVerifiedLegacyJournalIsCopiedIntoAGenuinelyNewGroup() throws {
        let fixture = try makeLegacyJournal()
        let container = try makeContainer()
        let group = container.appendingPathComponent("TextText", isDirectory: true)
        let store = StateStore(fileManager: fixtureFileManager, groupContainer: container, cliCredentialsURL: nil, stateOrigin: nil)
        XCTAssertEqual(store.baseDir, group)
        XCTAssertEqual(store.loadCredentials()?.token, "active-legacy")
        let copied = LocalVaultDeviceState.directory(root: fixture.workspace, base: group).appendingPathComponent("sync/state.json")
        XCTAssertEqual(try Data(contentsOf: copied), fixture.contents)
        XCTAssertEqual(try Data(contentsOf: fixture.journal), fixture.contents)
    }

    func testMismatchedLegacyCredentialDoesNotSelectItsJournalOverExistingGroup() throws {
        let fixture = try makeLegacyJournal()
        try credentialBytes(token: "unmatched", account: "account-c").write(to: fixture.base.appendingPathComponent("credentials.json"))
        let container = try makeContainer()
        let group = container.appendingPathComponent("TextText", isDirectory: true)
        try FileManager.default.createDirectory(at: group, withIntermediateDirectories: true)
        let current = try credentialBytes(token: "group", account: "account-b")
        try current.write(to: group.appendingPathComponent("credentials.json"))
        let store = StateStore(fileManager: fixtureFileManager, groupContainer: container, cliCredentialsURL: nil, stateOrigin: nil)
        XCTAssertEqual(store.baseDir, group)
        XCTAssertEqual(store.loadCredentials()?.token, "group")
        XCTAssertEqual(try Data(contentsOf: fixture.journal), fixture.contents)
    }

    private func makeLegacyJournal() throws -> (base: URL, workspace: URL, journal: URL, contents: Data) {
        let fm = try XCTUnwrap(fixtureFileManager)
        let base = StateStore.legacyBaseDir(fileManager: fm)
        let workspace = root.appendingPathComponent("Linked workspace", isDirectory: true)
        let state = LocalVaultDeviceState.directory(root: workspace, base: base)
        let journal = state.appendingPathComponent("sync/state.json")
        try fm.createDirectory(at: workspace, withIntermediateDirectories: true)
        try fm.createDirectory(at: journal.deletingLastPathComponent(), withIntermediateDirectories: true)
        let origin = try XCTUnwrap(URL(string: "https://texttext.test"))
        let binding = try LocalVaultSyncBinding(origin: origin, workspaceId: "workspace-a")
        try PortableWorkspaceBinding.bindVerified(root: workspace, binding: binding)
        let bindingObject = try JSONSerialization.jsonObject(with: JSONEncoder().encode(binding))
        let owner = try JSONSerialization.data(withJSONObject: [
            "version": 2, "binding": bindingObject, "accountId": "account-a", "rootHash": state.lastPathComponent,
        ])
        try owner.write(to: state.appendingPathComponent(LocalVaultAccountRootOwnership.fileName))
        let contents = try JSONSerialization.data(withJSONObject: [
            "version": 1, "binding": bindingObject, "accountId": "account-a", "outbox": ["draft": "keep"],
        ])
        try contents.write(to: journal)
        let config = LocalVaultConfiguration(rootPath: workspace.path, bookmarkData: nil)
        try JSONEncoder().encode(config).write(to: base.appendingPathComponent("vault.json"))
        try credentialBytes(token: "active-legacy", account: "account-a").write(to: base.appendingPathComponent("credentials.json"))
        return (base, workspace, journal, contents)
    }

    private func credentialBytes(token: String, account: String) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return try encoder.encode(Credentials(token: token, serverOrigin: "https://texttext.test",
            tokenName: "Fixture", linkedAt: Date(timeIntervalSince1970: 42), accountId: account))
    }

    func testCarriesLegacyStateForwardOnce() throws {
        let container = try makeContainer()
        let legacy = StateStore.legacyBaseDir(fileManager: fixtureFileManager)
        let fm = FileManager.default

        // Exercise the copy API with a separate owned source; constructor tests
        // above use the fixture's isolated Application Support legacy directory.
        let source = root.appendingPathComponent("legacy", isDirectory: true)
        try fm.createDirectory(at: source, withIntermediateDirectories: true)
        try Data(#"{"token":"t"}"#.utf8)
            .write(to: source.appendingPathComponent("credentials.json"))
        try Data(#"{"blog":{}}"#.utf8)
            .write(to: source.appendingPathComponent("account.json"))

        let destination = container.appendingPathComponent("TextText", isDirectory: true)
        try fm.createDirectory(at: destination, withIntermediateDirectories: true)
        StateStore.adoptLegacyStateForTesting(from: source, into: destination)

        XCTAssertTrue(fm.fileExists(atPath: destination.appendingPathComponent("credentials.json").path))
        XCTAssertTrue(fm.fileExists(atPath: destination.appendingPathComponent("account.json").path))
        XCTAssertNotEqual(destination, legacy, "the container must not be the legacy path")

        // The legacy copy stays put, so a rollback still has its state.
        XCTAssertTrue(fm.fileExists(atPath: source.appendingPathComponent("credentials.json").path))
    }

    func testExistingContainerStateIsNeverOverwritten() throws {
        let fm = FileManager.default
        let source = root.appendingPathComponent("legacy", isDirectory: true)
        let destination = root.appendingPathComponent("container/TextText", isDirectory: true)
        try fm.createDirectory(at: source, withIntermediateDirectories: true)
        try fm.createDirectory(at: destination, withIntermediateDirectories: true)
        try Data(#"{"token":"stale"}"#.utf8)
            .write(to: source.appendingPathComponent("credentials.json"))
        try Data(#"{"token":"current"}"#.utf8)
            .write(to: destination.appendingPathComponent("credentials.json"))

        StateStore.adoptLegacyStateForTesting(from: source, into: destination)

        let kept = try String(contentsOf: destination.appendingPathComponent("credentials.json"),
                              encoding: .utf8)
        XCTAssertEqual(kept, #"{"token":"current"}"#)
    }

    func testObsoleteIndexAndTrashBytesRemainUntouched() throws {
        let container = try makeContainer()
        let state = container.appendingPathComponent("TextText", isDirectory: true)
        let trash = state.appendingPathComponent("trash", isDirectory: true)
        try FileManager.default.createDirectory(
            at: trash, withIntermediateDirectories: true)
        let indexURL = state.appendingPathComponent("index.json")
        let trashedURL = trash.appendingPathComponent("recovered.md")
        let indexBytes = Data("retired-index-bytes".utf8)
        let trashedBytes = Data("preserved document".utf8)
        try indexBytes.write(to: indexURL)
        try trashedBytes.write(to: trashedURL)

        let store = StateStore(fileManager: fixtureFileManager, groupContainer: container, cliCredentialsURL: nil)
        store.deleteCredentials()

        XCTAssertEqual(try Data(contentsOf: indexURL), indexBytes)
        XCTAssertEqual(try Data(contentsOf: trashedURL), trashedBytes)
    }

    func testCredentialsStayPrivateAfterTheCarryForward() throws {
        let fm = FileManager.default
        let source = root.appendingPathComponent("legacy", isDirectory: true)
        let destination = root.appendingPathComponent("container/TextText", isDirectory: true)
        try fm.createDirectory(at: source, withIntermediateDirectories: true)
        try fm.createDirectory(at: destination, withIntermediateDirectories: true)
        let credentials = source.appendingPathComponent("credentials.json")
        try Data(#"{"token":"t"}"#.utf8).write(to: credentials)
        try fm.setAttributes([.posixPermissions: 0o644], ofItemAtPath: credentials.path)

        StateStore.adoptLegacyStateForTesting(from: source, into: destination)

        let mode = try fm.attributesOfItem(
            atPath: destination.appendingPathComponent("credentials.json").path
        )[.posixPermissions] as? NSNumber
        XCTAssertEqual(mode?.int16Value, 0o600)
    }

    func testStandaloneCredentialSaveCreatesPrivateCLIHandshake() throws {
        let container = try makeContainer()
        let cliCredential = root.appendingPathComponent(
            "Application Support/TextText/credentials.json")
        let store = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: container,
            cliCredentialsURL: cliCredential
        )
        let credential = Credentials(
            token: "wsk_first",
            serverOrigin: "https://texttext.app",
            tokenName: "Mac",
            linkedAt: Date(timeIntervalSince1970: 1)
        )

        store.saveCredentials(credential)

        let loaded = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: cliCredential))
                as? [String: Any]
        )
        XCTAssertEqual(loaded["token"] as? String, "wsk_first")
        XCTAssertEqual(loaded["serverOrigin"] as? String, "https://texttext.app")
        let fileMode = try FileManager.default.attributesOfItem(atPath: cliCredential.path)[
            .posixPermissions
        ] as? NSNumber
        let directoryMode = try FileManager.default.attributesOfItem(
            atPath: cliCredential.deletingLastPathComponent().path
        )[.posixPermissions] as? NSNumber
        XCTAssertEqual(fileMode?.int16Value, 0o600)
        XCTAssertEqual(directoryMode?.int16Value, 0o700)
    }

    func testRelinkRefreshesCLIHandshakeAndSignOutRemovesIt() throws {
        let container = try makeContainer()
        let cliCredential = root.appendingPathComponent(
            "Application Support/TextText/credentials.json")
        let store = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: container,
            cliCredentialsURL: cliCredential
        )

        store.saveCredentials(Credentials(
            token: "wsk_old",
            serverOrigin: "https://texttext.app",
            tokenName: "Mac",
            linkedAt: Date(timeIntervalSince1970: 1)
        ))
        store.saveCredentials(Credentials(
            token: "wsk_new",
            serverOrigin: "https://texttext.app",
            tokenName: "Mac",
            linkedAt: Date(timeIntervalSince1970: 2)
        ))

        let loaded = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: cliCredential))
                as? [String: Any]
        )
        XCTAssertEqual(loaded["token"] as? String, "wsk_new")

        store.deleteCredentials()

        XCTAssertFalse(FileManager.default.fileExists(atPath: cliCredential.path))
        XCTAssertNil(store.loadCredentials())
    }

    func testLoadingExistingGroupCredentialCreatesMissingCLIHandshake() throws {
        let container = try makeContainer()
        let cliCredential = root.appendingPathComponent(
            "Application Support/TextText/credentials.json")
        let store = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: container,
            cliCredentialsURL: cliCredential
        )
        store.saveCredentials(Credentials(
            token: "wsk_current",
            serverOrigin: "https://texttext.app",
            tokenName: "Mac",
            linkedAt: Date(timeIntervalSince1970: 3)
        ))
        try FileManager.default.removeItem(at: cliCredential)

        XCTAssertEqual(store.loadCredentials()?.token, "wsk_current")

        let handedOff = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: cliCredential))
                as? [String: Any]
        )
        XCTAssertEqual(handedOff["token"] as? String, "wsk_current")
    }

    func testLoadingExistingGroupCredentialRefreshesStaleCLIHandshake() throws {
        let container = try makeContainer()
        let cliCredential = root.appendingPathComponent(
            "Application Support/TextText/credentials.json")
        let store = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: container,
            cliCredentialsURL: cliCredential
        )
        store.saveCredentials(Credentials(
            token: "wsk_current",
            serverOrigin: "https://texttext.app",
            tokenName: "Mac",
            linkedAt: Date(timeIntervalSince1970: 4)
        ))
        try Data(#"{"token":"wsk_stale"}"#.utf8).write(to: cliCredential, options: .atomic)

        XCTAssertEqual(store.loadCredentials()?.token, "wsk_current")

        let handedOff = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: cliCredential))
                as? [String: Any]
        )
        XCTAssertEqual(handedOff["token"] as? String, "wsk_current")
    }

    func testLoadingIsolatedCredentialDoesNotCreateCLIHandshake() throws {
        let container = try makeContainer()
        let wouldBeHandshake = root.appendingPathComponent(
            "Application Support/TextText/credentials.json")
        let store = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: container,
            cliCredentialsURL: nil
        )
        store.saveCredentials(Credentials(
            token: "wsk_isolated",
            serverOrigin: "https://texttext.app",
            tokenName: "Test",
            linkedAt: Date(timeIntervalSince1970: 5)
        ))

        XCTAssertEqual(store.loadCredentials()?.token, "wsk_isolated")
        XCTAssertFalse(FileManager.default.fileExists(atPath: wouldBeHandshake.path))
    }

    func testLocalBuildDoesNotReuseOrDeleteProductionSignIn() throws {
        let container = try makeContainer()
        let production = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: container,
            cliCredentialsURL: nil,
            stateOrigin: URL(string: "https://texttext.app")
        )
        production.saveCredentials(Credentials(
            token: "wsk_production",
            serverOrigin: "https://texttext.app",
            tokenName: "Mac",
            linkedAt: Date(timeIntervalSince1970: 1)
        ))
        production.cacheWorkspace(Data("production cache".utf8))

        let local = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: container,
            cliCredentialsURL: nil,
            stateOrigin: URL(string: "http://localhost:3000")
        )
        XCTAssertNotEqual(local.credentialsURL, production.credentialsURL)
        XCTAssertNotEqual(local.accountURL, production.accountURL)
        XCTAssertEqual(production.deviceStateBaseDir, production.baseDir)
        XCTAssertNotEqual(local.deviceStateBaseDir, production.deviceStateBaseDir)
        let workspace = root.appendingPathComponent("workspace", isDirectory: true)
        XCTAssertNotEqual(
            LocalVaultDeviceState.directory(root: workspace, base: local.deviceStateBaseDir),
            LocalVaultDeviceState.directory(root: workspace, base: production.deviceStateBaseDir)
        )
        let reopenedLocal = StateStore(fileManager: fixtureFileManager, groupContainer: container,
            cliCredentialsURL: nil, stateOrigin: URL(string: "http://localhost:3000"))
        let otherPort = StateStore(fileManager: fixtureFileManager, groupContainer: container,
            cliCredentialsURL: nil, stateOrigin: URL(string: "http://localhost:3001"))
        XCTAssertEqual(reopenedLocal.deviceStateBaseDir, local.deviceStateBaseDir)
        XCTAssertNotEqual(otherPort.deviceStateBaseDir, local.deviceStateBaseDir)
        XCTAssertNil(local.loadCredentials())
        XCTAssertNil(local.cachedWorkspace())

        local.saveCredentials(Credentials(
            token: "wsk_local",
            serverOrigin: "http://localhost:3000",
            tokenName: "Local",
            linkedAt: Date(timeIntervalSince1970: 2)
        ))
        XCTAssertEqual(local.loadCredentials()?.token, "wsk_local")
        local.deleteCredentials()

        XCTAssertEqual(production.loadCredentials()?.token, "wsk_production")
        XCTAssertEqual(try Data(contentsOf: production.accountURL), Data("production cache".utf8))
    }

    func testLocalBuildRejectsCredentialForAnotherOrigin() throws {
        let local = StateStore(
            fileManager: fixtureFileManager,
            groupContainer: try makeContainer(),
            cliCredentialsURL: nil,
            stateOrigin: URL(string: "http://localhost:3000")
        )
        local.saveCredentials(Credentials(
            token: "wsk_other",
            serverOrigin: "https://texttext.app",
            tokenName: "Other",
            linkedAt: Date(timeIntervalSince1970: 1)
        ))
        XCTAssertNil(local.loadCredentials())
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.credentialsURL.path))
    }
}

/// The container choice is what actually decides whether the two editions share
/// state, and the failure is silent: each edition works fine on its own while
/// pointing at a different directory.
final class AppGroupContainerChoiceTests: XCTestCase {
    private let team = URL(fileURLWithPath: "/g/52WM463HR2.group.app.texttext", isDirectory: true)
    private let naive = URL(fileURLWithPath: "/g/group.app.texttext", isDirectory: true)

    func testSandboxedTrustsTheSystemContainer() {
        let chosen = AppGroupContainer.choose(
            systemContainer: team, isSandboxed: true,
            candidates: [team, naive], isUsable: { _ in true })
        XCTAssertEqual(chosen, team)
    }

    /// The regression this exists for: outside the sandbox the system hands back
    /// the naive path, and an empty leftover directory made it look real.
    func testUnsandboxedIgnoresTheNaiveSystemAnswer() {
        let chosen = AppGroupContainer.choose(
            systemContainer: naive, isSandboxed: false,
            candidates: [team, naive], isUsable: { _ in true })
        XCTAssertEqual(chosen, team, "both editions must land on the team-prefixed container")
    }

    func testUnsandboxedFallsBackWhenOnlyTheNaiveOneExists() {
        let chosen = AppGroupContainer.choose(
            systemContainer: naive, isSandboxed: false,
            candidates: [team, naive], isUsable: { $0 == self.naive })
        XCTAssertEqual(chosen, naive)
    }

    /// The 2026-08-16 regression: the team-prefixed container exists from an
    /// older install, but this edition cannot write to it, and choosing it
    /// silently swallowed every save. Existence is not usability.
    func testUnsandboxedSkipsAContainerItCannotWriteTo() {
        let chosen = AppGroupContainer.choose(
            systemContainer: naive, isSandboxed: false,
            candidates: [team, naive], isUsable: { $0 != self.team })
        XCTAssertEqual(chosen, naive)
    }

    /// And when neither can be written to, nil, so StateStore falls back to
    /// Application Support rather than writing into a hole.
    func testUnsandboxedReturnsNilWhenNothingIsWritable() {
        XCTAssertNil(AppGroupContainer.choose(
            systemContainer: naive, isSandboxed: false,
            candidates: [team, naive], isUsable: { _ in false }))
    }

    func testNoContainerAtAll() {
        XCTAssertNil(AppGroupContainer.choose(
            systemContainer: naive, isSandboxed: false,
            candidates: [team, naive], isUsable: { _ in false }))
        XCTAssertNil(AppGroupContainer.choose(
            systemContainer: nil, isSandboxed: true,
            candidates: [], isUsable: { _ in true }))
    }
}
