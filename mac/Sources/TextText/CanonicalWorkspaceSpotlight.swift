import Foundation
import TextTextFileProviderKit
import TextTextSpotlight
import TextTextWorkspaceCore
import TextTextShareCore

struct CanonicalSpotlightScope: Equatable, Sendable {
    let root: URL
    let accountId: String
    let origin: URL
    let workspaceId: String
    let identities: [String: String]
    var namespace: String { origin.absoluteString + "\n" + accountId + "\n" + workspaceId + "\n" + root.standardizedFileURL.path }
    func isCurrent() -> Bool {
        let canonical = root.standardizedFileURL.resolvingSymlinksInPath()
        guard let binding = try? LocalVaultSyncBinding(origin: origin, workspaceId: workspaceId),
              (try? PortableWorkspaceBinding.read(root: canonical)) == binding,
              (try? LocalVaultAccountRootOwnership.requireNoAdoption(root: canonical)) != nil else { return false }
        let marker = LocalVaultDeviceState.directory(root: canonical).appendingPathComponent(LocalVaultAccountRootOwnership.fileName)
        guard marker.resolvingSymlinksInPath() == marker,
              let values = try? marker.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              values.isRegularFile == true, (values.fileSize ?? Int.max) <= 4096,
              let data = try? Data(contentsOf: marker), data.count <= 4096,
              let owner = try? JSONDecoder().decode(LocalVaultAccountRootOwnership.Owner.self, from: data) else { return false }
        return owner.version == 1 && owner.accountId == accountId && owner.binding == binding
            && owner.rootHash == TextTextStableDigest.sha256Hex(Data(canonical.path.utf8))
    }
}

/// File reads are separate from the main-thread index writer. Repeated refreshes
/// stat known files but never reopen an unchanged archive.
actor CanonicalSpotlightReader {
    struct Snapshot: Sendable {
        let documents: [WorkspaceSpotlightDocument]
        let archiveReads: Int
        let hasMore: Bool
    }
    private struct Cached { let revision: String; let document: WorkspaceSpotlightDocument }
    private var namespace: String?
    private var cache: [String: Cached] = [:]

    func reset() { cache.removeAll(); namespace = nil }

    func snapshot(_ scope: CanonicalSpotlightScope) -> Snapshot {
        if namespace != scope.namespace { cache.removeAll(); namespace = scope.namespace }
        guard scope.isCurrent() else { cache.removeAll(); return Snapshot(documents: [], archiveReads: 0, hasMore: false) }
        let store = LocalVaultDocumentStore(root: scope.root)
        let duplicates = Set(Dictionary(grouping: scope.identities, by: \.value).filter { $0.value.count != 1 }.keys)
        var next: [String: Cached] = [:], reads = 0, remaining = 32 * 1024 * 1024, hasMore = false
        for (path, id) in scope.identities.sorted(by: { $0.key < $1.key }).prefix(20_000) {
            guard UUID(uuidString: id) != nil, !duplicates.contains(id), let url = try? store.url(for: path),
                  let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey, .fileResourceIdentifierKey, .ubiquitousItemDownloadingStatusKey]),
                  values.isRegularFile == true, values.isSymbolicLink != true,
                  values.ubiquitousItemDownloadingStatus != .notDownloaded,
                  let size = values.fileSize, size <= 8 * 1024 * 1024 else { continue }
            let revision = "\(values.contentModificationDate?.timeIntervalSinceReferenceDate ?? 0):\(size):\(String(describing: values.fileResourceIdentifier)):\(id)"
            if let cached = cache[path], cached.revision == revision { next[path] = cached; continue }
            guard size <= remaining else { hasMore = true; continue }
            remaining -= size; reads += 1
            guard let file = try? store.readMetadata(path: path), MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId == id else { continue }
            let markdown = TextTextMarkdownPreviewRenderer.parse(file.contents.markdown)
            let snapshot = file.contents.documentJSON.flatMap { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any] }
            let content = snapshot?["schemaVersion"] as? Int == 1 ? snapshot?["content"] as? [String: Any] : nil
            let title = markdown.frontMatter["title"] ?? content?["title"] as? String ?? url.deletingPathExtension().lastPathComponent
            let document = WorkspaceSpotlightDocument(textTextId: id, workspaceId: scope.workspaceId,
                title: String(String(decoding: title.utf8.prefix(2048), as: UTF8.self).prefix(240)),
                kind: "document", status: file.publishedAt == nil ? "private" : "published", relativePath: path,
                fileURL: url, textContent: String(decoding: MarkdownIdentityCodec.body(from: file.contents.markdown).utf8.prefix(4 * 1024), as: UTF8.self),
                modifiedAt: values.contentModificationDate)
            next[path] = Cached(revision: revision, document: document)
        }
        cache = next
        return Snapshot(documents: next.values.map(\.document).sorted { $0.textTextId < $1.textTextId }, archiveReads: reads, hasMore: hasMore)
    }
}

/// One serial writer owns the app's Spotlight domain. New scope requests
/// supersede scanning work; an index write already in flight finishes before
/// the next clear, so it cannot repopulate a revoked account afterward.
@MainActor
final class CanonicalWorkspaceSpotlight {
    struct Backend {
        var clear: () async throws -> Void
        var remove: ([String]) async throws -> Void
        var index: ([WorkspaceSpotlightDocument]) async throws -> Void
        static func system() -> Self {
            let index = WorkspaceSpotlightIndexer()
            return Self(clear: {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    index.removeAll { error in if let error { c.resume(throwing: error) } else { c.resume() } }
                }
            }, remove: { ids in
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    index.remove(ids: ids) { error in if let error { c.resume(throwing: error) } else { c.resume() } }
                }
            }, index: { documents in
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    index.indexDocuments(documents) { error in if let error { c.resume(throwing: error) } else { c.resume() } }
                }
            })
        }
    }
    private let backend: Backend
    private let reader = CanonicalSpotlightReader()
    private var desired: CanonicalSpotlightScope?
    private var generation = 0
    private var appliedNamespace: String?
    private var needsInitialClear = true
    private var published: [String: WorkspaceSpotlightDocument] = [:]
    private var task: Task<Void, Never>?
    private(set) var lastError: String?
    init(backend: Backend) { self.backend = backend }

    func update(_ scope: CanonicalSpotlightScope?) {
        desired = scope; generation += 1
        start()
    }
    func settle() async {
        while let current = task { await current.value }
    }
    private func start() {
        guard task == nil else { return }
        let requested = generation, scope = desired
        task = Task { [weak self] in
            guard let self else { return }
            var more = false
            do {
                let snapshot: CanonicalSpotlightReader.Snapshot?
                if let scope { snapshot = await self.reader.snapshot(scope) }
                else { await self.reader.reset(); snapshot = nil }
                guard requested == self.generation else { self.finish(requested: requested, more: false); return }
                if self.needsInitialClear || self.appliedNamespace != scope?.namespace {
                    try await self.backend.clear()
                    self.published.removeAll(); self.appliedNamespace = scope?.namespace; self.needsInitialClear = false
                }
                guard requested == self.generation else { self.finish(requested: requested, more: false); return }
                let currentDocuments = scope?.isCurrent() == true ? snapshot?.documents ?? [] : []
                let documents = Dictionary(uniqueKeysWithValues: currentDocuments.map { ($0.textTextId, $0) })
                let removed = self.published.keys.filter { documents[$0] == nil }.sorted()
                if !removed.isEmpty { try await self.backend.remove(removed) }
                guard requested == self.generation else { self.finish(requested: requested, more: false); return }
                let changed = documents.values.filter { self.published[$0.textTextId] != $0 }.sorted { $0.textTextId < $1.textTextId }
                if !changed.isEmpty { try await self.backend.index(changed) }
                if let scope, !scope.isCurrent() {
                    try await self.backend.clear()
                    self.published.removeAll(); self.appliedNamespace = nil
                } else { self.published = documents }
                more = scope?.isCurrent() == true && snapshot?.hasMore == true
                self.lastError = nil
            } catch { self.lastError = error.localizedDescription }
            self.finish(requested: requested, more: more)
        }
    }
    private func finish(requested: Int, more: Bool) {
        task = nil
        if requested != generation || more { start() }
    }
}
