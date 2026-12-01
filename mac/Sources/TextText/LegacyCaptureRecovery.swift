import Foundation

/// A frozen, read-only export of the old capture outbox. Never initializes the
/// writer, retries a command, acknowledges a record or reads credentials.
struct LegacyCaptureRecovery: Encodable {
    struct Record: Encodable {
        let storage = "captureOutbox"
        let database: String
        let store: String
        let key: String
        let raw: String
    }
    var records: [Record] = []
    var warnings: [String] = []

    static func read(baseDirectories: [URL], fileManager: FileManager = .default) -> Self {
        var result = Self()
        var visited = Set<String>()
        var bytes = 0
        var inspected = 0
        for base in baseDirectories {
            let root = base.standardizedFileURL.resolvingSymlinksInPath()
            guard visited.insert(root.path).inserted else { continue }
            for state in ["pending", "rejected", "receipts"] {
                let relative = state == "receipts" ? "quick-capture-outbox" : "quick-capture-outbox/" + state
                let directory = root.appendingPathComponent(relative, isDirectory: true)
                guard fileManager.fileExists(atPath: directory.path) else { continue }
                guard directory.resolvingSymlinksInPath().path == directory.path else {
                    result.warnings.append("A saved capture location could not be safely read. Its originals remain on this Mac.")
                    continue
                }
                do {
                    let files = try fileManager.contentsOfDirectory(at: directory,
                        includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]).sorted { $0.lastPathComponent < $1.lastPathComponent }
                    for file in files where file.pathExtension.lowercased() == "json" && (state != "receipts" || file.lastPathComponent == "recent-receipts.json") {
                        inspected += 1
                        guard inspected <= 512 else {
                            result.warnings.append("More saved captures remain on this Mac than this recovery window can show.")
                            return result
                        }
                        do {
                            let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                            guard values.isRegularFile == true, values.isSymbolicLink != true,
                                  let size = values.fileSize, size <= 8 * 1024 * 1024 else {
                                throw CocoaError(.fileReadUnknown)
                            }
                            let handle = try FileHandle(forReadingFrom: file)
                            defer { try? handle.close() }
                            let data = try handle.read(upToCount: 8 * 1024 * 1024 + 1) ?? Data()
                            guard data.count <= 8 * 1024 * 1024, bytes + data.count <= 64 * 1024 * 1024,
                                  let raw = String(data: data, encoding: .utf8) else {
                                throw CocoaError(.fileReadTooLarge)
                            }
                            bytes += data.count
                            result.records.append(Record(database: "Saved captures \(visited.count)", store: state,
                                                         key: file.lastPathComponent, raw: raw))
                        } catch {
                            result.warnings.append("A saved capture could not be read. Its original remains on this Mac.")
                        }
                    }
                } catch {
                    result.warnings.append("Saved captures could not be read from an older app location. Their originals remain on this Mac.")
                }
            }
        }
        return result
    }

    func installationScript() throws -> String {
        let encoded = try JSONEncoder().encode(self).base64EncodedString()
        return "window.texttextCaptureRecovery = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('" + encoded + "'), c => c.charCodeAt(0))));"
    }
}
