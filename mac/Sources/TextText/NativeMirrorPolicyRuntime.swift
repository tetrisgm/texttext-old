import Foundation
import JavaScriptCore
import TextTextFileProviderKit

/// A connection-owned pure-policy realm. It has no WebView, DOM, filesystem or
/// network bridge. Only bundled code is evaluated; RPC arguments are JSON data.
final class NativeMirrorPolicyRuntime: @unchecked Sendable {
    private let resources: URL
    private let queue = DispatchQueue(label: "app.texttext.mirror-policy", qos: .utility)
    // Accessed only on queue, including context creation and every JSValue.
    private var context: JSContext?
    private static let methods: Set<String> = ["handshake", "bind", "evaluate", "schedule", "lifecycle", "queue", "sharedPath", "tombstone", "savedRename", "queuedUploadPath", "folder"]

    init(resources: URL) { self.resources = resources }

    static func makePolicy(resources: URL, scope: LocalVaultMirrorScope) throws -> LocalVaultMirrorPolicy {
        struct Manifest: Decodable { let version: Int; let digest: String }
        let manifestURL = resources.appendingPathComponent("mirror-policy.json")
        guard let size = try manifestURL.resourceValues(forKeys: [.fileSizeKey]).fileSize, size < 4096 else {
            throw LocalVaultMirrorPolicy.Failure.stale
        }
        let data = try Data(contentsOf: manifestURL)
        guard data.count < 4096 else { throw LocalVaultMirrorPolicy.Failure.stale }
        let manifest = try JSONDecoder().decode(Manifest.self, from: data)
        guard manifest.version == 1, manifest.digest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw LocalVaultMirrorPolicy.Failure.stale
        }
        let runtime = NativeMirrorPolicyRuntime(resources: resources)
        return LocalVaultMirrorPolicy(digest: manifest.digest, scope: scope) { script in
            try await runtime.evaluate(script)
        }
    }


    func evaluate(_ script: String) async throws -> String {
        try Task.checkCancellation()
        let result: String = try await withCheckedThrowingContinuation { continuation in
            queue.async { [self] in
                continuation.resume(with: Result { try evaluateOnQueue(script) })
            }
        }
        try Task.checkCancellation()
        return result
    }

    private func evaluateOnQueue(_ script: String) throws -> String {
        let prefix = "window.texttextMirrorPolicy."
        guard script.utf8.count <= 8 * 1024 * 1024, script.hasPrefix(prefix), script.hasSuffix(")"),
              let open = script.firstIndex(of: "(") else { throw LocalVaultMirrorPolicy.Failure.stale }
        let method = String(script[script.index(script.startIndex, offsetBy: prefix.count)..<open])
        guard Self.methods.contains(method) else { throw LocalVaultMirrorPolicy.Failure.stale }
        let argument = String(script[script.index(after: open)..<script.index(before: script.endIndex)])
        guard method == "handshake" ? argument.isEmpty : !argument.isEmpty else { throw LocalVaultMirrorPolicy.Failure.stale }
        let context = try loadContext()
        context.exception = nil
        guard let host = context.objectForKeyedSubscript("texttextMirrorPolicy"),
              let json = context.objectForKeyedSubscript("JSON") else { throw LocalVaultMirrorPolicy.Failure.stale }
        let arguments: [Any]
        if argument.isEmpty { arguments = [] }
        else {
            // Parse in the same realm to preserve ordinary object prototypes.
            guard let value = json.invokeMethod("parse", withArguments: [argument]), context.exception == nil else {
                context.exception = nil
                throw LocalVaultMirrorPolicy.Failure.stale
            }
            arguments = [value]
        }
        guard let result = host.invokeMethod(method, withArguments: arguments), context.exception == nil,
              let encoded = json.invokeMethod("stringify", withArguments: [result]), context.exception == nil,
              encoded.isString, let text = encoded.toString(), text.utf8.count <= 8 * 1024 * 1024 else {
            context.exception = nil
            throw LocalVaultMirrorPolicy.Failure.stale
        }
        return text
    }

    private func loadContext() throws -> JSContext {
        if let context { return context }
        let url = resources.appendingPathComponent("mirror-policy-native.js")
        guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 1024 * 1024,
              let source = String(data: try Data(contentsOf: url), encoding: .utf8), let created = JSContext() else {
            throw LocalVaultMirrorPolicy.Failure.stale
        }
        created.setObject(UUID().uuidString, forKeyedSubscript: "texttextMirrorPolicyInstance" as NSString)
        created.evaluateScript(source)
        guard created.exception == nil, created.objectForKeyedSubscript("texttextMirrorPolicy")?.isObject == true else {
            throw LocalVaultMirrorPolicy.Failure.stale
        }
        context = created
        return created
    }
}
