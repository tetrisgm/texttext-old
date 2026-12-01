import AppKit

@MainActor
protocol WorkspaceWindowSession: AnyObject {
    var window: NSWindow? { get }
    func acquireExitInputFence() -> (() -> Void)?
    func flushForSignOut(_ completion: @escaping (Bool) -> Void)
    func shutdown()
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
    var onActiveChange: ((Session?) -> Void)?

    nonisolated init() {}

    var active: Session? {
        sessions.first { ObjectIdentifier($0) == activeID } ?? sessions.last
    }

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
        session.shutdown()
        if wasActive { activeID = sessions.last.map(ObjectIdentifier.init); onActiveChange?(active) }
    }

    func removeAll() {
        let previous = sessions
        sessions.removeAll(); activeID = nil
        previous.forEach { $0.shutdown() }
        onActiveChange?(nil)
    }

    /// The callback runs with all input fences held. Account deletion or the
    /// termination reply must happen in that callback, before input resumes.
    func flushAll(_ completion: @escaping (Bool, Session?) -> Void) {
        guard !flushing else { completion(false, active); return }
        let snapshot = sessions
        guard !snapshot.isEmpty else { completion(true, nil); return }
        var releases: [() -> Void] = []
        for session in snapshot {
            guard let release = session.acquireExitInputFence() else {
                releases.reversed().forEach { $0() }; completion(false, session); return
            }
            releases.append(release)
        }
        flushing = true
        let expected = Set(snapshot.map(ObjectIdentifier.init))
        var pending = expected
        var failed: Session?
        for session in snapshot {
            session.flushForSignOut { [weak self] saved in
                guard pending.remove(ObjectIdentifier(session)) != nil else { return }
                if !saved, failed == nil { failed = session }
                guard pending.isEmpty else { return }
                defer { releases.reversed().forEach { $0() } }
                guard let self else { completion(false, failed); return }
                self.flushing = false
                let unchanged = Set(self.sessions.map(ObjectIdentifier.init)) == expected
                completion(failed == nil && unchanged, failed ?? (unchanged ? nil : self.active))
            }
        }
    }
}
