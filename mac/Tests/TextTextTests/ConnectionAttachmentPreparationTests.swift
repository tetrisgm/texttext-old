import XCTest
import TextTextSyncTestSupport
import TextTextFileProviderKit
@testable import TextTextApp

@MainActor
final class ConnectionAttachmentPreparationTests: XCTestCase {
    func testTwoPoolAttachmentsShareTheRealConnectionAndEngineUntilLastRelease() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: LocalVaultDeviceState.directory(root: root.standardizedFileURL.resolvingSymlinksInPath()))
            try? FileManager.default.removeItem(at: root)
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AttachmentDiscoveryProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        AttachmentDiscoveryProtocol.reset()
        let account = LocalVaultAccountCredential(origin: URL(string: "https://attachment.test")!, token: "fixture", accountId: "account-a")
        let scope = try WorkspaceAccountScope(account: account, legacyLifetime: UUID())
        let pool = WorkspaceConnectionPool(credentials: { account }, resources: .disabled) { configuration in
            LocalVaultConnectionController(root: configuration.root, workspaceId: configuration.workspaceId,
                session: session, verifiedCredentials: configuration.credentials,
                mirrorPolicyFactory: { binding, account in makeTestMirrorPolicy(workspaceId: binding.workspaceId, accountId: account.accountId) })
        }
        let first = try await pool.acquire(root: root, accountScope: scope)
        let second = try await pool.acquire(root: root, accountScope: scope)
        _ = try await first.prepareIfNeeded()
        let connection = try first.connection
        let engine = try XCTUnwrap(connection.collaborationEngine)
        XCTAssertTrue(try second.connection === connection)
        XCTAssertTrue(try second.connection.collaborationEngine === engine)
        await first.releaseAndWait()
        XCTAssertTrue(second.isCurrent)
        XCTAssertTrue(try second.connection.collaborationEngine === engine)
        _ = try await second.prepareIfNeeded()
        XCTAssertEqual(AttachmentDiscoveryProtocol.discoveryCount, 1)
        await second.releaseAndWait()
        XCTAssertNil(connection.collaborationEngine)
        XCTAssertFalse(second.isCurrent)
        await pool.retireAllAndWait()
    }
    func testExplicitPreparationVerifiesOnceWithoutStartingAnotherDiscovery() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: LocalVaultDeviceState.directory(root: root.standardizedFileURL.resolvingSymlinksInPath()))
            try? FileManager.default.removeItem(at: root)
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AttachmentDiscoveryProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        AttachmentDiscoveryProtocol.reset()
        let connection = LocalVaultConnectionController(root: root, session: session,
            verifiedCredentials: { .init(origin: URL(string: "https://attachment.test")!, token: "fixture", accountId: "account-a") },
            mirrorPolicyFactory: { binding, account in makeTestMirrorPolicy(workspaceId: binding.workspaceId, accountId: account.accountId) })
        let first = try await connection.prepareForAttachment()
        XCTAssertEqual(first["accountId"] as? String, "account-a")
        let engine = try XCTUnwrap(connection.collaborationEngine)
        _ = try await connection.prepareForAttachment()
        XCTAssertTrue(connection.collaborationEngine === engine)
        XCTAssertEqual(AttachmentDiscoveryProtocol.discoveryCount, 1)
        await connection.stopAndWait()
    }
    func testPreparedAttachmentJoinsAutomaticDiscoveryAndKeepsItsEngine() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: LocalVaultDeviceState.directory(root: root.standardizedFileURL.resolvingSymlinksInPath()))
            try? FileManager.default.removeItem(at: root)
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AttachmentDiscoveryProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        AttachmentDiscoveryProtocol.reset()
        let connection = LocalVaultConnectionController(root: root, session: session,
            verifiedCredentials: { .init(origin: URL(string: "https://attachment.test")!, token: "fixture", accountId: "account-a") },
            mirrorPolicyFactory: { binding, account in makeTestMirrorPolicy(workspaceId: binding.workspaceId, accountId: account.accountId) })
        connection.connectAutomatically()
        let status = try await connection.prepareForAttachment()
        XCTAssertEqual(status["workspaceId"] as? String, "workspace")
        let engine = try XCTUnwrap(connection.collaborationEngine)
        XCTAssertEqual(AttachmentDiscoveryProtocol.discoveryCount, 1)
        _ = try await connection.prepareForAttachment()
        XCTAssertTrue(connection.collaborationEngine === engine)
        XCTAssertEqual(AttachmentDiscoveryProtocol.discoveryCount, 1)
        await connection.stopAndWait()
        do { _ = try await connection.prepareForAttachment(); XCTFail("A retired owner accepted an attachment") }
        catch is CancellationError { }
    }
}

private final class AttachmentDiscoveryProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var discoveries = 0
    static func reset() { lock.lock(); discoveries = 0; lock.unlock() }
    static var discoveryCount: Int { lock.lock(); defer { lock.unlock() }; return discoveries }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "attachment.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if request.url?.query?.contains("wait=") == true { client?.urlProtocol(self, didFailWithError: URLError(.cancelled)); return }
        let discovery = request.url?.path == "/api/vault"
        if discovery { Self.lock.lock(); Self.discoveries += 1; Self.lock.unlock() }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((discovery ? "{\"workspaceId\":\"workspace\"}" : "{\"items\":[]}").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
