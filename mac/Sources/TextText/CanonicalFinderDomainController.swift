import FileProvider
import Foundation
import TextTextFileProviderKit

/// Registers the current account's primary vault in its own Finder domain.
/// Only the handoff is cleared on account changes, so the system retains any
/// pending local edits for the same account's next sign-in.
@MainActor
final class CanonicalFinderDomainController {
    nonisolated init() {}

    private static let registrationKey = "TextTextCanonicalFinderDomain"
    private struct Binding: Equatable {
        let origin: URL
        let accountId: String?
        let token: String
    }

    private var binding: Binding?
    private var registration: Task<Void, Never>?
    private var generation = UUID()
    private var manager: NSFileProviderManager?

    func refresh(credentials: Credentials, origin: URL) {
        guard (try? LocalVaultSyncBinding(origin: origin, workspaceId: "discovery")) != nil else { return }
        let next = Binding(origin: origin, accountId: credentials.accountId, token: credentials.token)
        if next != binding {
            stopRegistration()
            if let active = activeIdentifier, let old = FileProviderHandoffStore.load(domain: active)?.workspaces.first,
               old.origin != origin.absoluteString || old.accountId != next.accountId {
                suspend()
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
                try await self.register(descriptor)
            } catch {
                // Keep previously registered files available offline.
                // Another successful sync or sign-in may retry discovery.
            }
        }
    }

    private var activeIdentifier: String? {
        guard let value = UserDefaults.standard.string(forKey: Self.registrationKey),
              value.hasPrefix(CanonicalFinderWorkspace.domainPrefix) else { return nil }
        return value
    }

    private func register(_ descriptor: FileProviderWorkspace) async throws {
        guard let value = CanonicalFinderWorkspace.domainIdentifier(for: descriptor) else { return }
        let id = NSFileProviderDomainIdentifier(rawValue: value)
        let domains = try await NSFileProviderManager.domains()
        try Task.checkCancellation()
        if let active = activeIdentifier, active != value { FileProviderHandoffStore.clear(domain: active) }
        let handoff = FileProviderHandoff(workspaces: [descriptor])
        let changed = FileProviderHandoffStore.load(domain: value) != handoff
        if changed, !FileProviderHandoffStore.save(handoff, domain: value) { return }
        UserDefaults.standard.set(value, forKey: Self.registrationKey)
        let domain = domains.first(where: { $0.identifier == id }) ?? NSFileProviderDomain(identifier: id, displayName: descriptor.name)
        if !domains.contains(where: { $0.identifier == id }) {
            try await NSFileProviderManager.add(domain)
        }
        try Task.checkCancellation()
        manager = NSFileProviderManager(for: domain)
        signal()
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
        generation = UUID()
        registration?.cancel()
        registration = nil
    }

    func suspend() {
        stopRegistration()
        binding = nil
        manager = nil
        if let identifier = activeIdentifier {
            FileProviderHandoffStore.clear(domain: identifier)
            UserDefaults.standard.removeObject(forKey: Self.registrationKey)
        }
    }
}
