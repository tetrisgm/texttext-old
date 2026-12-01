import Foundation
import Darwin
import TextTextFileProviderKit
import TextTextWorkspaceCore

enum WorkspaceConnectionPoolError: Error, LocalizedError {
    case accountChanged, workspaceChanged, rootChanged, rootAlias, released, retiring, peerAttachments
    var errorDescription: String? {
        switch self {
        case .accountChanged: return "Return to the original account to continue this folder's saved work."
        case .workspaceChanged: return "This folder belongs to a different workspace."
        case .rootChanged: return "This folder changed while it was open. Reopen the original folder to continue."
        case .rootAlias: return "This folder is already open through another location. Use the existing workspace window."
        case .released: return "This workspace attachment has closed."
        case .retiring: return "The workspace is finishing its previous session. Try again when it has closed."
        case .peerAttachments: return "Close other TextText windows using this folder before reviewing saved work."
        }
    }
}

/// A legacy lifetime is an opaque app-owned identifier, never a credential hash.
struct WorkspaceAccountScope: Hashable, Sendable {
    enum Principal: Hashable, Sendable { case verified(String), legacy(UUID) }
    let origin: URL
    let principal: Principal
    init(account: LocalVaultAccountCredential, legacyLifetime: UUID) throws {
        origin = try PortableWorkspaceBinding.normalized(LocalVaultSyncBinding(origin: account.origin, workspaceId: "scope")).origin
        if let id = account.accountId {
            _ = try LocalVaultAccountIdentity.validate(id)
            principal = .verified(id)
        } else { principal = .legacy(legacyLifetime) }
    }
    fileprivate func matches(_ current: LocalVaultAccountCredential?, initial: LocalVaultAccountCredential) -> Bool {
        guard let current,
              let normalized = try? PortableWorkspaceBinding.normalized(LocalVaultSyncBinding(origin: current.origin, workspaceId: "scope")),
              normalized.origin == origin else { return false }
        switch principal {
        case .verified(let id): return current.accountId == id
        case .legacy: return current.token == initial.token
        }
    }
}

@MainActor
protocol WorkspacePooledConnection: AnyObject {
    var status: [String: Any] { get }
    var onChange: (([String: Any], Bool) -> Void)? { get set }
    var onServerManifestChange: (() -> Void)? { get set }
    func connectAutomatically()
    func prepareForAttachment() async throws -> [String: Any]
    func activate()
    func schedule()
    func credentialsChanged()
    func stopAndWait() async
}
extension LocalVaultConnectionController: WorkspacePooledConnection {}

enum WorkspaceConnectionEvent {
    case status([String: Any], filesChanged: Bool)
    case serverManifestChanged
    case retired
}

/// The watcher is constructed on a background queue, then handed to MainActor.
/// After that handoff only the main actor invokes stop or examines its state.
final class WorkspaceConnectionWatcherHandle: @unchecked Sendable {
    let started: Bool
    private let stopBody: () -> Void
    init(started: Bool, stop: @escaping () -> Void) { self.started = started; stopBody = stop }
    @MainActor func stop() { stopBody() }
}

@MainActor
struct WorkspaceConnectionResources {
    var startAccess: (URL) -> Bool
    var stopAccess: (URL) -> Void
    var createWatcher: (URL, @escaping @Sendable () -> Void, @escaping @MainActor (WorkspaceConnectionWatcherHandle?) -> Void) -> Void
    var usesFallbackTimer: Bool
    static var system: Self {
        Self(startAccess: { $0.startAccessingSecurityScopedResource() }, stopAccess: { $0.stopAccessingSecurityScopedResource() }, createWatcher: { root, changed, completion in
            DispatchQueue.global(qos: .utility).async {
                let watcher = WorkspaceFolderWatcher(path: root.path, queue: .main, latency: 0.5, onChange: changed)
                let handle = watcher.map { watcher in WorkspaceConnectionWatcherHandle(started: watcher.fseventsStarted, stop: { watcher.stop() }) }
                DispatchQueue.main.async { completion(handle) }
            }
        }, usesFallbackTimer: true)
    }
    static var disabled: Self { Self(startAccess: { _ in false }, stopAccess: { _ in }, createWatcher: { _, _, completion in completion(nil) }, usesFallbackTimer: false) }
}

@MainActor
final class WorkspaceConnectionObservation {
    private var cancelBody: (() -> Void)?
    init(cancel: @escaping () -> Void) { cancelBody = cancel }
    func cancel() { let body = cancelBody; cancelBody = nil; body?() }
}

@MainActor
final class WorkspaceConnectionLeaseCore<Connection: WorkspacePooledConnection> {
    let id: UUID
    let entryGeneration: UUID
    let root: URL
    private weak var pool: WorkspaceConnectionPoolCore<Connection>?
    fileprivate init(id: UUID, generation: UUID, root: URL, pool: WorkspaceConnectionPoolCore<Connection>) {
        self.id = id; entryGeneration = generation; self.root = root; self.pool = pool
    }
    var connection: Connection { get throws { guard let pool else { throw WorkspaceConnectionPoolError.released }; return try pool.connection(for: self) } }
    var isCurrent: Bool { (try? connection) != nil }
    var attachmentCount: Int { pool?.attachmentCount(for: self) ?? 0 }
    func observe(_ handler: @escaping (WorkspaceConnectionEvent) -> Void) throws -> WorkspaceConnectionObservation {
        guard let pool else { throw WorkspaceConnectionPoolError.released }
        return try pool.observe(self, handler: handler)
    }
    func startIfNeeded() throws { guard let pool else { throw WorkspaceConnectionPoolError.released }; try pool.start(self) }
    func prepareIfNeeded() async throws -> [String: Any] {
        guard let pool else { throw WorkspaceConnectionPoolError.released }
        return try await pool.prepare(self)
    }
    func activateIfNeeded() throws { guard let pool else { throw WorkspaceConnectionPoolError.released }; try pool.activate(self) }
    func setRetirementHandler(_ handler: @escaping @MainActor () async -> Void) throws {
        guard let pool else { throw WorkspaceConnectionPoolError.released }
        try pool.setRetirementHandler(self, handler: handler)
    }
    func releaseAndWait() async { await pool?.release(self) }
    /// Retires the sole attachment before a guarded synchronous root mutation.
    /// The caller must acquire a fresh attachment after either success or failure.
    func performExclusiveRootTransition(_ mutation: @escaping @MainActor () throws -> Void) async throws {
        guard let pool else { throw WorkspaceConnectionPoolError.released }
        try await pool.performExclusiveRootTransition(self, mutation: mutation)
    }
}

/// The same root and principal receive the exact same native connection and
/// therefore the exact same sync-engine actor and per-document lease owner.
@MainActor
final class WorkspaceConnectionPoolCore<Connection: WorkspacePooledConnection> {
    struct Configuration {
        let root: URL
        let workspaceId: String?
        let credentials: LocalVaultConnectionController.VerifiedCredentialsProvider
    }
    typealias Factory = (Configuration) throws -> Connection
    private struct FileIdentity: Equatable {
        let device: dev_t
        let inode: ino_t
        static func read(_ root: URL) throws -> Self {
            var value = stat()
            guard root.isFileURL, lstat(root.path, &value) == 0, value.st_mode & S_IFMT == S_IFDIR else { throw WorkspaceConnectionPoolError.rootChanged }
            return Self(device: value.st_dev, inode: value.st_ino)
        }
    }
    @MainActor private final class Entry {
        let root: URL, accessRoot: URL, scope: WorkspaceAccountScope, identity: FileIdentity
        let generation = UUID()
        let connection: Connection
        let initialAccount: LocalVaultAccountCredential
        let scoped: Bool
        var workspaceId: String?
        var attachments = Set<UUID>()
        var observers: [UUID: (attachment: UUID, handler: (WorkspaceConnectionEvent) -> Void)] = [:]
        var retired = false
        var retirement: Task<Void, Never>?
        struct Preparation { let id: UUID; let credentials: UUID; let task: Task<[String: Any], Error> }
        var preparation: Preparation?
        var preparationTasks: [UUID: Task<[String: Any], Error>] = [:]
        var credentialGeneration = UUID()
        var preparedGeneration: UUID?
        var started = false, activated = false, activationRequested = false, resourcesStarted = false
        var retirementHandlers: [UUID: @MainActor () async -> Void] = [:]
        var attachmentRetirements: [UUID: Task<Void, Never>] = [:]
        let gate: AccessGate
        var watcher: WorkspaceConnectionWatcherHandle?
        var fallbackTimer: Timer?
        init(root: URL, accessRoot: URL, identity: FileIdentity, scope: WorkspaceAccountScope, account: LocalVaultAccountCredential, connection: Connection, workspaceId: String?, scoped: Bool, gate: AccessGate) {
            self.root = root; self.accessRoot = accessRoot; self.identity = identity; self.scope = scope; initialAccount = account; self.connection = connection; self.workspaceId = workspaceId; self.scoped = scoped; self.gate = gate
        }
    }
    private final class AccessGate { var allowed = true }
    private let credentials: LocalVaultConnectionController.VerifiedCredentialsProvider
    private let factory: Factory
    private let resources: WorkspaceConnectionResources
    private var entries: [String: Entry] = [:]
    private var legacyLifetimes: [WorkspaceAccountScope: LocalVaultAccountCredential] = [:]
    private var retiringAll = false
    var onServerManifestChange: ((UUID) -> Void)?

    init(credentials: @escaping LocalVaultConnectionController.VerifiedCredentialsProvider, resources: WorkspaceConnectionResources? = nil, factory: @escaping Factory) {
        self.credentials = credentials; self.resources = resources ?? .system; self.factory = factory
    }

    func acquire(root requestedRoot: URL, accountScope: WorkspaceAccountScope, workspaceId: String? = nil, factory override: Factory? = nil) async throws -> WorkspaceConnectionLeaseCore<Connection> {
        guard !retiringAll else { throw WorkspaceConnectionPoolError.retiring }
        guard let account = credentials(), accountScope.matches(account, initial: account) else { throw WorkspaceConnectionPoolError.accountChanged }
        if case .legacy = accountScope.principal {
            if let initial = legacyLifetimes[accountScope] {
                guard accountScope.matches(account, initial: initial) else { throw WorkspaceConnectionPoolError.accountChanged }
            } else { legacyLifetimes[accountScope] = account }
        }
        let root = requestedRoot.standardizedFileURL.resolvingSymlinksInPath(), path = root.path
        if let existing = entries[path] {
            guard try FileIdentity.read(root) == existing.identity else { throw WorkspaceConnectionPoolError.rootChanged }
            if let retirement = existing.retirement {
                await retirement.value
                try Task.checkCancellation()
                return try await acquire(root: requestedRoot, accountScope: accountScope, workspaceId: workspaceId, factory: override)
            }
            guard existing.scope == accountScope, existing.scope.matches(account, initial: existing.initialAccount) else { throw WorkspaceConnectionPoolError.accountChanged }
            _ = try validateBinding(root: root, scope: accountScope, requested: workspaceId, entry: existing)
            return try attach(existing)
        }
        let scoped = resources.startAccess(requestedRoot)
        var scopeTransferred = false
        do {
            let identity = try FileIdentity.read(root)
            guard !entries.values.contains(where: { $0.identity == identity }) else { throw WorkspaceConnectionPoolError.rootAlias }
            let bindingId = try validateBinding(root: root, scope: accountScope, requested: workspaceId, entry: nil)
            let gate = AccessGate()
            let provider = { [weak self] () -> LocalVaultAccountCredential? in
                guard gate.allowed, (try? FileIdentity.read(root)) == identity,
                      let current = self?.credentials(), accountScope.matches(current, initial: account) else { return nil }
                if case .legacy = accountScope.principal {
                    return LocalVaultAccountCredential(origin: accountScope.origin, token: current.token)
                }
                return LocalVaultAccountCredential(origin: accountScope.origin, token: current.token, accountId: current.accountId)
            }
            let connection = try (override ?? factory)(Configuration(root: root, workspaceId: workspaceId ?? bindingId, credentials: provider))
            let entry = Entry(root: root, accessRoot: requestedRoot, identity: identity, scope: accountScope, account: account, connection: connection, workspaceId: workspaceId ?? bindingId, scoped: scoped, gate: gate)
            entries[path] = entry
            scopeTransferred = true
            connection.onChange = { [weak self, weak entry] state, changed in
                guard let self, let entry else { return }
                self.broadcast(.status(state, filesChanged: changed), entry: entry)
            }
            connection.onServerManifestChange = { [weak self, weak entry] in
                guard let self, let entry, self.acceptsEvent(entry) else { return }
                self.onServerManifestChange?(entry.generation)
                self.broadcast(.serverManifestChanged, entry: entry)
            }
            do { return try attach(entry) }
            catch { await retire(entry).value; throw error }
        } catch {
            // Retirement owns the scope once the entry has been registered.
            if !scopeTransferred, scoped { resources.stopAccess(requestedRoot) }
            throw error
        }
    }

    private func validateBinding(root: URL, scope: WorkspaceAccountScope, requested: String?, entry: Entry?) throws -> String? {
        if let requested { _ = try LocalVaultSyncBinding(origin: scope.origin, workspaceId: requested) }
        let binding = try PortableWorkspaceBinding.read(root: root)
        if let binding {
            guard binding.origin == scope.origin, requested == nil || requested == binding.workspaceId else { throw WorkspaceConnectionPoolError.workspaceChanged }
        }
        if let current = entry?.workspaceId, let requested, current != requested { throw WorkspaceConnectionPoolError.workspaceChanged }
        if let current = entry?.connection.status["workspaceId"] as? String {
            guard requested == nil || requested == current, binding == nil || binding?.workspaceId == current,
                  entry?.workspaceId == nil || entry?.workspaceId == current else { throw WorkspaceConnectionPoolError.workspaceChanged }
            entry?.workspaceId = current
        }
        return requested ?? binding?.workspaceId ?? entry?.workspaceId
    }

    private func valid(_ entry: Entry) -> Bool {
        guard !entry.retired && entries[entry.root.path] === entry && entry.scope.matches(credentials(), initial: entry.initialAccount)
            && (try? FileIdentity.read(entry.root)) == entry.identity else { return false }
        do { _ = try validateBinding(root: entry.root, scope: entry.scope, requested: entry.workspaceId, entry: entry); return true }
        catch { return false }
    }
    private func acceptsEvent(_ entry: Entry) -> Bool {
        guard !entry.retired, entries[entry.root.path] === entry else { return false }
        guard valid(entry) else { _ = retire(entry); return false }
        return true
    }
    private func attach(_ entry: Entry) throws -> WorkspaceConnectionLeaseCore<Connection> {
        guard valid(entry) else { throw WorkspaceConnectionPoolError.accountChanged }
        let id = UUID(); entry.attachments.insert(id)
        return WorkspaceConnectionLeaseCore(id: id, generation: entry.generation, root: entry.root, pool: self)
    }
    private func entry(for lease: WorkspaceConnectionLeaseCore<Connection>) throws -> Entry {
        guard let entry = entries[lease.root.path], entry.generation == lease.entryGeneration,
              entry.attachments.contains(lease.id), !entry.retired else { throw WorkspaceConnectionPoolError.released }
        guard entry.scope.matches(credentials(), initial: entry.initialAccount) else { throw WorkspaceConnectionPoolError.accountChanged }
        guard try FileIdentity.read(entry.root) == entry.identity else { _ = retire(entry); throw WorkspaceConnectionPoolError.rootChanged }
        _ = try validateBinding(root: entry.root, scope: entry.scope, requested: entry.workspaceId, entry: entry)
        return entry
    }
    fileprivate func connection(for lease: WorkspaceConnectionLeaseCore<Connection>) throws -> Connection { try entry(for: lease).connection }
    fileprivate func attachmentCount(for lease: WorkspaceConnectionLeaseCore<Connection>) -> Int { (try? entry(for: lease).attachments.count) ?? 0 }
    fileprivate func observe(_ lease: WorkspaceConnectionLeaseCore<Connection>, handler: @escaping (WorkspaceConnectionEvent) -> Void) throws -> WorkspaceConnectionObservation {
        let entry = try entry(for: lease), id = UUID()
        entry.observers[id] = (lease.id, handler)
        handler(.status(entry.connection.status, filesChanged: false))
        return WorkspaceConnectionObservation { [weak entry] in entry?.observers.removeValue(forKey: id) }
    }
    private func broadcast(_ event: WorkspaceConnectionEvent, entry: Entry) {
        guard acceptsEvent(entry) else { return }
        for (id, observer) in Array(entry.observers) {
            guard valid(entry), entry.observers[id] != nil, entry.attachments.contains(observer.attachment) else { continue }
            observer.handler(event)
        }
    }
    fileprivate func start(_ lease: WorkspaceConnectionLeaseCore<Connection>) throws {
        let entry = try entry(for: lease)
        startResources(entry)
        guard !entry.started else { return }
        entry.started = true
        if entry.preparedGeneration == entry.credentialGeneration { try activate(lease) }
        else if entry.preparation != nil { entry.activationRequested = true }
        else { entry.activated = true; entry.connection.connectAutomatically() }
    }
    fileprivate func prepare(_ lease: WorkspaceConnectionLeaseCore<Connection>) async throws -> [String: Any] {
        let entry = try entry(for: lease)
        if entry.preparedGeneration == entry.credentialGeneration, entry.connection.status["connected"] as? Bool == true { return entry.connection.status }
        let attempt: Entry.Preparation
        if let pending = entry.preparation { attempt = pending }
        else {
            attempt = Entry.Preparation(id: UUID(), credentials: entry.credentialGeneration,
                task: Task { @MainActor in try await entry.connection.prepareForAttachment() })
            entry.preparation = attempt
            entry.preparationTasks[attempt.id] = attempt.task
        }
        do {
            let result = try await attempt.task.value
            entry.preparationTasks.removeValue(forKey: attempt.id)
            _ = try self.entry(for: lease)
            guard attempt.credentials == entry.credentialGeneration else { throw CancellationError() }
            if entry.preparation?.id == attempt.id { entry.preparation = nil }
            entry.preparedGeneration = entry.credentialGeneration
            if entry.activationRequested { try activate(lease) }
            return result
        } catch {
            entry.preparationTasks.removeValue(forKey: attempt.id)
            if entries[entry.root.path] === entry, entry.preparation?.id == attempt.id { entry.preparation = nil }
            throw error
        }
    }
    fileprivate func activate(_ lease: WorkspaceConnectionLeaseCore<Connection>) throws {
        let entry = try entry(for: lease)
        startResources(entry)
        guard !entry.activated else { return }
        entry.activated = true; entry.started = true
        entry.connection.activate()
    }
    private func startResources(_ entry: Entry) {
        guard !entry.resourcesStarted else { return }
        entry.resourcesStarted = true
        if resources.usesFallbackTimer {
            entry.fallbackTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self, weak entry] _ in
                DispatchQueue.main.async { if let self, let entry, self.acceptsEvent(entry) { entry.connection.schedule() } }
            }
        }
        resources.createWatcher(entry.root, { [weak self, weak entry] in
            DispatchQueue.main.async {
                guard let self, let entry, self.acceptsEvent(entry) else { return }
                entry.connection.schedule()
                self.broadcast(.status(entry.connection.status, filesChanged: true), entry: entry)
            }
        }, { [weak self, weak entry] watcher in
            guard let self, let entry, self.acceptsEvent(entry) else { watcher?.stop(); return }
            entry.watcher = watcher
            if watcher?.started == true { entry.fallbackTimer?.invalidate(); entry.fallbackTimer = nil }
        })
    }
    fileprivate func release(_ lease: WorkspaceConnectionLeaseCore<Connection>) async {
        guard let entry = entries[lease.root.path], entry.generation == lease.entryGeneration else { return }
        if entry.attachments.remove(lease.id) != nil {
            entry.observers = entry.observers.filter { $0.value.attachment != lease.id }
            let cleanup = retireAttachment(entry, id: lease.id)
            if entry.attachments.isEmpty { await retire(entry).value }
            else { await cleanup.value }
        } else if let retirement = entry.retirement { await retirement.value }
        else if let cleanup = entry.attachmentRetirements[lease.id] { await cleanup.value }
    }
    fileprivate func setRetirementHandler(_ lease: WorkspaceConnectionLeaseCore<Connection>, handler: @escaping @MainActor () async -> Void) throws {
        let entry = try entry(for: lease)
        guard entry.attachmentRetirements[lease.id] == nil else { throw WorkspaceConnectionPoolError.released }
        entry.retirementHandlers[lease.id] = handler
    }
    private func retireAttachment(_ entry: Entry, id: UUID) -> Task<Void, Never> {
        if let task = entry.attachmentRetirements[id] { return task }
        let handler = entry.retirementHandlers.removeValue(forKey: id)
        let task = Task<Void, Never> { @MainActor in if let handler { await handler() } }
        entry.attachmentRetirements[id] = task
        return task
    }
    fileprivate func performExclusiveRootTransition(_ lease: WorkspaceConnectionLeaseCore<Connection>,
                                                    mutation: @escaping @MainActor () throws -> Void) async throws {
        try Task.checkCancellation()
        guard !retiringAll else { throw WorkspaceConnectionPoolError.retiring }
        let entry = try entry(for: lease)
        guard entry.attachments == Set([lease.id]) else { throw WorkspaceConnectionPoolError.peerAttachments }
        var outcome: Result<Void, Error>?
        // retire marks the entry unavailable before its first suspension and
        // keeps it registered through this callback. Acquisitions, releases and
        // whole-pool retirement all wait on that exact same retirement task.
        let retirement = retire(entry, beforeRemoval: { [self, entry] in
            outcome = Result {
                guard entry.scope.matches(credentials(), initial: entry.initialAccount) else { throw WorkspaceConnectionPoolError.accountChanged }
                guard try FileIdentity.read(entry.root) == entry.identity else { throw WorkspaceConnectionPoolError.rootChanged }
                _ = try validateBinding(root: entry.root, scope: entry.scope, requested: entry.workspaceId, entry: entry)
                try mutation()
            }
        })
        await retirement.value
        guard let outcome else { throw WorkspaceConnectionPoolError.retiring }
        try outcome.get()
    }
    private func retire(_ entry: Entry, beforeRemoval: (@MainActor () -> Void)? = nil) -> Task<Void, Never> {
        if let retirement = entry.retirement { return retirement }
        entry.retired = true; entry.gate.allowed = false
        let observers = Array(entry.observers.values)
        entry.observers.removeAll()
        entry.connection.onChange = nil; entry.connection.onServerManifestChange = nil
        entry.fallbackTimer?.invalidate(); entry.fallbackTimer = nil
        entry.watcher?.stop(); entry.watcher = nil
        let pendingPreparations = Array(entry.preparationTasks.values)
        for task in pendingPreparations { task.cancel() }
        for id in entry.attachments { _ = retireAttachment(entry, id: id) }
        let pendingAttachments = Array(entry.attachmentRetirements.values)
        let task = Task { @MainActor [self, entry] in
            for task in pendingAttachments { await task.value }
            await entry.connection.stopAndWait()
            for task in pendingPreparations { _ = try? await task.value }
            beforeRemoval?()
            if entry.scoped { resources.stopAccess(entry.accessRoot) }
            if entries[entry.root.path] === entry { entries.removeValue(forKey: entry.root.path) }
        }
        entry.retirement = task
        for observer in observers where entry.attachments.contains(observer.attachment) { observer.handler(.retired) }
        return task
    }
    func credentialsChanged() {
        for entry in Array(entries.values) where !entry.retired {
            if entry.scope.matches(credentials(), initial: entry.initialAccount) {
                entry.credentialGeneration = UUID(); entry.preparedGeneration = nil
                entry.preparation?.task.cancel(); entry.preparation = nil
                entry.connection.credentialsChanged()
            }
            else { _ = retire(entry) }
        }
    }
    func retireAllAndWait() async {
        guard !retiringAll else {
            let tasks = entries.values.compactMap(\.retirement)
            for task in tasks { await task.value }
            return
        }
        retiringAll = true
        let tasks = Array(entries.values).map { retire($0) }
        for task in tasks { await task.value }
        retiringAll = false
    }
}

typealias WorkspaceConnectionPool = WorkspaceConnectionPoolCore<LocalVaultConnectionController>
typealias WorkspaceConnectionLease = WorkspaceConnectionLeaseCore<LocalVaultConnectionController>

extension WorkspaceConnectionPoolCore where Connection == LocalVaultConnectionController {
    convenience init(credentials: @escaping LocalVaultConnectionController.VerifiedCredentialsProvider, mirrorPolicyFactory: LocalVaultConnectionController.MirrorPolicyFactory? = nil, resources: WorkspaceConnectionResources? = nil) {
        self.init(credentials: credentials, resources: resources) { configuration in
            LocalVaultConnectionController(root: configuration.root, workspaceId: configuration.workspaceId, verifiedCredentials: configuration.credentials, mirrorPolicyFactory: mirrorPolicyFactory)
        }
    }
}
