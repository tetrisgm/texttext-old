import FileProvider
import Foundation
import TextTextFileProviderKit

/// Registers the current account's primary vault in its own Finder domain.
/// Only the handoff is cleared on account changes, so the system retains any
/// pending local edits for the same account's next sign-in.
@MainActor
final class CanonicalFinderDomainController {
    nonisolated init() {}

    private let healthStatusMonitor = FileProviderStatusMonitor()
    private(set) var healthRoot: URL?
    private(set) var healthDomainEnabled: Bool?
    var healthSnapshot: FileProviderStatusSnapshot { healthStatusMonitor.snapshot }
    var onHealthChange: ((FileProviderStatusSnapshot) -> Void)? {
        get { healthStatusMonitor.onChange }
        set { healthStatusMonitor.onChange = newValue }
    }

    nonisolated private static let registrationKey = "TextTextCanonicalFinderDomain"
    private struct Binding: Equatable {
        let origin: URL
        let accountId: String?
        let token: String
    }

    private var binding: Binding?
    private var registration: Task<Void, Never>?
    private var generation = UUID()
    private var provisionalDomain: (id: String, generation: UUID)?
    private var manager: NSFileProviderManager?

    func refresh(credentials: Credentials, origin: URL) {
        guard (try? LocalVaultSyncBinding(origin: origin, workspaceId: "discovery")) != nil else { return }
        let next = Binding(origin: origin, accountId: credentials.accountId, token: credentials.token)
        if next != binding {
            stopRegistration()
            if let active = activeIdentifier {
                let old = FileProviderHandoffStore.load(domain: active)?.workspaces.first
                if old?.origin != origin.absoluteString || old?.accountId != next.accountId {
                    suspend()
                }
            }
            binding = next
        }
        guard registration == nil, let accountId = next.accountId else { return }
        let generation = self.generation
        registration = Task { [weak self] in
            defer { if self?.generation == generation { self?.registration = nil } }
            do {
                var request = URLRequest(url: origin.appendingPathComponent("api/vault"), timeoutInterval: 15)
                request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
                request.setValue(accountId, forHTTPHeaderField: "X-TextText-Account")
                let (data, response) = try await CanonicalFinderWorkspace.session.data(for: request)
                try Task.checkCancellation()
                guard let response = response as? HTTPURLResponse else { return }
                if response.statusCode == 401 || response.statusCode == 403 {
                    self?.suspend()
                    return
                }
                guard response.statusCode == 200, data.count <= 65_536 else { return }
                struct Workspace: Decodable { let workspaceId: String; let accountId: String }
                let workspace = try JSONDecoder().decode(Workspace.self, from: data)
                guard let self, workspace.accountId == accountId else { return }
                let descriptor = FileProviderWorkspace(name: "TextText Workspace", handle: workspace.workspaceId,
                    origin: origin.absoluteString, token: credentials.token, accountId: accountId)
                try await self.register(descriptor, generation: generation)
            } catch {
                // Keep previously registered files available offline.
                // Another successful sync or sign-in may retry discovery.
            }
        }
    }

    private var activeIdentifier: String? { Self.installedActiveIdentifier }

    nonisolated static var installedActiveIdentifier: String? {
        guard let value = UserDefaults.standard.string(forKey: registrationKey),
              value.hasPrefix(CanonicalFinderWorkspace.domainPrefix) else { return nil }
        return value
    }

    nonisolated static func newDomainDisplayName(for identifier: String) -> String {
        // macOS derives the mount directory from the display name. Previously
        // registered domains keep their names and may still have pending edits.
        "TextText Workspace " + identifier.suffix(12)
    }

    private func register(_ descriptor: FileProviderWorkspace, generation: UUID) async throws {
        guard let value = CanonicalFinderWorkspace.domainIdentifier(for: descriptor) else { return }
        let id = NSFileProviderDomainIdentifier(rawValue: value)
        let domains = try await NSFileProviderManager.domains()
        try Task.checkCancellation()
        guard self.generation == generation else { throw CancellationError() }
        if let active = activeIdentifier, active != value { FileProviderHandoffStore.clear(domain: active) }
        let handoff = FileProviderHandoff(workspaces: [descriptor])
        let changed = FileProviderHandoffStore.load(domain: value) != handoff
        if changed, !FileProviderHandoffStore.save(handoff, domain: value) { return }
        if activeIdentifier != value { provisionalDomain = (value, generation) }

        let domain: NSFileProviderDomain
        if let registered = domains.first(where: { $0.identifier == id }) {
            domain = registered
        } else {
            domain = NSFileProviderDomain(identifier: id, displayName: Self.newDomainDisplayName(for: value))
            do { try await NSFileProviderManager.add(domain) }
            catch {
                clearProvisionalDomain(generation: generation)
                throw error
            }
        }
        try Task.checkCancellation()
        guard self.generation == generation else { throw CancellationError() }
        provisionalDomain = nil
        UserDefaults.standard.set(value, forKey: Self.registrationKey)
        manager = NSFileProviderManager(for: domain)
        healthDomainEnabled = domain.userEnabled
        if domain.userEnabled { healthStatusMonitor.bind(to: domain) }
        else { healthStatusMonitor.unbind() }
        manager?.getUserVisibleURL(for: .rootContainer) { [weak self] url, _ in
            DispatchQueue.main.async {
                guard let self, self.generation == generation, self.activeIdentifier == value else { return }
                self.healthRoot = url
            }
        }
        signal()
    }

    private func clearProvisionalDomain(generation: UUID) {
        guard let provisionalDomain, provisionalDomain.generation == generation else { return }
        self.provisionalDomain = nil
        FileProviderHandoffStore.clear(domain: provisionalDomain.id)
    }

    func workspaceId(for scope: String) -> String? {
        guard scope == activeIdentifier, let descriptor = FileProviderHandoffStore.load(domain: scope)?.workspaces.first,
              CanonicalFinderWorkspace.domainIdentifier(for: descriptor) == scope else { return nil }
        return descriptor.handle
    }

    @discardableResult
    func signal() -> Bool {
        guard let manager else { return false }
        manager.signalEnumerator(for: .workingSet) { _ in }
        manager.signalEnumerator(for: .rootContainer) { _ in }
        return true
    }

    private func stopRegistration() {
        clearProvisionalDomain(generation: generation)
        generation = UUID()
        registration?.cancel()
        registration = nil
    }

    func suspend() {
        stopRegistration()
        binding = nil
        manager = nil
        healthRoot = nil
        healthDomainEnabled = nil
        healthStatusMonitor.unbind()
        if let identifier = activeIdentifier {
            FileProviderHandoffStore.clear(domain: identifier)
            UserDefaults.standard.removeObject(forKey: Self.registrationKey)
        }
    }
}
