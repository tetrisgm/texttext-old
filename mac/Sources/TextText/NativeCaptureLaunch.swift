import Foundation

enum NativeCaptureMode: String { case mixed, bookmark }
struct NativeCaptureLaunch {
    let id = UUID()
    let mode: NativeCaptureMode
    let text: String
    init?(mode: NativeCaptureMode, text: String = "") {
        // Never silently truncate a clipboard document into a different one.
        guard text.utf8.count <= 1_000_000 else { return nil }
        self.mode = mode; self.text = text
    }
    var payload: [String: Any] { ["mode": mode.rawValue, "text": text] }
}
