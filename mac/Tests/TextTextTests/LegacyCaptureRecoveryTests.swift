import Foundation
import XCTest
@testable import TextTextApp

final class LegacyCaptureRecoveryTests: XCTestCase {
    private func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    func testReadsDivergentCopiesWithoutChangingFilesOrIncludingCredentials() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let base = root.appendingPathComponent("state")
        var originals: [URL: Data] = [:]
        for state in ["pending", "rejected"] {
            let folder = base.appendingPathComponent("quick-capture-outbox/" + state)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appendingPathComponent("same-id.json")
            let data = Data("{\"title\":\"café </script>\",\"body\":\"\(state) text\",\"workspaceHandle\":\"original-workspace\",\"future\":{\"kept\":true}}\n".utf8)
            try data.write(to: file); originals[file] = data
        }
        let credential = base.appendingPathComponent("credentials.json")
        try Data("never-export-this-token".utf8).write(to: credential)
        let before = try FileManager.default.subpathsOfDirectory(atPath: base.path).sorted()
        let result = LegacyCaptureRecovery.read(baseDirectories: [base, base])
        XCTAssertEqual(result.records.count, 2)
        XCTAssertTrue(result.warnings.isEmpty)
        XCTAssertEqual(Set(result.records.map(\.store)), ["pending", "rejected"])
        XCTAssertEqual(Set(result.records.map(\.raw)), Set(originals.values.map { String(decoding: $0, as: UTF8.self) }))
        for (file, data) in originals { XCTAssertEqual(try Data(contentsOf: file), data) }
        XCTAssertEqual(try Data(contentsOf: credential), Data("never-export-this-token".utf8))
        XCTAssertEqual(try FileManager.default.subpathsOfDirectory(atPath: base.path).sorted(), before)
        let script = try result.installationScript()
        XCTAssertFalse(script.contains("</script>"))
        XCTAssertFalse(script.contains("never-export-this-token"))
        let base64 = try XCTUnwrap(script.components(separatedBy: "atob('").dropFirst().first?.components(separatedBy: "')").first)
        let data = try XCTUnwrap(Data(base64Encoded: base64))
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual((payload["records"] as? [[String: Any]])?.count, 2)
    }

    func testMissingLocationsAreNotCreatedAndSymlinkedRecordsAreNotRead() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let absent = root.appendingPathComponent("absent")
        XCTAssertTrue(LegacyCaptureRecovery.read(baseDirectories: [absent]).records.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: absent.path))
        let pending = root.appendingPathComponent("quick-capture-outbox/pending")
        try FileManager.default.createDirectory(at: pending, withIntermediateDirectories: true)
        let outside = root.appendingPathComponent("outside.json")
        try Data("private unrelated file".utf8).write(to: outside)
        try FileManager.default.createSymbolicLink(at: pending.appendingPathComponent("link.json"), withDestinationURL: outside)
        let result = LegacyCaptureRecovery.read(baseDirectories: [root])
        XCTAssertTrue(result.records.isEmpty)
        XCTAssertEqual(result.warnings.count, 1)
        XCTAssertEqual(try String(contentsOf: outside, encoding: .utf8), "private unrelated file")
    }

    func testUnknownFormatsAreExportedAndOversizedCopiesRemainUntouched() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let rejected = root.appendingPathComponent("quick-capture-outbox/rejected")
        try FileManager.default.createDirectory(at: rejected, withIntermediateDirectories: true)
        let future = rejected.appendingPathComponent("future.json")
        let futureData = Data("{\"futureVersion\":999,\"unknownOriginal\":[1,2,3]}".utf8)
        try futureData.write(to: future)
        let large = rejected.appendingPathComponent("large.json")
        XCTAssertTrue(FileManager.default.createFile(atPath: large.path, contents: nil))
        let handle = try FileHandle(forWritingTo: large)
        try handle.truncate(atOffset: 8 * 1024 * 1024 + 1); try handle.close()
        let result = LegacyCaptureRecovery.read(baseDirectories: [root])
        XCTAssertEqual(result.records.map(\.raw), [String(decoding: futureData, as: UTF8.self)])
        XCTAssertEqual(result.warnings.count, 1)
        XCTAssertEqual(try Data(contentsOf: future), futureData)
        XCTAssertEqual(try large.resourceValues(forKeys: [.fileSizeKey]).fileSize, 8 * 1024 * 1024 + 1)
    }
    func testFrozenHistoricalRecordsAndReceiptsRemainExactWithoutTheirWriter() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let outbox = root.appendingPathComponent("quick-capture-outbox")
        let originals: [(String, String)] = [
            ("pending/one.json", #"{"id":"one","title":"café","body":"Original note","raw":"café\n\nOriginal note","createdAt":1700000000123,"target":"notes","workspaceHandle":"original-workspace","attempts":0}"# + "\n"),
            ("rejected/two.json", #"{"id":"two","title":"example.test","body":"https://example.test/","raw":"https://example.test/","createdAt":1700000000123,"target":"bookmarks","workspaceHandle":"original-workspace","attempts":3,"lastError":"Denied"}"# + "\n"),
            ("recent-receipts.json", #"[{"itemId":"saved-id","title":"Saved note","folderPath":"Notes","slug":"saved-note","kind":"note","savedAt":1700000000456,"workspaceHandle":"original-workspace","hash":"original-revision"}]"# + "\n")
        ]
        for (path, raw) in originals {
            let file = outbox.appendingPathComponent(path)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(raw.utf8).write(to: file)
        }
        try Data("unrelated private bytes".utf8).write(to: outbox.appendingPathComponent("unrelated.json"))
        let before = try FileManager.default.subpathsOfDirectory(atPath: root.path).sorted()
        let result = LegacyCaptureRecovery.read(baseDirectories: [root])
        XCTAssertEqual(result.records.count, 3)
        XCTAssertEqual(Set(result.records.map(\.store)), ["pending", "rejected", "receipts"])
        XCTAssertEqual(Set(result.records.map(\.raw)), Set(originals.map { $0.1 }))
        XCTAssertFalse(result.records.contains { $0.raw.contains("unrelated private bytes") })
        for (path, raw) in originals { XCTAssertEqual(try Data(contentsOf: outbox.appendingPathComponent(path)), Data(raw.utf8)) }
        XCTAssertEqual(try FileManager.default.subpathsOfDirectory(atPath: root.path).sorted(), before)
        XCTAssertTrue(result.warnings.isEmpty)
    }

}
