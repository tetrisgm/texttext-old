import Darwin
import Foundation
import TextTextFileProviderKit
import TextTextWorkspaceCore

/// A detached working directory. Only this manifest and explicitly selected
/// files are used as input. Finder's mirror and journal never participate.
struct MarkdownCheckout {
    struct Scope: Codable, Equatable, Sendable {
        let origin: String
        let account: String
        let workspace: String
        let folder: String
    }

    struct Asset: Codable, Equatable, Sendable {
        let name: String
        let hash: String
    }

    struct Entry: Codable, Sendable {
        let path: String
        let id: String
        var remotePath: String
        var revision: String
        var localHash: String
        let assets: [Asset]
        var trashed = false
    }

    enum Action: String, Codable, Sendable { case create, replace, trash }

    struct Operation: Codable, Sendable {
        let key: UUID
        let action: Action
        let path: String
        let base: Entry?
        let folder: String
        let markdown: String?
        let localHash: String
    }

    struct Receipt: Codable, Equatable, Sendable {
        let action: Action
        let path: String
        let id: String
        let revision: String
    }

    struct Applied: Codable, Sendable {
        var receipts: [Receipt] = []
        var missing: [String] = []
        var resumed = false
        var review: Review?
    }

    struct Review: Codable, Sendable {
        let proposalId: String
        let reviewUrl: String
    }

    enum Outcome {
        case accepted(id: String, path: String, revision: String)
        case approval(Review)
    }

    struct State: Codable {
        var version = 1
        let scope: Scope
        var entries: [Entry]
        var pending: Operation?
    }

    enum Failure: LocalizedError, CustomStringConvertible {
        case invalid(String)
        case scope
        case busy
        case conflict(String)
        case reviewClosed(String)
        case pending(String, String, Int)
        var description: String { errorDescription ?? "Checkout failed." }
        var errorDescription: String? {
            switch self {
            case .invalid(let message): return message
            case .scope: return "This checkout belongs to a different TextText account, workspace, or origin."
            case .busy: return "Another process is applying this checkout."
            case .conflict(let path): return "\(path) changed in TextText. The working copy was kept. Use a fresh checkout to reconcile."
            case .reviewClosed(let path): return "The Trash review for \(path) closed without a matching deletion. The working copy was kept."
            case .pending(let path, let detail, let count):
                return "Apply stopped at \(path) after \(count) confirmed changes. Its request is retained for retry. \(detail)"
            }
        }
    }

    static let metadataName = ".texttext-checkout.json"
    private static let assetDirectory = ".texttext-assets"
    private static let markdownLimit = 800_000
    private static let manifestLimit = 8_000_000
    private static let maximumFiles = 1_000

    static func checkout(_ directory: URL, scope: Scope, folders: [String], items: [LocalVaultRemoteItem],
                         download: (String) async throws -> LocalVaultRemotePack) async throws -> State {
        let fm = FileManager.default
        let parent = directory.deletingLastPathComponent()
        guard try parent.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true,
              !fm.fileExists(atPath: directory.path) else {
            throw Failure.invalid("Choose a new checkout directory with an existing parent.")
        }
        let prefix = scope.folder.isEmpty ? "" : scope.folder + "/"
        let selected = items.filter { !$0.isDeleted && $0.relativePath.hasPrefix(prefix) }
        guard selected.count <= maximumFiles else { throw Failure.invalid("Choose a smaller checkout folder.") }
        let stage = parent.appendingPathComponent(".texttext-checkout-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: stage) }
        let scratch = stage.appendingPathComponent(".download.textpack")
        for folder in folders where folder.hasPrefix(prefix) && folder != scope.folder {
            let relative = String(folder.dropFirst(prefix.count))
            try makeFolder(relative, under: stage)
        }
        var entries: [Entry] = []
        var paths = Set<String>()
        var ids = Set<String>()
        for item in selected.sorted(by: { $0.relativePath < $1.relativePath }) {
            let relative = String(item.relativePath.dropFirst(prefix.count))
            guard relative.lowercased().hasSuffix(".textpack"), validPath(relative), validID(item.itemId),
                  ids.insert(item.itemId).inserted else { throw Failure.invalid("The checkout inventory is invalid.") }
            let file = String(relative.dropLast(".textpack".count)) + ".md"
            guard paths.insert(fold(file)).inserted else { throw Failure.invalid("Two documents map to the same Markdown path.") }
            let pack = try await download(item.itemId)
            guard pack.relativePath == item.relativePath, pack.revision == item.revision,
                  hash(pack.data) == pack.revision else { throw Failure.conflict(file) }
            try pack.data.write(to: scratch, options: .atomic)
            let contents = try TextTextTextBundlePackage.read(from: scratch, in: stage)
            try fm.removeItem(at: scratch)
            guard embeddedID(contents.markdown) == item.itemId else { throw Failure.invalid("TextPack identity does not match \(file).") }
            let copied = contents.assets.map { Asset(name: $0.filename, hash: hash($0.data)) }.sorted { $0.name < $1.name }
            let entry = Entry(path: file, id: item.itemId, remotePath: item.relativePath, revision: pack.revision,
                              localHash: "", assets: copied)
            var assetNames = Set<String>()
            for asset in contents.assets {
                guard validPart(asset.filename), assetNames.insert(fold(asset.filename)).inserted else {
                    throw Failure.invalid("Unsafe or duplicate asset for \(file).")
                }
                try makeFolder(assetPath(entry), under: stage, allowAssetFolder: true)
                let url = stage.appendingPathComponent(assetPath(entry)).appendingPathComponent(asset.filename)
                try asset.data.write(to: url, options: .withoutOverwriting)
            }
            let markdown = Data(rewriteAssets(contents.markdown, entry: entry, forCheckout: true).utf8)
            guard markdown.count <= markdownLimit else { throw Failure.invalid("Markdown is too large for apply: \(file).") }
            try makeFolder(parentPath(file), under: stage)
            try markdown.write(to: stage.appendingPathComponent(file), options: .withoutOverwriting)
            var saved = entry
            saved.localHash = hash(markdown)
            entries.append(saved)
        }
        let state = State(scope: scope, entries: entries)
        try save(state, at: stage)
        try fm.moveItem(at: stage, to: directory)
        try synchronizeDirectory(parent)
        return state
    }

    static func apply(_ directory: URL, scope: Scope, folders: [String], trash: String?,
                      mutate: (Operation) async throws -> Outcome) async throws -> Applied {
        guard try ordinaryDirectory(directory) else { throw Failure.invalid("Choose an existing checkout directory.") }
        let lock = open(directory.appendingPathComponent(".texttext-checkout.lock").path, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw Failure.invalid("Could not lock the checkout.") }
        defer { Darwin.close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw Failure.busy }
        var state = try load(at: directory)
        guard state.scope == scope else { throw Failure.scope }

        var applied = Applied()
        func execute(_ operation: Operation) async throws {
            state.pending = operation
            try save(state, at: directory)
            let outcome: Outcome
            do { outcome = try await mutate(operation) }
            catch Failure.conflict {
                state.pending = nil
                try save(state, at: directory)
                throw Failure.conflict(operation.path)
            }
            catch Failure.reviewClosed {
                state.pending = nil
                try save(state, at: directory)
                throw Failure.reviewClosed(operation.path)
            }
            catch { throw Failure.pending(operation.path, error.localizedDescription, applied.receipts.count) }
            if case .approval(let review) = outcome, operation.action == .trash {
                applied.review = review
                return
            }
            guard case let .accepted(id, path, revision) = outcome,
                  validID(id), validPath(path), validHash(revision), parentPath(path) == operation.folder,
                  operation.base.map({ $0.id == id && $0.remotePath == path }) ?? true else {
                throw Failure.pending(operation.path, "TextText returned an invalid receipt.", applied.receipts.count)
            }
            var updated = Entry(path: operation.path, id: id, remotePath: path, revision: revision,
                                localHash: operation.localHash, assets: operation.base?.assets ?? [])
            updated.trashed = operation.action == .trash
            state.entries.removeAll { $0.path == operation.path }
            state.entries.append(updated)
            state.pending = nil
            try save(state, at: directory)
            applied.receipts.append(.init(action: operation.action, path: operation.path, id: id, revision: revision))
        }

        if let pending = state.pending {
            if let trash, pending.action != .trash || pending.path != trash {
                throw Failure.invalid("Run apply without --trash to recover the outstanding request first.")
            }
            try await execute(pending)
            applied.resumed = true
            return applied
        }

        if let trash {
            guard let entry = state.entries.first(where: { $0.path == trash }) else {
                throw Failure.invalid("Select an exact tracked Markdown path for --trash.")
            }
            if entry.trashed { return applied }
            try await execute(.init(key: UUID(), action: .trash, path: trash, base: entry,
                                    folder: parentPath(entry.remotePath), markdown: nil, localHash: entry.localHash))
            return applied
        }

        let files = try markdownPaths(in: directory)
        let known = Dictionary(uniqueKeysWithValues: state.entries.map { ($0.path, $0) })
        let knownFolded = Set(known.keys.map(fold))
        applied.missing = state.entries.filter { !$0.trashed && !files.contains($0.path) }.map(\.path).sorted()
        let missingHashes = Set(applied.missing.compactMap { known[$0]?.localHash })
        var operations: [Operation] = []
        for path in files.sorted() {
            let old = known[path]
            if old?.trashed == true { continue }
            guard old != nil || !knownFolded.contains(fold(path)) else {
                throw Failure.invalid("Restore the original filename spelling before applying \(path).")
            }
            if let old { try verifyAssets(old, in: directory) }
            let bytes = try readFile(directory.appendingPathComponent(path), limit: markdownLimit)
            let digest = hash(bytes)
            if old?.localHash == digest { continue }
            if old == nil && missingHashes.contains(digest) {
                throw Failure.invalid("Move the renamed file back to its tracked path before applying \(path).")
            }
            guard let local = String(data: bytes, encoding: .utf8), !local.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw Failure.invalid("Use nonempty UTF-8 Markdown for \(path).")
            }
            let destination = [scope.folder, parentPath(path)].filter { !$0.isEmpty }.joined(separator: "/")
            guard destination.isEmpty || folders.contains(destination) else {
                throw Failure.invalid("Create the destination folder in TextText before applying \(path).")
            }
            if let old {
                guard embeddedID(local).map({ $0 == old.id }) ?? true else {
                    throw Failure.invalid("Keep the existing TextText identity in \(path).")
                }
            } else if embeddedID(local) != nil {
                throw Failure.invalid("A new document cannot carry another TextText identity: \(path).")
            }
            if old == nil && hasLocalImageReference(local) {
                throw Failure.invalid("Add local images in TextText after creating \(path).")
            }
            let markdown = try old.map { rewriteAssets(local, entry: $0, forCheckout: false) } ?? createMarkdown(local, path: path)
            operations.append(.init(key: UUID(), action: old == nil ? .create : .replace, path: path, base: old,
                                    folder: destination, markdown: markdown, localHash: digest))
        }
        guard state.entries.count + operations.filter({ $0.action == .create }).count <= maximumFiles else {
            throw Failure.invalid("Choose a smaller checkout folder before adding more documents.")
        }
        for operation in operations { try await execute(operation) }
        return applied
    }
}

extension MarkdownCheckout {
    static func folder(_ input: String) throws -> String {
        if input == "." { return "" }
        guard validPath(input) else { throw Failure.invalid("Choose an exact workspace-relative folder or . for the root.") }
        return input
    }

    static func requireDetachedDirectory(_ directory: URL, mirrorRoot: URL?) throws {
        let destination = DocumentStore.creationTargetPath(directory)
        let home = FileManager.default.homeDirectoryForCurrentUser
        let protected = [
            mirrorRoot,
            home.appendingPathComponent("Library/CloudStorage"),
            home.appendingPathComponent("Library/Mobile Documents")
        ].compactMap { $0?.standardizedFileURL.resolvingSymlinksInPath().path }
        guard !protected.contains(where: { destination == $0 || destination.hasPrefix($0 + "/") }) else {
            throw Failure.invalid("Keep the checkout outside the TextText and Finder mirrors.")
        }
    }

    static func load(at directory: URL) throws -> State {
        guard try ordinaryDirectory(directory) else { throw Failure.invalid("Choose an existing checkout directory.") }
        let bytes = try readFile(directory.appendingPathComponent(metadataName), limit: manifestLimit)
        let state = try JSONDecoder().decode(State.self, from: bytes)
        let scope = state.scope.folder
        guard state.version == 1, scope.isEmpty || validPath(scope), state.entries.count <= maximumFiles,
              Set(state.entries.map { fold($0.path) }).count == state.entries.count,
              Set(state.entries.map(\.id)).count == state.entries.count else {
            throw Failure.invalid("Invalid checkout manifest.")
        }
        func remoteFolder(_ local: String) -> String {
            [scope, parentPath(local)].filter { !$0.isEmpty }.joined(separator: "/")
        }
        guard state.entries.allSatisfy({ entry in
            validPath(entry.path) && entry.path.lowercased().hasSuffix(".md")
            && validID(entry.id) && validHash(entry.revision) && validHash(entry.localHash)
            && validPath(entry.remotePath) && entry.remotePath.lowercased().hasSuffix(".textpack")
            && parentPath(entry.remotePath) == remoteFolder(entry.path)
            && Set(entry.assets.map { fold($0.name) }).count == entry.assets.count
            && entry.assets.allSatisfy({ validPart($0.name) && validHash($0.hash) })
        }) else { throw Failure.invalid("Invalid checkout item identity or path.") }
        if let pending = state.pending {
            let existing = state.entries.first { $0.path == pending.path }
            let matches = existing.map { $0.id == pending.base?.id && $0.revision == pending.base?.revision && $0.remotePath == pending.base?.remotePath && !$0.trashed }
            guard validPath(pending.path), pending.path.lowercased().hasSuffix(".md"),
                  pending.folder == remoteFolder(pending.path), validHash(pending.localHash),
                  pending.action == .create ? existing == nil && pending.base == nil : matches == true,
                  (pending.action == .trash) == (pending.markdown == nil),
                  pending.markdown?.utf8.count ?? 0 <= markdownLimit else {
                throw Failure.invalid("Invalid pending checkout operation.")
            }
        }
        return state
    }

    private static func save(_ state: State, at directory: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let bytes = try encoder.encode(state)
        guard bytes.count <= manifestLimit else { throw Failure.invalid("Checkout manifest is too large.") }
        let staging = directory.appendingPathComponent(".checkout-write-" + UUID().uuidString)
        let destination = directory.appendingPathComponent(metadataName)
        let fd = open(staging.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer {
            try? file.close()
            try? FileManager.default.removeItem(at: staging)
        }
        try file.write(contentsOf: bytes)
        try file.synchronize()
        guard rename(staging.path, destination.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        try synchronizeDirectory(directory)
    }

    private static func synchronizeDirectory(_ directory: URL) throws {
        let fd = open(directory.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        defer { Darwin.close(fd) }
        guard fsync(fd) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }

    private static func verifyAssets(_ entry: Entry, in directory: URL) throws {
        guard !entry.assets.isEmpty else { return }
        let assets = directory.appendingPathComponent(assetPath(entry))
        let container = assets.deletingLastPathComponent()
        guard try ordinaryDirectory(container), try ordinaryDirectory(assets),
              Set(try FileManager.default.contentsOfDirectory(atPath: assets.path)) == Set(entry.assets.map(\.name)) else {
            throw Failure.invalid("Asset copies for \(entry.path) must stay unchanged.")
        }
        for asset in entry.assets {
            let data = try readFile(assets.appendingPathComponent(asset.name), limit: 64 * 1024 * 1024)
            guard hash(data) == asset.hash else { throw Failure.invalid("Asset copies for \(entry.path) must stay unchanged.") }
        }
    }

    private static func markdownPaths(in directory: URL) throws -> Set<String> {
        let fm = FileManager.default
        var folders = [""]
        var result = Set<String>()
        var folded = Set<String>()
        var visited = 0
        while let folder = folders.popLast() {
            let target = folder.isEmpty ? directory : directory.appendingPathComponent(folder)
            guard try ordinaryDirectory(target) else { throw Failure.invalid("Unsupported checkout folder: \(folder).") }
            for url in try fm.contentsOfDirectory(at: target, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey], options: [.skipsHiddenFiles]) {
                visited += 1
                guard visited <= maximumFiles * 4 else { throw Failure.invalid("Choose a smaller checkout folder.") }
                let relative = [folder, url.lastPathComponent].filter { !$0.isEmpty }.joined(separator: "/")
                let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
                guard values.isSymbolicLink != true, validPath(relative) else {
                    throw Failure.invalid("Unsupported file or symbolic link in checkout: \(relative).")
                }
                if values.isDirectory == true { folders.append(relative) }
                else if url.pathExtension.lowercased() == "md" {
                    guard result.count < maximumFiles, folded.insert(fold(relative)).inserted else {
                        throw Failure.invalid("Too many Markdown files or an ambiguous checkout filename.")
                    }
                    result.insert(relative)
                }
            }
        }
        return result
    }

    private static func readFile(_ url: URL, limit: Int) throws -> Data {
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { throw Failure.invalid("Could not read \(url.lastPathComponent).") }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? file.close() }
        var details = stat()
        guard fstat(fd, &details) == 0, (details.st_mode & S_IFMT) == S_IFREG,
              details.st_size <= limit else { throw Failure.invalid("Unsupported or oversized file: \(url.lastPathComponent).") }
        let bytes = try file.read(upToCount: limit + 1) ?? Data()
        guard bytes.count <= limit else { throw Failure.invalid("File is too large: \(url.lastPathComponent).") }
        return bytes
    }

    private static func ordinaryDirectory(_ url: URL) throws -> Bool {
        let value = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        return value.isDirectory == true && value.isSymbolicLink != true
    }

    private static func makeFolder(_ path: String, under root: URL, allowAssetFolder: Bool = false) throws {
        guard !path.isEmpty else { return }
        guard allowAssetFolder || validPath(path) else { throw Failure.invalid("Unsafe checkout folder path.") }
        try FileManager.default.createDirectory(at: root.appendingPathComponent(path, isDirectory: true),
                                                withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }

    private static func assetPath(_ entry: Entry) -> String {
        [parentPath(entry.path), assetDirectory, entry.id].filter { !$0.isEmpty }.joined(separator: "/")
    }

    private static func rewriteAssets(_ markdown: String, entry: Entry, forCheckout: Bool) -> String {
        guard !entry.assets.isEmpty else { return markdown }
        let checkoutPrefix = "\(assetDirectory)/\(entry.id)/"
        // Delimit references so filenames that are prefixes of other files or
        // embedded in an unrelated URL do not accidentally match.
        let prefix = forCheckout ? "assets/" : checkoutPrefix
        let suffix = forCheckout ? checkoutPrefix : "assets/"
        return entry.assets.reduce(markdown) { text, asset in
            let reference = NSRegularExpression.escapedPattern(for: prefix + asset.name)
            let pattern = "(?<![\\w./-])" + reference + "(?![\\w./-])"
            return text.replacingOccurrences(of: pattern, with: NSRegularExpression.escapedTemplate(for: suffix + asset.name), options: .regularExpression)
        }
    }

    private static func hasLocalImageReference(_ markdown: String) -> Bool {
        let syntax = try? NSRegularExpression(pattern: #"!\[[^\]\n]*\]\(\s*<?([^\s)>]+)"#)
        return syntax?.matches(in: markdown, range: NSRange(markdown.startIndex..., in: markdown)).contains { match in
            guard let range = Range(match.range(at: 1), in: markdown),
                  let url = URLComponents(string: String(markdown[range])) else { return true }
            return !["http", "https"].contains(url.scheme?.lowercased() ?? "") || url.host == nil
        } ?? false
    }

    private static func createMarkdown(_ source: String, path: String) throws -> String {
        let markdown = source.hasPrefix("\u{FEFF}") ? String(source.dropFirst()) : source
        let header = try NSRegularExpression(pattern: #"^---(\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)"#)
        let range = NSRange(markdown.startIndex..., in: markdown)
        let title = ((path as NSString).lastPathComponent as NSString).deletingPathExtension
        let quotedTitle = String(decoding: try JSONEncoder().encode(title), as: UTF8.self)
        if let match = header.firstMatch(in: markdown, range: range),
           let fields = Range(match.range(at: 2), in: markdown),
           let lineBreak = Range(match.range(at: 1), in: markdown) {
            if markdown[fields].range(of: #"(?m)^title\s*:"#, options: .regularExpression) != nil { return markdown }
            var authored = markdown
            authored.insert(contentsOf: "title: \(quotedTitle)\(markdown[lineBreak])", at: fields.lowerBound)
            return authored
        }
        return "---\ntitle: \(quotedTitle)\n---\n\n" + markdown
    }

    private static func parentPath(_ path: String) -> String {
        path.lastIndex(of: "/").map { String(path[..<$0]) } ?? ""
    }

    private static func fold(_ path: String) -> String { path.precomposedStringWithCanonicalMapping.lowercased() }
    private static func validPart(_ part: String) -> Bool {
        !part.isEmpty && !part.hasPrefix(".") && part.utf8.count <= 255
            && !part.contains(":") && !part.contains("/") && !part.contains("\\")
            && !part.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
    }
    private static func validPath(_ path: String) -> Bool {
        !path.isEmpty && path.utf8.count <= 4096 && path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { validPart(String($0)) }
    }
    private static func validID(_ id: String) -> Bool {
        id.range(of: "^[a-zA-Z0-9_-]{1,128}$", options: .regularExpression) != nil
    }
    private static func validHash(_ hash: String) -> Bool {
        hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }
    private static func hash(_ bytes: Data) -> String {
        TextTextStableDigest.sha256Hex(bytes)
    }
    private static func embeddedID(_ markdown: String) -> String? {
        MarkdownIdentityCodec.extract(from: markdown.replacingOccurrences(of: "\r\n", with: "\n"))?.itemId
    }
}
