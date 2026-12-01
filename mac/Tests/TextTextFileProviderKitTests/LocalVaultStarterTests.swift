import Foundation
import XCTest
@testable import TextTextFileProviderKit

final class LocalVaultStarterTests: XCTestCase {
    private func fixture(_ work: (URL) throws -> Void) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try work(root)
    }

    func testFolderListKeepsEmptyFoldersAndSkipsMetadataPackagesAndLinks() throws {
        try fixture { root in
            let fm = FileManager.default
            for path in ["Empty/Nested", ".texttext/internal", "Bundle.textbundle/inside"] {
                try fm.createDirectory(at: root.appendingPathComponent(path), withIntermediateDirectories: true)
            }
            try fm.createSymbolicLink(at: root.appendingPathComponent("Linked"), withDestinationURL: root.appendingPathComponent("Empty"))
            XCTAssertEqual(try LocalVaultStarter.listFolders(root: root), ["Empty", "Empty/Nested"])
        }
    }
}
