import FileProvider
import Foundation
import os

/// Local only. The pending set is the one thing the health report cannot carry:
/// a filename is the person's own content and the report is uploaded, so the
/// items are named here, in the system log on this Mac, and counted there.
private let pendingLog = Logger(subsystem: "app.texttext.mac", category: "fileprovider")

struct FileProviderStatusSnapshot: Equatable {
    enum Severity: Equatable {
        case neutral
        case healthy
        case working
        case warning
    }

    var symbolName: String
    var title: String
    var detail: String
    var severity: Severity
    /// What the provider said it was busy with. The health report recorded only
    /// that the provider was working, never why, so a provider that reports
    /// itself busy forever was not diagnosable from a report: see the
    /// finder.provider entry in docs/HANDOFF.md for 2026-09-15.
    var pendingCount: Int = 0
    var pendingCountKnown = false
    var uploadingFraction: Double? = nil
    var downloadingFraction: Double? = nil

    static let unavailable = FileProviderStatusSnapshot(
        symbolName: "icloud.slash",
        title: "Finder sync is not connected",
        detail: "Link this Mac to add TextText to Finder.",
        severity: .neutral)

    static let checking = FileProviderStatusSnapshot(
        symbolName: "arrow.triangle.2.circlepath.icloud",
        title: "Checking Finder sync",
        detail: "Reading Finder's current sync state.",
        severity: .working)

    static func warning(_ error: Error) -> FileProviderStatusSnapshot {
        FileProviderStatusSnapshot(
            symbolName: "exclamationmark.icloud",
            title: "Finder sync needs attention",
            detail: error.localizedDescription,
            severity: .warning)
    }

    static func make(
        pendingCount: Int,
        uploadingFraction: Double? = nil,
        downloadingFraction: Double? = nil
    ) -> FileProviderStatusSnapshot {
        let transferDetail = [
            progressDescription(uploadingFraction, label: "Uploading"),
            progressDescription(downloadingFraction, label: "Downloading"),
        ].compactMap { $0 }.joined(separator: " · ")

        if pendingCount > 0 || !transferDetail.isEmpty {
            let noun = pendingCount == 1 ? "file" : "files"
            return FileProviderStatusSnapshot(
                symbolName: "arrow.triangle.2.circlepath.icloud",
                title: pendingCount > 0
                    ? "Syncing \(pendingCount) \(noun)"
                    : "Finder is syncing",
                detail: transferDetail.isEmpty
                    ? "All Markdown remains available locally."
                    : transferDetail + ". All Markdown remains available locally.",
                severity: .working,
                pendingCount: pendingCount,
                pendingCountKnown: true,
                uploadingFraction: uploadingFraction,
                downloadingFraction: downloadingFraction)
        }

        return FileProviderStatusSnapshot(
            symbolName: "checkmark.icloud",
            title: "Finder is up to date",
            detail: "All Markdown is downloaded and kept on this Mac.",
            severity: .healthy, pendingCountKnown: true)
    }

    private static func progressDescription(_ fraction: Double?, label: String) -> String? {
        guard let fraction, fraction.isFinite, fraction >= 0, fraction < 1 else { return nil }
        let percent = Int((fraction * 100).rounded())
        return "\(label) \(min(max(percent, 0), 100))%"
    }
}

/// Samples a transient File Provider state for a short, fixed window. Health
/// reporting uses this to avoid treating the monitor's initial `checking` state
/// as a warning while still bounding how long genuine pending work can delay a
/// report. Neutral and error states are terminal and are never retried here.
struct FileProviderReadinessProbe {
    struct Result: Equatable {
        let snapshot: FileProviderStatusSnapshot
        let sampleCount: Int
        let startedWorking: Bool
        let becameHealthy: Bool
        let exhausted: Bool
    }

    let maximumSamples: Int
    let interval: TimeInterval
    private let wait: (TimeInterval) -> Void

    init(
        // Up to a minute for a syncing provider to settle, exiting the moment
        // it does. The old ~5 second budget was shorter than the one startup
        // this probe exists for: right after an update swaps the bundle, the
        // restarted extension revalidates the mount against the server for
        // tens of seconds, so launch health always sampled out mid-sync,
        // reported warning, and the installer rolled the update back. The
        // probe runs on the health queue, never the main thread.
        maximumSamples: Int = 120,
        interval: TimeInterval = 0.5,
        wait: @escaping (TimeInterval) -> Void = Thread.sleep(forTimeInterval:)
    ) {
        self.maximumSamples = max(1, maximumSamples)
        self.interval = max(0, interval)
        self.wait = wait
    }

    func run(
        statusProvider: () -> FileProviderStatusSnapshot
    ) -> Result {
        var snapshot = statusProvider()
        let startedWorking = snapshot.severity == .working
        var sampleCount = 1

        while snapshot.severity == .working, sampleCount < maximumSamples {
            wait(interval)
            snapshot = statusProvider()
            sampleCount += 1
        }

        return Result(
            snapshot: snapshot,
            sampleCount: sampleCount,
            startedWorking: startedWorking,
            becameHealthy: startedWorking && snapshot.severity == .healthy,
            exhausted: snapshot.severity == .working
                && sampleCount == maximumSamples)
    }
}

/// Reads File Provider's own pending set and global transfer progress. Finder is
/// the authority for these states, so the app reports the same truth instead of
/// maintaining a second, eventually inconsistent sync badge.
protocol FileProviderPendingEnumeration: AnyObject {
    func cancel()
}

protocol FileProviderStatusProviding: AnyObject {
    var uploadingProgress: Progress { get }
    var downloadingProgress: Progress { get }

    func enumeratePendingItems(
        completion: @escaping (Int, Error?) -> Void
    ) -> any FileProviderPendingEnumeration
}

final class SystemFileProviderStatusProvider: FileProviderStatusProviding {
    private let manager: NSFileProviderManager

    init?(_ domain: NSFileProviderDomain) {
        guard let manager = NSFileProviderManager(for: domain) else { return nil }
        self.manager = manager
    }

    var uploadingProgress: Progress {
        manager.globalProgress(for: .uploading)
    }

    var downloadingProgress: Progress {
        manager.globalProgress(for: .downloading)
    }

    func enumeratePendingItems(
        completion: @escaping (Int, Error?) -> Void
    ) -> any FileProviderPendingEnumeration {
        let enumerator = manager.enumeratorForPendingItems()
        let observer = PendingItemsObserver(
            enumerator: enumerator, completion: completion)
        enumerator.enumerateItems(
            for: observer, startingAt: NSFileProviderPage(Data()))
        return observer
    }
}

final class FileProviderStatusMonitor {
    var onChange: ((FileProviderStatusSnapshot) -> Void)?

    private(set) var snapshot = FileProviderStatusSnapshot.unavailable
    private let notificationCenter: NotificationCenter
    private let providerFactory:
        (NSFileProviderDomain) -> (any FileProviderStatusProviding)?
    private var provider: (any FileProviderStatusProviding)?
    private var boundDomainIdentifier: NSFileProviderDomainIdentifier?
    private var notificationToken: NSObjectProtocol?
    private var activeEnumeration: (any FileProviderPendingEnumeration)?
    private var refreshRequested = false
    private var generation = 0

    init(
        notificationCenter: NotificationCenter = .default,
        providerFactory: ((NSFileProviderDomain) ->
            (any FileProviderStatusProviding)?)? = nil
    ) {
        self.notificationCenter = notificationCenter
        self.providerFactory = providerFactory ?? {
            SystemFileProviderStatusProvider($0)
        }
        notificationToken = notificationCenter.addObserver(
            forName: .fileProviderPendingSetDidChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.refresh()
        }
    }

    deinit {
        activeEnumeration?.cancel()
        if let notificationToken {
            notificationCenter.removeObserver(notificationToken)
        }
    }

    func bind(to domain: NSFileProviderDomain) {
        precondition(Thread.isMainThread)
        if boundDomainIdentifier == domain.identifier, provider != nil {
            refresh()
            return
        }
        generation += 1
        activeEnumeration?.cancel()
        activeEnumeration = nil
        refreshRequested = false
        boundDomainIdentifier = domain.identifier
        provider = providerFactory(domain)
        guard provider != nil else {
            publish(.warning(NSError(
                domain: NSFileProviderErrorDomain,
                code: NSFileProviderError.providerNotFound.rawValue,
                userInfo: [NSLocalizedDescriptionKey:
                    "Finder's TextText provider is not available."])))
            return
        }
        publish(.checking)
        refresh()
    }

    func unbind() {
        precondition(Thread.isMainThread)
        generation += 1
        activeEnumeration?.cancel()
        activeEnumeration = nil
        refreshRequested = false
        provider = nil
        boundDomainIdentifier = nil
        publish(.unavailable)
    }

    func refresh() {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in self?.refresh() }
            return
        }
        guard let provider else {
            if boundDomainIdentifier == nil { publish(.unavailable) }
            return
        }
        guard activeEnumeration == nil else {
            refreshRequested = true
            return
        }

        generation += 1
        let requestGeneration = generation
        activeEnumeration = provider.enumeratePendingItems { [weak self] count, error in
            DispatchQueue.main.async {
                guard let self, self.generation == requestGeneration else { return }
                self.activeEnumeration = nil
                if self.refreshRequested {
                    self.refreshRequested = false
                    self.refresh()
                    return
                }
                if let error {
                    self.publish(.warning(error))
                    return
                }
                self.publish(FileProviderStatusSnapshot.make(
                    pendingCount: count,
                    uploadingFraction: Self.activeFraction(
                        provider.uploadingProgress),
                    downloadingFraction: Self.activeFraction(
                        provider.downloadingProgress)))
            }
        }
    }

    static func activeFraction(_ progress: Progress) -> Double? {
        guard !progress.isCancelled,
              progress.totalUnitCount > 0,
              progress.completedUnitCount < progress.totalUnitCount else { return nil }
        return progress.fractionCompleted
    }

    private func publish(_ value: FileProviderStatusSnapshot) {
        guard value != snapshot else { return }
        snapshot = value
        onChange?(value)
    }
}

private enum PendingItemsObserverError: LocalizedError {
    case tooManyPages

    var errorDescription: String? {
        "Finder returned too many pending-item pages; sync status will retry."
    }
}

final class PendingItemsObserver:
    NSObject, NSFileProviderEnumerationObserver, FileProviderPendingEnumeration
{
    private let enumerator: any NSFileProviderEnumerator
    private let completion: (Int, Error?) -> Void
    private let lock = NSLock()
    private var count = 0
    private var pages = 0
    private var finished = false

    init(
        enumerator: any NSFileProviderEnumerator,
        completion: @escaping (Int, Error?) -> Void
    ) {
        self.enumerator = enumerator
        self.completion = completion
    }

    func cancel() {
        lock.lock()
        guard !finished else {
            lock.unlock()
            return
        }
        finished = true
        lock.unlock()
        enumerator.invalidate()
    }

    func didEnumerate(_ updatedItems: [any NSFileProviderItem]) {
        lock.lock()
        defer { lock.unlock() }
        guard !finished else { return }
        for item in updatedItems {
            // The identifier is opaque; the filename is the person's content and
            // stays redacted.
            pendingLog.info(
                "pending item \(item.itemIdentifier.rawValue, privacy: .public) parent \(item.parentItemIdentifier.rawValue, privacy: .public) name \(item.filename, privacy: .private)")
            guard Self.isUserItem(item.itemIdentifier) else { continue }
            count += 1
        }
    }

    /// Whether a pending entry is a file a person is waiting on.
    ///
    /// The framework's own containers can sit in the pending set indefinitely
    /// and mean nothing to anyone. The hidden trash container does exactly
    /// that here: the extension declines to serve it (`noSuchItem`, see
    /// FileProviderExtension) precisely so it is not aliased to the root, and
    /// the framework then keeps it pending forever, listing itself as its own
    /// parent. Counting that as one file syncing left the provider reporting
    /// itself busy for every readiness sample, and the finder.provider health
    /// check warning on every launch since 2026-08-30.
    static func isUserItem(_ identifier: NSFileProviderItemIdentifier) -> Bool {
        identifier != .rootContainer
            && identifier != .workingSet
            && identifier != .trashContainer
    }

    func finishEnumerating(upTo nextPage: NSFileProviderPage?) {
        lock.lock()
        guard !finished else {
            lock.unlock()
            return
        }
        pages += 1
        if let nextPage {
            guard pages < 100 else {
                finished = true
                let finalCount = count
                lock.unlock()
                completion(finalCount, PendingItemsObserverError.tooManyPages)
                return
            }
            lock.unlock()
            enumerator.enumerateItems(for: self, startingAt: nextPage)
            return
        }
        finished = true
        let finalCount = count
        lock.unlock()
        completion(finalCount, nil)
    }

    func finishEnumeratingWithError(_ error: any Error) {
        lock.lock()
        guard !finished else {
            lock.unlock()
            return
        }
        finished = true
        let finalCount = count
        lock.unlock()
        completion(finalCount, error)
    }
}
