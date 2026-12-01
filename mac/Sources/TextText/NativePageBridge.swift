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
          const post = handler.postMessage.bind(handler);
          const epoch = '\(epoch)';
          Object.defineProperty(handler, 'postMessage', {
            value: body => post({...body, nativePageEpoch: epoch}),
            writable: false, configurable: false
          });
        })();
        """
        let next = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        script = next
        controller.addUserScript(next)
    }

    func accepts(_ body: [String: Any]) -> Bool {
        body["nativePageEpoch"] as? String == epoch
    }
}
