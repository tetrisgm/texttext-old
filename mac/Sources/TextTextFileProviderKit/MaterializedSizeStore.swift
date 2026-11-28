import Foundation

/// Exact sizes returned with fetched TextPack bytes. The manifest's envelope
/// length remains the necessary nonzero hint for a never-downloaded leaf; once
/// fetched, enumeration must describe the actual ZIP rather than that hint.
/// This is a disposable cache, never a source of document bytes or revisions.
public struct MaterializedSizeStore: Sendable {
    private struct Record: Codable {
        let version: Int
        let identifier: String
        let contentHash: String
        let size: Int
    }

    public let directory: URL

    public init(directory: URL) { self.directory = directory }

    public func itemWithExactSize(_ item: TextTextItem) -> TextTextItem {
        guard item.representation == .textpack,
              let hash = item.contentHash,
              let data = try? Data(contentsOf: url(for: item.identifier)),
              let record = try? JSONDecoder().decode(Record.self, from: data),
              record.version == 1, record.identifier == item.identifier.rawValue,
              record.contentHash == hash, (1...512 * 1024 * 1024).contains(record.size) else {
            return item
        }
        return item.withContent(hash: hash, size: record.size)
    }

    public func record(_ item: TextTextItem, exactSize: Int) {
        guard item.representation == .textpack, let hash = item.contentHash,
              (1...512 * 1024 * 1024).contains(exactSize) else { return }
        let record = Record(version: 1, identifier: item.identifier.rawValue,
                            contentHash: hash, size: exactSize)
        guard let data = try? JSONEncoder().encode(record) else { return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? data.write(to: url(for: item.identifier), options: .atomic)
    }

    private func url(for identifier: TextTextItemIdentifier) -> URL {
        directory.appendingPathComponent(
            TextTextStableDigest.sha256Hex(identifier.rawValue) + ".json")
    }
}
