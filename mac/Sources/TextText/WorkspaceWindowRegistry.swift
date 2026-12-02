import AppKit

@MainActor
protocol WorkspaceWindowSession: AnyObject {
    var window: NSWindow? { get }
    func acquireExitInputFence() -> (() -> Void)?
    func flushForSignOut(_ completion: @escaping (Bool) -> Void)
    func flushForQuit(_ completion: @escaping (Bool) -> Void)
    func shutdown()
    func shutdownAndWait() async
}

extension WorkspaceWindowSession {
    func shutdownAndWait() async {}
    func flushForQuit(_ completion: @escaping (Bool) -> Void) { flushForSignOut(completion) }
}

extension LocalVaultWindowController: WorkspaceWindowSession {}

/// Retains independent editor sessions, routes commands to the last active one,
/// and keeps every editor fenced until a whole-app exit decision completes.
@MainActor
final class WorkspaceWindowRegistry<Session: WorkspaceWindowSession> {
    private(set) var sessions: [Session] = []
    private var activeID: ObjectIdentifier?
    private var observers: [NSObjectProtocol] = []
    private var flushing = false
    private var retirements: [UUID: Task<Void, Never>] = [:]
    var onActiveChange: ((Session?) -> Void)?

    nonisolated init() {}

    var active: Session? {
        sessions.first { ObjectIdentifier($0) == activeID } ?? sessions.last
    }
    var hasPendingWork: Bool { !sessions.isEmpty || !retirements.isEmpty }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    func add(_ session: Session) {
        guard !sessions.contains(where: { $0 === session }) else { activate(session); return }
        sessions.append(session)
        if observers.isEmpty {
            for name in [NSWindow.didBecomeMainNotification, NSWindow.willCloseNotification] {
                observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
                    MainActor.assumeIsolated {
                        guard let self, let window = notification.object as? NSWindow,
                              let session = self.sessions.first(where: { $0.window === window }) else { return }
                        if name == NSWindow.willCloseNotification { self.remove(session) }
                        else { self.activate(session) }
                    }
                })
            }
        }
        activate(session)
    }

    func activate(_ session: Session) {
        guard sessions.contains(where: { $0 === session }) else { return }
        activeID = ObjectIdentifier(session)
        onActiveChange?(session)
    }

    func remove(_ session: Session) {
        guard let index = sessions.firstIndex(where: { $0 === session }) else { return }
        let wasActive = active === session
        sessions.remove(at: index)
        retire(session)
        if wasActive { activeID = sessions.last.map(ObjectIdentifier.init); onActiveChange?(active) }
    }

    func removeAll() {
        let previous = sessions
        sessions.removeAll(); activeID = nil
        previous.forEach { retire($0) }
        onActiveChange?(nil)
    }

    private func retire(_ session: Session) {
        session.shutdown()
        let id = UUID()
        retirements[id] = Task { @MainActor [weak self] in
            await session.shutdownAndWait()
            self?.retirements.removeValue(forKey: id)
        }
    }

    func drainRemovedAndWait() async {
        let pending = Array(retirements.values)
        for task in pending { await task.value }
    }

    func removeAllAndWait() async {
        removeAll()
        await drainRemovedAndWait()
    }

    /// The callback runs with all input fences held. Account deletion or the
    /// termination reply must happen in that callback, before input resumes.
    func flushAll(_ completion: @escaping (Bool, Session?) -> Void) {
        flushAllHolding { saved, failed, release in
            defer { release() }
            completion(saved, failed)
        }
    }

    /// The caller must release this idempotent token after its asynchronous
    /// account/termination transaction finishes, including every failure path.
    func flushAllHolding(forQuit: Bool = false, _ completion: @escaping (Bool, Session?, @escaping () -> Void) -> Void) {
        guard !flushing else { completion(false, active, {}); return }
        let snapshot = sessions
        guard !snapshot.isEmpty else { completion(true, nil, {}); return }
        var releases: [() -> Void] = []
        var released = false
        flushing = true
        let release: () -> Void = { [weak self] in
            guard !released else { return }
            released = true
            self?.flushing = false
            releases.reversed().forEach { $0() }
        }
        for session in snapshot {
            guard let resume = session.acquireExitInputFence() else {
                release(); completion(false, session, {}); return
            }
            releases.append(resume)
        }
        let expected = Set(snapshot.map(ObjectIdentifier.init))
        var pending = expected
        var failed: Session?
        for session in snapshot {
            let flush = forQuit ? session.flushForQuit : session.flushForSignOut
            flush { [weak self] saved in
                guard pending.remove(ObjectIdentifier(session)) != nil else { return }
                if !saved, failed == nil { failed = session }
                guard pending.isEmpty else { return }
                guard let self else { release(); completion(false, failed, {}); return }
                let unchanged = Set(self.sessions.map(ObjectIdentifier.init)) == expected
                completion(failed == nil && unchanged, failed ?? (unchanged ? nil : self.active), release)
            }
        }
    }
}
