import Foundation

/// URL intake validation shared by canonical open and bookmark import.
enum NativeItemDrop {
    static func accepts(_ url: URL) -> Bool {
        if url.isFileURL { return ["txt", "md", "markdown"].contains(url.pathExtension.lowercased()) }
        return ["https", "http"].contains(url.scheme?.lowercased() ?? "") && url.host != nil && url.user == nil && url.password == nil
    }
}
