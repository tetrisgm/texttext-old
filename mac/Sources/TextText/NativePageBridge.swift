import WebKit

/// Each native-controlled editor load gets a distinct request lifetime.
/// The document-start wrapper captures its epoch, so messages queued by an old
/// document cannot acquire the replacement document's authority.
@MainActor
final class NativePageBridge {
    private(set) var epoch = UUID().uuidString
    private var script: WKUserScript?

    func prepare(_ controller: WKUserContentController) {
        epoch = UUID().uuidString
        let retained = controller.userScripts.filter { $0 !== script }
        controller.removeAllUserScripts()
        for existing in retained { controller.addUserScript(existing) }
        let source = """
        (() => {
          const handler = window.webkit?.messageHandlers?.localVault;
          if (!handler) return;
          // WebKit may recreate an unreferenced handler's JavaScript wrapper.
          // Keep this wrapped instance alive for the document's full lifetime.
          Object.defineProperty(window, '__texttextNativeMessageHandler', {
            value: handler, writable: false, configurable: false
          });
          const post = handler.postMessage.bind(handler);
          const epoch = '\(epoch)';
          Object.defineProperty(handler, 'postMessage', {
            value: body => {
              const params = body.method === 'collaborationCancel' && typeof body.params?.requestId === 'string'
                ? {...body.params, requestId: epoch + ':' + body.params.requestId} : body.params;
              return post({...body, params,
                id: typeof body.id === 'string' ? epoch + ':' + body.id : body.id,
                nativePageEpoch: epoch});
            },
            writable: false, configurable: false
          });
        })();
        """
        let next = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        script = next
        controller.addUserScript(next)
    }

    func accepts(_ body: [String: Any]) -> Bool {
        guard body["nativePageEpoch"] as? String == epoch,
              let id = body["id"] as? String else { return false }
        return originalRequestID(id) != nil
    }

    func originalRequestID(_ id: String) -> String? {
        let prefix = epoch + ":"
        guard id.hasPrefix(prefix) else { return nil }
        let original = String(id.dropFirst(prefix.count))
        return original.count <= 100 ? original : nil
    }

    func event(_ name: String, value: [String: Any]) -> [String: Any]? {
        guard ["texttext:vault-reply", "texttext:vault-operation-start", "texttext:vault-picker-open"].contains(name) else { return value }
        guard let id = value["id"] as? String, let original = originalRequestID(id) else { return nil }
        var result = value
        result["id"] = original
        return result
    }
}
