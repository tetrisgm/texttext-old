import Foundation
import CoreFoundation

/// Recovery authority is supplied by the native window, never by wire fields.
@MainActor
final class NativeCaptureRecoveryBridge {
    struct Context: Sendable {
        let scope: NativeCaptureRecoveryStore.Scope
        let principal: String
        let current: @MainActor @Sendable () -> Bool
        let canClaim: @MainActor @Sendable (UUID) -> Bool
    }
    enum Failure: LocalizedError {
        case unavailable, invalid
        var errorDescription: String? {
            switch self {
            case .unavailable: "Return to the original workspace to recover this capture."
            case .invalid: "The capture recovery request is invalid. Your text is kept."
            }
        }
    }
    private let context: () throws -> Context
    private let didKeepInput: () -> Void
    private let didDiscard: () -> Void
    private let storeFactory: @Sendable (NativeCaptureRecoveryStore.Scope) throws -> NativeCaptureRecoveryStore
    private var tasks: [UUID: Task<Void, Never>] = [:]
    private var retired = false
    init(context: @escaping () throws -> Context, didKeepInput: @escaping () -> Void, didDiscard: @escaping () -> Void,
         storeFactory: @escaping @Sendable (NativeCaptureRecoveryStore.Scope) throws -> NativeCaptureRecoveryStore = { try NativeCaptureRecoveryStore(scope: $0) }) {
        self.context = context; self.didKeepInput = didKeepInput; self.didDiscard = didDiscard; self.storeFactory = storeFactory
    }
    func perform(_ method: String, params: [String: Any], completion: @escaping (Result<[String: Any], Error>) -> Void) {
        do {
            guard !retired else { throw Failure.unavailable }
            let scope = try context()
            let input = try JSONSerialization.data(withJSONObject: params)
            let makeStore = storeFactory
            let taskID = UUID()
            tasks[taskID] = Task { @MainActor in
                defer { tasks.removeValue(forKey: taskID) }
                do {
                    let output = try await Task.detached(priority: .userInitiated) {
                        guard await scope.current() else { throw Failure.unavailable }
                        let values = try JSONSerialization.jsonObject(with: input) as? [String: Any] ?? [:]
                        let store = try makeStore(scope.scope)
                        let record: NativeCaptureRecoveryStore.Record?
                        let data: Data
                        switch method {
                        case "captureRecoveryBegin":
                            guard Set(values.keys) == ["snapshot"] else { throw Failure.invalid }
                            record = try store.begin(Self.snapshot(values["snapshot"]))
                            data = try JSONEncoder().encode(record!)
                        case "captureRecoveryCheckpoint":
                            guard Set(values.keys) == ["id", "sequence", "expectedHash", "snapshot"] else { throw Failure.invalid }
                            record = try store.checkpoint(id: Self.id(values), sequence: Self.sequence(values),
                                expectedHash: Self.hash(values, "expectedHash"), snapshot: Self.snapshot(values["snapshot"]))
                            data = try JSONEncoder().encode(record!)
                        case "captureRecoveryRead":
                            guard Set(values.keys).isSubset(of: ["id", "allWindows", "claim"]) else { throw Failure.invalid }
                            var records: [NativeCaptureRecoveryStore.Record]
                            if values["id"] != nil {
                                guard values["allWindows"] == nil, values["claim"] == nil || values["claim"] is [String: Any] else { throw Failure.invalid }
                                let id = try Self.id(values)
                                if let claim = values["claim"] as? [String: Any] {
                                    guard Set(claim.keys) == ["sequence", "hash"] else { throw Failure.invalid }
                                    let existing = try store.read(id: id)
                                    guard await scope.canClaim(existing.windowID), await scope.current() else { throw NativeCaptureRecoveryStore.Failure.wrongWindow }
                                    records = [try store.claim(id: id, sequence: Self.sequence(claim), hash: Self.hash(claim, "hash"))]
                                } else {
                                    let existing = try store.read(id: id)
                                    guard existing.windowID == scope.scope.windowID else { throw NativeCaptureRecoveryStore.Failure.wrongWindow }
                                    records = [existing]
                                }
                            } else {
                                guard values["claim"] == nil else { throw Failure.invalid }
                                if let value = values["allWindows"] {
                                    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { throw Failure.invalid }
                                }
                                let all = values["allWindows"] as? Bool ?? false
                                records = try store.list(allWindows: all)
                            }
                            record = nil
                            data = try JSONSerialization.data(withJSONObject: ["records": try records.map(Self.dictionary)])
                        case "captureRecoveryDiscard":
                            guard Set(values.keys) == ["id", "sequence", "hash"] else { throw Failure.invalid }
                            try store.discard(id: Self.id(values), sequence: Self.sequence(values), hash: Self.hash(values, "hash"))
                            record = nil; data = Data("{}".utf8)
                        default: throw Failure.invalid
                        }
                        guard await scope.current() else { throw Failure.unavailable }
                        return data
                    }.value
                    guard !retired, scope.current() else { throw Failure.unavailable }
                    let payload = try JSONSerialization.jsonObject(with: output) as? [String: Any] ?? [:]
                    if method == "captureRecoveryBegin" || method == "captureRecoveryCheckpoint" { didKeepInput() }
                    if method == "captureRecoveryRead", let records = payload["records"] as? [[String: Any]],
                       records.contains(where: { ($0["windowID"] as? String).flatMap(UUID.init(uuidString:)) == scope.scope.windowID }) { didKeepInput() }
                    if method == "captureRecoveryDiscard" { didDiscard() }
                    completion(.success(payload))
                } catch { completion(.failure(error)) }
            }
        } catch { completion(.failure(error)) }
    }
    func retireAndWait() async {
        retired = true
        for task in Array(tasks.values) { await task.value }
    }
    nonisolated static func snapshot(_ value: Any?) throws -> NativeCaptureRecoveryStore.Snapshot {
        guard let fields = value as? [String: Any], Set(fields.keys).isSubset(of: ["text", "title", "mode", "folder", "look"]),
              fields["text"] is String, fields["title"] is String, fields["mode"] is String, fields["folder"] is String else { throw Failure.invalid }
        if let look = fields["look"] as? [String: Any], Set(look.keys) != ["path", "hash"] { throw Failure.invalid }
        return try JSONDecoder().decode(NativeCaptureRecoveryStore.Snapshot.self, from: JSONSerialization.data(withJSONObject: fields))
    }
    nonisolated static func id(_ params: [String: Any]) throws -> UUID {
        guard let value = params["id"] as? String, let id = UUID(uuidString: value) else { throw Failure.invalid }; return id
    }
    nonisolated static func sequence(_ params: [String: Any]) throws -> Int {
        guard let value = params["sequence"] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
              value.doubleValue.isFinite, value.doubleValue >= 0, value.doubleValue <= 9_007_199_254_740_991,
              value.doubleValue.rounded() == value.doubleValue else { throw Failure.invalid }
        return value.intValue
    }
    nonisolated static func hash(_ params: [String: Any], _ key: String) throws -> String {
        guard let value = params[key] as? String, value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw Failure.invalid }; return value
    }
    nonisolated static func dictionary(_ record: NativeCaptureRecoveryStore.Record) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(record)) as? [String: Any] ?? [:]
    }
}
