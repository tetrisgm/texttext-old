import Foundation
import TextTextFileProviderKit
import TextTextWorkspaceCore

/// All on-disk app state, partyparty-faithful:
///   <app group container>/TextText/           (0700)
///     credentials.json  (0600)  the linked token
///     account.json               cached workspace (offline reuse)
/// Local-origin builds use origin-suffixed credential and account filenames,
/// and a separate device-state directory, so a development build cannot adopt
/// a live token, cached workspace, or sync journal.
/// The group container is used because it is the one place both the Developer
/// ID and the Mac App Store editions can read; see AppGroupContainer. Without
/// one (a development build with the placeholder unsubstituted) this falls back
/// to ~/Library/Application Support/TextText, which is where every install kept
/// its state before the two editions were made to agree.
/// TEXTTEXT_STATE_DIR overrides the base dir (headless/CI isolation).
final class StateStore {
    private static let credentialLock = NSRecursiveLock()
    let baseDir: URL
    let legacyCaptureBaseDirs: [URL]
    private let cliCredentialsURL: URL?
    private let localOrigin: URL?
    private let localStateSuffix: String

    private let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        e.outputFormatting = [.prettyPrinted, .sortedKeys]
        return e
    }()
    private let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return d
    }()

    init(fileManager: FileManager = .default,
         groupContainer: URL? = AppGroupContainer.resolve(),
         cliCredentialsURL: URL? = StateStore.defaultCLICredentialsURL(),
         stateOrigin: URL? = StateStore.configuredLocalOrigin()) {
        let fm = fileManager
        let legacyDir = Self.legacyBaseDir(fileManager: fm)
        var migrateFromLegacy = false

        self.cliCredentialsURL = cliCredentialsURL
        self.localOrigin = Self.loopbackOrigin(stateOrigin)
        if let localOrigin {
            let host = localOrigin.host!.lowercased().replacingOccurrences(of: ":", with: "-")
                .replacingOccurrences(of: ".", with: "-")
            let port = localOrigin.port ?? (localOrigin.scheme == "https" ? 443 : 80)
            localStateSuffix = "-local-\(localOrigin.scheme!)-\(host)-\(port)"
        } else {
            localStateSuffix = ""
        }

        if let override = ProcessInfo.processInfo.environment["TEXTTEXT_STATE_DIR"], !override.isEmpty {
            baseDir = URL(fileURLWithPath: (override as NSString).expandingTildeInPath, isDirectory: true)
        } else if let groupContainer {
            let groupBase = groupContainer.appendingPathComponent("TextText", isDirectory: true)
            if localOrigin == nil, groupBase != legacyDir,
               Self.retainLegacyPlacement(from: legacyDir, insteadOf: groupBase, fileManager: fm) {
                baseDir = legacyDir
            } else {
                baseDir = groupBase
                migrateFromLegacy = baseDir != legacyDir
            }
        } else {
            baseDir = legacyDir
        }

        // Recovery reads known app-owned locations only. An isolated/dev
        // profile must never inspect the person's production capture records.
        if ProcessInfo.processInfo.environment["TEXTTEXT_STATE_DIR"] != nil || localOrigin != nil {
            legacyCaptureBaseDirs = [baseDir]
        } else {
            legacyCaptureBaseDirs = [baseDir, legacyDir] + (groupContainer.map {
                [$0.appendingPathComponent("TextText", isDirectory: true)]
            } ?? [])
        }

        try? fm.createDirectory(at: baseDir, withIntermediateDirectories: true,
                                attributes: [.posixPermissions: 0o700])
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: baseDir.path)

        if migrateFromLegacy {
            Self.adoptLegacyState(from: legacyDir, into: baseDir, fileManager: fm)
        }
    }

    /// Where state lived before the two editions were made to agree: the
    /// Developer ID build's real ~/Library/Application Support/TextText, and the
    /// Store build's sandbox-redirected copy of that same path.
    static func legacyBaseDir(fileManager fm: FileManager = .default) -> URL {
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
        return support.appendingPathComponent("TextText", isDirectory: true)
    }

    /// The standalone app hands its current device credential to the bundled
    /// CLI at one stable, private path. The CLI cannot read the app-group
    /// container from an ordinary shell process. Store builds do not ship the
    /// CLI, so they must not create this handoff file.
    static func defaultCLICredentialsURL(
        fileManager fm: FileManager = .default
    ) -> URL? {
        #if TEXTTEXT_STORE
        return nil
        #else
        let environment = ProcessInfo.processInfo.environment
        if let explicit = environment["TEXTTEXT_CREDENTIALS_PATH"], !explicit.isEmpty {
            return URL(fileURLWithPath: (explicit as NSString).expandingTildeInPath)
        }
        if configuredLocalOrigin() != nil { return nil }
        // An isolated state directory is used by tests and headless tooling.
        // It must never leak a fixture credential into the signed-in user's
        // real Application Support directory.
        if let isolatedState = environment["TEXTTEXT_STATE_DIR"], !isolatedState.isEmpty {
            return nil
        }
        return legacyBaseDir(fileManager: fm).appendingPathComponent("credentials.json")
        #endif
    }

    /// A local build must not adopt the production device token or cached
    /// workspace from the shared app group. Only an explicit override or the
    /// running bundle's stamped origin selects this isolated state.
    static func configuredLocalOrigin() -> URL? {
        let environment = ProcessInfo.processInfo.environment
        if let raw = environment["TEXTTEXT_SERVER"], !raw.isEmpty {
            return loopbackOrigin(URL(string: raw))
        }
        let stamped = Bundle.main.object(forInfoDictionaryKey: "TextTextServerOrigin") as? String
        return loopbackOrigin(stamped.flatMap(URL.init(string:)))
    }

    private static func loopbackOrigin(_ origin: URL?) -> URL? {
        guard let origin, let scheme = origin.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = origin.host?.lowercased(),
              ["localhost", "127.0.0.1", "::1"].contains(host),
              origin.user == nil, origin.password == nil,
              origin.path.isEmpty || origin.path == "/",
              origin.query == nil, origin.fragment == nil else { return nil }
        var components = URLComponents()
        components.scheme = scheme
        components.host = host
        components.port = origin.port
        return components.url
    }

    // A group entitlement correction can expose an occupied, unrelated group
    // profile to an app already using Application Support. In that case the
    // active credential, cache and recovery journal must stay together.
    private static func retainLegacyPlacement(from legacy: URL, insteadOf destination: URL,
                                              fileManager fm: FileManager) -> Bool {
        let legacy = legacy.standardizedFileURL.resolvingSymlinksInPath()
        let marker = legacy.appendingPathComponent(".keep-legacy-state-v1", isDirectory: true)
        if marker.resolvingSymlinksInPath().path == marker.path,
           (try? marker.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true { return true }
        guard fm.fileExists(atPath: destination.appendingPathComponent("credentials.json").path)
                || fm.fileExists(atPath: destination.appendingPathComponent("VaultDeviceState").path),
              let configBytes = stateRecord(at: legacy.appendingPathComponent("vault.json"), maxBytes: 1_048_576),
              let config = try? JSONDecoder().decode(LocalVaultConfiguration.self, from: configBytes),
              config.rootPath.hasPrefix("/"), let selectedRoot = try? config.resolvingRoot() else { return false }

        let scoped = selectedRoot.startAccessingSecurityScopedResource()
        defer { if scoped { selectedRoot.stopAccessingSecurityScopedResource() } }
        let sourceState = LocalVaultDeviceState.directory(root: selectedRoot, base: legacy)
        let destinationState = LocalVaultDeviceState.directory(root: selectedRoot, base: destination)
        let journal = "sync/state.json"
        guard !fm.fileExists(atPath: destinationState.appendingPathComponent(journal).path),
              isRegularStateFile(sourceState.appendingPathComponent(journal)),
              let credentialBytes = stateRecord(at: legacy.appendingPathComponent("credentials.json"), maxBytes: 65_536),
              let ownerBytes = stateRecord(at: sourceState.appendingPathComponent(LocalVaultAccountRootOwnership.fileName), maxBytes: 4096) else {
            return false
        }

        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard let credential = try? decoder.decode(Credentials.self, from: credentialBytes), !credential.token.isEmpty,
              let accountId = credential.accountId, (try? LocalVaultAccountIdentity.validate(accountId)) != nil,
              let owner = try? decoder.decode(LocalVaultAccountRootOwnership.Owner.self, from: ownerBytes),
              (owner.version == 1 || owner.version == 2), owner.accountId == accountId,
              owner.rootHash == sourceState.lastPathComponent,
              let binding = try? PortableWorkspaceBinding.read(root: selectedRoot), binding == owner.binding,
              let origin = URL(string: credential.serverOrigin),
              let credentialBinding = try? LocalVaultSyncBinding(origin: origin, workspaceId: binding.workspaceId),
              (try? PortableWorkspaceBinding.normalized(credentialBinding)) == binding else { return false }

        // Remember the placement even after sign-out removes credentials. An
        // old credential in the other profile must not sign the user back in.
        try? fm.createDirectory(at: marker, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        return true
    }

    private static func isRegularStateFile(_ url: URL) -> Bool {
        url.resolvingSymlinksInPath().path == url.path &&
            (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
    }

    private static func stateRecord(at url: URL, maxBytes: Int) -> Data? {
        guard isRegularStateFile(url),
              let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= maxBytes,
              let bytes = try? Data(contentsOf: url), bytes.count <= maxBytes else { return nil }
        return bytes
    }

    /// Carry state forward the first time this app runs against the group
    /// container, so nobody is signed out by an update.
    ///
    /// Copies, never moves: if this build is rolled back, the old location is
    /// still intact. Anything already present in the container wins, so a second
    /// run cannot overwrite newer state with the stale copy left behind.
    ///
    /// Only the non-sandboxed edition can read the legacy directory at all; the
    /// sandboxed one finds nothing here and moves on, which is why the Store
    /// build has to be signed in once by hand the first time.
    private static func adoptLegacyState(from legacy: URL, into destination: URL,
                                         fileManager fm: FileManager) {
        guard fm.fileExists(atPath: legacy.path) else { return }
        // Already carrying state: leave it entirely alone.
        guard !fm.fileExists(atPath: destination.appendingPathComponent("credentials.json").path) else {
            return
        }
        guard let entries = try? fm.contentsOfDirectory(
            at: legacy, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
        ) else { return }
        for entry in entries {
            let target = destination.appendingPathComponent(entry.lastPathComponent)
            guard !fm.fileExists(atPath: target.path) else { continue }
            try? fm.copyItem(at: entry, to: target)
        }
        let credentials = destination.appendingPathComponent("credentials.json")
        if fm.fileExists(atPath: credentials.path) {
            try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: credentials.path)
        }
    }

    /// The carry-forward is the part that decides whether an update signs you
    /// out, so it is reachable from the tests without a real home directory.
    static func adoptLegacyStateForTesting(from legacy: URL, into destination: URL,
                                           fileManager fm: FileManager = .default) {
        adoptLegacyState(from: legacy, into: destination, fileManager: fm)
    }

    var credentialsURL: URL { baseDir.appendingPathComponent("credentials\(localStateSuffix).json") }
    var accountURL: URL { baseDir.appendingPathComponent("account\(localStateSuffix).json") }
    /// A loopback build must not write its sync binding or pending journal into
    /// the production device state for the same workspace folder.
    var deviceStateBaseDir: URL {
        localStateSuffix.isEmpty ? baseDir : baseDir.appendingPathComponent("DeviceState\(localStateSuffix)", isDirectory: true)
    }

    // MARK: Credentials

    func loadCredentials() -> Credentials? {
        Self.credentialLock.lock(); defer { Self.credentialLock.unlock() }
        guard let data = try? Data(contentsOf: credentialsURL),
              let credentials = try? decoder.decode(Credentials.self, from: data) else {
            return nil
        }
        if let localOrigin,
           Self.loopbackOrigin(URL(string: credentials.serverOrigin)) != localOrigin { return nil }
        // Upgrades must work without forcing a sign-out/relink. Existing users
        // may already have the current credential only in the app-group state
        // directory, so refresh the standalone CLI handoff whenever the app
        // successfully reads its authoritative credential.
        mirrorCredentialsForCLI(data)
        return credentials
    }

    /// The authoritative profile must be durable before a CLI handoff or a
    /// successful sign-in can advertise this account.
    @discardableResult
    func saveCredentials(_ credentials: Credentials) -> Bool {
        Self.credentialLock.lock(); defer { Self.credentialLock.unlock() }
        if let localOrigin,
           Self.loopbackOrigin(URL(string: credentials.serverOrigin)) != localOrigin { return false }
        guard let data = try? encoder.encode(credentials) else { return false }
        do {
            try data.write(to: credentialsURL, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: credentialsURL.path)
            guard try Data(contentsOf: credentialsURL) == data else { return false }
        } catch { return false }
        mirrorCredentialsForCLI(data)
        return true
    }

    /// Upgrade only the credential that produced this verified response. A
    /// late account refresh must not replace a newer sign-in or undo sign-out.
    @discardableResult
    func cacheVerifiedAccountId(_ accountId: String, for expected: Credentials) -> Bool {
        Self.credentialLock.lock(); defer { Self.credentialLock.unlock() }
        guard (try? LocalVaultAccountIdentity.validate(accountId)) != nil,
              var current = loadCredentials(), current.token == expected.token,
              current.serverOrigin == expected.serverOrigin,
              current.accountId == nil || current.accountId == accountId else { return false }
        current.accountId = accountId
        saveCredentials(current)
        return loadCredentials()?.accountId == accountId
    }

    @discardableResult
    func cacheWorkspace(_ data: Data, for expected: Credentials) -> Bool {
        Self.credentialLock.lock(); defer { Self.credentialLock.unlock() }
        guard let current = loadCredentials(), current.token == expected.token,
              current.serverOrigin == expected.serverOrigin else { return false }
        cacheWorkspace(data)
        return true
    }

    /// Remove only this unchanged local session. Unknown directories at a
    /// session-file path must never be recursively deleted as cleanup.
    @discardableResult
    func deleteCredentials() -> Bool {
        Self.credentialLock.lock(); defer { Self.credentialLock.unlock() }
        return removeSessionFiles()
    }

    @discardableResult
    func deleteCredentials(ifMatches expected: Credentials?) -> Bool {
        Self.credentialLock.lock(); defer { Self.credentialLock.unlock() }
        let current = loadCredentials()
        guard current?.token == expected?.token,
              current?.serverOrigin == expected?.serverOrigin else { return false }
        return removeSessionFiles()
    }

    private func removeSessionFiles() -> Bool {
        var paths = [accountURL]
        if let cliCredentialsURL, cliCredentialsURL.standardizedFileURL != credentialsURL.standardizedFileURL {
            paths.append(cliCredentialsURL)
        }
        paths.append(credentialsURL)
        do {
            // Inspect every target before changing any of them. Delete the
            // principal last so a failed cleanup never advertises full logout.
            for path in paths { _ = try Self.sessionFileExists(at: path) }
            for path in paths { try Self.removeSessionFileIfPresent(at: path) }
            for path in paths where try Self.sessionFileExists(at: path) { return false }
            return true
        } catch { return false }
    }

    private static func sessionFileExists(at url: URL) throws -> Bool {
        do {
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            guard let kind = attributes[.type] as? FileAttributeType,
                  kind == .typeRegular || kind == .typeSymbolicLink else { throw CocoaError(.fileWriteNoPermission) }
            return true
        } catch let error as CocoaError where error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile {
            return false
        }
    }

    private static func removeSessionFileIfPresent(at url: URL) throws {
        if try sessionFileExists(at: url) { try FileManager.default.removeItem(at: url) }
    }

    private func mirrorCredentialsForCLI(_ data: Data) {
        guard let cliCredentialsURL,
              cliCredentialsURL.standardizedFileURL != credentialsURL.standardizedFileURL else {
            return
        }
        let fm = FileManager.default
        let directory = cliCredentialsURL.deletingLastPathComponent()
        do {
            try fm.createDirectory(
                at: directory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
            try data.write(to: cliCredentialsURL, options: .atomic)
            try fm.setAttributes(
                [.posixPermissions: 0o600],
                ofItemAtPath: cliCredentialsURL.path
            )
        } catch {
            // Never leave a previous device token behind after relinking. The
            // app remains linked through its authoritative state store, while
            // the CLI fails closed until a later successful handoff.
            try? Self.removeSessionFileIfPresent(at: cliCredentialsURL)
        }
    }

    // MARK: Workspace cache (offline reuse)

    func cacheWorkspace(_ data: Data) {
        try? data.write(to: accountURL, options: .atomic)
    }

    func cachedWorkspace() -> Workspace? {
        guard let data = try? Data(contentsOf: accountURL) else { return nil }
        return try? decoder.decode(Workspace.self, from: data)
    }

}
