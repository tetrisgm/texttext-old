import Foundation

/// Enumerates ordinary workspace folders without creating starter content.
public enum LocalVaultStarter {
    /// Includes empty folders, with the same visibility boundary as pack listing.
    public static func listFolders(root: URL) throws -> [String] {
        let root = root.standardizedFileURL.resolvingSymlinksInPath()
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey, .isPackageKey]
        guard let entries = FileManager.default.enumerator(at: root,
            includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles, .skipsPackageDescendants]) else {
            throw CocoaError(.fileReadNoSuchFile)
        }
        var folders: [String] = []
        for case let item as URL in entries {
            let values = try item.resourceValues(forKeys: keys)
            if values.isSymbolicLink == true || values.isPackage == true {
                entries.skipDescendants(); continue
            }
            guard values.isDirectory == true else { continue }
            let path = item.standardizedFileURL.resolvingSymlinksInPath().path
            guard path.hasPrefix(root.path + "/") else { entries.skipDescendants(); continue }
            folders.append(String(path.dropFirst(root.path.count + 1)))
            if folders.count >= 20_000 { break }
        }
        return folders.sorted()
    }

}
