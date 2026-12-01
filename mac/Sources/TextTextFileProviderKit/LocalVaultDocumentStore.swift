import Foundation
import Darwin
import ZIPFoundation
import TextTextWorkspaceCore

/// Reads and saves the actual document files. There is no HTTP or database
/// dependency. Callers retain the read hash and reconcile a rejected save.
public struct LocalVaultDocumentStore: Sendable {
    public let root: URL
    var writeObservationForTesting: (@Sendable (String) throws -> Void)?
    public init(root: URL) { self.root = root.standardizedFileURL.resolvingSymlinksInPath() }

    private func canonicalMarkdownEntry(_ archive: Archive) throws -> Entry {
        if let root = archive["text.md"] { return root }
        let candidates = archive.filter { entry in
            let parts = entry.path.split(separator: "/")
            return parts.count == 2 && parts[0].hasSuffix(".textbundle") && parts[1] == "text.md"
        }
        guard candidates.count == 1 else { throw Failure.invalidPath }
        return candidates[0]
    }

    private func publishedAt(_ archive: Archive, prefix: String) -> String? {
        let names = archive.filter { $0.path == "publication.json" || $0.path.hasSuffix("/publication.json") }
        guard names.count == 1, let marker = names.first,
              marker.path == prefix + "publication.json", marker.uncompressedSize <= 4_096 else { return nil }
        var bytes = Data()
        guard (try? archive.extract(marker) { chunk in bytes.append(chunk) }) != nil,
              bytes.count <= 4_096,
              let value = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
              Set(value.keys) == Set(["schemaVersion", "status", "publishedAt", "operationId"]),
              value["schemaVersion"] as? Int == 1, value["status"] as? String == "public",
              let date = value["publishedAt"] as? String,
              let operation = value["operationId"] as? String,
              operation.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$", options: .regularExpression) != nil,
              date.range(of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$", options: .regularExpression) != nil else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let parsed = formatter.date(from: date), formatter.string(from: parsed) == date else { return nil }
        return date
    }

    public struct Document: Sendable {
        public let path: String
        public let hash: String
        public let contents: TextTextTextBundleContents
        public let publishedAt: String?
    }

    public enum Failure: Error, LocalizedError {
        case invalidPath, changed, tooLarge, duplicateIdentity
        public var errorDescription: String? {
            switch self {
            case .invalidPath: return "Choose a TextPack inside this workspace folder."
            case .changed: return "This file changed. Your edit is still available to merge or save as a copy."
            case .tooLarge: return "This TextPack is too large to open in the local editor."
            case .duplicateIdentity: return "More than one TextPack has this item identity. Resolve the duplicate before opening a card link."
            }
        }
    }

    public func url(for path: String) throws -> URL {
        guard !path.isEmpty, !path.hasPrefix("/"),
              !path.split(separator: "/").contains(where: { $0 == ".." || $0.hasPrefix(".") }),
              (path as NSString).pathExtension.lowercased() == "textpack"
        else { throw Failure.invalidPath }
        let target = root.appendingPathComponent(path).standardizedFileURL.resolvingSymlinksInPath()
        guard target.path.hasPrefix(root.path + "/") else { throw Failure.invalidPath }
        return target
    }

    public func createFolder(_ path: String) throws {
        let target = try folderCreationTarget(path)
        guard try folderNameAvailable(target) else { throw Failure.changed }
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: false)
    }

    func folderCreationTarget(_ path: String) throws -> URL {
        try validateFolderCatalog([path])
        try FolderCaseRename(root: root).assertReadable()
        let parts = path.split(separator: "/").map(String.init)
        guard parts.allSatisfy({ part in
            !part.unicodeScalars.contains(where: { $0.value < 32 }) &&
            part.rangeOfCharacter(from: CharacterSet(charactersIn: "*?\"<>|")) == nil &&
            part.range(of: "^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\.|$)", options: [.regularExpression, .caseInsensitive]) == nil
        }) else { throw Failure.invalidPath }
        let parentPath = parts.dropLast().joined(separator: "/")
        let target = root.appendingPathComponent(path, isDirectory: true)
        let parent = target.deletingLastPathComponent()
        guard parent.standardizedFileURL.resolvingSymlinksInPath().path == parent.path else { throw Failure.invalidPath }
        if !parentPath.isEmpty, try !RetainedFileMove.exactRelativeExists(root: root, path: parentPath) {
            throw Failure.invalidPath
        }
        return target
    }

    func folderNameAvailable(_ target: URL) throws -> Bool {
        let name = target.lastPathComponent.precomposedStringWithCanonicalMapping.lowercased()
        let siblings = try FileManager.default.contentsOfDirectory(atPath: target.deletingLastPathComponent().path)
        return !siblings.contains {
            let sibling = $0.precomposedStringWithCanonicalMapping.lowercased()
            return sibling == name || sibling == ".\(name).icloud"
        }
    }

    /// Materialize visible directories. Catalog reconciliation separately removes only empty managed directories.
    public func ensureFolders(_ folders: [String]) throws {
        try validateFolderCatalog(folders)
        try FolderCaseRename(root: root).assertReadable()
        for path in folders {
            let parts = path.split(separator: "/", omittingEmptySubsequences: false)
            guard !parts.isEmpty, path.utf8.count <= 1024,
                  parts.allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") && !$0.contains("\\") && !$0.contains(":") && !$0.hasSuffix(" ") && !$0.hasSuffix(".") && !$0.lowercased().hasSuffix(".textpack") }) else { throw Failure.invalidPath }
            var current = root
            for part in parts {
                current.appendPathComponent(String(part), isDirectory: true)
                let placeholder = current.deletingLastPathComponent().appendingPathComponent(".\(part).icloud")
                guard !FileManager.default.fileExists(atPath: placeholder.path) else { throw Failure.invalidPath }
                if let attrs = try? FileManager.default.attributesOfItem(atPath: current.path) {
                    guard attrs[.type] as? FileAttributeType == .typeDirectory else { throw Failure.invalidPath }
                    if try !RetainedFileMove.exactLeafExists(current) {
                        let parent = current.deletingLastPathComponent()
                        let names = try FileManager.default.contentsOfDirectory(atPath: parent.path)
                        guard names.count <= 100_000 else { throw Failure.tooLarge }
                        var requested = stat(); guard lstat(current.path, &requested) == 0 else { throw Failure.changed }
                        let aliases = names.filter { name in
                            guard name.lowercased() == String(part).lowercased() else { return false }
                            var actual = stat()
                            return lstat(parent.appendingPathComponent(name).path, &actual) == 0 && actual.st_dev == requested.st_dev && actual.st_ino == requested.st_ino
                        }
                        guard aliases.count == 1, let actual = aliases.first else { throw Failure.changed }
                        let oldPath = String(parent.appendingPathComponent(actual).path.dropFirst(root.path.count + 1))
                        let newPath = String(current.path.dropFirst(root.path.count + 1))
                        try FolderCaseRename(root: root).rename(sourcePath: oldPath, destinationPath: newPath, observe: writeObservationForTesting)
                    }
                } else {
                    try FileManager.default.createDirectory(at: current, withIntermediateDirectories: false)
                }
                guard current.standardizedFileURL.resolvingSymlinksInPath().path == current.standardizedFileURL.path else { throw Failure.invalidPath }
            }
        }
    }

    public func validateFolderCatalog(_ folders: [String]) throws {
        guard folders.count <= 20_000 else { throw Failure.invalidPath }
        var requestedIdentities: [String: String] = [:]
        for path in folders {
            let parts = path.split(separator: "/", omittingEmptySubsequences: false)
            guard path.utf8.count <= 1024, !parts.isEmpty,
                  parts.allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") && !$0.contains("\\") && !$0.contains(":") && !$0.hasSuffix(" ") && !$0.hasSuffix(".") && !$0.lowercased().hasSuffix(".textpack") }) else { throw Failure.invalidPath }
            var prefix = ""
            for part in parts {
                prefix += (prefix.isEmpty ? "" : "/") + part
                var info = stat()
                if lstat(root.appendingPathComponent(prefix).path, &info) == 0 {
                    // Non-directory collisions remain per-folder failures so
                    // independent catalog entries can still materialize.
                    guard info.st_mode & S_IFMT == S_IFDIR else { break }
                    let identity = "\(info.st_dev):\(info.st_ino)"
                    if let previous = requestedIdentities[identity], previous != prefix { throw Failure.invalidPath }
                    requestedIdentities[identity] = prefix
                } else if errno != ENOENT { throw Failure.invalidPath }
            }
        }
    }

    /// Never recursively delete: rmdir is atomic and refuses even a concurrently created entry.
    public func removeEmptyManagedFolder(_ path: String) throws -> Bool {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard path.utf8.count <= 1024, !parts.isEmpty,
              parts.allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") && !$0.contains("\\") && !$0.contains(":") && !$0.hasSuffix(" ") && !$0.hasSuffix(".") && !$0.lowercased().hasSuffix(".textpack") }) else { throw Failure.invalidPath }
        // A retired spelling that only aliases the current catalog is already
        // absent. Never rmdir the live differently spelled directory through it.
        guard try RetainedFileMove.exactRelativeExists(root: root, path: path) else { return true }
        var target = root
        for part in parts {
            target.appendPathComponent(String(part), isDirectory: true)
            guard !FileManager.default.fileExists(atPath: target.deletingLastPathComponent().appendingPathComponent(".\(part).icloud").path),
                  target.resolvingSymlinksInPath().path == target.path else { throw Failure.invalidPath }
        }
        if let values = try? target.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey]),
           values.ubiquitousItemDownloadingStatus == .notDownloaded { return false }
        if !FileManager.default.fileExists(atPath: target.path) { return true }
        var removed = false
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(writingItemAt: target, options: .forDeleting, error: &coordinationError) { coordinated in
            guard coordinated.standardizedFileURL.path == target.standardizedFileURL.path,
                  coordinated.resolvingSymlinksInPath().path == target.path else { return }
            let result = coordinated.withUnsafeFileSystemRepresentation { pointer in pointer.map { Darwin.rmdir($0) } ?? -1 }
            removed = result == 0 || errno == ENOENT
        }
        if let coordinationError { throw coordinationError }
        return removed
    }

    public struct ListingEntry {
        public let path: String
        public let metadataRevision: String?
    }

    public func list() throws -> [String] { try listingEntries(requireComplete: false, includeRevision: false).map(\.path) }
    public func metadataListing() throws -> [ListingEntry] { try listingEntries(requireComplete: false, includeRevision: true) }
    /// Consult ZIP directory entries only on an explicit library lookup.
    public func isTemplateSource(path: String) throws -> Bool {
        if path.hasPrefix("Templates/") { return true }
        let archive = try Archive(url: url(for: path), accessMode: .read)
        guard let marker = archive.first(where: {
            let name = $0.path.split(separator: "/").last ?? ""
            return name.hasPrefix("texttext-template-source.") && name.hasSuffix(".role") && $0.uncompressedSize == 0
        }) else { return false }
        guard let id = MarkdownIdentityCodec.extract(from: try readMetadata(path: path).contents.markdown)?.itemId else { return false }
        let leaf = "texttext-template-source." + id + ".role"
        guard marker.path.split(separator: "/").last.map(String.init) == leaf else { return false }
        return archive[String(marker.path.dropLast(leaf.count)) + "template.json"] != nil
    }
    func generationPaths() throws -> [String] { try listingEntries(requireComplete: true, includeRevision: false).map(\.path) }
    static func validateGenerationInventoryCount(_ count: Int) throws {
        guard count <= 20_000 else { throw Failure.tooLarge }
    }
    private func listingEntries(requireComplete: Bool, includeRevision: Bool) throws -> [ListingEntry] {
        let keys: [URLResourceKey] = [.isRegularFileKey, .isSymbolicLinkKey] +
            (includeRevision ? [.contentModificationDateKey, .fileSizeKey, .fileResourceIdentifierKey] : [])
        var enumerationError: Error?
        guard let enumerator = FileManager.default.enumerator(at: root,
            includingPropertiesForKeys: keys, options: [.skipsHiddenFiles, .skipsPackageDescendants], errorHandler: { _, error in
                if requireComplete { enumerationError = error }
                return !requireComplete
            })
        else { throw CocoaError(.fileReadNoSuchFile) }
        var result: [ListingEntry] = []
        for case let file as URL in enumerator {
            let values = try file.resourceValues(forKeys: Set(keys))
            if values.isSymbolicLink == true { enumerator.skipDescendants(); continue }
            guard values.isRegularFile == true, file.pathExtension.lowercased() == "textpack" else { continue }
            let canonical = file.standardizedFileURL.resolvingSymlinksInPath().path
            guard canonical.hasPrefix(root.path + "/") else { continue }
            let revision = values.contentModificationDate.map {
                "\($0.timeIntervalSinceReferenceDate):\(values.fileSize ?? 0):\(String(describing: values.fileResourceIdentifier))"
            }
            result.append(ListingEntry(path: String(canonical.dropFirst(root.path.count + 1)), metadataRevision: revision))
            if requireComplete { try Self.validateGenerationInventoryCount(result.count) }
            else if result.count >= 20_000 { break }
        }
        if let enumerationError { throw enumerationError }
        return result.sorted { $0.path < $1.path }
    }

    /// Resolve a stable TextPack identity only when a link is opened. The
    /// folder listing stays cheap, and ambiguous copies fail closed.
    public func path(forItemId itemId: String) throws -> String? {
        guard itemId.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$", options: .regularExpression) != nil else {
            throw Failure.invalidPath
        }
        var match: String?
        for path in try list() {
            guard let document = try? readMetadata(path: path),
                  MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId == itemId else { continue }
            if match != nil { throw Failure.duplicateIdentity }
            match = path
        }
        return match
    }

    public func read(path: String) throws -> Document {
        try ReplacementRecoveryRegistry(root: root).assertPathReadable(path)
        let target = try url(for: path)
        var outcome: Result<Document, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: target, options: [], error: &coordinationError) { coordinated in
            outcome = Result { try readUncoordinated(path: path, url: coordinated) }
        }
        if let coordinationError { throw coordinationError }
        guard let outcome else { throw CocoaError(.fileReadUnknown) }
        return try outcome.get()
    }

    /// A validated copy of the exact saved archive, including opaque entries.
    /// Export never regenerates the package or creates source history files.
    public func exportSnapshot(path: String, expectedItemId: String, expectedHash: String? = nil) throws -> Data {
        try ReplacementRecoveryRegistry(root: root).assertPathReadable(path)
        let target = try url(for: path)
        var result: Result<Data, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: target, options: [], error: &coordinationError) { coordinated in
            result = Result {
                let bytes = try StableFileSnapshot.read(coordinated)
                let document = try parseDocument(path: path, bytes: bytes, preserveHistory: false)
                guard MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId == expectedItemId,
                      expectedHash == nil || document.hash == expectedHash else { throw Failure.changed }
                try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: expectedItemId, path: path)
                return bytes
            }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw CocoaError(.fileReadUnknown) }
        return try result.get()
    }

    /// Collection sorting reads text metadata without expanding image entries.
    /// Template callers can opt into the small JSON look entries without loading assets.
    public func readMetadata(path: String, includeTemplate: Bool = false) throws -> Document {
        try readMetadata(path: path, includeTemplate: includeTemplate, inspectOnly: false)
    }
    /// Identity discovery is not admission and never repairs retained work.
    func generationMetadata(path: String) throws -> Document {
        try readMetadata(path: path, includeTemplate: false, inspectOnly: true)
    }
    func generationDocument(path: String) throws -> Document {
        let bytes = try StableFileSnapshot.read(generationURL(path))
        return try parseDocument(path: path, bytes: bytes, preserveHistory: false)
    }
    private func generationURL(_ path: String) throws -> URL {
        _ = try url(for: path)
        var target = root
        let components = path.split(separator: "/")
        for (index, component) in components.enumerated() {
            target.appendPathComponent(String(component))
            var info = stat()
            guard lstat(target.path, &info) == 0,
                  info.st_mode & S_IFMT == (index == components.count - 1 ? S_IFREG : S_IFDIR) else { throw Failure.invalidPath }
        }
        return target
    }
    private func readMetadata(path: String, includeTemplate: Bool, inspectOnly: Bool) throws -> Document {
        if !inspectOnly { try ReplacementRecoveryRegistry(root: root).assertPathReadable(path) }
        let target = try inspectOnly ? generationURL(path) : url(for: path)
        var outcome: Result<Document, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: target, options: [], error: &coordinationError) { coordinated in
            outcome = Result {
                let bytes = try StableFileSnapshot.read(coordinated)
                let archive = try Archive(data: bytes, accessMode: .read)
                let key = try canonicalMarkdownEntry(archive).path
                let prefix = String(key.dropLast("text.md".count))
                let entries: Set<String> = includeTemplate
                    ? [key, prefix + "document.json", prefix + "template.json", prefix + "template-source.json", prefix + TextTextProjectionBaseline.entryName]
                    : [key, prefix + "document.json", prefix + TextTextProjectionBaseline.entryName]
                var selected: [String: Data] = [:], expanded: UInt64 = 0
                for entry in archive where entries.contains(entry.path) {
                    expanded += entry.uncompressedSize
                    guard expanded <= (includeTemplate ? 8 : 4) * 1024 * 1024, selected[entry.path] == nil else { throw Failure.tooLarge }
                    var data = Data()
                    _ = try archive.extract(entry) { data.append($0) }
                    selected[entry.path] = data
                }
                guard let raw = selected[key] else { throw Failure.invalidPath }
                let document = selected[prefix + "document.json"]
                let template = selected[prefix + "template.json"]
                let templateSource = selected[prefix + "template-source.json"]
                let projection = selected[prefix + TextTextProjectionBaseline.entryName]
                let contents = TextTextTextBundleContents(markdown: String(decoding: raw, as: UTF8.self), sourceURL: nil,
                    documentJSON: document.map { String(decoding: $0, as: UTF8.self) },
                    templateJSON: template.map { String(decoding: $0, as: UTF8.self) },
                    templateAuthoringSourceJSON: templateSource.map { String(decoding: $0, as: UTF8.self) },
                    projectionJSON: projection.map { String(decoding: $0, as: UTF8.self) },
                    assets: [], logicalSize: Int(expanded))
                if !inspectOnly { try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: MarkdownIdentityCodec.extract(from: contents.markdown)?.itemId, path: path) }
                return Document(path: path, hash: TextTextStableDigest.sha256Hex(bytes), contents: contents,
                    publishedAt: publishedAt(archive, prefix: prefix))
            }
        }
        if let coordinationError { throw coordinationError }
        guard let outcome else { throw CocoaError(.fileReadUnknown) }
        return try outcome.get()
    }

    /// Read only document.json from bookmark TextPacks. The feed's Read Later
    /// list and saved state share this bounded local metadata scan.
    public func keptFeedEntries() throws -> [[String: String]] {
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: nil)
        var entries: [String: [String: String]] = [:]
        for path in try list() where path.hasPrefix("Bookmarks/") {
            let target = try url(for: path)
            var outcome: Result<[String: String]?, Error>?
            var coordinationError: NSError?
            NSFileCoordinator().coordinate(readingItemAt: target, options: [], error: &coordinationError) { coordinated in
                outcome = Result {
                    let bytes = try StableFileSnapshot.read(coordinated)
                    let archive = try Archive(data: bytes, accessMode: .read)
                    let markdown = try canonicalMarkdownEntry(archive)
                    let prefix = String(markdown.path.dropLast("text.md".count))
                    guard let entry = archive[prefix + "document.json"] else { return nil }
                    guard entry.type == .file, entry.uncompressedSize <= 4 * 1024 * 1024 else { throw Failure.tooLarge }
                    var data = Data()
                    _ = try archive.extract(entry) { chunk in
                        guard data.count <= 4 * 1024 * 1024 - chunk.count else { throw Failure.tooLarge }
                        data.append(chunk)
                    }
                    guard let document = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                          let content = document["content"] as? [String: Any],
                          let fields = content["fields"] as? [String: Any],
                          fields["texttextFeedEntry"] as? String == "v1" else { return nil }
                    guard let hash = fields["feedEntryHash"] as? String,
                          hash.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else { return nil }
                    let title = String((content["title"] as? String ?? "Saved story").prefix(300))
                    let source = String((fields["feedTitle"] as? String ?? "").prefix(160))
                    let keptAt = String((fields["keptAt"] as? String ?? "").prefix(32))
                    var saved = ["hash": hash, "path": path, "title": title, "source": source, "keptAt": keptAt]
                    if let topic = fields["feedTopic"] as? String, !topic.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        saved["topic"] = String(topic.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
                    }
                    if let readAt = fields["texttextBookmarkReadAt"] as? String, !readAt.isEmpty {
                        saved["readAt"] = String(readAt.prefix(32))
                    }
                    if let progress = fields["texttextFeedReadingProgress"] as? Int, (0...100).contains(progress) {
                        saved["progress"] = String(progress)
                    }
                    return saved
                }
            }
            if let coordinationError { throw coordinationError }
            guard let outcome else { throw CocoaError(.fileReadUnknown) }
            if let entry = try outcome.get(), let hash = entry["hash"] {
                let previous = entries[hash]
                if previous == nil || (entry["keptAt"] ?? "") > (previous?["keptAt"] ?? "") {
                    entries[hash] = entry
                }
            }
        }
        return entries.values.sorted {
            if $0["keptAt"] != $1["keptAt"] { return ($0["keptAt"] ?? "") > ($1["keptAt"] ?? "") }
            return ($0["path"] ?? "") < ($1["path"] ?? "")
        }
    }

    public func keptFeedEntryHashes() throws -> [String] {
        try keptFeedEntries().compactMap { $0["hash"] }.sorted()
    }

    /// Read only metadata for deliberate, unsaved story reads. These packs are
    /// ordinary articles in Feeds/History, separate from saved Bookmarks.
    public func readFeedEntries() throws -> [[String: String]] {
        let paths = try list().filter { $0.hasPrefix("Feeds/History/") && $0.hasSuffix(".textpack") }
        guard paths.count <= 2048 else { throw Failure.tooLarge }
        var records: [String: [String: String]] = [:], inspected = 0
        for path in paths {
            let file = try readMetadata(path: path)
            inspected += file.contents.logicalSize
            guard inspected <= 64 * 1024 * 1024 else { throw Failure.tooLarge }
            guard let raw = file.contents.documentJSON,
                  let document = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
                  let content = document["content"] as? [String: Any],
                  let fields = content["fields"] as? [String: Any],
                  fields["texttextFeedHistoryEntry"] as? String == "v1",
                  let hash = fields["feedEntryHash"] as? String,
                  hash.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
                  let viewedAt = (fields["viewedAt"] as? String) ?? (fields["readAt"] as? String), !viewedAt.isEmpty else { continue }
            var entry = ["hash": hash, "path": path, "revision": file.hash,
                "title": String((content["title"] as? String ?? "Read story").prefix(300)),
                "source": String((fields["feedTitle"] as? String ?? "").prefix(160)),
                "viewedAt": String(viewedAt.prefix(32))]
            if let readAt = fields["readAt"] as? String, !readAt.isEmpty { entry["readAt"] = String(readAt.prefix(32)) }
            if let progress = fields["texttextFeedReadingProgress"] as? Int, (0...100).contains(progress) { entry["progress"] = String(progress) }
            if let topic = fields["feedTopic"] as? String, !topic.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                entry["topic"] = String(topic.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
            }
            if records[hash] == nil || (entry["viewedAt"] ?? "") > (records[hash]?["viewedAt"] ?? "") {
                records[hash] = entry
            }
        }
        return records.values.sorted {
            if $0["viewedAt"] != $1["viewedAt"] { return ($0["viewedAt"] ?? "") > ($1["viewedAt"] ?? "") }
            return ($0["path"] ?? "") < ($1["path"] ?? "")
        }
    }

    /// Extract only definition metadata; image entries are never inflated.
    public func folderViews(folder: String) throws -> [[String: String]] {
        let sentinel = try url(for: (folder.isEmpty ? "" : folder + "/") + "Folder view.textpack")
        let directory = sentinel.deletingLastPathComponent()
        let children: [URL]
        do {
            children = try FileManager.default.contentsOfDirectory(at: directory,
                includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey], options: [.skipsHiddenFiles])
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            // A new notebook has no folder view until its first note creates the directory.
            return []
        }
        let candidates = children.filter { $0.pathExtension.lowercased() == "textpack" }
        var returnedBytes = 0, result: [[String: String]] = []
        for child in candidates.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            let values = try child.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard values.isRegularFile == true, values.isSymbolicLink != true else { continue }
            guard child.standardizedFileURL.resolvingSymlinksInPath().deletingLastPathComponent() == directory else { throw Failure.invalidPath }
            guard var file = try LocalVaultFolderMetadataCache.read(child) else { continue }
            file["path"] = (folder.isEmpty ? "" : folder + "/") + child.lastPathComponent
            returnedBytes += file.values.reduce(0) { $0 + $1.utf8.count }
            guard returnedBytes <= 4 * 1024 * 1024 else { throw Failure.tooLarge }
            result.append(file)
            guard result.count <= 16 else { throw Failure.tooLarge }
        }
        return result
    }

    public func rename(path: String, expectedHash: String, newPath: String) throws -> Document {
        var source = try url(for: path), destination = try url(for: newPath)
        let leafCaseRequest = path != newPath && (path as NSString).deletingLastPathComponent == (newPath as NSString).deletingLastPathComponent &&
            (path as NSString).lastPathComponent.lowercased() == (newPath as NSString).lastPathComponent.lowercased()
        if leafCaseRequest {
            // Validation above still binds both paths to this root. Preserve
            // requested leaf spelling; realpath resolves aliases to old case.
            source = root.appendingPathComponent(path).standardizedFileURL
            destination = root.appendingPathComponent(newPath).standardizedFileURL
        }
        if source == destination {
            let current = try read(path: path)
            guard current.hash == expectedHash else { throw Failure.changed }
            return current
        }
        let sourcePresent = leafCaseRequest ? try RetainedFileMove.exactLeafExists(source) : FileManager.default.fileExists(atPath: source.path)
        if !sourcePresent, FileManager.default.fileExists(atPath: destination.path) {
            let registry = ReplacementRecoveryRegistry(root: root)
            let candidates = try registry.entries().filter { $0.kind == "move" && $0.path == path && $0.destinationPath == newPath && $0.expectedHash == expectedHash }
            guard !candidates.isEmpty else { throw Failure.changed }
            for entry in candidates {
                try registry.assertReadable(itemId: entry.itemId, path: newPath)
                let inspection = try registry.inspect(entry)
                let bytes = try StableFileSnapshot.read(destination)
                guard bytes == inspection.prepared else { throw Failure.changed }
                let document = try parseDocument(path: newPath, bytes: bytes, preserveHistory: true)
                guard MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId == entry.itemId else { throw Failure.changed }
                return document
            }
        }
        var outcome: Result<Document, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(writingItemAt: source, options: .forMoving,
            writingItemAt: destination, options: [], error: &coordinationError) { from, to in
            outcome = Result {
                let current = try readUncoordinated(path: path, url: from)
                guard current.hash == expectedHash else { throw Failure.changed }
                guard let itemId = MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId else { throw Failure.invalidPath }
                try FileManager.default.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
                let state = LocalVaultDeviceState.directory(root: root)
                if FileManager.default.fileExists(atPath: state.appendingPathComponent(LocalVaultAccountRootOwnership.fileName).path) {
                    try RetainedReplacementProfile.prepare(root: root)
                }
                let registry = ReplacementRecoveryRegistry(root: root), operation = UUID()
                let caseOnly = try RetainedFileMove.caseOnlyAlias(from, to)
                _ = try RetainedFileMove.move(from, to: to, expectedHash: expectedHash, recoveryRoot: registry.recoveryRoot(path: path),
                    operation: operation, lease: registry.captureLease(operation: operation), caseOnly: caseOnly) { stage in
                    if stage == "prepared" { try registry.register(operation: operation, itemId: itemId, path: path,
                        expectedHash: expectedHash, preparedHash: expectedHash, workspaceStaging: true, kind: "move", destinationPath: newPath, caseOnly: caseOnly, storageFilename: from.lastPathComponent) }
                    try writeObservationForTesting?(stage == "prepared" ? "movePrepared" : stage)
                }
                try writeObservationForTesting?("renamed")
                return Document(path: newPath, hash: current.hash, contents: current.contents, publishedAt: current.publishedAt)
            }
        }
        if let coordinationError { throw coordinationError }
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        return try outcome.get()
    }

    public func delete(path: String, expectedHash: String) throws {
        try removeRetaining(path: path, expectedHash: expectedHash, recordDeletion: true)
    }

    public func readRevision(path: String, hash: String) throws -> Document {
        _ = try url(for: path)
        guard hash.count == 64, hash.allSatisfy({ $0.isHexDigit }) else { throw Failure.invalidPath }
        let saved = root.appendingPathComponent(".texttext/history/\(hash).textpack")
        guard saved.resolvingSymlinksInPath().path == saved.path else { throw Failure.invalidPath }
        let document = try readUncoordinated(path: path, url: saved)
        guard document.hash == hash else { throw Failure.changed }
        return document
    }

    /// Clone the exact observed archive, changing only its embedded identity.
    /// Opaque entries and metadata survive because this never rematerializes
    /// the package from the subset of fields understood by the current app.
    /// Mutation receipts belong to the old identity and must not be inherited.
    public func clone(path: String, sourceHash: String? = nil, newPath: String,
                      documentJSON: String? = nil, templateJSON: String? = nil,
                      templateAuthoringSourceJSON: String? = nil, newItemId: UUID = UUID()) throws -> Document {
        let source = try sourceHash.map { try readRevision(path: path, hash: $0) } ?? read(path: path)
        let destination = try url(for: newPath)
        let saved = root.appendingPathComponent(".texttext/history/\(source.hash).textpack")
        guard saved.resolvingSymlinksInPath().path == saved.path else { throw Failure.invalidPath }
        let bytes = try Data(contentsOf: saved)
        guard TextTextStableDigest.sha256Hex(bytes) == source.hash else { throw Failure.changed }
        let parent = destination.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
        let temporary = parent.appendingPathComponent(".texttext-clone-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let packed = temporary.appendingPathComponent("clone.textpack")
        try bytes.write(to: packed)
        do {
            let archive = try Archive(url: packed, accessMode: .update)
            let entry = try canonicalMarkdownEntry(archive)
            let entryPath = entry.path
            var original = Data()
            _ = try archive.extract(entry) { original.append($0) }
            let prefix = String(entryPath.dropLast("text.md".count))
            let inheritedReceipts = archive.filter { $0.path.hasPrefix(prefix + "net.texttext.mutations/") }.map(\.path)
            // Removing an entry shifts archive offsets; resolve each entry anew.
            for path in inheritedReceipts { if let receipt = archive[path] { try archive.remove(receipt) } }
            guard let markdown = String(data: original, encoding: .utf8) else { throw Failure.invalidPath }
            let identity = MarkdownIdentityCodec.extract(from: markdown)
            let replacement = MarkdownIdentityCodec.inject(into: markdown,
                itemId: newItemId.uuidString.lowercased(), folderId: nil, kind: identity?.kind)
            let replacementURL = temporary.appendingPathComponent("text.md")
            try Data(replacement.utf8).write(to: replacementURL)
            guard let currentMarkdown = archive[entryPath] else { throw Failure.invalidPath }
            try archive.remove(currentMarkdown)
            try archive.addEntry(with: entryPath, fileURL: replacementURL, compressionMethod: .deflate)
        }
        // Apply look metadata to the private package before publishing its new
        // identity. A failed customization must never leave a partial library item.
        if documentJSON != nil || templateJSON != nil || templateAuthoringSourceJSON != nil {
            let stagingStore = LocalVaultDocumentStore(root: temporary)
            let draft = try stagingStore.read(path: "clone.textpack")
            let snapshot = documentJSON ?? draft.contents.documentJSON
            let definition = templateJSON ?? draft.contents.templateJSON
            guard let snapshot, let definition,
                  snapshot.utf8.count <= 2_000_000, definition.utf8.count <= 2_000_000,
                  let document = try JSONSerialization.jsonObject(with: Data(snapshot.utf8)) as? [String: Any],
                  let template = try JSONSerialization.jsonObject(with: Data(definition.utf8)) as? [String: Any],
                  document["schemaVersion"] as? Int == 1, template["schemaVersion"] as? Int == 1,
                  template["engineVersion"] as? Int == 1,
                  let presentation = document["presentation"] as? [String: Any],
                  let reference = presentation["template"] as? [String: Any],
                  let id = template["id"] as? String, !id.isEmpty,
                  let version = template["version"] as? Int, version > 0,
                  reference["id"] as? String == id, reference["version"] as? Int == version else {
                throw TextTextTextBundleError.invalidPackage("The saved look must match its document.")
            }
            if let templateAuthoringSourceJSON {
                guard templateAuthoringSourceJSON.utf8.count <= 2_000_000,
                      (try JSONSerialization.jsonObject(with: Data(templateAuthoringSourceJSON.utf8))) is [String: Any] else {
                    throw TextTextTextBundleError.invalidPackage("Invalid template authoring source.")
                }
            }
            _ = try stagingStore.write(path: draft.path, expectedHash: draft.hash,
                markdown: draft.contents.markdown,
                documentJSON: snapshot,
                templateJSON: definition,
                templateAuthoringSourceJSON: templateJSON == nil
                    ? templateAuthoringSourceJSON ?? draft.contents.templateAuthoringSourceJSON
                    : templateAuthoringSourceJSON)
        }
        let handle = try FileHandle(forWritingTo: packed)
        try handle.synchronize(); try handle.close()
        let prepared = try readUncoordinated(path: newPath, url: packed)
        var outcome: Result<Document, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(writingItemAt: destination, options: [], error: &coordinationError) { target in
            outcome = Result {
                // The final rename refuses existing targets, including races.
                // The new identity is already present before the file appears.
                try FileManager.default.moveItem(at: packed, to: target)
                try writeObservationForTesting?("cloned")
                return prepared
            }
        }
        if let coordinationError { throw coordinationError }
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        return try outcome.get()
    }

    private func preserve(_ bytes: Data, hash: String) throws {
        let recovery = root.appendingPathComponent(".texttext/history", isDirectory: true)
        guard recovery.resolvingSymlinksInPath().path == recovery.path else { throw Failure.invalidPath }
        try FileManager.default.createDirectory(at: recovery, withIntermediateDirectories: true)
        let saved = recovery.appendingPathComponent(hash + ".textpack")
        if !FileManager.default.fileExists(atPath: saved.path) {
            try bytes.write(to: saved, options: .atomic)
        }
    }

    private func readUncoordinated(path: String, url: URL) throws -> Document {
        // Bound bridge memory before ZIP parsing; the package reader also
        // validates expanded entry sizes and rejects traversal/symlink entries.
        let bytes = try StableFileSnapshot.read(url)
        let document = try parseDocument(path: path, bytes: bytes, preserveHistory: false)
        try ReplacementRecoveryRegistry(root: root).assertReadable(itemId: MarkdownIdentityCodec.extract(from: document.contents.markdown)?.itemId, path: path)
        try preserve(bytes, hash: document.hash)
        return document
    }

    func parseDocument(path: String, bytes: Data, preserveHistory: Bool) throws -> Document {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        // Parse the exact bytes hashed, even if an uncoordinated external
        // writer replaces the original while this read is running.
        let copy = temporary.appendingPathComponent("read.textpack")
        try bytes.write(to: copy)
        let archive = try Archive(url: copy, accessMode: .read)
        var expanded: UInt64 = 0
        for entry in archive {
            guard entry.uncompressedSize <= 64 * 1024 * 1024 - expanded else { throw Failure.tooLarge }
            expanded += entry.uncompressedSize
        }
        let contents = try TextTextTextBundlePackage.read(from: copy, in: temporary)
        let hash = TextTextStableDigest.sha256Hex(bytes)
        // Keep the exact version observed by the editor so an external
        // asset replacement can still produce a complete conflict copy.
        if preserveHistory { try preserve(bytes, hash: hash) }
        let prefix = String(try canonicalMarkdownEntry(archive).path.dropLast("text.md".count))
        return Document(path: path, hash: hash, contents: contents, publishedAt: publishedAt(archive, prefix: prefix))
    }

    /// Capture the actual inode at the deletion boundary without unlinking it.
    /// Callers must fence the stable item identity before acknowledging deletion.
    func removeRetaining(path: String, expectedHash: String, recordDeletion: Bool = false) throws {
        let target = try url(for: path)
        var outcome: Result<Void, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(writingItemAt: target, options: .forDeleting, error: &coordinationError) { coordinated in
            outcome = Result {
                let current = try readUncoordinated(path: path, url: coordinated)
                guard current.hash == expectedHash, let itemId = MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId else { throw Failure.changed }
                if recordDeletion { try LocalVaultDeviceState.clearPriorDeletionForRestoredFile(root: root, itemId: itemId, path: path, expectedHash: expectedHash) }
                let state = LocalVaultDeviceState.directory(root: root)
                if FileManager.default.fileExists(atPath: state.appendingPathComponent(LocalVaultAccountRootOwnership.fileName).path) {
                    try RetainedReplacementProfile.prepare(root: root)
                }
                let historyBytes = try StableFileSnapshot.read(coordinated)
                guard TextTextStableDigest.sha256Hex(historyBytes) == expectedHash else { throw Failure.changed }
                try preserve(historyBytes, hash: expectedHash)
                let history = root.appendingPathComponent(".texttext/history/" + expectedHash + ".textpack")
                guard try StableFileSnapshot.read(history) == historyBytes else { throw Failure.changed }
                let registry = ReplacementRecoveryRegistry(root: root), operation = UUID()
                _ = try RetainedFileRemoval.capture(coordinated, expectedHash: expectedHash, recoveryRoot: registry.recoveryRoot(path: path), operation: operation, lease: registry.captureLease(operation: operation)) { stage in
                    if stage == "prepared" { try registry.register(operation: operation, itemId: itemId, path: path,
                        expectedHash: expectedHash, preparedHash: expectedHash, workspaceStaging: true, kind: "removal", userDeletion: recordDeletion, storageFilename: coordinated.lastPathComponent) }
                    try writeObservationForTesting?(stage == "prepared" ? "removalPrepared" : stage)
                }
                try writeObservationForTesting?("beforeDeletionMarker")
                if recordDeletion {
                    try registry.assertReadable(itemId: itemId) { stage in
                        try writeObservationForTesting?(stage == "markerWritten" ? "deletionMarkerWritten" : stage)
                    }
                }
            }
        }
        if let coordinationError { throw coordinationError }
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        try outcome.get()
    }

    /// Retain the inode actually displaced by the OS exchange. A matching
    /// visible candidate never acknowledges an unresolved competing version.
    private func publishRetainedReplacement(path: String, target: URL, expectedHash: String, bytes: Data, itemId: String?) throws {
        let state = LocalVaultDeviceState.directory(root: root)
        if FileManager.default.fileExists(atPath: state.appendingPathComponent(LocalVaultAccountRootOwnership.fileName).path) {
            try RetainedReplacementProfile.prepare(root: root)
        }
        let registry = ReplacementRecoveryRegistry(root: root)
        let operation = UUID()
        _ = try RetainedFileReplacement.replace(target, expectedHash: expectedHash, prepared: bytes, operation: operation,
            recoveryRoot: registry.recoveryRoot(path: path)) { stage in
            if stage == "prepared" {
                try registry.register(operation: operation, itemId: itemId ?? "", path: path, expectedHash: expectedHash,
                    preparedHash: TextTextStableDigest.sha256Hex(bytes), workspaceStaging: true, storageFilename: target.lastPathComponent,
                    identityMode: itemId == nil ? "path" : nil)
            }
            try writeObservationForTesting?(stage == "prepared" ? "retainedPrepared" : stage)
        }
    }

    /// Publish already validated archive bytes under the same coordinated CAS
    /// used by editor writes. The shared editor stages the intent before calling.
    func replaceExact(path: String, expectedHash: String, bytes: Data) throws -> Document {
        guard bytes.count <= 64 * 1024 * 1024 else { throw Failure.tooLarge }
        let target = try url(for: path)
        var outcome: Result<Document, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(writingItemAt: target, options: .forReplacing, error: &coordinationError) { coordinated in
            outcome = Result {
                let current = try readUncoordinated(path: path, url: coordinated)
                guard current.hash == expectedHash else { throw Failure.changed }
                let parent = coordinated.deletingLastPathComponent()
                let packed = parent.appendingPathComponent(".texttext-binary-\(UUID().uuidString).textpack")
                defer { try? FileManager.default.removeItem(at: packed) }
                try bytes.write(to: packed, options: .atomic)
                let replacement = try readUncoordinated(path: path, url: packed)
                let identity = MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId
                guard identity == MarkdownIdentityCodec.extract(from: replacement.contents.markdown)?.itemId else { throw Failure.changed }
                try writeObservationForTesting?("prepared")
                let latest = try StableFileSnapshot.read(coordinated)
                guard TextTextStableDigest.sha256Hex(latest) == expectedHash else { throw Failure.changed }
                try preserve(latest, hash: expectedHash)
                try publishRetainedReplacement(path: path, target: coordinated, expectedHash: expectedHash, bytes: bytes, itemId: identity)
                try writeObservationForTesting?("replaced")
                return replacement
            }
        }
        if let coordinationError { throw coordinationError }
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        return try outcome.get()
    }

    public func write(path: String, expectedHash: String, markdown: String,
                      documentJSON: String?, templateJSON: String?,
                      templateAuthoringSourceJSON: String?,
                      projectionJSON: String? = nil,
                      addedAssets: [TextTextTextBundleAsset] = [],
                      mutationKey: String? = nil, mutationFingerprint: String? = nil) throws -> Document {
        if let mutationKey {
            guard !mutationKey.isEmpty, mutationKey.utf8.count <= 256,
                  mutationFingerprint?.utf8.count == 64 else {
                throw TextTextTextBundleError.invalidPackage("Invalid mutation identity")
            }
        }
        let target = try url(for: path)
        var outcome: Result<Document, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(writingItemAt: target, options: .forReplacing, error: &coordinationError) { coordinated in
            outcome = Result {
                let current = try readUncoordinated(path: path, url: coordinated)
                let receiptPath = try mutationKey.map {
                    let archive = try Archive(url: coordinated, accessMode: .read)
                    let prefix = String(try canonicalMarkdownEntry(archive).path.dropLast("text.md".count))
                    return prefix + "net.texttext.mutations/" + TextTextStableDigest.sha256Hex(Data($0.utf8)) + ".json"
                }
                if let receiptPath {
                    let existingArchive = try Archive(url: coordinated, accessMode: .read)
                    if let entry = existingArchive[receiptPath] {
                        guard entry.uncompressedSize <= 1024 else { throw Failure.tooLarge }
                        var bytes = Data(); _ = try existingArchive.extract(entry) { bytes.append($0) }
                        let receipt = try JSONSerialization.jsonObject(with: bytes) as? [String: String]
                        guard receipt?["fingerprint"] == mutationFingerprint else {
                            throw TextTextTextBundleError.invalidPackage("Mutation key already used for different content")
                        }
                        return current
                    }
                    let receiptDirectory = (receiptPath as NSString).deletingLastPathComponent + "/"
                    guard existingArchive.filter({ $0.path.hasPrefix(receiptDirectory) }).count < 4096 else {
                        throw TextTextTextBundleError.invalidPackage("Document mutation receipt limit reached")
                    }
                }
                guard current.hash == expectedHash else { throw Failure.changed }
                let before = current.contents
                let occupied = Dictionary(uniqueKeysWithValues: before.assets.map {
                    ($0.filename.precomposedStringWithCanonicalMapping.lowercased(), $0)
                })
                var additions = Set<String>()
                var addedSize = 0
                var newAssets: [TextTextTextBundleAsset] = []
                for asset in addedAssets {
                    let normalized = asset.filename.precomposedStringWithCanonicalMapping.lowercased()
                    guard TextTextTextBundlePackage.isSafeAssetFilename(asset.filename),
                          additions.insert(normalized).inserted else {
                        throw TextTextTextBundleError.invalidPackage("Unsafe or duplicate pasted asset name")
                    }
                    if let existing = occupied[normalized] {
                        guard existing.filename == asset.filename, existing.data == asset.data else {
                            throw TextTextTextBundleError.invalidPackage("Pasted asset already exists with different bytes")
                        }
                    } else {
                        newAssets.append(asset)
                        addedSize += asset.data.count
                    }
                }
                guard before.logicalSize <= 64 * 1024 * 1024 - addedSize else { throw Failure.tooLarge }
                if before.markdown == markdown, before.documentJSON == documentJSON,
                   before.templateJSON == templateJSON,
                   before.templateAuthoringSourceJSON == templateAuthoringSourceJSON,
                   addedAssets.isEmpty, mutationKey == nil { return current }
                let parent = coordinated.deletingLastPathComponent()
                let temporary = parent.appendingPathComponent(".texttext-save-\(UUID().uuidString)")
                try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
                defer { try? FileManager.default.removeItem(at: temporary) }
                let package = try TextTextTextBundlePackage.materialize(
                    canonicalMarkdown: markdown, documentJSON: documentJSON,
                    templateJSON: templateJSON, templateAuthoringSourceJSON: templateAuthoringSourceJSON,
                    projectionJSON: projectionJSON,
                    assets: before.assets.map { existing in
                        let addition = addedAssets.first { $0.filename == existing.filename }
                        return .init(filename: existing.filename, data: existing.data,
                              remoteURL: addition?.remoteURL ?? existing.remoteURL ?? "assets/\(existing.filename)",
                              contentType: addition?.contentType ?? existing.contentType)
                    } + newAssets.map {
                        .init(filename: $0.filename, data: $0.data,
                              remoteURL: $0.remoteURL ?? "assets/\($0.filename)", contentType: $0.contentType)
                    }, sourceURL: before.sourceURL, in: temporary)
                // Update only owned content entries. Keep opaque metadata and
                // unknown asset entries exactly as supplied by other tools.
                let packed = temporary.appendingPathComponent("updated.textpack")
                let originalBytes = try StableFileSnapshot.read(coordinated)
                guard TextTextStableDigest.sha256Hex(originalBytes) == expectedHash else { throw Failure.changed }
                try originalBytes.write(to: packed)
                let archive = try Archive(url: packed, accessMode: .update)
                if let receiptPath, let mutationFingerprint {
                    let receiptURL = temporary.appendingPathComponent("mutation-receipt.json")
                    try JSONSerialization.data(withJSONObject: ["fingerprint": mutationFingerprint], options: [.sortedKeys]).write(to: receiptURL)
                    try archive.addEntry(with: receiptPath, fileURL: receiptURL, compressionMethod: .deflate)
                }
                let markdownEntry = try canonicalMarkdownEntry(archive)
                let prefix = String(markdownEntry.path.dropLast("text.md".count))
                // A coherent write (projectionJSON given) replaces the projection
                // sidecar; a Markdown-only or JSON-only write keeps the earlier stamp,
                // whose digests still say which entry moved.
                // An unchanged representation keeps its exact bytes, so the stamp's
                // digest for it stays valid after a Markdown-only or JSON-only write.
                let replaced = (markdown == before.markdown && projectionJSON == nil ? [] : ["text.md"])
                    + (documentJSON == before.documentJSON && projectionJSON == nil ? [] : ["document.json"])
                    + ["template.json", "template-source.json"]
                    + (projectionJSON == nil ? [] : [TextTextProjectionBaseline.entryName])
                for name in replaced {
                    if let entry = archive[prefix + name] { try archive.remove(entry) }
                    let replacement = package.url.appendingPathComponent(name)
                    if FileManager.default.fileExists(atPath: replacement.path) {
                        try archive.addEntry(with: prefix + name, fileURL: replacement, compressionMethod: .deflate)
                    }
                }
                for asset in newAssets {
                    let entryPath = prefix + "assets/" + asset.filename
                    guard archive[entryPath] == nil else { throw TextTextTextBundleError.invalidPackage("Pasted asset already exists") }
                    try archive.addEntry(with: entryPath,
                        fileURL: package.url.appendingPathComponent("assets/" + asset.filename),
                        compressionMethod: .deflate)
                }
                if !addedAssets.isEmpty {
                    var originalInfo: [String: Any] = [:]
                    let infoPath = prefix + "info.json"
                    if let entry = archive[infoPath] {
                        var bytes = Data(); _ = try archive.extract(entry) { bytes.append($0) }
                        originalInfo = (try JSONSerialization.jsonObject(with: bytes)) as? [String: Any] ?? [:]
                    }
                    let generatedData = try Data(contentsOf: package.url.appendingPathComponent("info.json"))
                    let generatedInfo = try JSONSerialization.jsonObject(with: generatedData) as? [String: Any]
                    let generatedMappings = generatedInfo?["net.texttext.assets"] as? [String: Any] ?? [:]
                    var mappings = originalInfo["net.texttext.assets"] as? [String: Any] ?? [:]
                    for asset in addedAssets where generatedMappings[asset.filename] != nil {
                        mappings[asset.filename] = generatedMappings[asset.filename]
                    }
                    originalInfo["net.texttext.assets"] = mappings
                    let mergedInfo = temporary.appendingPathComponent("merged-info.json")
                    try JSONSerialization.data(withJSONObject: originalInfo, options: [.sortedKeys])
                        .write(to: mergedInfo, options: .atomic)
                    if let entry = archive[infoPath] { try archive.remove(entry) }
                    try archive.addEntry(with: infoPath, fileURL: mergedInfo, compressionMethod: .deflate)
                }
                let handle = try FileHandle(forWritingTo: packed)
                try handle.synchronize(); try handle.close()
                let replacement = try readUncoordinated(path: path, url: packed)
                try writeObservationForTesting?("prepared")
                let latestBytes = try StableFileSnapshot.read(coordinated)
                guard TextTextStableDigest.sha256Hex(latestBytes) == expectedHash else { throw Failure.changed }
                try preserve(latestBytes, hash: expectedHash)
                let identity = MarkdownIdentityCodec.extract(from: current.contents.markdown)?.itemId
                guard identity == MarkdownIdentityCodec.extract(from: replacement.contents.markdown)?.itemId else { throw Failure.changed }
                try publishRetainedReplacement(path: path, target: coordinated, expectedHash: expectedHash,
                    bytes: StableFileSnapshot.read(packed), itemId: identity)
                try writeObservationForTesting?("replaced")
                // Return this operation's exact projection. A subsequent
                // external save must fail the caller's hash check, never be
                // acknowledged under this operation's unrelated journal.
                return replacement
            }
        }
        if let coordinationError { throw coordinationError }
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        return try outcome.get()
    }
}
