import Darwin
import Foundation
import TextTextWorkspaceCore

extension LocalVaultDocumentStore {
    private func introductionFolder(_ path: String) throws -> URL {
        let folder = try folderCreationTarget(path)
        guard folder.resolvingSymlinksInPath().path == folder.path,
              try RetainedFileMove.exactRelativeExists(root: root, path: path) else { throw Failure.changed }
        return folder
    }

    private func introductionIdentity(_ info: stat) -> String {
        let key = "\(info.st_dev):\(info.st_ino):\(info.st_birthtimespec.tv_sec):\(info.st_birthtimespec.tv_nsec)"
        return "folder_" + TextTextStableDigest.sha256Hex(Data(key.utf8))
    }

    public func localFolderIntroductionIdentity(_ path: String) throws -> String {
        let folder = try introductionFolder(path)
        var info = stat()
        guard lstat(folder.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR else { throw Failure.changed }
        return introductionIdentity(info)
    }

    /// Use the same backing TextPack as a hosted introduction. The open
    /// directory descriptor fences path replacement during publication.
    public func createUnboundFolderIntroduction(folder path: String, folderId: String, operation: UUID) throws -> Document {
        let lease = try LocalVaultDocumentLease.workspace(root: root)
        defer { withExtendedLifetime(lease) {} }
        guard try LocalVaultSync.binding(root: root) == nil, try localFolderIntroductionIdentity(path) == folderId
        else { throw Failure.changed }
        let folder = try introductionFolder(path)
        let id = operation.uuidString.lowercased()
        let filename = "Folder page \(id).textpack", relativePath = path + "/" + filename
        let receiptDirectory = LocalVaultDeviceState.directory(root: root).appendingPathComponent("folder-introductions", isDirectory: true)
        try RetainedFileReplacement.checkedDirectory(receiptDirectory)
        let receipt = receiptDirectory.appendingPathComponent(id + ".receipt")
        let binding = Data((folderId + "\n" + path).utf8)
        func existing() throws -> Document {
            let file = try read(path: relativePath)
            guard MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId == id else { throw Failure.changed }
            return file
        }
        func record() throws {
            try RetainedFileReplacement.create(binding, at: receipt)
            try RetainedFileReplacement.flushDirectory(receiptDirectory)
        }
        if FileManager.default.fileExists(atPath: receipt.path) {
            guard try StableFileSnapshot.read(receipt, maximumBytes: 4096) == binding else { throw Failure.changed }
            return try existing()
        }
        if try RetainedFileMove.exactRelativeExists(root: root, path: relativePath) {
            let file = try existing()
            try record()
            return file
        }
        let names = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        guard names.count <= 100_000 else { throw Failure.tooLarge }
        for name in names where name.hasPrefix("Folder page ") && name.hasSuffix(".textpack") {
            let item = try readMetadata(path: path + "/" + name)
            if let id = MarkdownIdentityCodec.extract(from: item.contents.markdown)?.itemId, name == "Folder page \(id).textpack" {
                throw Failure.changed
            }
        }

        let title = "Introduction"
        let builtin = try BuiltinTextPackDocument.create(title: title, body: "")
        let markdown = MarkdownIdentityCodec.inject(into: "---\ntitle: Introduction\n---\n\n", itemId: id, folderId: nil, kind: "note")
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-introduction-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: markdown,
            documentJSON: builtin.documentJSON, templateJSON: builtin.templateJSON, projectionJSON: "",
            assets: [], sourceURL: nil, in: temporary)
        let packed = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: temporary)
        let bytes = try Data(contentsOf: packed)

        let fd = try FolderCaseRename(root: root).openParent(relativePath)
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, introductionIdentity(info) == folderId,
              try localFolderIntroductionIdentity(path) == folderId else { throw Failure.changed }
        let stage = ".texttext-introduction-\(UUID().uuidString).tmp"
        let staged = openat(fd, stage, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard staged >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        defer { _ = unlinkat(fd, stage, 0) }
        let output = FileHandle(fileDescriptor: staged, closeOnDealloc: true)
        try output.write(contentsOf: bytes)
        try output.synchronize()
        try output.close()
        guard try localFolderIntroductionIdentity(path) == folderId else { throw Failure.changed }
        guard renameatx_np(fd, stage, fd, filename, UInt32(RENAME_EXCL | RENAME_NOFOLLOW_ANY)) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        guard fsync(fd) == 0 else { throw POSIXError(.EIO) }
        try record()
        return try existing()
    }
}
