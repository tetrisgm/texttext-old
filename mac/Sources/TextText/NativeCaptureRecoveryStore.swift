import Foundation
import Darwin
import TextTextFileProviderKit
import TextTextWorkspaceCore

/// Private recovery copies only. None of these records is a document save or
/// an authorization to leave an editor whose document durability is unknown.
final class NativeCaptureRecoveryStore: Sendable {
    static let maximumRecordBytes = 8 * 1024 * 1024
    static let maximumTextUTF16 = 1_000_000
    enum Failure: Error, LocalizedError {
        case invalid, unsupported, changed, wrongWindow, rootChanged, unsafeLocation, busy, quota, existingDraft, alreadyCreated
        var errorDescription: String? {
            switch self {
            case .invalid: return "The capture recovery copy is invalid. Its original bytes are kept."
            case .unsupported: return "This capture recovery copy needs a supported version of TextText. Its original bytes are kept."
            case .changed: return "The capture recovery copy changed. Read it again before continuing."
            case .wrongWindow: return "This capture belongs to another window. Recover it explicitly before editing it here."
            case .rootChanged: return "The workspace folder changed. Its capture recovery copy is kept."
            case .unsafeLocation: return "Capture recovery needs private storage on this Mac."
            case .busy: return "The capture recovery copy is busy. Keep the capture open and try again."
            case .quota: return "Capture recovery storage is full. Keep this capture open until it saves."
            case .existingDraft: return "Recover or cancel this window's unfinished capture before starting another."
            case .alreadyCreated: return "This capture already created a document. Open that document instead."
            }
        }
    }
    struct RootIdentity: Codable, Equatable, Sendable {
        let device: UInt64
        let inode: UInt64
        static func read(_ root: URL) throws -> Self {
            var value = stat()
            guard root.isFileURL, lstat(root.path, &value) == 0, value.st_mode & S_IFMT == S_IFDIR else { throw Failure.rootChanged }
            return Self(device: UInt64(bitPattern: Int64(value.st_dev)), inode: UInt64(value.st_ino))
        }
    }
    struct Scope: Sendable {
        let root: URL
        let principalHash: String
        let rootHash: String
        let windowID: UUID
        let identity: RootIdentity
        init(root: URL, principal: String, windowID: UUID) throws {
            guard !principal.isEmpty, principal.utf8.count <= 8192, !principal.contains("\0") else { throw Failure.invalid }
            self.root = try NativeCaptureRecoveryStore.canonicalStoragePrefix(root)
            principalHash = TextTextStableDigest.sha256Hex(Data(principal.utf8))
            rootHash = TextTextStableDigest.sha256Hex(Data(self.root.path.utf8))
            self.windowID = windowID; identity = try RootIdentity.read(self.root)
        }
    }
    struct LookReference: Codable, Equatable, Sendable {
        let path: String
        let hash: String
    }
    struct Snapshot: Codable, Equatable, Sendable {
        let text: String
        let title: String
        let mode: String
        let folder: String
        let look: LookReference?
        init(text: String, title: String, mode: String, folder: String, look: LookReference? = nil) {
            self.text = text; self.title = title; self.mode = mode; self.folder = folder; self.look = look
        }
    }
    struct CreatedReceipt: Codable, Equatable, Sendable {
        let itemId: String
        let path: String
        let fileHash: String
    }
    struct Record: Codable, Equatable, Sendable {
        let id: UUID
        var windowID: UUID
        var sequence: Int
        var hash: String
        var snapshot: Snapshot
        var created: CreatedReceipt?
        let recoveryOnly: Bool
    }
    private struct Envelope: Codable {
        let version: Int
        let principalHash: String
        let rootHash: String
        let identity: RootIdentity
        var record: Record
    }
    enum PublicationStage: Sendable { case beforeWrite, beforePublish, afterPublish, afterSync }
    let scope: Scope
    let directory: URL
    private let maximumRecords: Int
    private let maximumTotalBytes: Int
    private let publicationHook: (@Sendable (PublicationStage) throws -> Void)?

    init(scope: Scope, baseDirectory: URL? = nil, maximumRecords: Int = 128,
         maximumTotalBytes: Int = 64 * 1024 * 1024,
         publicationHook: (@Sendable (PublicationStage) throws -> Void)? = nil) throws {
        self.scope = scope; self.maximumRecords = maximumRecords; self.maximumTotalBytes = maximumTotalBytes
        self.publicationHook = publicationHook
        let device = baseDirectory.map { LocalVaultDeviceState.directory(root: scope.root, base: $0) }
            ?? LocalVaultDeviceState.directory(root: scope.root)
        let canonical = try Self.canonicalStoragePrefix(device)
        guard maximumRecords > 0, maximumTotalBytes > 0, scope.root.path != "/",
              canonical.path != scope.root.path, !canonical.path.hasPrefix(scope.root.path + "/"),
              !LocalVaultDeviceState.isCloudManaged(root: canonical) else { throw Failure.unsafeLocation }
        directory = canonical.appendingPathComponent("capture-recovery", isDirectory: true)
            .appendingPathComponent(scope.principalHash, isDirectory: true)
    }

    func begin(_ snapshot: Snapshot) throws -> Record {
        try validate(snapshot)
        return try withDirectory { fd in
            let hash = try snapshotHash(snapshot)
            let records = try loadAll(fd)
            let unfinished = records.filter { $0.windowID == scope.windowID && $0.created == nil }
            if let identical = unfinished.first(where: { $0.sequence == 0 && $0.hash == hash }) { return try confirm(identical, fd: fd) }
            guard unfinished.isEmpty else { throw Failure.existingDraft }
            let record = Record(id: UUID(), windowID: scope.windowID, sequence: 0,
                hash: hash, snapshot: snapshot, created: nil, recoveryOnly: true)
            try publish(record, directoryFD: fd, replacing: false)
            return record
        }
    }

    func checkpoint(id: UUID, sequence: Int, expectedHash: String, snapshot: Snapshot) throws -> Record {
        try validate(snapshot)
        guard validHash(expectedHash) else { throw Failure.invalid }
        return try withDirectory { fd in
            var record = try load(id, fd: fd)
            try requireWindow(record)
            guard record.created == nil else { throw Failure.alreadyCreated }
            guard sequence >= 0, sequence <= 9_007_199_254_740_991 else { throw Failure.invalid }
            let nextHash = try snapshotHash(snapshot)
            if sequence == record.sequence && record.hash == nextHash { return try confirm(record, fd: fd) }
            guard record.sequence < 9_007_199_254_740_991, sequence == record.sequence + 1,
                  record.hash == expectedHash else { throw Failure.changed }
            record.sequence = sequence; record.snapshot = snapshot; record.hash = nextHash
            try publish(record, directoryFD: fd, replacing: true)
            return record
        }
    }
    func read(id: UUID) throws -> Record { try withDirectory { try load(id, fd: $0) } }
    func list(allWindows: Bool = false) throws -> [Record] {
        try withDirectory { fd in try loadAll(fd).filter { allWindows || $0.windowID == scope.windowID } }
    }
    func discard(id: UUID, sequence: Int, hash: String) throws {
        try withDirectory { fd in
            var info = stat()
            if fstatat(fd, fileName(id), &info, AT_SYMLINK_NOFOLLOW) != 0, errno == ENOENT { return }
            let record = try load(id, fd: fd)
            try requireWindow(record); try requireCAS(record, sequence: sequence, hash: hash)
            guard unlinkat(fd, fileName(id), 0) == 0 else { throw posix() }
            guard fsync(fd) == 0 else { throw posix() }
        }
    }
    func markCreated(id: UUID, sequence: Int, hash: String, receipt: CreatedReceipt) throws -> Record {
        guard UUID(uuidString: receipt.itemId) != nil, validPath(receipt.path, empty: false), validHash(receipt.fileHash) else { throw Failure.invalid }
        return try withDirectory { fd in
            var record = try load(id, fd: fd)
            try requireWindow(record); try requireCAS(record, sequence: sequence, hash: hash)
            if let previous = record.created { guard try encode(previous) == encode(receipt) else { throw Failure.changed }; return try confirm(record, fd: fd) }
            record.created = receipt
            try publish(record, directoryFD: fd, replacing: true)
            return record
        }
    }
    /// The caller must first refuse a claim owned by another live controller.
    /// Advancing sequence makes concurrent stale claims conflict on disk too.
    func claim(id: UUID, sequence: Int, hash: String) throws -> Record {
        try withDirectory { fd in
            var record = try load(id, fd: fd)
            if record.windowID == scope.windowID {
                guard sequence >= 0, sequence < 9_007_199_254_740_991,
                      record.hash == hash, record.sequence == sequence || record.sequence == sequence + 1 else { throw Failure.changed }
                return try confirm(record, fd: fd)
            }
            try requireCAS(record, sequence: sequence, hash: hash)
            if record.created == nil {
                guard try loadAll(fd).allSatisfy({ $0.id == id || $0.windowID != scope.windowID || $0.created != nil }) else {
                    throw Failure.existingDraft
                }
            }
            guard record.sequence < 9_007_199_254_740_991 else { throw Failure.invalid }
            record.windowID = scope.windowID; record.sequence += 1
            try publish(record, directoryFD: fd, replacing: true)
            return record
        }
    }

    private func requireWindow(_ record: Record) throws { guard record.windowID == scope.windowID else { throw Failure.wrongWindow } }
    private static func canonicalStoragePrefix(_ requested: URL) throws -> URL {
        // Foundation can leave /var unresolved when a final component does
        // not exist yet. Resolve an existing ancestor before appending new
        // private components; the subsequent openat walk still refuses links.
        var existing = requested.standardizedFileURL, suffix: [String] = []
        while true {
            var info = stat()
            if lstat(existing.path, &info) == 0 { break }
            guard errno == ENOENT, existing.path != "/" else { throw Failure.unsafeLocation }
            suffix.append(existing.lastPathComponent); existing.deleteLastPathComponent()
        }
        guard let path = realpath(existing.path, nil) else { throw Failure.unsafeLocation }
        var resolved = URL(fileURLWithPath: String(cString: path), isDirectory: true)
        free(path)
        for component in suffix.reversed() { resolved.appendPathComponent(component, isDirectory: true) }
        return resolved
    }
    private func requireCAS(_ record: Record, sequence: Int, hash: String) throws {
        guard sequence >= 0, record.sequence == sequence, record.hash == hash else { throw Failure.changed }
    }
    private func validHash(_ value: String) -> Bool { value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }
    private func validPath(_ value: String, empty: Bool) -> Bool {
        if value.isEmpty { return empty }
        return value.utf8.count <= 4096 && !value.contains("\0") && !value.contains("\\") && !value.hasPrefix("/")
            && value.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }
    private func validate(_ snapshot: Snapshot) throws {
        guard ["mixed", "bookmark"].contains(snapshot.mode), snapshot.title.utf16.count <= 200,
              snapshot.text.utf16.count <= (snapshot.mode == "bookmark" ? 4096 : Self.maximumTextUTF16),
              validPath(snapshot.folder, empty: true) else { throw Failure.invalid }
        if let look = snapshot.look { guard validPath(look.path, empty: false), validHash(look.hash) else { throw Failure.invalid } }
    }
    private func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }
    private func snapshotHash(_ snapshot: Snapshot) throws -> String { TextTextStableDigest.sha256Hex(try encode(snapshot)) }
    private func fileName(_ id: UUID) -> String { id.uuidString.lowercased() + ".json" }
    private func confirm(_ record: Record, fd: Int32) throws -> Record {
        guard fsync(fd) == 0 else { throw posix() }
        guard try load(record.id, fd: fd) == record else { throw Failure.changed }
        return record
    }
    private func posix() -> NSError { NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }

    private func withDirectory<T>(_ operation: (Int32) throws -> T) throws -> T {
        guard try RootIdentity.read(scope.root) == scope.identity else { throw Failure.rootChanged }
        let fd = try openPrivateDirectory(); defer { Darwin.close(fd) }
        let lock = openat(fd, ".lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
        guard lock >= 0 else { throw posix() }; defer { Darwin.close(lock) }
        var info = stat()
        guard fstat(lock, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == geteuid(), info.st_nlink == 1 else { throw Failure.unsafeLocation }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw Failure.busy }
        defer { _ = flock(lock, LOCK_UN) }
        let result = try operation(fd)
        var pinned = stat(), named = stat()
        guard try RootIdentity.read(scope.root) == scope.identity,
              fstat(fd, &pinned) == 0, lstat(directory.path, &named) == 0,
              pinned.st_dev == named.st_dev, pinned.st_ino == named.st_ino else { throw Failure.rootChanged }
        return result
    }
    private func openPrivateDirectory() throws -> Int32 {
        var fd = Darwin.open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard fd >= 0 else { throw posix() }
        do {
            for component in directory.pathComponents.dropFirst() {
                var next = openat(fd, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                if next < 0, errno == ENOENT {
                    guard mkdirat(fd, component, mode_t(0o700)) == 0 || errno == EEXIST else { throw posix() }
                    next = openat(fd, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                }
                guard next >= 0 else { throw Failure.unsafeLocation }
                Darwin.close(fd); fd = next
            }
            var info = stat()
            guard fstat(fd, &info) == 0, info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else { throw Failure.unsafeLocation }
            return fd
        } catch { Darwin.close(fd); throw error }
    }
    private func names(_ fd: Int32) throws -> [String] {
        // dup would share readdir's offset with the original descriptor and
        // make a later quota check accidentally see an empty directory.
        let duplicate = openat(fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard duplicate >= 0, let stream = fdopendir(duplicate) else { if duplicate >= 0 { Darwin.close(duplicate) }; throw posix() }
        defer { closedir(stream) }
        var result: [String] = []
        while let entry = readdir(stream) {
            let name = withUnsafePointer(to: &entry.pointee.d_name) { $0.withMemoryRebound(to: CChar.self, capacity: Int(NAME_MAX) + 1) { String(cString: $0) } }
            if [".", "..", ".lock"].contains(name) || name.hasPrefix(".capture-") && name.hasSuffix(".tmp") { continue }
            guard name.hasSuffix(".json"), UUID(uuidString: String(name.dropLast(5))) != nil else { throw Failure.unsupported }
            result.append(name)
            guard result.count <= maximumRecords else { throw Failure.quota }
        }
        return result.sorted()
    }
    private func bytes(_ name: String, fd: Int32) throws -> Data {
        let source = openat(fd, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard source >= 0 else { throw posix() }; defer { Darwin.close(source) }
        var info = stat()
        guard fstat(source, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == geteuid(), info.st_nlink == 1,
              info.st_size >= 0, info.st_size <= Self.maximumRecordBytes else { throw Failure.invalid }
        var result = Data(), buffer = [UInt8](repeating: 0, count: 32 * 1024)
        while true {
            let count = Darwin.read(source, &buffer, buffer.count)
            if count < 0 { if errno == EINTR { continue }; throw posix() }
            if count == 0 { break }
            guard result.count + count <= Self.maximumRecordBytes else { throw Failure.invalid }
            result.append(contentsOf: buffer.prefix(count))
        }
        guard result.count == info.st_size else { throw Failure.changed }
        return result
    }
    private func loadAll(_ fd: Int32) throws -> [Record] {
        let paths = try names(fd)
        var total = 0
        return try paths.map { name in
            let data = try bytes(name, fd: fd); total += data.count
            guard total <= maximumTotalBytes else { throw Failure.quota }
            return try decode(data, expectedID: UUID(uuidString: String(name.dropLast(5)))!)
        }
    }
    private func load(_ id: UUID, fd: Int32) throws -> Record { try decode(bytes(fileName(id), fd: fd), expectedID: id) }
    private func decode(_ data: Data, expectedID: UUID) throws -> Record {
        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              json["version"] as? Int == 1 else { throw Failure.unsupported }
        guard Set(json.keys) == Set(["version", "principalHash", "rootHash", "identity", "record"]),
              let identity = json["identity"] as? [String: Any], Set(identity.keys) == Set(["device", "inode"]),
              let record = json["record"] as? [String: Any],
              Set(record.keys).isSubset(of: Set(["id", "windowID", "sequence", "hash", "snapshot", "created", "recoveryOnly"])),
              let snapshot = record["snapshot"] as? [String: Any],
              Set(snapshot.keys).isSubset(of: Set(["text", "title", "mode", "folder", "look"])) else { throw Failure.unsupported }
        if let look = snapshot["look"] as? [String: Any] { guard Set(look.keys) == Set(["path", "hash"]) else { throw Failure.unsupported } }
        if let created = record["created"] as? [String: Any] { guard Set(created.keys) == Set(["itemId", "path", "fileHash"]) else { throw Failure.unsupported } }
        let value = try JSONDecoder().decode(Envelope.self, from: data)
        guard value.principalHash == scope.principalHash, value.rootHash == scope.rootHash, value.identity == scope.identity,
              value.record.id == expectedID, value.record.recoveryOnly, value.record.sequence >= 0,
              value.record.sequence <= 9_007_199_254_740_991 else { throw Failure.invalid }
        try validate(value.record.snapshot)
        guard value.record.hash == (try snapshotHash(value.record.snapshot)) else { throw Failure.changed }
        if let receipt = value.record.created { guard UUID(uuidString: receipt.itemId) != nil, validPath(receipt.path, empty: false), validHash(receipt.fileHash) else { throw Failure.invalid } }
        return value.record
    }
    private func publish(_ record: Record, directoryFD fd: Int32, replacing: Bool) throws {
        let data = try encode(Envelope(version: 1, principalHash: scope.principalHash, rootHash: scope.rootHash, identity: scope.identity, record: record))
        guard data.count <= Self.maximumRecordBytes else { throw Failure.quota }
        let existing = try names(fd)
        guard replacing || existing.count < maximumRecords else { throw Failure.quota }
        var total = data.count
        for name in existing where name != fileName(record.id) {
            var info = stat()
            guard fstatat(fd, name, &info, AT_SYMLINK_NOFOLLOW) == 0, info.st_mode & S_IFMT == S_IFREG,
                  info.st_size >= 0, info.st_size <= Self.maximumRecordBytes else { throw Failure.invalid }
            total += Int(info.st_size)
            guard total <= maximumTotalBytes else { throw Failure.quota }
        }
        guard total <= maximumTotalBytes else { throw Failure.quota }
        try publicationHook?(.beforeWrite)
        let temporary = ".capture-" + UUID().uuidString.lowercased() + ".tmp"
        let output = openat(fd, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
        guard output >= 0 else { throw posix() }
        defer { Darwin.close(output); _ = unlinkat(fd, temporary, 0) }
        try data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { throw Failure.invalid }
            var written = 0
            while written < raw.count {
                let count = Darwin.write(output, base.advanced(by: written), raw.count - written)
                if count < 0 { if errno == EINTR { continue }; throw posix() }
                guard count > 0 else { throw Failure.invalid }; written += count
            }
        }
        guard fsync(output) == 0 else { throw posix() }
        try publicationHook?(.beforePublish)
        guard renameatx_np(fd, temporary, fd, fileName(record.id), replacing ? 0 : UInt32(RENAME_EXCL)) == 0 else { throw posix() }
        try publicationHook?(.afterPublish)
        guard fsync(fd) == 0 else { throw posix() }
        try publicationHook?(.afterSync)
        guard try bytes(fileName(record.id), fd: fd) == data else { throw Failure.changed }
    }
}
