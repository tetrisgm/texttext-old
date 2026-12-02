import Foundation
import OSLog

/// Bounds native requests and coalesces them around one renderer save receipt.
/// A request that timed out cannot later authorize a different close or sign-out.
@MainActor
final class NativeSaveBarrier {
    typealias Finish = @MainActor (Bool) -> Bool
    typealias Schedule = (TimeInterval, @escaping @MainActor () -> Void) -> () -> Void
    private struct Request {
        let id: UUID
        let preservesCapture: Bool
        var completions: [(Bool) -> Void]
        var cancelTimeout: (() -> Void)?
    }
    private let schedule: Schedule
    private var pending: Request?

    init(schedule: Schedule? = nil) {
        self.schedule = schedule ?? { delay, action in
            let work = DispatchWorkItem { MainActor.assumeIsolated { action() } }
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
            return { work.cancel() }
        }
    }

    func request(timeout: TimeInterval = 8, preservesCapture: Bool = false,
                 operation: (@escaping Finish) -> Void,
                 completion: @escaping (Bool) -> Void) {
        if let pending {
            guard pending.preservesCapture == preservesCapture else {
                BlockingErrorLog.record("flush-workspace", reason: "different-exit-already-in-progress")
                completion(false)
                return
            }
            self.pending?.completions.append(completion)
            return
        }
        let id = UUID()
        pending = Request(id: id, preservesCapture: preservesCapture, completions: [completion])
        pending?.cancelTimeout = schedule(timeout) { [weak self] in
            guard let self, self.pending?.id == id else { return }
            Logger(subsystem: "app.texttext.mac", category: "dialog").error("Native close refused: save receipt timed out")
            _ = self.finish(id: id, saved: false)
        }
        operation { [weak self] saved in self?.finish(id: id, saved: saved) ?? false }
    }

    func cancel() { if let id = pending?.id { _ = finish(id: id, saved: false) } }

    private func finish(id: UUID, saved: Bool) -> Bool {
        guard let request = pending, request.id == id else { return false }
        pending = nil
        request.cancelTimeout?()
        for completion in request.completions { completion(saved) }
        return true
    }
}


enum NativePassageExitDecision: Equatable {
    case stayOpen, continueExit, confirmLocalExit

    static func afterSave(_ saved: Bool, remoteStopConfirmed: Bool) -> Self {
        guard saved else { return .stayOpen }
        return remoteStopConfirmed ? .continueExit : .confirmLocalExit
    }

    func mayLeave(localExitConfirmed: Bool = false) -> Bool {
        self == .continueExit || self == .confirmLocalExit && localExitConfirmed
    }
}
