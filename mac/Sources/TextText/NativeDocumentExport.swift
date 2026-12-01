import AppKit
import Darwin
import UniformTypeIdentifiers

enum NativeDocumentExportError: LocalizedError {
    case changed, pendingSave, alreadyWriting, workspaceDestination
    var errorDescription: String? {
        switch self {
        case .changed: "The document or workspace changed. Start the export again."
        case .pendingSave: "The document could not finish saving. Your original is unchanged."
        case .alreadyWriting: "This export is already writing a copy."
        case .workspaceDestination: "Export outside this workspace. Use Duplicate to create another item here."
        }
    }
}

/// Publish one complete copy without replacing any existing destination.
/// The source is never moved, rewritten or used as a temporary file.
enum NativeDocumentExportCopy {
    static func write(_ bytes: Data, to destination: URL, outside root: URL, parentPinned: (() throws -> Void)? = nil) throws {
        guard destination.isFileURL, !bytes.isEmpty, bytes.count <= 64 * 1024 * 1024 else { throw CocoaError(.fileWriteUnknown) }
        let parent = destination.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath()
        var relation = FileManager.URLRelationship.other
        try FileManager.default.getRelationship(&relation, ofDirectoryAt: root.standardizedFileURL.resolvingSymlinksInPath(), toItemAt: parent)
        guard relation == .other else { throw NativeDocumentExportError.workspaceDestination }
        let parentDescriptor = parent.withUnsafeFileSystemRepresentation { path in
            path.map { Darwin.open($0, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) } ?? -1
        }
        guard parentDescriptor >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        defer { Darwin.close(parentDescriptor) }
        var pinned = stat(), current = stat()
        guard Darwin.fstat(parentDescriptor, &pinned) == 0, Darwin.lstat(parent.path, &current) == 0,
              pinned.st_dev == current.st_dev, pinned.st_ino == current.st_ino else { throw NativeDocumentExportError.changed }
        try parentPinned?()
        let target = destination.lastPathComponent
        let temporary = ".texttext-export-" + UUID().uuidString
        let descriptor = Darwin.openat(parentDescriptor, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        defer { Darwin.close(descriptor); _ = Darwin.unlinkat(parentDescriptor, temporary, 0) }
        try bytes.withUnsafeBytes { buffer in
            guard let base = buffer.baseAddress else { throw CocoaError(.fileWriteUnknown) }
            var written = 0
            while written < buffer.count {
                try Task.checkCancellation()
                let count = Darwin.write(descriptor, base.advanced(by: written), buffer.count - written)
                if count < 0 { if errno == EINTR { continue }; throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
                guard count > 0 else { throw POSIXError(.EIO) }
                written += count
            }
        }
        guard Darwin.fsync(descriptor) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        try Task.checkCancellation()
        guard Darwin.lstat(parent.path, &current) == 0,
              pinned.st_dev == current.st_dev, pinned.st_ino == current.st_ino else { throw NativeDocumentExportError.changed }
        let result = Darwin.renameatx_np(parentDescriptor, temporary, parentDescriptor, target, UInt32(RENAME_EXCL))
        guard result == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }
}

@MainActor
final class NativeDocumentFilePromise: NSObject, NSFilePromiseProviderDelegate {
    let fileName: String
    private let root: URL
    private let prepare: @MainActor () async throws -> Data
    private let isCurrent: @MainActor () -> Bool
    private let schedule: NativeSaveBarrier.Schedule?
    private var writing = false
    private var barrier: NativeSaveBarrier?
    private var preparation: Task<Void, Never>?

    init(fileName: String, root: URL, schedule: NativeSaveBarrier.Schedule? = nil,
         isCurrent: @escaping @MainActor () -> Bool,
         prepare: @escaping @MainActor () async throws -> Data) throws {
        guard !fileName.isEmpty, fileName == (fileName as NSString).lastPathComponent,
              (fileName as NSString).pathExtension.lowercased() == "textpack" else { throw NativeDocumentExportError.changed }
        self.fileName = fileName; self.root = root; self.schedule = schedule; self.isCurrent = isCurrent; self.prepare = prepare
    }
    func provider() -> NSFilePromiseProvider {
        let type = UTType("org.textbundle.pack").flatMap { $0.conforms(to: .data) ? $0 : nil } ?? .zip
        let provider = NSFilePromiseProvider(fileType: type.identifier, delegate: self)
        provider.userInfo = self // delegate is weak; retain it for this promise only.
        return provider
    }
    func filePromiseProvider(_ provider: NSFilePromiseProvider, fileNameForType fileType: String) -> String { fileName }
    nonisolated func filePromiseProvider(_ provider: NSFilePromiseProvider, writePromiseTo url: URL, completionHandler: @escaping (Error?) -> Void) {
        Task { @MainActor in
            do { try await self.fulfill(to: url); completionHandler(nil) }
            catch { completionHandler(error) }
        }
    }
    func fulfill(to destination: URL) async throws {
        guard !writing else { throw NativeDocumentExportError.alreadyWriting }
        guard isCurrent() else { throw NativeDocumentExportError.changed }
        writing = true
        defer { preparation?.cancel(); preparation = nil; barrier = nil; writing = false }
        let bytes: Data = try await withCheckedThrowingContinuation { continuation in
            var prepared: Data?, failure: Error?
            let barrier = NativeSaveBarrier(schedule: schedule); self.barrier = barrier
            barrier.request(timeout: 8, operation: { finish in
                self.preparation = Task { @MainActor in
                    do { let data = try await self.prepare(); guard !Task.isCancelled else { return }; prepared = data; _ = finish(true) }
                    catch { guard !Task.isCancelled else { return }; failure = error; _ = finish(false) }
                }
            }, completion: { saved in
                self.preparation?.cancel()
                guard saved, let prepared else { continuation.resume(throwing: failure ?? NativeDocumentExportError.pendingSave); return }
                guard self.isCurrent() else { continuation.resume(throwing: NativeDocumentExportError.changed); return }
                continuation.resume(returning: prepared)
            })
        }
        guard isCurrent() else { throw NativeDocumentExportError.changed }
        let root = root
        try await Task.detached(priority: .userInitiated) { try NativeDocumentExportCopy.write(bytes, to: destination, outside: root) }.value
    }
}

/// A contextual titlebar control. Drag promises a copy; press offers the same
/// export through a save panel so the action also works from the keyboard.
@MainActor
final class NativeDocumentExportControl: NSView, NSDraggingSource {
    var makePromise: (() -> NativeDocumentFilePromise?)?
    var onPress: (() -> Void)?
    private var down: NSEvent?
    override var acceptsFirstResponder: Bool { true }
    override init(frame: NSRect) {
        super.init(frame: frame)
        toolTip = "Drag a copy of this document, or click to save a copy"
        setAccessibilityElement(true); setAccessibilityRole(.button); setAccessibilityLabel("Export document copy")
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }
    override func draw(_ dirtyRect: NSRect) {
        let image = NSImage(systemSymbolName: "doc.on.doc", accessibilityDescription: nil)?.withSymbolConfiguration(.init(paletteColors: [.labelColor]))
        image?.draw(in: bounds.insetBy(dx: 4, dy: 3))
    }
    override func mouseDown(with event: NSEvent) { down = event; window?.makeFirstResponder(self) }
    override func mouseUp(with event: NSEvent) { if down != nil { down = nil; onPress?() } }
    override func mouseDragged(with event: NSEvent) {
        guard let down, let promise = makePromise?() else { return }
        self.down = nil
        let item = NSDraggingItem(pasteboardWriter: promise.provider())
        item.setDraggingFrame(bounds, contents: NSImage(systemSymbolName: "doc", accessibilityDescription: nil))
        beginDraggingSession(with: [item], event: down, source: self)
    }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 36 || event.keyCode == 49 { onPress?() } else { super.keyDown(with: event) }
    }
    override func accessibilityPerformPress() -> Bool { guard let onPress else { return false }; onPress(); return true }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { context == .outsideApplication ? .copy : [] }
    func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
}
