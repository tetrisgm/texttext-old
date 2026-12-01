import Foundation
import TextTextCLICore
import TextTextFileProviderKit
import TextTextWorkspaceCore

/// Idempotent publication of an ordinary document, using the existing durable
/// creation journal. Scope contains stable account/workspace identity, never a token.
enum NativeCaptureCreation {
    struct Request: Sendable {
        let captureId: UUID
        let workspaceRoot: String
        let scope: String
        let title: String
        var body = ""
        var folder: String?
        var kind = "note"
        var sourceURL: String?
        var sourcePath: String?
        var sourceHash: String?
        var documentJSON: String?
        var templateJSON: String?
        var templateAuthoringSourceJSON: String?
        var assets: [TextTextTextBundlePackage.MaterializedAsset] = []
    }
    enum Failure: LocalizedError {
        case changedScope, invalidRequest
        var errorDescription: String? {
            switch self {
            case .changedScope: "Return to the original account and workspace to save this capture."
            case .invalidRequest: "The capture or its saved template changed. Keep the draft and try again."
            }
        }
    }

    /// Bind a create request to the exact raw recovery snapshot it acknowledges.
    /// Unsupported URL spellings fail closed and leave the recovery text intact.
    static func validateSnapshot(_ snapshot: NativeCaptureRecoveryStore.Snapshot, request: Request) throws {
        guard ["mixed", "bookmark"].contains(snapshot.mode), snapshot.folder == (request.folder ?? ""),
              snapshot.look?.path == request.sourcePath, snapshot.look?.hash == request.sourceHash else { throw Failure.invalidRequest }
        let body = javascriptTrim(snapshot.text), title = javascriptTrim(snapshot.title)
        guard !body.isEmpty else { throw Failure.invalidRequest }
        let bare = body.range(of: "^(?:localhost(?::[0-9]+)?|(?:[\\p{L}\\p{N}-]+\\.)+[\\p{L}\\p{N}-]+(?::[0-9]+)?)(?:[/?#]\\S*)?$", options: [.regularExpression, .caseInsensitive]) != nil
        let explicit = body.range(of: "^https?://\\S+$", options: [.regularExpression, .caseInsensitive]) != nil
        var source: String?, hostname: String?
        if bare || explicit {
            guard let url = URL(string: bare ? "https://" + body : body),
                  url.user == nil, url.password == nil,
                  var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let scheme = components.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  let host = url.host?.lowercased(), !host.isEmpty else { throw Failure.invalidRequest }
            components.scheme = scheme; components.host = host
            if components.port == (scheme == "https" ? 443 : 80) { components.port = nil }
            if components.percentEncodedPath.isEmpty { components.percentEncodedPath = "/" }
            guard let normalized = components.url?.standardized.absoluteString else { throw Failure.invalidRequest }
            source = normalized
            hostname = host.contains(":") && !host.hasPrefix("[") ? "[" + host + "]" : host
        }
        guard snapshot.mode != "bookmark" || source != nil else { throw Failure.invalidRequest }
        let firstLine = body.components(separatedBy: "\n").first ?? ""
        let automaticTitle = source != nil ? hostname! : String(decoding: firstLine.utf16.prefix(100), as: UTF16.self)
        let expectedTitle = title.isEmpty ? automaticTitle : title
        guard Data(request.title.utf8) == Data(expectedTitle.utf8), Data(request.body.utf8) == Data((source ?? body).utf8),
              request.kind == (source == nil ? "note" : "bookmark"), request.sourceURL == source else { throw Failure.invalidRequest }
    }
    private static func javascriptTrim(_ value: String) -> String {
        let spaces = CharacterSet(charactersIn: "\u{0009}\u{000A}\u{000B}\u{000C}\u{000D}\u{0020}\u{00A0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}")
        return value.trimmingCharacters(in: spaces)
    }

    static func create(root: URL, currentScope: String, request: Request) throws -> LocalVaultDocumentStore.Document {
        let canonicalRoot = root.standardizedFileURL.resolvingSymlinksInPath()
        guard !request.scope.isEmpty, request.scope.utf8.count <= 4096, request.scope == currentScope,
              !request.workspaceRoot.isEmpty,
              URL(fileURLWithPath: request.workspaceRoot).standardizedFileURL.resolvingSymlinksInPath() == canonicalRoot else { throw Failure.changedScope }
        guard !request.title.isEmpty, request.title.utf8.count <= 16_000_000, request.body.utf8.count <= 16_000_000,
              request.kind == "note" || request.kind == "bookmark",
              request.sourcePath != nil || request.sourceHash == nil,
              request.sourcePath == nil || request.sourceHash?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              request.sourcePath == nil || request.assets.isEmpty,
              request.assets.count <= 2000,
              request.assets.reduce(UInt64(0), { $0 + UInt64($1.data.count) }) <= 64 * 1024 * 1024,
              [request.documentJSON, request.templateJSON, request.templateAuthoringSourceJSON].allSatisfy({ ($0?.utf8.count ?? 0) <= 2_000_000 }) else { throw Failure.invalidRequest }
        if let source = request.sourceURL {
            guard let url = URL(string: source), ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                  url.host != nil, url.user == nil, url.password == nil else { throw Failure.invalidRequest }
        }
        let store = LocalVaultDocumentStore(root: canonicalRoot), files = DocumentStore(root: canonicalRoot)
        let fingerprint = try requestFingerprint(request, root: canonicalRoot)
        let custom = request.sourcePath != nil || request.documentJSON != nil || request.templateJSON != nil || request.templateAuthoringSourceJSON != nil
        let prepare: ((String, URL) throws -> URL)? = custom ? { itemId, stage in
            try prepareCustom(request, root: canonicalRoot, itemId: itemId, stage: stage)
        } : nil
        return try LocalVaultEditOriginJournal(root: canonicalRoot).recordingNativeSave {
            let created = try files.createWithRetryKey(title: request.title, body: request.body, folder: request.folder,
                kind: request.kind, sourceURL: request.sourceURL,
                key: "native-capture:" + request.captureId.uuidString.lowercased(), assets: request.assets,
                additionalFingerprint: fingerprint, distributedFilename: true, preparePack: prepare)
            return try store.read(path: files.relativePath(of: created))
        }
    }

    private static func requestFingerprint(_ request: Request, root: URL) throws -> String {
        let value: [String: Any] = ["version": 1, "root": root.path, "scope": request.scope,
            "sourcePath": request.sourcePath as Any? ?? NSNull(), "sourceHash": request.sourceHash as Any? ?? NSNull(),
            "documentJSON": request.documentJSON as Any? ?? NSNull(), "templateJSON": request.templateJSON as Any? ?? NSNull(),
            "templateAuthoringSourceJSON": request.templateAuthoringSourceJSON as Any? ?? NSNull()]
        return TextTextStableDigest.sha256Hex(try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]))
    }

    private static func prepareCustom(_ request: Request, root: URL, itemId: String, stage: URL) throws -> URL {
        guard let identity = UUID(uuidString: itemId) else { throw Failure.invalidRequest }
        let store = LocalVaultDocumentStore(root: root)
        let prefix = request.folder.flatMap { $0.isEmpty ? nil : $0 + "/" } ?? ""
        let target = try store.url(for: prefix + DocumentCreation.filename(for: request.title) + " " + itemId + ".textpack")
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: target.deletingLastPathComponent().path, isDirectory: &isDirectory), isDirectory.boolValue else { throw Failure.invalidRequest }
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-capture-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let packed: URL
        if let sourcePath = request.sourcePath, let sourceHash = request.sourceHash {
            let source = try store.readRevision(path: sourcePath, hash: sourceHash)
            guard let sourceId = MarkdownIdentityCodec.extract(from: source.contents.markdown)?.itemId else { throw Failure.invalidRequest }
            // readRevision may intentionally select retained history. Copy that
            // exact validated archive into an isolated root before cloning it.
            let history = root.appendingPathComponent(".texttext/history/" + source.hash + ".textpack")
            let original = try Data(contentsOf: history)
            guard TextTextStableDigest.sha256Hex(original) == sourceHash else { throw Failure.invalidRequest }
            let imported = temporary.appendingPathComponent("Source.textpack")
            try original.write(to: imported, options: [.withoutOverwriting])
            let stagingStore = LocalVaultDocumentStore(root: temporary)
            let verified = try stagingStore.read(path: "Source.textpack")
            guard MarkdownIdentityCodec.extract(from: verified.contents.markdown)?.itemId == sourceId else { throw Failure.invalidRequest }
            let cloned = try stagingStore.clone(path: "Source.textpack", sourceHash: sourceHash, newPath: "Capture.textpack",
                documentJSON: request.documentJSON, templateJSON: request.templateJSON,
                templateAuthoringSourceJSON: request.templateAuthoringSourceJSON, newItemId: identity)
            guard let raw = cloned.contents.documentJSON,
                  var document = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
                  var content = document["content"] as? [String: Any] else { throw Failure.invalidRequest }
            content["title"] = request.title
            content["body"] = DocumentCreation.canonicalBody(request.body)
            document["content"] = content
            let snapshot = String(decoding: try JSONSerialization.data(withJSONObject: document, options: [.sortedKeys]), as: UTF8.self)
            _ = try stagingStore.write(path: cloned.path, expectedHash: cloned.hash,
                markdown: captureMarkdown(request, itemId: itemId), documentJSON: snapshot,
                templateJSON: cloned.contents.templateJSON, templateAuthoringSourceJSON: cloned.contents.templateAuthoringSourceJSON,
                projectionJSON: "")
            packed = temporary.appendingPathComponent("Capture.textpack")
        } else {
            guard let documentJSON = request.documentJSON, let templateJSON = request.templateJSON else { throw Failure.invalidRequest }
            try BuiltinTextPackDocument.validateMetadata(snapshot: documentJSON, template: templateJSON)
            let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: captureMarkdown(request, itemId: itemId), documentJSON: documentJSON,
                templateJSON: templateJSON, templateAuthoringSourceJSON: request.templateAuthoringSourceJSON,
                projectionJSON: "", assets: request.assets, sourceURL: request.sourceURL, in: temporary)
            packed = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: temporary)
        }
        try FileManager.default.copyItem(at: packed, to: stage)
        let handle = try FileHandle(forWritingTo: stage); try handle.synchronize(); try handle.close()
        return target
    }
    private static func captureMarkdown(_ request: Request, itemId: String) -> String {
        MarkdownIdentityCodec.inject(into: DocumentCreation.frontmatter(title: request.title, kind: request.kind, sourceURL: request.sourceURL)
            + DocumentCreation.canonicalBody(request.body), itemId: itemId, folderId: nil, kind: request.kind)
    }
}
