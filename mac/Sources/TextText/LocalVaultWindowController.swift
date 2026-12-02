import AppKit
import FileProvider
import ImageIO
import OSLog
import WebKit
import UniformTypeIdentifiers
import TextTextCLICore
import TextTextFileProviderKit
import TextTextWorkspaceCore
import TextTextShareCore

/// The existing document editor, bundled locally, talking only to the folder
/// the person selected. Hosted pages cannot invoke this filesystem bridge.
final class LocalVaultWindowController: NSWindowController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSWindowDelegate {
    static func nativeFlushDecision(_ value: Any?) -> (acknowledged: Bool, durability: [String: Any]?) {
        let result = value as? [String: Any]
        let durability = result?["durability"] as? [String: Any]
        let complete = (durability?["workspaceId"] as? String)?.isEmpty == false
            && (durability?["itemId"] as? String)?.isEmpty == false
            && (durability?["lifecycle"] as? String)?.isEmpty == false
            && (durability?["generation"] as? Int).map { $0 >= 0 } == true
            && durability?["outcome"] as? String == "durable"
        let localFile = (durability?["workspaceId"] as? String)?.isEmpty == false
            && (durability?["itemId"] as? String)?.isEmpty == false
            && (durability?["lifecycle"] as? String)?.isEmpty == false
            && (durability?["fileHash"] as? String)?.isEmpty == false
            && durability?["generation"] == nil
            && durability?["outcome"] as? String == "local-file-durable"
        let idle = result?["idle"] as? Bool == true && durability?.count == 1 && durability?["outcome"] as? String == "durable"
        return (result?["ok"] as? Bool == true && (complete || localFile || idle), durability)
    }
    nonisolated static var entryURL: URL? {
        guard let resources = Bundle.main.resourceURL?.appendingPathComponent("LocalVault", isDirectory: true) else { return nil }
        return bundledEntry(in: resources)
    }
    nonisolated static func bundledEntry(in resources: URL) -> URL? {
        // A partial installation must not turn a missing policy/editor into a
        // sync retry loop or a blank window. Recovery is an essential resource.
        for name in ["index.html", "app.js", "app.css", "mirror-policy.json", "mirror-policy-native.js", "legacy-recovery.html", "legacy-recovery.js"] {
            let file = resources.appendingPathComponent(name)
            guard let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
                  values.isRegularFile == true, values.isSymbolicLink != true, (values.fileSize ?? 0) > 0 else { return nil }
        }
        return resources.appendingPathComponent("index.html")
    }
    private let pageBridge = NativePageBridge()
    private let webView: WKWebView
    private var freshWindowScript: WKUserScript?
    let entry: URL
    private let io = DispatchQueue(label: "app.texttext.local-vault", qos: .userInitiated)
    private var root: URL?
    private var folderWindowTitle = "TextText"
    private var shutDown = false
    private var finderSelectionItemId: String?
    private var exportControl: NativeDocumentExportControl?
    private var finderSelectionPath: String?
    let captureRecoveryWindowID = UUID()
    private var deliveredCaptureLaunch: NativeCaptureLaunch?
    var onCaptureRecoveryClaim: ((UUID) -> Bool)?
    private lazy var captureRecoveryBridge = NativeCaptureRecoveryBridge(context: { [weak self] in
        guard let self else { throw NativeCaptureRecoveryBridge.Failure.unavailable }
        return try self.captureRecoveryContext()
    }, didKeepInput: { [weak self] in self?.cancelCaptureLaunch() }, didDiscard: { [weak self] in self?.cancelCaptureLaunch() })
    private var scoped = false
    private var watcher: WorkspaceFolderWatcher?
    private var watcherGeneration = UUID()
    private var watcherFallbackTimer: Timer?
    private var openError: String?
    private var pendingOpen: (path: String, mode: TextTextItemOpenMode?, manageAccess: Bool, itemId: String?)?
    private var recoveringSelection: (path: String, itemId: String)?
    private var pendingItemLink: (link: TextTextItemLink, manageAccess: Bool)?
    private(set) var lastFlushDurability: [String: Any]?
    private var switchingWorkspace = false
    private var captureLaunchGeneration = UUID()
    private(set) var pendingCaptureLaunch: NativeCaptureLaunch?
    private var captureLaunchTask: Task<Void, Never>?
    private var loaded = false
    private(set) var rendererUnavailable = false
    private var rendererRecoveryGeneration = UUID()
    private var rendererRecoveryPending = false
    private var recoveryNavigation: WKNavigation?
    private var recoveryLoadTimeout: Task<Void, Never>?
    private var lastAutomaticRendererRecovery: TimeInterval?
    private let nativeSaveBarrier = NativeSaveBarrier()
    private var passageExitDecision: NativePassageExitDecision = .stayOpen
    private enum UnconfirmedPassageChoice { case retry, continueLocally, cancel }
    private var passageExitConfirmation: (id: UUID, task: Task<UnconfirmedPassageChoice, Never>)?
    private var windowClosePending = false
    private var windowCloseApproved = false
    private var inputFences = Set<UUID>()
    private weak var previousResponder: NSResponder?
    private var previousMousePolicy = false
    private let credentials: LocalVaultConnectionController.VerifiedCredentialsProvider
    private let profileAccount: LocalVaultAccountCredential?
    private let accountReviewSession: URLSession?
    private var accountFence: (() -> Void)?
    private var legacyDraftsWindow: LegacyDraftsWindowController?
    private var legacyRecoveryGeneration = UUID()
    /// Internal deterministic fixture dependencies; normal callers use nil.
    struct TestDependencies {
        var session: URLSession = .shared
        var policyFactory: LocalVaultConnectionController.MirrorPolicyFactory?
        var syncPass: (@MainActor (LocalVaultSync) async throws -> LocalVaultSyncReport)?
        var observesFiles = true
        var createWatcher: ((String, @escaping () -> Void) -> WorkspaceFolderWatcher?)?
        var connectsAutomatically = true
        var didCreateConnection: ((LocalVaultConnectionController) -> Void)?
        var beforeNativeWrite: (@Sendable () -> Void)?
        var recoveryLoadDeadline: Duration = .seconds(15)
    }
    private let testDependencies: TestDependencies?
    private let connectionPool: WorkspaceConnectionPool?
    private let legacyLifetime: UUID
    private var pooledAttachment: PooledWindowAttachment?
    private var connectionObservation: WorkspaceConnectionObservation?
    private var attachmentRequest = UUID()
    private var attachmentLoading = false
    private var attachmentInvalidated = false
    private var attachmentTask: Task<Void, Error>?
    private var attachmentTasks: [UUID: Task<Void, Error>] = [:]
    private var attachmentCleanupTasks: [UUID: Task<Void, Never>] = [:]
    private var shutdownTask: Task<Void, Never>?
    private var connection: LocalVaultConnectionController?
    private var isolatedCollaboration: LocalVaultCollaboration?
    private var collaboration: LocalVaultCollaboration? {
        get { if let pooledAttachment { return pooledAttachment.collaboration }; return isolatedCollaboration }
        set { if let pooledAttachment { pooledAttachment.collaboration = newValue } else { isolatedCollaboration = newValue } }
    }
    var workspaceAttachmentID: UUID? { pooledAttachment?.lease.id }
    private var attachmentReady: Bool {
        !attachmentLoading && !attachmentInvalidated && (connectionPool == nil || root == nil || pooledAttachment?.lease.isCurrent == true)
    }
#if TEXTTEXT_STRESS_ACTOR
    // The private six-client actor can isolate only its own collaboration bridge.
    // Local TextPack and recovery-journal writes continue while this is set.
    var stressReplayConnectionReady: Bool { connection?.status["accountId"] as? String != nil }
    var stressHoldReplayPush = false
    var stressHoldReplayOpen = false
    private(set) var stressReplayOpenWaiting = false
    private(set) var stressReplayPushWaiting = false
    private var stressCollaborationOffline = false
    func setStressCollaborationOffline(_ offline: Bool) { stressCollaborationOffline = offline }
    func stressVerifiedAccount(expectedRoot: URL? = nil) throws -> LocalVaultAccountCredential {
        if let expectedRoot {
            guard root?.standardizedFileURL.resolvingSymlinksInPath() == expectedRoot.standardizedFileURL.resolvingSymlinksInPath() else {
                throw VaultBridgeError("The private test window's folder changed. Reopen the expected workspace.")
            }
        }
        guard let owner = profileAccount, owner.accountId != nil,
              let current = credentials(), owner.sameAccount(as: current) else {
            throw VaultBridgeError("The private test window's account changed. Reopen it under the expected account.")
        }
        return current
    }
    func stressAssetSession(itemId: String, expectedRoot: URL) async throws -> LocalVaultSync.StressSessionObservation {
        let account = try stressVerifiedAccount(expectedRoot: expectedRoot)
        guard let collaboration else { throw VaultBridgeError("The private actor has no live shared editor.") }
        let observed = try await collaboration.stressAssetSession(itemId: itemId)
        guard account.sameAccount(as: try stressVerifiedAccount(expectedRoot: expectedRoot)),
              self.collaboration === collaboration, observed.accountId == account.accountId else {
            throw VaultBridgeError("The private actor's selected editor changed during inspection.")
        }
        return observed
    }
    func stressSharedSessionPath(itemId: String, expectedRoot: URL) async throws -> String {
        let account = try stressVerifiedAccount(expectedRoot: expectedRoot)
        guard let collaboration else { throw VaultBridgeError("The private actor has no live shared editor.") }
        let path = try await collaboration.stressSharedSessionPath(itemId: itemId)
        guard account.sameAccount(as: try stressVerifiedAccount(expectedRoot: expectedRoot)), self.collaboration === collaboration else {
            throw VaultBridgeError("The private actor's selected editor changed during inspection.")
        }
        return path
    }
#endif
    private var feedProposalGeneration = UUID()
    private var agent: LocalVaultAgentController?
    var onSelectedFolder: (() -> Void)?
    var onVerifyAccount: (() -> Bool)?
    var onSpotlightChange: ((CanonicalSpotlightScope?) -> Void)?
    var onRemoteFilesChanged: (() -> Void)?
    var onSignIn: (() -> Void)?
    var onSignOut: ((@escaping (Result<Void, Error>) -> Void) -> Void)?
    var onSettings: (() -> Void)?
    var onFocusExistingItem: ((URL, String) -> Bool)?

    func ownsSharedItem(itemId: String, root requestedRoot: URL, includingHiddenReplay: Bool = false) -> Bool {
        guard !shutDown, attachmentReady,
              root?.standardizedFileURL.resolvingSymlinksInPath() == requestedRoot.standardizedFileURL.resolvingSymlinksInPath() else { return false }
        // A replay may own the lease while the window is still on Home.
        return collaboration?.ownsSharedItem(itemId: itemId, includeBackground: includingHiddenReplay || finderSelectionItemId == itemId) == true
    }

    init(entry: URL, root initialRoot: URL? = nil, restoreLocation: Bool = true, persistLocation: Bool = true,
         connectionPool: WorkspaceConnectionPool? = nil, legacyLifetime: UUID = UUID(),
         websiteDataStore: WKWebsiteDataStore? = nil,
         collaboration: LocalVaultCollaboration? = nil,
         credentials: @escaping LocalVaultConnectionController.CredentialsProvider = { nil },
         verifiedCredentials: LocalVaultConnectionController.VerifiedCredentialsProvider? = nil,
         accountReviewSession: URLSession? = nil, testDependencies: TestDependencies? = nil) {
        self.entry = entry
        self.connectionPool = connectionPool
        self.legacyLifetime = legacyLifetime
        self.testDependencies = testDependencies
        self.accountReviewSession = accountReviewSession
        let source = verifiedCredentials ?? { credentials().map { LocalVaultAccountCredential(origin: $0.origin, token: $0.token) } }
        let initialAccount = source()
        // A legacy window keeps its unbound journals for this exact credential
        // lifetime. Cache hydration alone must not relabel accepted saved work.
        let provider = { LocalVaultAccountCredential.forWindow(initial: initialAccount, current: source()) }
        self.credentials = provider
        self.profileAccount = initialAccount
        let configuration = WKWebViewConfiguration()
        if !restoreLocation {
            let script = WKUserScript(source: "window.texttextFreshWindow = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true)
            freshWindowScript = script
            configuration.userContentController.addUserScript(script)
        }
        if !persistLocation {
            configuration.userContentController.addUserScript(WKUserScript(
                source: "window.texttextSkipLocationHistory = true;",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        if let websiteDataStore { configuration.websiteDataStore = websiteDataStore }
        else if let account = profileAccount, let accountId = account.accountId,
                let identifier = try? Self.accountProfileIdentifier(origin: account.origin, accountId: accountId) {
            configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: identifier)
        } else { configuration.websiteDataStore = .default() }
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 760), configuration: configuration)
        let window = NSWindow(contentRect: webView.frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.contentView = webView
        window.title = "TextText"
        window.minSize = NSSize(width: 720, height: 480)
        window.setFrameAutosaveName("TextTextLocalVault")
        super.init(window: window)
        window.delegate = self
        configureDocumentExport(window)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.configuration.userContentController.add(VaultMessageProxy(self), name: "localVault")
        do {
            if let initialRoot { try selectRoot(initialRoot) }
            else if let configuration = try LocalVaultConfiguration.load() {
                try selectRoot(configuration.resolvingRoot())
            }
        } catch { openError = error.localizedDescription }
        self.collaboration = collaboration
        loadEditorDocument()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
        guard frame.isMainFrame, frame.request.url?.standardizedFileURL == entry.standardizedFileURL,
              let window else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = [.png, .jpeg, .gif, .webP]
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }
    deinit { watcherFallbackTimer?.invalidate(); watcher?.stop(); if scoped { root?.stopAccessingSecurityScopedResource() } }

    // Confirm local durability before closing this independent editor session.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if windowCloseApproved { return true }
        if windowClosePending { return false }
        guard let releaseInput = fenceNativeInput() else {
            BlockingErrorLog.record("close-window", reason: "input-fence-refused")
            presentSaveFailure()
            return false
        }
        windowClosePending = true
        Task { @MainActor [weak self, weak sender] in
            guard let self, let sender else { releaseInput(); return }
            self.flushForSignOut { [weak self, weak sender] saved in
                guard let self, let sender else { releaseInput(); return }
                self.windowClosePending = false
                if saved {
                    self.windowCloseApproved = true
                    sender.performClose(nil)
                    self.windowCloseApproved = false
                }
                releaseInput()
                if !saved && sender.isVisible { self.presentSaveFailure() }
            }
        }
        return false
    }
    static func accountProfileIdentifier(origin: URL, accountId: String) throws -> UUID {
        _ = try LocalVaultAccountIdentity.resolve(origin: origin, cachedAccountId: accountId) { _ in Data() }
        var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        components.host = components.host?.lowercased(); components.path = ""
        let digest = TextTextStableDigest.sha256Hex(try JSONSerialization.data(withJSONObject: [components.string!, accountId]))
        let hex = Array(digest.prefix(32))
        let uuid = String(hex[0..<8]) + "-" + String(hex[8..<12]) + "-" + String(hex[12..<16]) + "-" + String(hex[16..<20]) + "-" + String(hex[20..<32])
        return UUID(uuidString: uuid)!
    }
    func acquireExitInputFence() -> (() -> Void)? {
        fenceNativeInput { [weak self] in self?.sendPendingOpen() }
    }
    private func fenceNativeInput(onRelease: (() -> Void)? = nil) -> (() -> Void)? {
        guard let window else { return {} }
        let id = UUID()
        if inputFences.isEmpty {
            previousResponder = window.firstResponder
            guard window.makeFirstResponder(nil) else { previousResponder = nil; return nil }
            previousMousePolicy = window.ignoresMouseEvents
            window.ignoresMouseEvents = true
        }
        inputFences.insert(id)
        return { [weak self, weak window] in
            guard let self, let window, self.inputFences.remove(id) != nil, self.inputFences.isEmpty else { return }
            window.ignoresMouseEvents = self.previousMousePolicy
            if let responder = self.previousResponder { _ = window.makeFirstResponder(responder) }
            self.previousResponder = nil
            onRelease?()
        }
    }
    func flushForTermination(_ completion: @escaping (Bool) -> Void) {
        guard let releaseInput = fenceNativeInput() else {
            BlockingErrorLog.record("quit-workspace", reason: "input-fence-refused")
            completion(false); return
        }
        flushForSignOut { saved in
            if !saved { releaseInput() }
            completion(saved)
        }
    }
    private var captureFormRefusedExit = false

    func presentSaveFailure() {
        guard !rendererUnavailable else { return }
        present()
        // The open capture already explains why Quit was declined. A document
        // save sheet would cover the controls needed to resolve the draft.
        if captureFormRefusedExit { return }
        guard let window, window.attachedSheet == nil else { return }
        let alert = NSAlert()
        if let pending = pendingCaptureLaunch, !pending.text.isEmpty {
            alert.messageText = "Capture is still waiting"
            alert.informativeText = "The capture form has not received this text. Keep it open to try again, or cancel this pending capture. Canceling does not delete any saved document."
            alert.addButton(withTitle: "Keep capture")
            alert.addButton(withTitle: "Cancel pending capture")
            BlockingErrorLog.showSheet(alert, on: window, operation: "close-workspace", reason: "capture-not-delivered") { [weak self] answer in
                guard let self else { return }
                if answer == .alertSecondButtonReturn { _ = self.cancelPendingCapture(id: pending.id) }
                else if self.pendingCaptureLaunch?.id == pending.id { self.deliverCaptureLaunch() }
            }
            return
        }
        alert.messageText = "Keep editing"
        alert.informativeText = "Return to the document and check its save status. If Save a recovery copy is available, use it before closing TextText."
        alert.addButton(withTitle: "Return to Document")
        BlockingErrorLog.showSheet(alert, on: window, operation: "close-workspace", reason: "save-not-confirmed")
    }
    func windowWillClose(_ notification: Notification) { agent?.stop(); agent = nil }
    func shutdown() {
        guard shutdownTask == nil else { return }
        shutDown = true; exportControl?.isHidden = true
        attachmentRequest = UUID()
        for task in attachmentTasks.values { task.cancel() }
        cancelCaptureLaunch()
        onSpotlightChange?(nil)
        rendererRecoveryGeneration = UUID()
        clearRecoveryNavigation()
        legacyRecoveryGeneration = UUID()
        legacyDraftsWindow?.close(); legacyDraftsWindow = nil
        nativeSaveBarrier.cancel()
        let retiringAttachment = pooledAttachment
        let retiringRelay = collaboration
        retiringRelay?.cancelAll()
        connectionObservation?.cancel(); connectionObservation = nil
        pooledAttachment = nil; isolatedCollaboration = nil
        agent?.stop(); agent = nil
        watcher?.stop(); watcher = nil
        watcherFallbackTimer?.invalidate(); watcherFallbackTimer = nil
        let retiringConnection = connection; connection = nil
        if connectionPool == nil { retiringConnection?.stop() }
        let pendingAttachments = Array(attachmentTasks.values)
        let scopedRoot = scoped ? root : nil; scoped = false
        shutdownTask = Task { @MainActor [self] in
            await captureRecoveryBridge.retireAndWait()
            for task in pendingAttachments { _ = await task.result }
            if let retiringAttachment {
                await retiringAttachment.retireAndWait()
                await retiringAttachment.lease.releaseAndWait()
            } else { await retiringRelay?.retireAndWait(); await retiringConnection?.stopAndWait() }
            for task in Array(attachmentCleanupTasks.values) { await task.value }
            scopedRoot?.stopAccessingSecurityScopedResource()
        }
    }
    func shutdownAndWait() async { shutdown(); await shutdownTask?.value }
    func present() { NSApp.activate(ignoringOtherApps: true); showWindow(nil); window?.makeKeyAndOrderFront(nil) }

    private func profileMatches(_ current: LocalVaultAccountCredential?) -> Bool {
        profileAccount.flatMap { owner in current.map { owner.sameAccount(as: $0) } } ?? (current == nil)
    }

    var finderSelectionURL: URL? {
        guard attachmentReady, window?.isKeyWindow == true, !switchingWorkspace, accountFence == nil, profileMatches(credentials()),
              let root, let path = finderSelectionPath,
              let url = try? LocalVaultDocumentStore(root: root).url(for: path),
              (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
        else { return nil }
        return url
    }

    private func configureDocumentExport(_ window: NSWindow) {
        let control = NativeDocumentExportControl(frame: NSRect(x: 0, y: 0, width: 28, height: 22))
        control.isHidden = true
        control.makePromise = { [weak self] in self?.documentExportPromise() }
        control.onPress = { [weak self] in self?.saveDocumentExportCopy() }
        let accessory = NSTitlebarAccessoryViewController()
        accessory.view = control; accessory.layoutAttribute = .right
        window.addTitlebarAccessoryViewController(accessory)
        exportControl = control
    }
    func documentExportPromise() -> NativeDocumentFilePromise? {
        guard attachmentReady, !shutDown, !rendererUnavailable, !switchingWorkspace, accountFence == nil, profileMatches(credentials()),
              let root, let path = finderSelectionPath, let itemId = finderSelectionItemId,
              UUID(uuidString: itemId) != nil,
              let file = try? LocalVaultDocumentStore(root: root).url(for: path) else { return nil }
        let generation = watcherGeneration, epoch = pageBridge.epoch, account = credentials()
        let current: @MainActor () -> Bool = { [weak self] in
            guard let self, self.root == root, self.watcherGeneration == generation, self.pageBridge.epoch == epoch,
                  self.finderSelectionPath == path, self.finderSelectionItemId == itemId,
                  self.attachmentReady, !self.shutDown, !self.rendererUnavailable, !self.switchingWorkspace, self.accountFence == nil else { return false }
            let now = self.credentials()
            guard self.profileMatches(now) else { return false }
            return account.map { owner in now.map { owner.sameAccount(as: $0) } ?? false } ?? (now == nil)
        }
        return try? NativeDocumentFilePromise(fileName: file.lastPathComponent, root: root, isCurrent: current, prepare: { [weak self] in
            guard current(), let web = self?.webView else { throw NativeDocumentExportError.changed }
            // Export flushes the selected document without issuing an agent Stop
            // or coalescing into the native exit/remote-stop decision barrier.
            let value = try await web.callAsyncJavaScript(
                "return await window.texttextFlushForNativeExport?.() ?? {ok:false}", arguments: [:], in: nil, contentWorld: .page)
            let decision = Self.nativeFlushDecision(value)
            guard decision.acknowledged else {
                let flushSucceeded = (value as? [String: Any])?["ok"] as? Bool == true
                Logger(subsystem: "app.texttext.mac", category: "export").error(
                    "Export refused: durability was not acknowledged, flushSucceeded=\(flushSucceeded, privacy: .public)"
                )
                throw NativeDocumentExportError.pendingSave
            }
            guard decision.durability?["itemId"] as? String == itemId else {
                Logger(subsystem: "app.texttext.mac", category: "export").error(
                    "Export refused: durability did not identify the selected item"
                )
                throw NativeDocumentExportError.pendingSave
            }
            guard current() else { throw NativeDocumentExportError.changed }
            let hash = decision.durability?["fileHash"] as? String
            let bytes = try await Task.detached(priority: .userInitiated) {
                try LocalVaultDocumentStore(root: root).exportSnapshot(path: path, expectedItemId: itemId, expectedHash: hash)
            }.value
            guard current() else { throw NativeDocumentExportError.changed }
            return bytes
        })
    }
    private func saveDocumentExportCopy() {
        guard let promise = documentExportPromise(), let window, window.attachedSheet == nil else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = promise.fileName
        panel.allowedContentTypes = [UTType("org.textbundle.pack") ?? .zip]
        panel.title = "Export document copy"
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let destination = panel.url else { return }
            Task { @MainActor in
                do { try await promise.fulfill(to: destination) }
                catch {
                    guard let window = self?.window, window.attachedSheet == nil else { return }
                    let kind = LocalVaultCheckpointFailureKind.classify(error).rawValue
                    let alert = NSAlert(error: error)
                    _ = await BlockingErrorLog.showSheet(alert, on: window, operation: "export-workspace-document",
                                                         reason: kind, error: error)
                }
            }
        }
    }

    func openFile(_ url: URL, mode: TextTextItemOpenMode? = nil, manageAccess: Bool = false, expectedItemId: String? = nil) -> Bool {
        guard attachmentReady, inputFences.isEmpty, !shutDown, let root else { return false }
        let path = url.standardizedFileURL.resolvingSymlinksInPath().path
        let prefix = root.standardizedFileURL.resolvingSymlinksInPath().path + "/"
        guard path.hasPrefix(prefix), url.pathExtension.lowercased() == "textpack" else { return false }
        pendingOpen = (String(path.dropFirst(prefix.count)), mode, manageAccess, expectedItemId)
        sendPendingOpen()
        present(); return true
    }
    func openMirroredFile(itemId: String, workspaceId: String) -> Bool {
        guard attachmentReady, !switchingWorkspace, accountFence == nil,
              let root, let profileAccount, let current = credentials(), profileAccount.sameAccount(as: current),
              connection?.status["workspaceId"] as? String == workspaceId else { return false }
        let store = LocalVaultDocumentStore(root: root)
        guard let path = try? store.path(forItemId: itemId), let url = try? store.url(for: path) else { return false }
        return openFile(url)
    }

    enum ItemLinkDestination: Equatable {
        case wait, unavailable, localFile(URL)
    }

    static func itemLinkDestination(_ link: TextTextItemLink, workspaceId: String?, verified: Bool,
                                    mirrorPending: Bool, root: URL?, indexedPath: () -> String?) -> ItemLinkDestination {
        guard let workspaceId, let root else { return .wait }
        guard link.workspaceHandle == nil || link.workspaceHandle == workspaceId else { return .unavailable }
        guard verified else { return .wait }
        let store = LocalVaultDocumentStore(root: root)
        if let path = indexedPath(), let file = try? store.readMetadata(path: path),
           MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId == link.itemId,
           let url = try? store.url(for: path) {
            return .localFile(url)
        }
        return mirrorPending ? .wait : .unavailable
    }

    func openItemLink(_ link: TextTextItemLink, manageAccess: Bool = false) {
        guard inputFences.isEmpty, !shutDown else { return }
        pendingItemLink = (link, manageAccess)
        retryPendingItemLink()
    }

    private func retryPendingItemLink() {
        guard inputFences.isEmpty, !shutDown, let (link, manageAccess) = pendingItemLink, !switchingWorkspace, accountFence == nil,
              let profileAccount, let current = credentials(), profileAccount.sameAccount(as: current) else { return }
        let status = connection?.status ?? [:]
        let destination = Self.itemLinkDestination(link, workspaceId: status["workspaceId"] as? String,
            verified: status["accountId"] as? String == current.accountId && current.accountId != nil,
            mirrorPending: status["mirrorPending"] as? Bool ?? true, root: root,
            indexedPath: { connection?.indexedItemPath(link.itemId) })
        switch destination {
        case .wait: return
        case .unavailable:
            pendingItemLink = nil
            emit("texttext:vault-item-unavailable", value: [:])
        case .localFile(let url):
            pendingItemLink = nil
            _ = openFile(url, mode: link.mode, manageAccess: manageAccess, expectedItemId: link.itemId)
        }
    }

    func credentialsChanged() {
        onSpotlightChange?(nil)
        rendererRecoveryGeneration = UUID()
        let current = credentials()
        let same = profileMatches(current)
        if !same {
            cancelCaptureLaunch()
            pendingItemLink = nil
            pendingOpen = nil
            window?.title = folderWindowTitle
            feedProposalGeneration = UUID()
            agent?.stop(); agent = nil
            legacyDraftsWindow?.close(); legacyDraftsWindow = nil
            if accountFence == nil { accountFence = fenceNativeInput() }
            exportControl?.isHidden = true
            collaboration?.cancelAll()
            if connectionPool == nil { connection?.credentialsChanged() }
            emit("texttext:vault-sync-status", value: ["connected": false, "available": current != nil,
                "onlineReady": false, "message": "Return to the original account to continue this window's saved work."])
            return
        }
        accountFence?(); accountFence = nil
        exportControl?.isHidden = finderSelectionPath == nil || finderSelectionItemId == nil || shutDown
        if let connection, connectionPool == nil { connection.credentialsChanged(); return }
        if connectionPool != nil {
            if pooledAttachment?.lease.isCurrent == true { return }
            guard let root, !shutDown else { return }
            _ = beginWorkspaceAttachment(root)
            return
        }
        guard let root else { return }
        connection = LocalVaultConnectionController(root: root, verifiedCredentials: self.credentials, mirrorPolicyFactory: policyFactory)
        connection?.onChange = { [weak self] state, changed in
            self?.emit("texttext:vault-sync-status", value: state)
            if changed { self?.emit("texttext:vault-changed", value: [:]) }
            self?.refreshSpotlight()
            self?.retryPendingItemLink()
        }
        connection?.onServerManifestChange = { [weak self] in self?.onRemoteFilesChanged?() }
        emit("texttext:vault-sync-status", value: connection?.status ?? [:])
        connection?.connectAutomatically()
    }
    func refreshSpotlight() {
        guard let root, let connection, let account = credentials(), let accountId = account.accountId,
              profileAccount?.sameAccount(as: account) == true,
              connection.status["accountId"] as? String == accountId,
              let workspaceId = connection.status["workspaceId"] as? String,
              let identities = connection.spotlightIdentities else { onSpotlightChange?(nil); return }
        onSpotlightChange?(CanonicalSpotlightScope(root: root, accountId: accountId, origin: account.origin, workspaceId: workspaceId, identities: identities))
    }

    func recoverOlderDrafts(captureBaseDirs: [URL] = []) {
        // Explicit reopening refreshes the read-only snapshot. Disk reads stay
        // off the UI thread and cannot present after a root/account transition.
        let generation = UUID()
        legacyRecoveryGeneration = generation
        let requestedRoot = root, requestedAccount = credentials()
        io.async { [weak self] in
            let captures = LegacyCaptureRecovery.read(baseDirectories: captureBaseDirs)
            let script = try? captures.installationScript()
            DispatchQueue.main.async {
                guard let self, self.legacyRecoveryGeneration == generation, self.root == requestedRoot else { return }
                let current = self.credentials()
                guard requestedAccount.map({ account in current.map { account.sameAccount(as: $0) } ?? false }) ?? (current == nil) else { return }
                self.legacyDraftsWindow?.close()
                self.legacyDraftsWindow = LegacyDraftsWindowController(
                    entry: self.entry.deletingLastPathComponent().appendingPathComponent("legacy-recovery.html"), captureRecoveryScript: script)
                self.legacyDraftsWindow?.present()
            }
        }
    }
    func accountIdentityVerificationStatus(verified: Bool) {
        emit("texttext:vault-sync-status", value: ["connected": false, "available": true, "onlineReady": false,
            "message": verified ? "Account verified. Close and reopen TextText, then choose Review saved work in the File menu. Saved drafts remain unchanged." : "Account verification could not finish. Check the connection, then choose Review saved work in the File menu to retry. Saved drafts remain unchanged."])
    }

    @discardableResult
    func reviewSavedWork() -> Task<Void, Never>? {
        guard !shutDown, !switchingWorkspace, let root, let window, let account = credentials() else { return nil }
        let startingGeneration = watcherGeneration, startingAttachmentID = pooledAttachment?.lease.id
        guard let accountId = account.accountId else {
            switchingWorkspace = true
            return Task { @MainActor [weak self] in
                guard let self else { return }
                defer { self.switchingWorkspace = false }
                guard !self.shutDown, self.root == root, self.watcherGeneration == startingGeneration,
                      self.pooledAttachment?.lease.id == startingAttachmentID else { return }
                let verified = self.onVerifyAccount?() ?? false
                guard !self.shutDown, self.root == root, self.watcherGeneration == startingGeneration,
                      self.pooledAttachment?.lease.id == startingAttachmentID else { return }
                let alert = NSAlert()
                alert.messageText = verified ? "Reopen TextText to review saved work" : "Verify this account to review saved work"
                alert.informativeText = verified
                    ? "This account is verified. Close and reopen TextText, then choose Review saved work again. This window keeps its original saved drafts until you explicitly review them."
                    : "TextText is retrying account verification. Check the connection, then choose Review saved work again. Once verified, close and reopen TextText to review the original saved drafts. No saved work has been moved or adopted."
                alert.addButton(withTitle: "OK")
                _ = await BlockingErrorLog.showSheet(alert, on: window, operation: "review-saved-work",
                                                     reason: verified ? "restart-required" : "account-unverified")
            }
        }
        switchingWorkspace = true
        return Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.switchingWorkspace = false }
            var reviewGeneration = startingGeneration, reviewAttachmentID = startingAttachmentID
            @MainActor func stillCurrent() -> Bool {
                guard !self.shutDown, self.root == root, self.watcherGeneration == reviewGeneration,
                      self.pooledAttachment?.lease.id == reviewAttachmentID, let current = self.credentials() else { return false }
                return current.origin == account.origin && current.token == account.token && current.accountId == accountId
            }
            do {
                guard self.connection?.requiresAccountReview == true,
                      let binding = try PortableWorkspaceBinding.read(root: root) else {
                    throw VaultBridgeError("This folder has no saved account migration to review.")
                }
                let review = try await LocalVaultAccountReview.load(account: account, binding: binding, session: self.accountReviewSession)
                guard stillCurrent() else { throw CancellationError() }
                let alert = NSAlert()
                alert.messageText = "Keep this saved work with \(review.email)?"
                alert.informativeText = "Folder: \(root.path)\n\nThis folder contains work saved before account ownership was recorded. Continue only if it belongs to this account. Pending edits will sync when this account has permission. TextText will keep the original recovery records."
                alert.addButton(withTitle: "Keep saved work")
                alert.addButton(withTitle: "Open folder")
                alert.addButton(withTitle: "Cancel")
                let answer = await BlockingErrorLog.showSheet(alert, on: window, operation: "review-saved-work",
                                                              reason: "account-ownership-review-required")
                if answer == .alertSecondButtonReturn { NSWorkspace.shared.open(root); return }
                guard answer == .alertFirstButtonReturn, stillCurrent(), let release = self.fenceNativeInput() else { return }
                defer { release() }
                _ = try await LocalVaultAccountReview.load(account: account, binding: binding, session: self.accountReviewSession)
                guard stillCurrent() else { throw CancellationError() }
                let saved = await withCheckedContinuation { continuation in self.flushForSignOut { continuation.resume(returning: $0) } }
                guard saved else { self.presentSaveFailure(); return }
                guard stillCurrent() else { throw CancellationError() }
                if let attachment = self.pooledAttachment {
                    var transitionError: Error?
                    do {
                        try await attachment.lease.performExclusiveRootTransition {
                            guard stillCurrent() else { throw CancellationError() }
                            _ = try LocalVaultAccountStateAdoption.adoptAfterExplicitReview(root: root, binding: binding, accountId: accountId)
                        }
                    } catch { transitionError = error }
                    // Peer refusal keeps the current editor intact. Once the
                    // exclusive owner retired, reacquire on either outcome so
                    // failure never strands the folder on a stopped engine.
                    if !attachment.lease.isCurrent, stillCurrent() {
                        try await self.beginWorkspaceAttachment(root, priorSaveAcknowledged: true).value
                        reviewGeneration = self.watcherGeneration
                        reviewAttachmentID = self.pooledAttachment?.lease.id
                    }
                    if let transitionError { throw transitionError }
                    return
                }
                await self.collaboration?.retireAndWait(); self.collaboration = nil
                await self.connection?.stopAndWait(); self.connection = nil
                defer { if stillCurrent() { self.credentialsChanged() } }
                guard stillCurrent() else { throw CancellationError() }
                _ = try LocalVaultAccountStateAdoption.adoptAfterExplicitReview(root: root, binding: binding, accountId: accountId)
                self.loadEditorDocument()
            } catch {
                guard stillCurrent() else { return }
                let alert = NSAlert()
                alert.messageText = "Saved work is still on this Mac"
                alert.informativeText = "\(error.localizedDescription)\n\nReconnect and close other TextText windows using this folder before trying again. You can open the folder to view your files."
                alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Open folder")
                if await BlockingErrorLog.showSheet(alert, on: window, operation: "review-saved-work",
                                                    reason: "account-adoption-failed", error: error) == .alertSecondButtonReturn,
                   stillCurrent() { NSWorkspace.shared.open(root) }
            }
        }
    }
    func flushForSignOut(_ completion: @escaping (Bool) -> Void) {
        flushForExit(preserveCapture: false, completion)
    }
    func flushForQuit(_ completion: @escaping (Bool) -> Void) {
        flushForExit(preserveCapture: true, completion)
    }
    private func flushForExit(preserveCapture: Bool, _ completion: @escaping (Bool) -> Void) {
        captureFormRefusedExit = false
        guard !attachmentLoading, !attachmentInvalidated else {
            BlockingErrorLog.record("flush-workspace", reason: attachmentInvalidated ? "attachment-invalidated" : "attachment-loading")
            completion(false); return
        }
        flushCurrentDocument(preserveCapture: preserveCapture, completion)
    }
    private func flushCurrentDocument(preserveCapture: Bool, _ completion: @escaping (Bool) -> Void) {
        // A loading page still needs an explicit idle/durable receipt. Missing
        // renderer readiness cannot acknowledge accepted edits as saved.
        lastFlushDurability = nil
        guard !rendererUnavailable || rendererRecoveryPending else {
            BlockingErrorLog.record("flush-workspace", reason: "renderer-unavailable")
            completion(false); return
        }
        guard pendingCaptureLaunch?.text.isEmpty != false else {
            BlockingErrorLog.record("flush-workspace", reason: "capture-not-delivered")
            completion(false); return
        }
        let timeout: TimeInterval = agent?.hasUnconfirmedPassage == true ? 22 : 8
        let generation = rendererRecoveryGeneration
        let readinessDeadline = ProcessInfo.processInfo.systemUptime + min(timeout - 1, 5)
        nativeSaveBarrier.request(timeout: timeout, preservesCapture: preserveCapture, operation: { [weak self] finish in
            Task { @MainActor [weak self] in
                guard let self else { _ = finish(false); return }
                let remoteStopConfirmed = await self.agent?.fencePassageForExit() != false
                do {
                    // Wait for the replacement document before asking it for
                    // a receipt. A live WebKit process alone cannot save edits.
                    while !self.loaded && (!self.rendererUnavailable || self.rendererRecoveryPending) && !self.shutDown &&
                          self.rendererRecoveryGeneration == generation &&
                          ProcessInfo.processInfo.systemUptime < readinessDeadline {
                        try await Task.sleep(for: .milliseconds(25))
                    }
                    guard self.loaded, !self.rendererUnavailable, !self.shutDown,
                          self.rendererRecoveryGeneration == generation else {
                        BlockingErrorLog.record("flush-workspace", reason: "renderer-not-ready")
                        _ = finish(false)
                        return
                    }
                    // An open dispatched to the page is not yet a selected note.
                    // If delivery is fenced, it can only resume after this exit attempt.
                    while self.recoveringSelection != nil && self.pendingOpen == nil &&
                          self.rendererRecoveryGeneration == generation && !self.shutDown &&
                          ProcessInfo.processInfo.systemUptime < readinessDeadline {
                        try await Task.sleep(for: .milliseconds(25))
                    }
                    guard self.recoveringSelection == nil,
                          self.rendererRecoveryGeneration == generation, !self.rendererUnavailable, !self.shutDown else {
                        BlockingErrorLog.record("flush-workspace", reason: "recovered-note-not-open")
                        _ = finish(false)
                        return
                    }
                    let remaining = max(0, readinessDeadline - ProcessInfo.processInfo.systemUptime)
                    let value = try await self.webView.callAsyncJavaScript(
                        """
                        const deadline = performance.now() + readinessMs;
                        while (typeof window.texttextFlushForNativeClose !== 'function' && performance.now() < deadline) {
                            await new Promise(resolve => setTimeout(resolve, 25));
                        }
                        return await window.texttextFlushForNativeClose?.(preserveCapture) ?? {ok:false,durability:{outcome:'pending'}};
                        """,
                        arguments: ["preserveCapture": preserveCapture, "readinessMs": remaining * 1000], in: nil, contentWorld: .page
                    )
                    let decision = Self.nativeFlushDecision(value)
                    let priorCaptureRefusal = self.captureFormRefusedExit
                    self.captureFormRefusedExit = !decision.acknowledged && (value as? [String: Any])?["refusal"] as? String == "capture"
                    if !decision.acknowledged {
                        let stage = (value as? [String: Any])?["refusal"] as? String
                        let reason = ["selected-note", "document-sessions", "capture"].first { $0 == (stage ?? "") } ?? "invalid-durability-receipt"
                        let outcome = decision.durability?["outcome"] as? String
                        let receipt = ["durable", "local-file-durable", "pending", "storage-unavailable", "invalid-journal", "stale-lifecycle"]
                            .first { $0 == (outcome ?? "") } ?? "missing-or-invalid"
                        BlockingErrorLog.record("flush-workspace", reason: "\(reason)/\(receipt)")
                    }
                    let previous = self.passageExitDecision
                    self.passageExitDecision = .afterSave(decision.acknowledged, remoteStopConfirmed: remoteStopConfirmed)
                    let previousDurability = self.lastFlushDurability
                    self.lastFlushDurability = decision.durability
                    if !finish(decision.acknowledged) {
                        self.lastFlushDurability = previousDurability
                        self.passageExitDecision = previous
                        self.captureFormRefusedExit = priorCaptureRefusal
                    }
                } catch {
                    BlockingErrorLog.record("flush-workspace", reason: "renderer-evaluation-failed", error: error)
                    _ = finish(false)
                }
            }
        }, completion: { [weak self] saved in
            guard let self, saved else { completion(false); return }
            let decision = self.passageExitDecision
            guard decision == .confirmLocalExit else { completion(decision.mayLeave()); return }
            self.confirmUnconfirmedPassageExit { [weak self] choice in
                if choice == .retry, let self { self.flushForExit(preserveCapture: preserveCapture, completion) }
                else { completion(decision.mayLeave(localExitConfirmed: choice == .continueLocally)) }
            }
        })
    }

    private func confirmUnconfirmedPassageExit(_ completion: @escaping (UnconfirmedPassageChoice) -> Void) {
        if passageExitConfirmation == nil {
            guard let window, window.attachedSheet == nil else { completion(.cancel); return }
            let alert = NSAlert()
            alert.messageText = "Remote Stop could not be confirmed"
            alert.informativeText = "Your local edits are saved. Accepted text is kept, and the passage could still change on the server."
            alert.addButton(withTitle: "Retry Stop")
            alert.addButton(withTitle: "Continue Locally")
            alert.addButton(withTitle: "Cancel")
            let task = Task<UnconfirmedPassageChoice, Never> {
                switch await BlockingErrorLog.showSheet(alert, on: window, operation: "stop-remote-passage", reason: "stop-unconfirmed") {
                case .alertFirstButtonReturn: return .retry
                case .alertSecondButtonReturn: return .continueLocally
                default: return .cancel
                }
            }
            passageExitConfirmation = (UUID(), task)
        }
        guard let confirmation = passageExitConfirmation else { completion(.cancel); return }
        Task { [weak self] in
            let choice = await confirmation.task.value
            if self?.passageExitConfirmation?.id == confirmation.id {
                self?.passageExitConfirmation = nil
            }
            completion(choice)
        }
    }

    func editHistory(_ direction: String) {
        guard attachmentReady, inputFences.isEmpty, !shutDown else { return }
        emit(direction == "redo" ? "texttext:document-redo" : "texttext:document-undo", value: [:])
    }
    var externalImportRoot: URL? { root?.standardizedFileURL.resolvingSymlinksInPath() }

    func acceptsQueuedFiling(account: LocalVaultAccountCredential, root selectedRoot: URL?) -> Bool {
        guard attachmentReady, inputFences.isEmpty, !shutDown, !switchingWorkspace, accountFence == nil, externalImportRoot == selectedRoot,
              connection?.requiresAccountReview != true, let active = credentials(),
              active.origin == account.origin, active.token == account.token else { return false }
        return active.accountId == nil || active.accountId == account.accountId
    }

    func importExternalNote(_ item: ExternalNoteImport, account: LocalVaultAccountCredential, root: URL,
                            completion: @escaping (Result<URL, Error>) -> Void) {
        io.async { [weak self] in
            let current = DispatchQueue.main.sync { self?.acceptsQueuedFiling(account: account, root: root) == true }
            let result = Result {
                guard current else { throw VaultBridgeError("Return to the original account and workspace to file this import.") }
                return try Self.writeExternalNote(item, account: account, root: root)
            }
            DispatchQueue.main.async {
                if case .success(let url) = result, self?.acceptsQueuedFiling(account: account, root: root) == true {
                    self?.emit("texttext:vault-changed", value: [:])
                    _ = self?.openFile(url)
                }
                completion(result)
            }
        }
    }

    nonisolated static func writeExternalNote(_ item: ExternalNoteImport, account: LocalVaultAccountCredential, root: URL) throws -> URL {
        guard let accountId = account.accountId else { throw VaultBridgeError("Sign in to file this import.") }
        if let binding = try PortableWorkspaceBinding.read(root: root) {
            guard binding.origin == account.origin else {
                throw VaultBridgeError("Open the original workspace to file this import.")
            }
            try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: accountId)
        }
        let store = DocumentStore(root: root)
        let file = try LocalVaultEditOriginJournal(root: root).recordingNativeSave {
            let url = try store.createWithRetryKey(title: item.title, body: item.body,
                folder: "", kind: item.sourceURL == nil ? "note" : "bookmark", sourceURL: item.sourceURL, key: item.idempotencyKey)
            return try LocalVaultDocumentStore(root: root).read(path: store.relativePath(of: url))
        }
        return root.appendingPathComponent(file.path)
    }
    func fileShareInbox(_ records: [InboxRecord], reader: InboxReader, account: LocalVaultAccountCredential,
                        completion: @escaping ([String]) -> Void) {
        let selectedRoot = externalImportRoot
        io.async { [weak self] in
            var failures: [String] = []
            var filed = false
            for record in records {
                let current = DispatchQueue.main.sync { [weak self] in
                    self?.acceptsQueuedFiling(account: account, root: selectedRoot) == true
                }
                guard current else { break }
                do {
                    if try LocalShareInboxFiler().filePending(record, reader: reader, account: account, root: selectedRoot) {
                        filed = true
                    }
                } catch { failures.append(error.localizedDescription) }
            }
            DispatchQueue.main.async {
                if filed { self?.emit("texttext:vault-changed", value: [:]) }
                completion(failures)
            }
        }
    }
    private func importPanel(requestID: String, folder: String, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        guard let root else { completion(.failure(VaultBridgeError("Open a folder first."))); return }
        let panel = NSOpenPanel()
        panel.title = "Import into this folder"
        panel.prompt = "Import"
        panel.canChooseDirectories = false; panel.canChooseFiles = true; panel.allowsMultipleSelection = false
        panel.allowedContentTypes = ["textpack", "textbundle", "md", "markdown"].compactMap { UTType(filenameExtension: $0) }
        panel.begin { [weak self] response in
            guard let self else { completion(.failure(VaultBridgeError("The workspace window closed."))); return }
            guard response == .OK, let source = panel.url else { completion(.success([:])); return }
            self.startNativeOperation(requestID)
            let scoped = source.startAccessingSecurityScopedResource()
            self.io.async {
                defer { if scoped { source.stopAccessingSecurityScopedResource() } }
                let result: Result<[String: Any], Error> = Result {
                    let store = LocalVaultDocumentStore(root: root)
                    let stem = DocumentCreation.filename(for: source.deletingPathExtension().lastPathComponent)
                    let prefix = folder.isEmpty ? "" : folder + "/"
                    let identity = UUID()
                    let path = prefix + stem + " " + identity.uuidString.lowercased() + ".textpack"
                    let document = try LocalVaultEditOriginJournal(root: root).recordingNativeSave {
                        try store.importFile(from: source, newPath: path, newItemId: identity)
                    }
                    return ["file": Self.payload(document)]
                }
                DispatchQueue.main.async { completion(result); self.emit("texttext:vault-changed", value: [:]) }
            }
        }
        beginNativePicker(requestID)
    }
    func newDocument() { guard attachmentReady, inputFences.isEmpty, !shutDown else { return }; emit("texttext:vault-new", value: [:]) }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !rendererUnavailable else { return }
        if let recoveryNavigation {
            guard navigation === recoveryNavigation else { return }
            clearRecoveryNavigation()
        }
        if let freshWindowScript {
            let controller = webView.configuration.userContentController
            let retained = controller.userScripts.filter { $0 !== freshWindowScript }
            controller.removeAllUserScripts()
            retained.forEach(controller.addUserScript)
            self.freshWindowScript = nil
        }
        loaded = true
        sendPendingOpen()
        deliverCaptureLaunch()
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleRecoveryNavigationFailure(navigation, in: webView, error: error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleRecoveryNavigationFailure(navigation, in: webView, error: error)
    }

    private func handleRecoveryNavigationFailure(_ navigation: WKNavigation?, in webView: WKWebView, error: Error) {
        guard webView === self.webView, let navigation, navigation === recoveryNavigation, !shutDown else { return }
        failRecoveryLoad(reason: "recovery-navigation-failed", error: error)
    }

    private func clearRecoveryNavigation() {
        recoveryNavigation = nil
        recoveryLoadTimeout?.cancel()
        recoveryLoadTimeout = nil
    }

    private func failRecoveryLoad(reason: String, error: Error? = nil) {
        clearRecoveryNavigation()
        rendererUnavailable = true
        nativeSaveBarrier.cancel()
        webView.stopLoading()
        BlockingErrorLog.record("recover-editor", reason: reason, error: error)
        showStoppedEditor()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView, !shutDown else { return }
        BlockingErrorLog.record("recover-editor", reason: "web-content-process-terminated")
        clearRecoveryNavigation()
        loaded = false
        // Native-delivered clipboard bytes remain available until the raw
        // recovery journal acknowledges them, even if JavaScript dies first.
        if pendingCaptureLaunch == nil, let deliveredCaptureLaunch {
            pendingCaptureLaunch = deliveredCaptureLaunch
        }
        rendererUnavailable = true
        rendererRecoveryGeneration = UUID()
        lastFlushDurability = nil
        // Invalidate the ticket before late JavaScript completions arrive. A
        // crashed editor cannot provide evidence that recent typing was saved.
        nativeSaveBarrier.cancel()
        agent?.stop()
        // Bound automatic reloads when the replacement renderer also crashes.
        let now = ProcessInfo.processInfo.systemUptime
        if !rendererRecoveryPending,
           lastAutomaticRendererRecovery.map({ now - $0 >= 60 }) ?? true {
            lastAutomaticRendererRecovery = now
            reopenStoppedEditor()
        } else {
            showStoppedEditor()
        }
    }

    private final class StoppedEditorView: NSView {}

    #if TEXTTEXT_STRESS_ACTOR
    var stressShowsStoppedEditor: Bool { window?.contentView is StoppedEditorView }
    #endif

    private func showStoppedEditor() {
        BlockingErrorLog.record("show-editor-recovery", reason: "automatic-recovery-unavailable")
        let panel = StoppedEditorView(frame: webView.frame)
        let title = NSTextField(labelWithString: "The editor stopped")
        title.font = .boldSystemFont(ofSize: 20)
        let detail = NSTextField(wrappingLabelWithString: "Files already saved remain on this Mac. Recent typing may not have reached storage. Reopen the editor to recover available drafts.")
        let reopen = NSButton(title: "Reopen editor", target: self, action: #selector(reopenStoppedEditor))
        var controls: [NSView] = [title, detail, reopen]
        if let pending = pendingCaptureLaunch, !pending.text.isEmpty {
            let cancel = NSButton(title: "Cancel pending capture", target: self, action: #selector(cancelPendingCaptureAction(_:)))
            cancel.identifier = NSUserInterfaceItemIdentifier(pending.id.uuidString)
            controls.append(cancel)
        }
        let stack = NSStackView(views: controls)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: panel.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: panel.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: panel.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: panel.trailingAnchor, constant: -32)
        ])
        // Replace content in place, without activating the app or opening a
        // modal sheet. Sync remains owned by the native connection.
        window?.contentView = panel
    }

    @objc private func reopenStoppedEditor() {
        guard rendererUnavailable, !rendererRecoveryPending else { return }
        rendererRecoveryPending = true
        let generation = rendererRecoveryGeneration
        let rootGeneration = watcherGeneration
        let recoveryRoot = root
        let selectedPath = recoveringSelection?.path ?? finderSelectionPath
        let selectedItemId = recoveringSelection?.itemId ?? finderSelectionItemId
        let retiredSession = collaboration
        Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                self.rendererRecoveryPending = false
                if self.rendererUnavailable && self.rendererRecoveryGeneration == generation && !self.shutDown {
                    self.showStoppedEditor()
                }
            }
            // Retire pending collaboration work before relinquishing
            // the old page's session. Its persisted recovery journal is kept.
            await retiredSession?.retireAndWait()
            guard self.rendererUnavailable, self.rendererRecoveryGeneration == generation,
                  self.watcherGeneration == rootGeneration, self.root == recoveryRoot, !self.shutDown else { return }
            var retainedPath: String?
            if let recoveryRoot, let selectedPath, let selectedItemId, UUID(uuidString: selectedItemId) != nil {
                retainedPath = await Task.detached(priority: .userInitiated) {
                    let store = LocalVaultDocumentStore(root: recoveryRoot)
                    let path = (try? store.path(forItemId: selectedItemId)) ?? selectedPath
                    guard let file = try? store.readMetadata(path: path),
                          MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId == selectedItemId else { return nil as String? }
                    return path
                }.value
            }
            guard self.rendererUnavailable, self.rendererRecoveryGeneration == generation,
                  self.watcherGeneration == rootGeneration, self.root == recoveryRoot,
                  self.profileMatches(self.credentials()), !self.shutDown else { return }
            if self.pendingOpen == nil, let retainedPath, let selectedItemId {
                self.recoveringSelection = (retainedPath, selectedItemId)
                self.pendingOpen = (retainedPath, nil, false, selectedItemId)
            }
            // A sibling window may have changed shared last-location storage.
            // Recover this window's verified item, or its library, explicitly.
            if self.freshWindowScript == nil {
                let script = WKUserScript(source: "window.texttextFreshWindow = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true)
                self.freshWindowScript = script
                self.webView.configuration.userContentController.addUserScript(script)
            }
            self.collaboration = nil
            self.rendererUnavailable = false
            self.window?.contentView = self.webView
            self.loadEditorDocument(recovering: true)
        }
    }

    func requestCapture(_ launch: NativeCaptureLaunch) {
        guard (root == nil || attachmentReady), inputFences.isEmpty, !shutDown, accountFence == nil, profileMatches(credentials()) else { return }
        // Repeated shortcuts summon the existing draft rather than replacing
        // accepted input. Keep the first request while the editor is loading.
        if pendingCaptureLaunch == nil { pendingCaptureLaunch = launch }
        deliverCaptureLaunch()
    }
    func recoverUnfinishedCaptures() { guard attachmentReady, !shutDown else { return }; emit("texttext:vault-recover-captures", value: [:]) }

    private func captureRecoveryContext() throws -> NativeCaptureRecoveryBridge.Context {
        guard attachmentReady, !shutDown, !rendererUnavailable, let root, let account = credentials(), profileMatches(account) else {
            throw NativeCaptureRecoveryBridge.Failure.unavailable
        }
        let origin = try PortableWorkspaceBinding.normalized(LocalVaultSyncBinding(origin: account.origin, workspaceId: "capture-scope")).origin.absoluteString
        let principal = origin + "|" + (account.accountId.map { "account:" + $0 } ?? "legacy:" + legacyLifetime.uuidString)
        let scope = try NativeCaptureRecoveryStore.Scope(root: root, principal: principal, windowID: captureRecoveryWindowID)
        let generation = watcherGeneration, epoch = pageBridge.epoch
        return NativeCaptureRecoveryBridge.Context(scope: scope, principal: principal, current: { [weak self] in
            guard let self else { return false }
            return !self.shutDown && !self.rendererUnavailable && self.attachmentReady && self.root == root
                && self.watcherGeneration == generation && self.pageBridge.epoch == epoch && self.profileMatches(self.credentials())
        }, canClaim: { [weak self] owner in
            guard let self else { return false }
            return owner == self.captureRecoveryWindowID || self.onCaptureRecoveryClaim?(owner) == true
        })
    }
    @objc private func cancelPendingCaptureAction(_ sender: NSButton) {
        guard let raw = sender.identifier?.rawValue, let id = UUID(uuidString: raw) else { return }
        if cancelPendingCapture(id: id) { sender.isEnabled = false }
    }
    @discardableResult
    func cancelPendingCapture(id: UUID) -> Bool {
        guard pendingCaptureLaunch?.id == id else { return false }
        cancelCaptureLaunch()
        return true
    }

    private func cancelCaptureLaunch() {
        captureLaunchGeneration = UUID()
        captureLaunchTask?.cancel(); captureLaunchTask = nil; pendingCaptureLaunch = nil
        deliveredCaptureLaunch = nil
    }
    private func deliverCaptureLaunch() {
        guard captureLaunchTask == nil, let launch = pendingCaptureLaunch else { return }
        let generation = captureLaunchGeneration
        captureLaunchTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { if self.captureLaunchGeneration == generation { self.captureLaunchTask = nil } }
            for _ in 0..<200 {
                guard !Task.isCancelled, self.captureLaunchGeneration == generation, self.pendingCaptureLaunch?.id == launch.id,
                      self.accountFence == nil, self.profileMatches(self.credentials()) else { return }
                if self.loaded && !self.rendererUnavailable && self.inputFences.isEmpty && self.attachmentReady {
                    let epoch = self.pageBridge.epoch
                    let accepted = try? await self.webView.callAsyncJavaScript(
                        "return window.texttextCapture?.(request) ?? false", arguments: ["request": launch.payload.merging(["workspaceRoot": self.root?.path as Any? ?? NSNull()]) { _, next in next }], in: nil, contentWorld: .page)
                    guard !Task.isCancelled, self.captureLaunchGeneration == generation, self.pendingCaptureLaunch?.id == launch.id,
                      self.accountFence == nil, self.profileMatches(self.credentials()) else { return }
                    if accepted as? Bool == true && !self.rendererUnavailable && self.pageBridge.epoch == epoch {
                        self.deliveredCaptureLaunch = launch
                        self.pendingCaptureLaunch = nil; return
                    }
                }
                do { try await Task.sleep(nanoseconds: 100_000_000) } catch { return }
            }
        }
    }

    private func loadEditorDocument(recovering: Bool = false) {
        loaded = false
        pageBridge.prepare(webView.configuration.userContentController)
        clearRecoveryNavigation()
        let navigation = webView.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
        guard recovering else { return }
        guard let navigation else {
            failRecoveryLoad(reason: "recovery-navigation-not-started")
            return
        }
        recoveryNavigation = navigation
        let deadline = testDependencies?.recoveryLoadDeadline ?? .seconds(15)
        recoveryLoadTimeout = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: deadline) } catch { return }
            guard let self, self.recoveryNavigation === navigation, !self.shutDown else { return }
            self.failRecoveryLoad(reason: "recovery-navigation-timeout")
        }
    }

    private func sendPendingOpen() {
        guard inputFences.isEmpty, !shutDown, loaded, let request = pendingOpen else { return }
        pendingOpen = nil
        var value: [String: Any] = ["path": request.path, "manageAccess": request.manageAccess]
        if let mode = request.mode { value["mode"] = mode.rawValue }
        if let itemId = request.itemId { value["itemId"] = itemId }
        guard let data = try? JSONSerialization.data(withJSONObject: value),
              let json = String(data: data, encoding: .utf8) else { return }
        // WebKit's didFinish can precede the renderer's subscription. Keep the
        // request in the new page until its open handler consumes it.
        webView.evaluateJavaScript("""
            window.texttextPendingNativeOpen = \(json);
            window.dispatchEvent(new CustomEvent('texttext:vault-open', {detail: window.texttextPendingNativeOpen}));
            """, completionHandler: nil)
    }

    var policyFactory: LocalVaultConnectionController.MirrorPolicyFactory {
        let resources = entry.deletingLastPathComponent()
        return { binding, account in
            try NativeMirrorPolicyRuntime.makePolicy(resources: resources,
                scope: LocalVaultMirrorScope(accountId: account.accountId ?? "legacy", workspaceId: binding.workspaceId, lifecycle: UUID().uuidString))
        }
    }

    static func verifiedWorkspaceWindowTitle(folderName: String, profile: [String: Any], status: [String: Any]) -> String? {
        guard let workspace = status["workspaceId"] as? String, workspace == folderName, workspace == profile["workspaceId"] as? String,
              let account = status["accountId"] as? String, account == profile["accountId"] as? String,
              let name = profile["workspaceName"] as? String,
              !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return name + " · TextText"
    }

    func waitForWorkspaceAttachment() async throws {
        if let attachmentTask { try await attachmentTask.value }
        guard !shutDown, attachmentReady else { throw CancellationError() }
    }

    @discardableResult
    private func beginWorkspaceAttachment(_ url: URL, workspaceId: String? = nil,
                                          preparedLease: WorkspaceConnectionLease? = nil,
                                          priorSaveAcknowledged: Bool = false,
                                          persist: (() throws -> Void)? = nil) -> Task<Void, Error> {
        let request = UUID()
        attachmentRequest = request; attachmentLoading = true
        let task = Task { @MainActor [weak self] in
            guard let self else { throw CancellationError() }
            defer {
                self.attachmentTasks.removeValue(forKey: request)
                if self.attachmentRequest == request { self.attachmentLoading = false }
            }
            do { try await self.installPooledRoot(url, workspaceId: workspaceId, preparedLease: preparedLease, request: request, priorSaveAcknowledged: priorSaveAcknowledged, persist: persist) }
            catch {
                if self.attachmentRequest == request, !self.shutDown {
                    if self.root == nil { self.openError = error.localizedDescription }
                    self.emit("texttext:vault-changed", value: [:])
                }
                throw error
            }
        }
        attachmentTasks[request] = task; attachmentTask = task
        return task
    }

    func installRoot(_ url: URL, workspaceId: String? = nil, preparedLease: WorkspaceConnectionLease? = nil,
                     persist: (() throws -> Void)? = nil) async throws {
        if connectionPool == nil { try selectRoot(url, persist: persist); return }
        try await beginWorkspaceAttachment(url, workspaceId: workspaceId, preparedLease: preparedLease, persist: persist).value
    }

    private func installPooledRoot(_ url: URL, workspaceId: String?, preparedLease: WorkspaceConnectionLease?,
                                   request: UUID, priorSaveAcknowledged: Bool, persist: (() throws -> Void)?) async throws {
        guard let pool = connectionPool, !shutDown, let account = credentials(), profileMatches(account) else { throw CancellationError() }
        let oldRoot = root, oldAttachment = pooledAttachment
        let oldGeneration = watcherGeneration
        func current() -> Bool {
            !Task.isCancelled && !shutDown && attachmentRequest == request && watcherGeneration == oldGeneration
                && root == oldRoot && profileMatches(credentials())
                && pooledAttachment?.lease.id == oldAttachment?.lease.id
        }
        if let oldAttachment, oldAttachment.lease.isCurrent,
           oldAttachment.lease.root == url.standardizedFileURL.resolvingSymlinksInPath() {
            try persist?()
            return
        }
        let candidate: WorkspaceConnectionLease
        if let preparedLease { candidate = preparedLease }
        else {
            let scope = try WorkspaceAccountScope(account: account, legacyLifetime: legacyLifetime)
            candidate = try await pool.acquire(root: url, accountScope: scope, workspaceId: workspaceId)
        }
        var committed = false
        var pendingCleanup: (id: UUID, task: Task<Void, Never>)?
        do {
            guard current(), candidate.root == url.standardizedFileURL.resolvingSymlinksInPath() else { throw CancellationError() }
            let nextConnection = try candidate.connection
            if let workspaceId, let actual = nextConnection.status["workspaceId"] as? String, actual != workspaceId {
                throw WorkspaceConnectionPoolError.workspaceChanged
            }
            let nextAttachment = PooledWindowAttachment(lease: candidate)
            try candidate.setRetirementHandler { await nextAttachment.retireAndWait() }
            let attachmentID = candidate.id, entryGeneration = candidate.entryGeneration
            let nextObservation = try candidate.observe { [weak self] event in
                guard let self, self.pooledAttachment?.lease.id == attachmentID,
                      self.pooledAttachment?.lease.entryGeneration == entryGeneration, !self.shutDown else { return }
                switch event {
                case .retired:
                    self.attachmentInvalidated = true
                    self.cancelCaptureLaunch()
                    self.emit("texttext:vault-sync-status", value: ["connected": false, "available": false,
                        "message": "This workspace session closed. Reopen the folder to continue. Your saved files are kept."])
                case .status(let state, let changed):
                    guard candidate.isCurrent else { return }
                    self.emit("texttext:vault-sync-status", value: state)
                    if changed { self.emit("texttext:vault-changed", value: [:]) }
                    self.refreshSpotlight(); self.retryPendingItemLink()
                case .serverManifestChanged: break // AppDelegate signals Finder once per pool event.
                }
            }
            defer { if !committed { nextObservation.cancel() } }
            guard let releaseInput = fenceNativeInput() else { throw CancellationError() }
            defer {
                releaseInput()
                if !self.shutDown, self.attachmentRequest == request {
                    self.retryPendingItemLink(); self.sendPendingOpen(); self.deliverCaptureLaunch()
                }
            }
            if oldRoot != nil && !priorSaveAcknowledged {
                let saved = await withCheckedContinuation { continuation in flushCurrentDocument(preserveCapture: false) { continuation.resume(returning: $0) } }
                guard saved else { throw VaultBridgeError("Finish saving this workspace before switching.") }
            }
            guard current(), candidate.isCurrent else { throw CancellationError() }
            let binding = try PortableWorkspaceBinding.read(root: candidate.root)
            // Nothing is retired until persistence succeeds. The window swap
            // below has no suspension point; old relay cleanup follows it.
            try persist?()
            guard current(), candidate.isCurrent else { throw CancellationError() }
            let previousRelay = isolatedCollaboration
            connectionObservation?.cancel(); connectionObservation = nextObservation
            isolatedCollaboration = nil
            pooledAttachment = nextAttachment
            connection = nextConnection
            watcherGeneration = UUID()
            root = candidate.root
            attachmentInvalidated = false; attachmentLoading = false
            openError = nil; shutDown = false
            finderSelectionPath = nil; finderSelectionItemId = nil; recoveringSelection = nil; exportControl?.isHidden = true
            if oldRoot != nil { pendingOpen = nil; pendingItemLink = nil }
            rendererRecoveryGeneration = UUID(); legacyRecoveryGeneration = UUID(); feedProposalGeneration = UUID()
            committed = true
            let cleanupID = UUID()
            let cleanup = Task { @MainActor in
                if let oldAttachment { await oldAttachment.retireAndWait(); await oldAttachment.lease.releaseAndWait() }
                else { await previousRelay?.retireAndWait() }
            }
            attachmentCleanupTasks[cleanupID] = cleanup
            pendingCleanup = (cleanupID, cleanup)
            onSpotlightChange?(nil)
            if oldRoot != nil { cancelCaptureLaunch() }
            agent?.stop(); agent = nil
            let leaf = candidate.root.lastPathComponent
            folderWindowTitle = (leaf == binding?.workspaceId ? "Workspace" : leaf) + " · TextText"
            window?.title = folderWindowTitle
            emit("texttext:vault-sync-status", value: nextConnection.status)
            refreshSpotlight()
            testDependencies?.didCreateConnection?(nextConnection)
            if testDependencies?.connectsAutomatically != false {
                if preparedLease != nil { try candidate.activateIfNeeded() }
                else { try candidate.startIfNeeded() }
            }
            if oldRoot != nil { loadEditorDocument() }
            emit("texttext:vault-changed", value: [:])
            await cleanup.value
            attachmentCleanupTasks.removeValue(forKey: cleanupID)
            if attachmentRequest == request, !shutDown { onSelectedFolder?() }
        } catch {
            if !committed { await candidate.releaseAndWait() }
            else {
                if let pendingCleanup {
                    await pendingCleanup.task.value
                    attachmentCleanupTasks.removeValue(forKey: pendingCleanup.id)
                }
                if attachmentRequest == request { attachmentInvalidated = true }
            }
            throw error
        }
    }

    func selectRoot(_ url: URL, preparedConnection: LocalVaultConnectionController? = nil, persist: (() throws -> Void)? = nil) throws {
        if connectionPool != nil {
            guard preparedConnection == nil else { throw VaultBridgeError("Prepare this workspace through its shared connection owner.") }
            _ = beginWorkspaceAttachment(url, persist: persist)
            return
        }
        if connection != nil, root?.standardizedFileURL.resolvingSymlinksInPath() == url.standardizedFileURL.resolvingSymlinksInPath() { return }
        let nextScoped = url.startAccessingSecurityScopedResource()
        let portableBinding: LocalVaultSyncBinding?
        do {
            var directory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &directory), directory.boolValue,
                  FileManager.default.isReadableFile(atPath: url.path) else { throw CocoaError(.fileReadNoPermission) }
            portableBinding = try PortableWorkspaceBinding.read(root: url)
            // The persisted selection is the commit point. No active service is
            // retired until validation and the atomic configuration write pass.
            try persist?()
        } catch { if nextScoped { url.stopAccessingSecurityScopedResource() }; throw error }
        collaboration?.cancelAll(); collaboration = nil
        connection?.stop(); connection = nil
        agent?.stop(); agent = nil
        watcher?.stop()
        watcher = nil
        watcherFallbackTimer?.invalidate()
        watcherFallbackTimer = nil
        watcherGeneration = UUID()
        if scoped { root?.stopAccessingSecurityScopedResource() }
        scoped = nextScoped
        finderSelectionPath = nil; finderSelectionItemId = nil; recoveringSelection = nil; exportControl?.isHidden = true
        if root != nil {
            pendingOpen = nil
            pendingItemLink = nil
        }
        rendererRecoveryGeneration = UUID()
        onSpotlightChange?(nil)
        cancelCaptureLaunch()
        shutDown = false
        root = url
        // Account workspaces are provisioned once by the server. Selecting a
        // folder must not create another set of local starter identities.
        openError = nil
        let leaf = url.lastPathComponent
        let name = leaf == portableBinding?.workspaceId ? "Workspace" : leaf
        folderWindowTitle = name + " · TextText"
        window?.title = folderWindowTitle
        // FSEventStreamCreate can block in watch_all_parents on cloud-backed
        // folders. It must never hold the first window's main thread hostage.
        if testDependencies?.observesFiles != false {
            let path = url.path
            let generation = watcherGeneration
            let createWatcher = testDependencies?.createWatcher
            // An iCloud-backed root can leave FSEventStreamCreate in the
            // kernel indefinitely. Continue scanning local changes while its
            // watcher is unavailable; the normal FSEvents path cancels this.
            watcherFallbackTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.watcherGeneration == generation else { return }
                    self.connection?.schedule()
                }
            }
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let onChange = { [weak self] in
                    DispatchQueue.main.async { [weak self] in
                        guard let self, self.watcherGeneration == generation else { return }
                        self.emit("texttext:vault-changed", value: [:])
                        self.connection?.schedule()
                    }
                }
                let watcher = createWatcher?(path, onChange)
                    ?? (createWatcher == nil ? WorkspaceFolderWatcher(path: path, queue: .main, latency: 0.5, onChange: onChange) : nil)
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.watcherGeneration == generation else {
                        watcher?.stop()
                        return
                    }
                    self.watcher = watcher
                    if watcher?.fseventsStarted == true {
                        self.watcherFallbackTimer?.invalidate()
                        self.watcherFallbackTimer = nil
                    }
                }
            }
        }
        connection = preparedConnection ?? LocalVaultConnectionController(root: url,
            session: testDependencies?.session ?? .shared, verifiedCredentials: self.credentials,
            mirrorPolicyFactory: testDependencies?.policyFactory ?? policyFactory, syncPass: testDependencies?.syncPass)
        if let connection { testDependencies?.didCreateConnection?(connection) }
        connection?.onChange = { [weak self] state, filesChanged in
            self?.emit("texttext:vault-sync-status", value: state)
            if filesChanged { self?.emit("texttext:vault-changed", value: [:]) }
            self?.refreshSpotlight()
            self?.retryPendingItemLink()
        }
        connection?.onServerManifestChange = { [weak self] in self?.onRemoteFilesChanged?() }
        if preparedConnection != nil { connection?.activate() } else if testDependencies?.connectsAutomatically != false { connection?.connectAutomatically() }
    }

    private func openWorkspace(_ workspaceId: String) async throws -> [String: Any] {
        if connectionPool != nil { return try await openPooledWorkspace(workspaceId) }
        guard !switchingWorkspace, let oldRoot = root, let existing = connection, let account = credentials() else { throw VaultBridgeError("Open a signed-in workspace first.") }
        switchingWorkspace = true
        defer { switchingWorkspace = false }
        let available = try await existing.availableWorkspaces()
        guard available.contains(where: { $0.id == workspaceId }) else { throw VaultBridgeError("This workspace is unavailable.") }
        if existing.status["workspaceId"] as? String == workspaceId { return Self.withCapabilities(try Self.list(root: oldRoot), existing.capabilities) }
        let binding = try LocalVaultSyncBinding(origin: account.origin, workspaceId: workspaceId)
        let selected = oldRoot.deletingLastPathComponent().appendingPathComponent(workspaceId, isDirectory: true)
        try LocalVaultWorkspaceSelection.prepareFolder(selected, binding: binding)
        let access = selected.startAccessingSecurityScopedResource()
        defer { if access { selected.stopAccessingSecurityScopedResource() } }
        let candidate = LocalVaultConnectionController(root: selected, workspaceId: workspaceId, verifiedCredentials: self.credentials, mirrorPolicyFactory: policyFactory)
        var activated = false
        defer { if !activated { candidate.stop() } }
        _ = try await candidate.connect(startSync: false)
        guard root == oldRoot, let current = credentials(), current.origin == account.origin, current.token == account.token else { throw CancellationError() }
        let canLeave = await withCheckedContinuation { continuation in flushForSignOut { continuation.resume(returning: $0) } }
        guard canLeave else { throw VaultBridgeError("Finish saving this workspace before switching.") }
        guard root == oldRoot, let current = credentials(), current.origin == account.origin, current.token == account.token else { throw CancellationError() }
        let listing = Self.withCapabilities(try Self.list(root: selected), candidate.capabilities)
        let bookmark = try selected.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
        try selectRoot(selected, preparedConnection: candidate) {
            _ = try LocalVaultConfiguration.openSelection(root: selected, bookmarkData: bookmark)
        }
        activated = true
        pendingOpen = nil
        onSelectedFolder?()
        emit("texttext:vault-changed", value: [:])
        return listing
    }

    private func openPooledWorkspace(_ workspaceId: String) async throws -> [String: Any] {
        guard !switchingWorkspace, attachmentReady, let pool = connectionPool, let oldRoot = root,
              let existing = connection, let oldAttachment = pooledAttachment, let account = credentials() else {
            throw VaultBridgeError("Open a signed-in workspace first.")
        }
        switchingWorkspace = true
        defer { switchingWorkspace = false }
        let generation = watcherGeneration
        func current() -> Bool {
            !Task.isCancelled && !shutDown && watcherGeneration == generation && root == oldRoot
                && pooledAttachment?.lease.id == oldAttachment.lease.id && profileMatches(credentials())
        }
        let available = try await existing.availableWorkspaces()
        guard current() else { throw CancellationError() }
        guard available.contains(where: { $0.id == workspaceId }) else { throw VaultBridgeError("This workspace is unavailable.") }
        if existing.status["workspaceId"] as? String == workspaceId { return Self.withCapabilities(try Self.list(root: oldRoot), existing.capabilities) }
        let binding = try LocalVaultSyncBinding(origin: account.origin, workspaceId: workspaceId)
        let selected = oldRoot.deletingLastPathComponent().appendingPathComponent(workspaceId, isDirectory: true)
        try LocalVaultWorkspaceSelection.prepareFolder(selected, binding: binding)
        let scope = try WorkspaceAccountScope(account: account, legacyLifetime: legacyLifetime)
        let candidate = try await pool.acquire(root: selected, accountScope: scope, workspaceId: workspaceId)
        do {
            _ = try await candidate.prepareIfNeeded()
            guard current() else { throw CancellationError() }
            let listing = Self.withCapabilities(try Self.list(root: candidate.root), try candidate.connection.capabilities)
            let bookmark = try selected.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
            try await installRoot(selected, workspaceId: workspaceId, preparedLease: candidate) {
                _ = try LocalVaultConfiguration.openSelection(root: selected, bookmarkData: bookmark)
            }
            return listing
        } catch { await candidate.releaseAndWait(); throw error }
    }

    func chooseFolder(requestID: String? = nil, directory: URL? = nil, completion: ((Result<[String: Any], Error>) -> Void)? = nil) {
        let panel = NSOpenPanel()
        panel.title = "Open workspace folder"
        panel.directoryURL = directory
        panel.prompt = "Open"
        panel.canChooseFiles = false; panel.canChooseDirectories = true; panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.begin { [weak self] response in
            guard let self else { return }
            guard response == .OK, let selected = panel.url else {
                _ = try? LocalVaultConfiguration.openSelection(root: nil)
                completion?(.failure(CocoaError(.userCancelled))); return
            }
            NSFileProviderManager.getIdentifierForUserVisibleFile(at: selected) { [weak self] _, domain, _ in
                DispatchQueue.main.async {
                    guard let self else { return }
                    if domain?.rawValue.hasPrefix(CanonicalFinderWorkspace.domainPrefix) == true {
                        completion?(.failure(VaultBridgeError("Choose a workspace folder outside TextText’s Finder Location.")))
                        return
                    }
                    self.acceptFolderSelection(selected, requestID: requestID, completion: completion)
                }
            }
        }
        if let requestID { beginNativePicker(requestID) }
    }

    private func acceptFolderSelection(_ selected: URL, requestID: String?,
                                       completion: ((Result<[String: Any], Error>) -> Void)?) {
        if let requestID { self.startNativeOperation(requestID) }
        Task { @MainActor [weak self] in
        guard let self else { return }
        do {
            let bookmark = try selected.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
            let persistSelection: () throws -> Void = {
                do {
                    _ = try LocalVaultConfiguration.openSelection(root: selected, bookmarkData: bookmark)
                } catch let error as LocalVaultConfigurationError {
                    guard case .recoveryRequired(let configURL, let reason) = error else { throw error }
                    let alert = NSAlert()
                    alert.alertStyle = .warning
                    alert.messageText = "TextText needs to recover its folder settings"
                    alert.informativeText = "The saved settings at \(configURL.path) cannot be read safely (\(reason)). TextText can keep a recovery copy and save the folder you selected. Your notes stay in their folder."
                    alert.addButton(withTitle: "Keep Backup and Continue")
                    alert.addButton(withTitle: "Cancel")
                    guard BlockingErrorLog.showModal(alert, operation: "open-workspace-folder",
                                                     reason: "settings-recovery-required") == .alertFirstButtonReturn else {
                        throw CocoaError(.userCancelled)
                    }
                    _ = try LocalVaultConfiguration.openSelection(
                        root: selected,
                        bookmarkData: bookmark,
                        replacingUnreadableConfiguration: true
                    )
                }
            }
            if self.connectionPool != nil { try await self.installRoot(selected, persist: persistSelection) }
            else { try self.selectRoot(selected, persist: persistSelection); self.onSelectedFolder?() }
            guard let selectedRoot = self.root else { throw CancellationError() }
            self.io.async {
                let result = Result { try Self.list(root: selectedRoot) }
                DispatchQueue.main.async {
                    guard self.root == selectedRoot else {
                        completion?(.failure(CancellationError())); return
                    }
                    completion?(result.map { Self.withCapabilities($0, self.connection?.capabilities) })
                    self.emit("texttext:vault-changed", value: [:])
                }
            }
        } catch { completion?(.failure(error)) }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "localVault", message.frameInfo.isMainFrame,
              message.frameInfo.request.url?.standardizedFileURL == entry.standardizedFileURL,
              let body = message.body as? [String: Any], let id = body["id"] as? String, id.count <= 137,
              let method = body["method"] as? String else { return }
        // A terminated page may already have posted messages to WebKit's
        // native queue. Reject new work before routing or initializing an
        // agent, showing a picker, or beginning account authorization.
        guard !rendererUnavailable, !shutDown else {
            reply(id, result: .failure(VaultBridgeError("Reopen the editor before continuing.")))
            return
        }
        // Do not send an obsolete page's reply into its replacement either.
        guard pageBridge.accepts(body) else { return }
        guard let operation = LocalVaultBridgeOperation(rawValue: method) else {
            reply(id, result: .failure(VaultBridgeError("Unknown workspace operation.")))
            return
        }
        guard attachmentReady else {
            if method == "connection" {
                reply(id, result: .success(["connected": false, "connecting": attachmentLoading,
                    "available": credentials() != nil, "message": attachmentLoading ? "Opening workspace folder…" : "Reopen this workspace folder to continue."]))
            } else if method != "finderSelection" {
                reply(id, result: .failure(VaultBridgeError(attachmentLoading ? "The workspace folder is still opening." : "This workspace session has closed. Reopen the folder to continue.")))
            }
            return
        }
        let requestGeneration = watcherGeneration
        let route = operation.route(connected: connection?.status["connected"] as? Bool == true,
                                    hasRecoveryEngine: connection?.collaborationEngine != nil)
        let params = body["params"] as? [String: Any] ?? [:]
        if [.captureRecoveryBegin, .captureRecoveryCheckpoint, .captureRecoveryRead, .captureRecoveryDiscard].contains(operation) {
            captureRecoveryBridge.perform(method, params: params) { [weak self] result in self?.reply(id, result: result) }
            return
        }
        if method == "finderSelection" {
            let currentRoot = params["workspaceRoot"] as? String == root?.path
            finderSelectionPath = currentRoot ? params["path"] as? String : nil
            let itemId = params["itemId"] as? String
            finderSelectionItemId = currentRoot && itemId.flatMap(UUID.init(uuidString:)) != nil ? itemId : nil
            if finderSelectionPath != nil, finderSelectionItemId == recoveringSelection?.itemId {
                recoveringSelection = nil
            }
            exportControl?.isHidden = finderSelectionPath == nil || finderSelectionItemId == nil || accountFence != nil
            return
        }
        if method == "workspacesList" {
            guard let connection else { reply(id, result: .failure(VaultBridgeError("Open a workspace first."))); return }
            Task { @MainActor [weak self] in
                do {
                    let choices = try await connection.availableWorkspaces()
                    guard self?.watcherGeneration == requestGeneration, self?.connection === connection else { throw CancellationError() }
                    self?.reply(id, result: .success(["currentId": connection.status["workspaceId"] ?? NSNull(), "workspaces": choices.map(\.dictionary)]))
                } catch { self?.reply(id, result: .failure(error)) }
            }
            return
        }
        if method == "workspaceOpen" {
            guard params.count == 1, let workspaceId = params["workspaceId"] as? String else { reply(id, result: .failure(VaultBridgeError("Choose a workspace."))); return }
            Task { @MainActor [weak self] in
                guard let self else { return }
                do { self.reply(id, result: .success(try await self.openWorkspace(workspaceId))) }
                catch { self.reply(id, result: .failure(error)) }
            }
            return
        }
        if method == "trashReconcile" {
            guard let engine = connection?.collaborationEngine, root != nil,
                  let lifecycle = params["operationId"] as? String,
                  let itemId = params["itemId"] as? String,
                  let path = params["relativePath"] as? String else {
                reply(id, result: .failure(VaultBridgeError("Open a connected workspace first."))); return
            }
            Task { [weak self] in
                do {
                    try await engine.reconcileRestored(itemId: itemId, path: path, lifecycle: lifecycle)
                    self?.reply(id, result: .success([:]))
                    self?.emit("texttext:vault-changed", value: [:])
                } catch { self?.reply(id, result: .failure(error)) }
            }
            return
        }
        if route == .hosted {
#if TEXTTEXT_STRESS_ACTOR
            // Read/push are the hosted collaboration transport. Checkpoint/open
            // are local durability operations and must remain available offline.
            if stressCollaborationOffline && (method == "collaborationRead" || method == "collaborationPush") {
                reply(id, result: .failure(LocalVaultCollaborationError(
                    code: "503", message: "Stress actor collaboration transport is offline.", status: 503)))
                return
            }
#endif
            if method == "collaborationCancel" {
                if let requestId = params["requestId"] as? String, pageBridge.originalRequestID(requestId) != nil { collaboration?.cancel(requestId) }
                reply(id, result: .success([:])); return
            }
            guard let root else {
                if method == "collaborationConfig" { emit("texttext:vault-reply", value: ["id": id, "result": NSNull()]) }
                else { reply(id, result: .failure(VaultBridgeError("Open a workspace folder first."))) }
                return
            }
            let startsBackgroundReplay = method == "collaborationPendingReplay"
                || method == "collaborationOpen" && params["backgroundReplay"] as? Bool == true
            if startsBackgroundReplay, !inputFences.isEmpty {
                reply(id, result: .failure(LocalVaultCollaborationError(
                    code: "session_closed", message: "Background sync will resume when the workspace is available.")))
                return
            }
            if method == "collaborationOpen", params["backgroundReplay"] as? Bool != true,
               let itemId = params["itemId"] as? String, onFocusExistingItem?(root, itemId) == true {
                emit("texttext:vault-reply", value: ["id": id, "error": ["code": "local_open_elsewhere",
                    "message": "This document is open in another TextText window."]])
                return
            }
            if collaboration == nil {
                collaboration = LocalVaultCollaboration(verifiedCredentials: self.credentials, expectedLifetime: .captured(self.profileAccount),
                    engine: { [weak self] in self?.connection?.collaborationEngine },
                    didRelease: { [weak self] in self?.connection?.schedule() })
            }
            let isReplayRequest = startsBackgroundReplay ||
                (method == "collaborationPush" && (params["itemId"] as? String).map {
                    collaboration?.hasBackgroundSession(for: $0) == true
                } == true)
            let replayLog = Logger(subsystem: "app.texttext.mac", category: "pending-replay")
            if isReplayRequest { replayLog.info("Started \(method, privacy: .public)") }
            collaboration?.start(id: id, method: method, params: params, root: root) { [weak self, weak connection = self.connection] result in
                if isReplayRequest {
                    switch result {
                    case .success(let value):
                        let count = (value?["paths"] as? [String])?.count ?? -1
                        replayLog.info("Completed \(method, privacy: .public) candidates=\(count, privacy: .public)")
                    case .failure(let error):
                        let status = (error as? LocalVaultCollaborationError)?.status ?? -1
                        let cancelled = error is CancellationError
                        replayLog.error("Failed \(method, privacy: .public) status=\(status, privacy: .public) cancelled=\(cancelled, privacy: .public)")
                    }
                }
#if TEXTTEXT_STRESS_ACTOR
                if method == "collaborationOpen", params["backgroundReplay"] as? Bool == true,
                   case .success = result, let self, self.stressHoldReplayOpen {
                    // The actor withdraws the account while native owns the lease
                    // and before the renderer can start an upload.
                    self.stressReplayOpenWaiting = true
                    return
                }
                if method == "collaborationPush", case .success(let value) = result, let self, self.stressHoldReplayPush {
                    self.stressReplayPushWaiting = true
                    Task { @MainActor [weak self] in
                        defer { self?.stressReplayPushWaiting = false }
                        let deadline = ProcessInfo.processInfo.systemUptime + 5
                        while self?.stressHoldReplayPush == true, ProcessInfo.processInfo.systemUptime < deadline {
                            try? await Task.sleep(for: .milliseconds(20))
                        }
                        guard let self, !self.shutDown, self.watcherGeneration == requestGeneration else { return }
                        self.emit("texttext:vault-reply", value: ["id": id, "result": value as Any? ?? NSNull()])
                    }
                    return
                }
#endif
                switch result {
                case .success(let value):
                    if method == "accountRead", let self, let connection, self.watcherGeneration == requestGeneration, self.connection === connection,
                       let profile = value,
                       let title = Self.verifiedWorkspaceWindowTitle(folderName: root.lastPathComponent, profile: profile, status: connection.status) {
                        self.window?.title = title
                    }
                    if ["createFolderIntroduction", "adoptBoardStatus", "saveRecordView"].contains(method), let engine = self?.connection?.collaborationEngine {
                        Task { @MainActor [weak self] in
                            _ = try? await engine.sync(maxItems: 512)
                            guard let self, self.watcherGeneration == requestGeneration, self.root == root, self.connection?.collaborationEngine === engine else {
                                self?.reply(id, result: .failure(CancellationError()))
                                return
                            }
                            self.connection?.schedule()
                            self.emit("texttext:vault-reply", value: ["id": id, "result": value as Any? ?? NSNull()])
                        }
                        return
                    }
                    if ["createFolder", "promotePage", "folderTrash", "folderTrashRestore", "feedOpmlImport"].contains(method) { self?.connection?.schedule() }
                    self?.emit("texttext:vault-reply", value: ["id": id, "result": value as Any? ?? NSNull()])
                case .failure(let error):
                    let code = Self.collaborationErrorCode(error, method: method)
                    if let kind = Self.editorOpenFailureKind(error, method: method, code: code) {
                        BlockingErrorLog.record("open-editor", reason: kind.rawValue, error: error)
                    }
                    var detail: [String: Any] = ["code": code, "message": error.localizedDescription]
                    if let kind = Self.checkpointFailureKind(error, method: method) {
                        detail["checkpointFailureKind"] = kind
                        let epoch = params["epoch"] as? Int ?? -1
                        let sequence = params["seq"] as? Int ?? -1
                        let generation = params["journalGeneration"] as? Int ?? -1
                        Logger(subsystem: "app.texttext.mac", category: "checkpoint").error(
                            "Native checkpoint refused: kind=\(kind, privacy: .public) epoch=\(epoch) sequence=\(sequence) generation=\(generation)"
                        )
                    }
                    if let status = (error as? LocalVaultCollaborationError)?.status { detail["status"] = status }
                    if let path = (error as? LocalVaultCollaborationError)?.path { detail["path"] = path }
                    self?.emit("texttext:vault-reply", value: ["id": id, "error": detail])
                }
            }
            return
        }
        if method == "open" {
            chooseFolder(requestID: id) { [weak self] result in self?.reply(id, result: result) }; return
        }
        if method == "import" {
            importPanel(requestID: id, folder: params["folder"] as? String ?? "") { [weak self] result in self?.reply(id, result: result) }; return
        }
        if route == .agent {
            guard let root else { reply(id, result: .failure(VaultBridgeError("Open a folder first."))); return }
            if agent == nil {
                var feedProposal: LocalVaultAgentController.FeedProposal?
                var workspaceProposalTool: LocalVaultAgentController.WorkspaceProposalTool?
                var connectedWrite: LocalVaultAgentConnectedWrite?
                var connectedPassage: LocalVaultAgentPassage?
                if let owner = profileAccount, let accountId = owner.accountId,
                   let account = credentials(), owner.sameAccount(as: account),
                   let binding = try? LocalVaultSync.binding(root: root), binding.origin == account.origin {
                    let proposalGeneration = feedProposalGeneration
                    let captured = LocalVaultFeedProposal.Context(root: root, account: account, binding: binding)
                    let adapter = LocalVaultFeedProposal(captured: captured, current: { [weak self] in
                        guard let self, self.feedProposalGeneration == proposalGeneration,
                              !self.switchingWorkspace, self.watcherGeneration == requestGeneration, self.root == root,
                              let account = self.credentials(),
                              let binding = try LocalVaultSync.binding(root: root) else { return nil }
                        return .init(root: root, account: account, binding: binding)
                    })
                    let resolveRevision: (String, String, String) async throws -> String = { [weak self] itemId, path, hash in
                        guard let self, let engine = self.connection?.collaborationEngine,
                              let current = try adapter.current(), current.binding == binding,
                              account.sameAccount(as: current.account) else {
                            throw VaultAgentError("The selected account or workspace changed. Start a new task.")
                        }
                        do { return try await engine.hostedRevisionForCleanLocalPack(itemId: itemId, path: path, localHash: hash) }
                        catch { throw VaultAgentError("Wait for the file to finish syncing, then read it again before editing.") }
                    }
                    let authenticatedAPI: () throws -> LiveTextTextSyncAPI = {
                        try Task.checkCancellation()
                        guard let current = try adapter.current(), current.binding == binding,
                              account.sameAccount(as: current.account) else {
                            throw VaultAgentError("The selected account or workspace changed. Start a new task.")
                        }
                        return LiveTextTextSyncAPI(origin: current.account.origin, token: current.account.token)
                    }
                    connectedWrite = LocalVaultAgentConnectedWrite(workspaceID: binding.workspaceId, resolveRevision: resolveRevision, send: { argumentsJSON in
                        try await authenticatedAPI().agentRunCommand(name: "update_item", argumentsJSON: argumentsJSON,
                            agentName: "Codex", agentIntent: "Edit the selected file in TextText")
                    })
                    connectedPassage = LocalVaultAgentPassage(workspaceId: binding.workspaceId, accountId: accountId,
                        resolveRevision: resolveRevision, send: { argumentsJSON in
                            try await authenticatedAPI().agentRunCommand(name: "write_passage", argumentsJSON: argumentsJSON,
                                agentName: "Codex", agentIntent: "Edit the selected passage in TextText")
                        }, captureStop: { run in
                            // Capture only the issued stop, under the verified
                            // account that admitted the write. A later account
                            // or workspace must never lend it credentials.
                            let api = try authenticatedAPI()
                            return {
                                await api.stopAgentPassage(workspaceId: binding.workspaceId, itemId: run.itemId,
                                    streamId: run.streamId, nativeKey: run.key, accountId: accountId)
                            }
                        })
                    workspaceProposalTool = { tool, folder, arguments, retryKey in
                        try await adapter.workspaceTool(tool, folder: folder, arguments: arguments, retryKey: retryKey)
                    }
                    feedProposal = { folder, arguments, retryKey in
                        try await adapter.stage(folder: folder, arguments: arguments, retryKey: retryKey)
                    }
                }
                agent = LocalVaultAgentController(root: root, feedProposal: feedProposal,
                    workspaceProposalTool: workspaceProposalTool, connectedWrite: connectedWrite, connectedPassage: connectedPassage)
                agent?.onEvent = { [weak self] event in self?.emit("texttext:vault-agent", value: event) }
                agent?.onFilesChanged = { [weak self] in
                    self?.emit("texttext:vault-changed", value: [:])
                    self?.connection?.schedule()
                }
            }
            do {
                switch method {
                case "agentStatus": try agent?.restoreConnectionIfNeeded()
                case "agentConnect": try agent?.connect()
                case "agentDisconnect": try agent?.disconnect()
                case "agentSend": try agent?.send(taskID: Self.string(params, "taskId"),
                    prompt: Self.string(params, "prompt"), path: params["path"] as? String,
                    folderPath: params["folderPath"] as? String,
                    customizing: params["customizing"] as? Bool ?? false,
                    imageURL: params["imageUrl"] as? String, passage: LocalVaultAgentPassageSelection.parse(params["passage"]))
                case "agentProposalResult":
                    guard let valid = params["valid"] as? Bool else { throw VaultBridgeError("Provide the template validation result.") }
                    try agent?.proposalResult(taskID: Self.string(params, "taskId"),
                        proposalID: Self.string(params, "proposalId"), valid: valid,
                        message: params["message"] as? String)
                case "agentCancel": try agent?.cancel(taskID: Self.string(params, "taskId"))
                default: throw VaultBridgeError("Unknown agent operation.")
                }
                reply(id, result: .success(agent?.status ?? [:]))
            } catch { reply(id, result: .failure(error)) }
            return
        }
        if method == "extractArticle" {
            guard let account = credentials(), let source = params["sourceURL"] as? String, source.utf8.count <= 4096 else {
                reply(id, result: .failure(VaultBridgeError("Sign in to TextText to capture the article. Your link is saved on this Mac."))); return
            }
            Task { [weak self] in
                do {
                    _ = try LocalVaultSyncBinding(origin: account.origin, workspaceId: "capture")
                    var request = URLRequest(url: account.origin.appendingPathComponent("api/vault/extract"), timeoutInterval: 25)
                    request.httpMethod = "POST"
                    request.setValue("Bearer \(account.token)", forHTTPHeaderField: "Authorization")
                    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    request.httpBody = try JSONSerialization.data(withJSONObject: ["sourceURL": source])
                    let (data, response) = try await URLSession.shared.data(for: request)
                    guard let http = response as? HTTPURLResponse, http.statusCode == 200, data.count <= 4_000_000,
                          let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                        throw VaultBridgeError("This article could not be captured. Your link is saved; open the original or retry.")
                    }
                    self?.reply(id, result: .success(result))
                } catch { self?.reply(id, result: .failure(error)) }
            }
            return
        }
        if method == "signIn" { onSignIn?(); reply(id, result: .success([:])); return }
        if method == "signOut" {
            guard let onSignOut else { reply(id, result: .failure(VaultBridgeError("Sign-out is unavailable. Your account is unchanged."))); return }
            onSignOut { [weak self] result in self?.reply(id, result: result.map { [:] }) }
            return
        }
        if method == "settings" { onSettings?(); reply(id, result: .success([:])); return }
        if method == "connection" { reply(id, result: .success(connection?.status ?? ["connected": false, "available": credentials() != nil])); return }
        if method == "connect" {
            guard let connection else { reply(id, result: .failure(VaultBridgeError("Open a folder first."))); return }
            Task { [weak self] in
                do { self?.reply(id, result: .success(try await connection.connect(allowRebind: params["allowRebind"] as? Bool == true))) }
                catch { self?.reply(id, result: .failure(error)) }
            }
            return
        }
        if method == "recovery" {
            if let root {
                let recovery = root.appendingPathComponent(".texttext/conflicts")
                if FileManager.default.fileExists(atPath: recovery.path) { NSWorkspace.shared.open(recovery) }
            }
            reply(id, result: .success([:])); return
        }
        if method == "sync" { connection?.schedule(); reply(id, result: .success(connection?.status ?? [:])); return }
        if method == "openWeb", let raw = connection?.status["webURL"] as? String, let url = URL(string: raw) {
            NSWorkspace.shared.open(url); reply(id, result: .success([:])); return
        }
        guard let root else {
            if method == "list", openError == nil { reply(id, result: .success(["root": "", "items": []])); return }
            reply(id, result: .failure(VaultBridgeError(openError ?? "Open a workspace folder first."))); return
        }
        if route == .syncRecovery {
            handleFolderSyncRecovery(id: id, method: method, params: params, root: root)
            return
        }
        let replacementOperation = method == "folderRenameRead" || method == "resolveFolderRename" || method == "replacementRead" || method == "resolveReplacement" || method == "cancelUncapturedDeletion" || method == "resolveMove" || method == "recoveryList" || method == "recoveryAssetRead"
        if replacementOperation && params["workspaceRoot"] as? String != root.path {
            reply(id, result: .failure(CancellationError())); return
        }
        let readOpenEpoch = pageBridge.epoch
        let recoveryConnection = connection
        let recoveryAccount = credentials()
        let captureContext: NativeCaptureRecoveryBridge.Context?
        do {
            if method == "create", params["captureRecovery"] != nil {
                guard params["captureRecovery"] is [String: Any] else { throw NativeCaptureRecoveryBridge.Failure.invalid }
                captureContext = try captureRecoveryContext()
            } else { captureContext = nil }
        } catch { reply(id, result: .failure(error)); return }
        let beforeNativeWrite = testDependencies?.beforeNativeWrite
        let hostedTemplateSources = method == "list" && params["templateSources"] as? Bool == true &&
            connection?.status["connected"] as? Bool == true
        io.async { [weak self] in
            let result: Result<[String: Any], Error> = Result {
                func requireRecoveryScope() throws {
                    let valid = DispatchQueue.main.sync {
                        guard let self, self.watcherGeneration == requestGeneration, self.root == root, self.connection === recoveryConnection else { return false }
                        let current = self.credentials()
                        return recoveryAccount.map { account in current.map { account.sameAccount(as: $0) } ?? false } ?? (current == nil)
                    }
                    guard valid else { throw CancellationError() }
                }
                if replacementOperation { try requireRecoveryScope() }
                let store = LocalVaultDocumentStore(root: root)
                switch method {
                case "list":
                    var result = try Self.list(root: root)
                    if params["templateSources"] as? Bool == true && !hostedTemplateSources {
                        let rows = result["items"] as? [[String: String]] ?? []
                        result["templateSources"] = rows.compactMap { row -> String? in
                            guard let path = row["path"], (try? store.isTemplateSource(path: path)) == true else { return nil }
                            return path
                        }
                    }
                    return result
                case "sidebarTitles":
                    try requireRecoveryScope()
                    guard Set(params.keys) == ["paths"], let paths = params["paths"] as? [String],
                          paths.count <= 24, Set(paths).count == paths.count,
                          paths.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 1024 }) else {
                        throw VaultBridgeError("Invalid sidebar title request.")
                    }
                    let titles = paths.compactMap { path -> [String: String]? in
                        guard let file = try? store.readMetadata(path: path),
                              let title = (try? Self.preview(file, metadataOnly: true))?["title"] as? String else { return nil }
                        return ["path": path, "title": title]
                    }
                    try requireRecoveryScope()
                    return ["titles": titles]
                case "promotePage":
                    try requireRecoveryScope()
                    guard try LocalVaultSync.binding(root: root) == nil else {
                        throw VaultBridgeError("Reconnect this workspace before turning a page into a folder.")
                    }
                    guard Set(params.keys) == ["itemId", "operationId", "basePath", "baseRevision", "folder"],
                          let operationId = params["operationId"] as? String, UUID(uuidString: operationId) != nil else {
                        throw VaultBridgeError("Choose a valid new sibling folder.")
                    }
                    let itemId = try Self.string(params, "itemId")
                    let moved = try store.promoteUnboundPage(path: Self.string(params, "basePath"), itemId: itemId,
                        expectedHash: Self.string(params, "baseRevision"), folder: Self.string(params, "folder"))
                    return ["status": "moved", "itemId": itemId, "relativePath": moved.path, "revision": moved.hash]
                case "createFolder":
                    try requireRecoveryScope()
                    guard try LocalVaultSync.binding(root: root) == nil else {
                        throw VaultBridgeError("Reconnect this workspace before creating a folder.")
                    }
                    guard Set(params.keys) == ["relativePath", "operationId"],
                          let operationId = params["operationId"] as? String,
                          UUID(uuidString: operationId) != nil else { throw VaultBridgeError("Invalid folder request.") }
                    let path = try Self.string(params, "relativePath")
                    try store.createFolder(path)
                    return ["status": "folder_created", "relativePath": path, "operationId": operationId]
                case "localFolderIntroductionIdentity":
                    try requireRecoveryScope()
                    guard Set(params.keys) == ["relativePath"], try Self.isUnboundWorkspace(root) else {
                        throw VaultBridgeError("Connect this workspace to add a hosted introduction.")
                    }
                    return ["folderId": try store.localFolderIntroductionIdentity(Self.string(params, "relativePath"))]
                case "createFolderIntroduction":
                    try requireRecoveryScope()
                    guard Set(params.keys) == ["relativePath", "folderId", "operationId"], try Self.isUnboundWorkspace(root),
                          let operation = (params["operationId"] as? String).flatMap(UUID.init(uuidString:)) else {
                        throw VaultBridgeError("Reopen the folder before adding its introduction.")
                    }
                    let created = try store.createUnboundFolderIntroduction(folder: Self.string(params, "relativePath"),
                        folderId: Self.string(params, "folderId"), operation: operation)
                    return ["status": "written", "itemId": operation.uuidString.lowercased(), "relativePath": created.path, "revision": created.hash]
                case "keptFeedEntries":
                    let entries = try store.keptFeedEntries()
                    return ["hashes": entries.compactMap { $0["hash"] }.sorted(), "entries": entries]
                case "readFeedEntries":
                    let entries = try store.readFeedEntries()
                    return ["hashes": entries.compactMap { $0["hash"] }.sorted(), "entries": entries]
                case "folderViews": return ["files": try store.folderViews(folder: Self.string(params, "folder"))]
                case "search":
                    let folder = params["folder"] as? String
                    let page = try DocumentStore(root: root).searchPage(Self.string(params, "query"), textpacksOnly: true, parentFolder: folder)
                    return ["items": page.items.map { ["path": $0.id, "title": $0.title, "snippet": $0.snippet] },
                        "truncated": page.truncated, "skippedCount": page.skippedCount]
                case "read":
                    let file = try store.read(path: Self.string(params, "path"))
                    if params["openIntent"] as? Bool == true,
                       let itemId = MarkdownIdentityCodec.extract(from: file.contents.markdown)?.itemId {
                        let focused = DispatchQueue.main.sync { [weak self] in
                            guard let self, !self.shutDown, !self.rendererUnavailable, self.attachmentReady,
                                  self.watcherGeneration == requestGeneration, self.pageBridge.epoch == readOpenEpoch,
                                  self.root == root, self.profileMatches(self.credentials()) else { return false }
                            return self.onFocusExistingItem?(root, itemId) == true
                        }
                        if focused { return ["focusedExisting": true, "itemId": itemId] }
                    }
                    return Self.payload(file)
                case "resolveItemId":
                    guard let path = try store.path(forItemId: Self.string(params, "itemId")) else {
                        throw VaultBridgeError("This linked card is no longer in the workspace.")
                    }
                    return ["path": path]
                case "folderRenameRead":
                    return Self.folderRenamePayload(try store.folderRenameRecoveryRead(id: Self.string(params, "id")))
                case "resolveFolderRename":
                    try store.resolveFolderRename(id: Self.string(params, "id"), fromPath: Self.string(params, "fromPath"), toPath: Self.string(params, "toPath"), inspection: Self.string(params, "inspection"), beforeAcknowledge: requireRecoveryScope)
                    return ["resolved": true]
                case "recoveryList": return try Self.recoveryPayload(root: root, params: params, folderSyncMoves: [])
                case "recoveryAssetRead":
                    let hash = try Self.string(params, "hash")
                    let bytes = try store.recoveryAssetRead(id: Self.string(params, "id"), hash: hash)
                    return ["data": bytes.base64EncodedString(), "hash": hash, "filename": "local-asset.bin", "byteLength": bytes.count]
                case "replacementRead":
                    let recovered = try store.replacementRecoveryRead(id: Self.string(params, "id"), version: Self.string(params, "version"))
                    if recovered.absent { return ["absent": true, "path": recovered.path, "hash": NSNull(), "data": NSNull()] }
                    guard let bytes = recovered.data, let hash = recovered.hash else { throw VaultBridgeError("This recovery file is unavailable. Reopen Recovery to inspect it again.") }
                    if let document = recovered.document {
                        var value = Self.payload(document)
                        value["data"] = bytes.base64EncodedString()
                        return value
                    }
                    return ["opaque": true, "path": recovered.path, "hash": hash, "data": bytes.base64EncodedString(),
                        "parseError": recovered.parseError ?? "This retained file cannot be opened as a TextPack."]
                case "resolveMove":
                    guard params["kind"] as? String == "move", let present = params["currentPresent"] as? Bool,
                          let sourcePresent = params["sourcePresent"] as? Bool, let captured = params["captured"] as? Bool,
                          present || params["currentHash"] is NSNull,
                          sourcePresent || params["sourceHash"] is NSNull,
                          captured || params["displacedHash"] is NSNull else { throw VaultBridgeError("The inspected move changed. Reopen Recovery before continuing.") }
                    try store.resolveMove(id: Self.string(params, "id"), path: Self.string(params, "path"), sourcePath: Self.string(params, "sourcePath"),
                        itemId: Self.string(params, "itemId"), preparedHash: Self.string(params, "preparedHash"),
                        displacedHash: captured ? Self.string(params, "displacedHash") : nil, captured: captured,
                        currentPresent: present, currentHash: present ? Self.string(params, "currentHash") : nil,
                        sourcePresent: sourcePresent, sourceHash: sourcePresent ? Self.string(params, "sourceHash") : nil, beforeAcknowledge: requireRecoveryScope)
                    return ["resolved": true]
                case "resolveReplacement":
                    let kind = params["kind"] as? String ?? "replacement"
                    let identityMode = params["identityMode"] as? String ?? "document"
                    let present = params["currentPresent"] as? Bool ?? true
                    guard (params["kind"] == nil || params["kind"] is String),
                          (params["currentPresent"] == nil || params["currentPresent"] is Bool),
                          (params["identityMode"] == nil || params["identityMode"] is String),
                          identityMode == "document" || (identityMode == "path" && kind == "replacement"),
                          kind == "replacement" || kind == "removal",
                          present || ((kind == "removal" || identityMode == "path") && params["currentHash"] is NSNull) else { throw VaultBridgeError("The inspected file changed. Reopen Recovery before continuing.") }
                    try store.resolveReplacement(id: Self.string(params, "id"), path: Self.string(params, "path"), itemId: Self.string(params, "itemId"),
                        currentHash: present ? Self.string(params, "currentHash") : nil, preparedHash: Self.string(params, "preparedHash"), displacedHash: Self.string(params, "displacedHash"), kind: kind, currentPresent: present, identityMode: identityMode, beforeAcknowledge: requireRecoveryScope)
                    return ["resolved": true]
                case "cancelUncapturedDeletion":
                    let present = params["currentPresent"] as? Bool ?? true
                    guard params["currentPresent"] is Bool,
                          present || params["currentHash"] is NSNull else { throw VaultBridgeError("The inspected file changed. Reopen Recovery before continuing.") }
                    try store.cancelUncapturedDeletion(id: Self.string(params, "id"), path: Self.string(params, "path"), itemId: Self.string(params, "itemId"),
                        preparedHash: Self.string(params, "preparedHash"), currentPresent: present, currentHash: present ? Self.string(params, "currentHash") : nil, beforeAcknowledge: requireRecoveryScope)
                    return ["resolved": true]
                case "recoveryRead":
                    let recovered = try store.recoveryRead(id: Self.string(params, "id"))
                    var value = Self.payload(recovered.document)
                    value["data"] = recovered.data.base64EncodedString()
                    return value
                case "preview":
                    return try autoreleasepool {
                        let path = try Self.string(params, "path")
                        let metadataOnly = params["metadataOnly"] as? Bool == true
                        var result = try Self.preview(metadataOnly ? store.readMetadata(path: path) : store.read(path: path), metadataOnly: metadataOnly)
                        let dates = try store.url(for: path).resourceValues(forKeys: [.creationDateKey, .contentModificationDateKey])
                        result["createdAt"] = dates.creationDate?.ISO8601Format()
                        result["updatedAt"] = dates.contentModificationDate?.ISO8601Format()
                        return result
                    }
                case "importPack":
                    let maximumSize = 32 * 1024 * 1024
                    guard let encoded = params["data"] as? String,
                          encoded.utf8.count <= ((maximumSize + 2) / 3) * 4,
                          let data = Data(base64Encoded: encoded), !data.isEmpty,
                          data.count <= maximumSize else {
                        throw VaultBridgeError("Choose a valid TextPack no larger than 32 MiB.")
                    }
                    let stem = DocumentCreation.filename(for: try Self.string(params, "title"))
                    let folder = try Self.string(params, "folder")
                    let prefix = folder.isEmpty ? "" : folder + "/"
                    let identity: UUID
                    let templateSource: (path: String, revision: String)?
                    if let raw = params["templateImport"] {
                        guard let request = raw as? [String: Any], let itemId = request["itemId"] as? String,
                              let id = UUID(uuidString: itemId), let templatePath = request["sourcePath"] as? String,
                              let revision = request["sourceRevision"] as? String,
                              revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                              params["exactPath"] == nil else { throw VaultBridgeError("Choose the saved template again.") }
                        identity = id
                        templateSource = (templatePath, revision)
                        if let priorPath = try store.path(forItemId: itemId) {
                            guard try store.readMetadata(path: templatePath).hash == revision else { throw VaultBridgeError("The template changed. Choose it again.") }
                            return try Self.payload(store.read(path: priorPath))
                        }
                    } else {
                        identity = UUID()
                        templateSource = nil
                    }
                    let path = prefix + stem + (params["exactPath"] == nil ? " " + identity.uuidString.lowercased() : "") + ".textpack"
                    if let exact = params["exactPath"] as? String, exact != path { throw VaultBridgeError("The folder view destination does not match its folder.") }
                    guard !FileManager.default.fileExists(atPath: try store.url(for: path).path) else { throw VaultBridgeError("A file already occupies the creation path.") }
                    let temporary = FileManager.default.temporaryDirectory
                        .appendingPathComponent("texttext-import-\(UUID().uuidString)", isDirectory: true)
                    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: false)
                    defer { try? FileManager.default.removeItem(at: temporary) }
                    let source = temporary.appendingPathComponent(stem + ".textpack")
                    try data.write(to: source, options: .withoutOverwriting)
                    return try Self.payload(LocalVaultEditOriginJournal(root: root).recordingNativeSave {
                        try store.importFile(from: source, newPath: path, newItemId: identity, templateSource: templateSource)
                    })
                case "rename":
                    return try Self.payload(store.rename(path: Self.string(params, "path"),
                        expectedHash: Self.string(params, "hash"), newPath: Self.string(params, "newPath")))
                case "delete":
                    try store.delete(path: Self.string(params, "path"), expectedHash: Self.string(params, "hash"))
                    return [:]
                case "template":
                    let document = try store.readMetadata(path: Self.string(params, "path"), includeTemplate: true)
                    var preview: [String: String] = [:]
                    if let raw = document.contents.documentJSON, raw.utf8.count <= 256 * 1024,
                       let snapshot = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
                       let content = snapshot["content"] as? [String: Any] {
                        for key in ["title", "subtitle", "body"] {
                            if let value = content[key] as? String { preview[key] = String(value.prefix(180)) }
                        }
                        if let fields = content["fields"] as? [String: Any], let url = fields["sourceUrl"] as? String {
                            preview["sourceUrl"] = String(url.prefix(512))
                        }
                        if let tag = (content["tags"] as? [String])?.first { preview["tag"] = String(tag.prefix(80)) }
                    }
                    return ["path": document.path, "hash": document.hash,
                        "preview": preview,
                        "templateJSON": document.contents.templateJSON as Any? ?? NSNull(),
                        "templateAuthoringSourceJSON": document.contents.templateAuthoringSourceJSON as Any? ?? NSNull()]
                case "write":
                    let expectedHash = try Self.string(params, "hash")
                    beforeNativeWrite?()
                    return try Self.payload(LocalVaultEditOriginJournal(root: root).recordingNativeSave {
                        try store.write(path: Self.string(params, "path"),
                            expectedHash: expectedHash, markdown: Self.string(params, "markdown"),
                            documentJSON: params["documentJSON"] as? String,
                            templateJSON: params["templateJSON"] as? String,
                            templateAuthoringSourceJSON: params["templateAuthoringSourceJSON"] as? String,
                            projectionJSON: params["projectionJSON"] as? String,
                            addedAssets: try Self.pastedAssets(params))
                    })
                case "create":
                    if let context = captureContext, let fields = params["captureRecovery"] as? [String: Any] {
                        guard Set(fields.keys) == ["id", "sequence", "hash"] else { throw NativeCaptureRecoveryBridge.Failure.invalid }
                        try requireRecoveryScope()
                        guard DispatchQueue.main.sync(execute: { context.current() }) else { throw CancellationError() }
                        let captureID = try NativeCaptureRecoveryBridge.id(fields)
                        let sequence = try NativeCaptureRecoveryBridge.sequence(fields)
                        let hash = try NativeCaptureRecoveryBridge.hash(fields, "hash")
                        let recovery = try NativeCaptureRecoveryStore(scope: context.scope)
                        let record = try recovery.read(id: captureID)
                        guard record.windowID == context.scope.windowID, record.sequence == sequence, record.hash == hash,
                              record.snapshot.folder == (params["folder"] as? String ?? "") else { throw NativeCaptureRecoveryStore.Failure.changed }
                        if let look = record.snapshot.look {
                            guard look.path == params["sourcePath"] as? String, look.hash == params["sourceHash"] as? String else { throw NativeCaptureRecoveryStore.Failure.changed }
                        } else if params["sourcePath"] != nil { throw NativeCaptureRecoveryStore.Failure.changed }
                        var request = NativeCaptureCreation.Request(captureId: captureID, workspaceRoot: root.path, scope: context.principal, title: try Self.string(params, "title"))
                        request.body = params["body"] as? String ?? ""; request.folder = params["folder"] as? String
                        request.kind = params["kind"] as? String ?? "note"; request.sourceURL = params["sourceURL"] as? String
                        request.sourcePath = params["sourcePath"] as? String; request.sourceHash = params["sourceHash"] as? String
                        request.documentJSON = params["documentJSON"] as? String; request.templateJSON = params["templateJSON"] as? String
                        request.templateAuthoringSourceJSON = params["templateAuthoringSourceJSON"] as? String
                        try NativeCaptureCreation.validateSnapshot(record.snapshot, request: request)
                        if let receipt = record.created {
                            guard let path = try store.path(forItemId: receipt.itemId) else { throw VaultBridgeError("The saved capture is unavailable. Your recovery text is kept.") }
                            return try Self.payload(store.read(path: path))
                        }
                        let created = try NativeCaptureCreation.create(root: root, currentScope: context.principal, request: request)
                        guard let itemId = MarkdownIdentityCodec.extract(from: created.contents.markdown)?.itemId else { throw VaultBridgeError("The saved capture has no verified identity. Its recovery text is kept.") }
                        _ = try recovery.markCreated(id: captureID, sequence: sequence, hash: hash,
                            receipt: .init(itemId: itemId, path: created.path, fileHash: created.hash))
                        return Self.payload(created)
                    }
                    let files = DocumentStore(root: root)
                    let title = try Self.string(params, "title")
                    let folder = params["folder"] as? String
                    let identity = UUID()
                    let newPath = (folder.flatMap { $0.isEmpty ? nil : $0 + "/" } ?? "") + DocumentCreation.filename(for: title) + " " + identity.uuidString.lowercased() + ".textpack"
                    let destination = try store.url(for:
                        newPath)
                    try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
                    if let source = params["sourcePath"] as? String {
                        return try Self.payload(LocalVaultEditOriginJournal(root: root).recordingNativeSave {
                            try store.clone(path: source, sourceHash: params["sourceHash"] as? String,
                                newPath: newPath,
                                documentJSON: params["documentJSON"] as? String,
                                templateJSON: params["templateJSON"] as? String,
                                templateAuthoringSourceJSON: params["templateAuthoringSourceJSON"] as? String, newItemId: identity)
                        })
                    }
                    let kind = params["kind"] as? String ?? "note"
                    guard kind == "note" || kind == "bookmark" else { throw VaultBridgeError("Unsupported capture type.") }
                    let source = params["sourceURL"] as? String
                    if let source {
                        guard let url = URL(string: source), ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                              url.host != nil, url.user == nil, url.password == nil else { throw VaultBridgeError("Choose an HTTP or HTTPS link without credentials.") }
                    }
                    return try Self.payload(LocalVaultEditOriginJournal(root: root).recordingNativeSave {
                        let created = try files.create(title: title, body: params["body"] as? String ?? "",
                            folder: folder, kind: kind, sourceURL: source, distributedFilename: true)
                        return try store.read(path: files.relativePath(of: created))
                    })
                default: throw VaultBridgeError("Unknown file operation.")
                }
            }
            var current: [String: Any]?
            if case .failure(LocalVaultDocumentStore.Failure.changed) = result,
               let path = params["path"] as? String {
                current = try? Self.payload(LocalVaultDocumentStore(root: root).read(path: path))
            }
            let conflictCurrent = current
            DispatchQueue.main.async {
                guard self?.watcherGeneration == requestGeneration, self?.root == root else { self?.reply(id, result: .failure(CancellationError())); return }
                if replacementOperation {
                    let current = self?.credentials()
                    let same = recoveryAccount.map { account in current.map { account.sameAccount(as: $0) } ?? false } ?? (current == nil)
                    guard same, self?.connection === recoveryConnection else { self?.reply(id, result: .failure(CancellationError())); return }
                }
                let decorated = result.map { value in
                    method == "list" ? Self.withCapabilities(value, self?.connection?.capabilities) : value
                }
                if hostedTemplateSources, let self, case .success(let listing) = decorated {
                    guard self.connection === recoveryConnection else { self.reply(id, result: .failure(CancellationError())); return }
                    if self.collaboration == nil {
                        self.collaboration = LocalVaultCollaboration(verifiedCredentials: self.credentials, expectedLifetime: .captured(self.profileAccount),
                            engine: { [weak self] in self?.connection?.collaborationEngine },
                            didRelease: { [weak self] in self?.connection?.schedule() })
                    }
                    self.collaboration?.start(id: id, method: "templateSources", params: [:], root: root) { [weak self] result in
                        guard let self, self.watcherGeneration == requestGeneration, self.root == root, self.connection === recoveryConnection else {
                            self?.reply(id, result: .failure(CancellationError())); return
                        }
                        self.reply(id, result: result.flatMap { payload in
                            guard let paths = payload?["paths"] as? [String] else {
                                return .failure(VaultBridgeError("The workspace template library could not be read."))
                            }
                            var listing = listing
                            listing["templateSources"] = paths
                            return .success(listing)
                        })
                    }
                    return
                }
                if ["write", "rename"].contains(method), case .success = decorated, self?.connection === recoveryConnection {
                    let current = self?.credentials()
                    let same = recoveryAccount.map { owner in current.map { owner.sameAccount(as: $0) } ?? false } ?? (current == nil)
                    // Closing a shared owner can wake an idle pass before this
                    // CAS commits. A successful write or rename needs its own fenced wake.
                    if same { self?.connection?.schedule() }
                }
                if method == "resolveFolderRename" || method == "resolveReplacement" || method == "cancelUncapturedDeletion" || method == "resolveMove", case .success = decorated { self?.connection?.schedule() }
                self?.reply(id, result: decorated, current: conflictCurrent)
            }
        }
    }
    static func checkpointFailureKind(_ error: Error, method: String) -> String? {
        guard method == "collaborationCheckpoint" else { return nil }
        if let error = error as? LocalVaultCollaborationError {
            switch error.code {
            case "local_changed": return LocalVaultCheckpointFailureKind.syncChanged.rawValue
            case "session_closed": return LocalVaultCheckpointFailureKind.sharedSession.rawValue
            case "account_changed": return LocalVaultCheckpointFailureKind.sharedAccount.rawValue
            case "400": return LocalVaultCheckpointFailureKind.sharedInvalid.rawValue
            default: break
            }
        }
        return LocalVaultCheckpointFailureKind.classify(error).rawValue
    }
    static func editorOpenFailureKind(_ error: Error, method: String, code: String) -> LocalVaultCheckpointFailureKind? {
        guard method == "collaborationOpen" else { return nil }
        switch code {
        case "cancelled", "local_open_busy", "local_open_elsewhere", "local_changed", "handoff_not_open":
            return nil
        case "account_changed":
            return .sharedAccount
        case "400":
            return .sharedInvalid
        default:
            return .classify(error)
        }
    }

    static func collaborationErrorCode(_ error: Error, method: String) -> String {
        if let typed = error as? LocalVaultCollaborationError { return typed.code }
        if method == "collaborationOpen", LocalVaultCheckpointFailureKind.classify(error) == .replacementReview {
            return "local_open_replacement_review"
        }
        if ["collaborationOpen", "collaborationCheckpoint"].contains(method), let sync = error as? LocalVaultSyncFailure, case .changed = sync { return "local_changed" }
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return "cancelled" }
        return "503"
    }

    private static func string(_ params: [String: Any], _ key: String) throws -> String {
        guard let value = params[key] as? String, value.utf8.count <= 16_000_000 else { throw VaultBridgeError("Missing or oversized \(key).") }
        return value
    }
    private static func pastedAssets(_ params: [String: Any]) throws -> [TextTextTextBundleAsset] {
        guard let raw = params["addedAssets"] else { return [] }
        guard let values = raw as? [[String: Any]], values.count <= 16 else {
            throw VaultBridgeError("Invalid pasted image data.")
        }
        let limit = 20 * 1024 * 1024
        var total = 0
        return try values.map { value in
            guard let filename = value["filename"] as? String,
                  TextTextTextBundlePackage.isSafeAssetFilename(filename),
                  let encoded = value["data"] as? String, !encoded.isEmpty,
                  encoded.utf8.count <= ((limit + 2) / 3) * 4,
                  let data = Data(base64Encoded: encoded), !data.isEmpty,
                  data.count <= limit,
                  let declared = value["contentType"] as? String,
                  let detected = pastedImageType(data), declared == detected.contentType,
                  detected.extensions.contains((filename as NSString).pathExtension.lowercased()) else {
                throw VaultBridgeError("Invalid pasted image data.")
            }
            total += data.count
            guard total <= 40 * 1024 * 1024 else {
                throw VaultBridgeError("Pasted images exceed 40 MiB.")
            }
            var remoteURL: String?
            if let raw = value["remoteURL"] as? String {
                guard raw.utf8.count <= 4096, let url = URL(string: raw),
                      ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                      url.host != nil, url.user == nil, url.password == nil else {
                    throw VaultBridgeError("Invalid pasted image data.")
                }
                remoteURL = url.absoluteString
            } else if value["remoteURL"] != nil {
                throw VaultBridgeError("Invalid pasted image data.")
            }
            return TextTextTextBundleAsset(filename: filename, data: data,
                contentType: detected.contentType, remoteURL: remoteURL)
        }
    }
    private static func pastedImageType(_ data: Data) -> (contentType: String, extensions: Set<String>)? {
        let bytes = [UInt8](data.prefix(12))
        if bytes.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]) {
            return ("image/png", ["png"])
        }
        if bytes.starts(with: [255, 216, 255]) { return ("image/jpeg", ["jpg", "jpeg"]) }
        if bytes.count >= 6, String(bytes: bytes.prefix(6), encoding: .ascii).map({ ["GIF87a", "GIF89a"].contains($0) }) == true {
            return ("image/gif", ["gif"])
        }
        if bytes.count >= 12,
           String(bytes: bytes[0..<4], encoding: .ascii) == "RIFF",
           String(bytes: bytes[8..<12], encoding: .ascii) == "WEBP" {
            return ("image/webp", ["webp"])
        }
        return nil
    }
    static func list(root: URL) throws -> [String: Any] {
        let store = LocalVaultDocumentStore(root: root)
        try store.resumeUnboundPagePromotions()
        let items = try store.metadataListing().map { entry in
            var row = ["path": entry.path]
            row["metadataRevision"] = entry.metadataRevision
            let filename = entry.path.split(separator: "/").last.map(String.init) ?? ""
            if entry.path.contains("/"), filename.hasPrefix("Folder page "),
               let file = try? store.readMetadata(path: entry.path),
               let identity = MarkdownIdentityCodec.extract(from: file.contents.markdown),
               filename == "Folder page \(identity.itemId).textpack" {
                row["itemId"] = identity.itemId
            }
            return row
        }
        var listing: [String: Any] = ["root": root.path, "folders": try LocalVaultStarter.listFolders(root: root), "items": items]
        do { listing["localOnly"] = try isUnboundWorkspace(root) }
        catch { listing["localOnly"] = false }
        return listing
    }
    private static func isUnboundWorkspace(_ root: URL) throws -> Bool {
        guard try LocalVaultSync.binding(root: root) == nil else { return false }
        let owner = LocalVaultDeviceState.directory(root: root).appendingPathComponent(LocalVaultAccountRootOwnership.fileName)
        do {
            _ = try FileManager.default.attributesOfItem(atPath: owner.path)
            return false
        } catch let error as NSError where error.domain == NSCocoaErrorDomain &&
            [NSFileReadNoSuchFileError, NSFileNoSuchFileError].contains(error.code) {
            return true
        }
    }
    static func withCapabilities(_ listing: [String: Any], _ capability: LocalVaultSyncCapabilities?) -> [String: Any] {
        var value = listing
        let local = listing["localOnly"] as? Bool == true && capability == nil
        let writableLocal = local && (listing["root"] as? String).map { FileManager.default.isWritableFile(atPath: $0) } == true
        value["fullAccess"] = capability?.fullAccess ?? local
        value["canCreateContent"] = capability?.canCreateContent ?? writableLocal
        value["writableFolders"] = capability?.writableFolders ?? []
        if let identities = capability?.folderIdentities {
            let localFolders = Set(listing["folders"] as? [String] ?? [])
            value["folderIdentities"] = identities.filter { localFolders.contains($0.relativePath) }
                .map { ["itemId": $0.itemId, "relativePath": $0.relativePath] }
        }
        value["items"] = (listing["items"] as? [[String: Any]] ?? []).map { row in
            var row = row
            row["canEditContent"] = (row["path"] as? String).map { capability?.canEdit(path: $0) ?? writableLocal } ?? false
            if let path = row["path"] as? String, let identity = capability?.pathIdentities?[path] {
                row["itemId"] = identity
            }
            return row
        }
        return value
    }

    private static func recoveryPayload(root: URL, params: [String: Any], folderSyncMoves: [[String: Any]], retainedConflicts: [LocalVaultDocumentStore.RecoveryEntry] = []) throws -> [String: Any] {
        let store = LocalVaultDocumentStore(root: root)
        let folderRenames = try store.folderRenameRecoveryList()
        if folderRenames.contains(where: { !$0.resolved }) {
            return ["folderSyncMoves": folderSyncMoves, "folderRenames": folderRenames.map(folderRenamePayload), "entries": [], "replacements": [], "assets": [], "truncated": false, "assetsTruncated": false,
                "warning": "Inspect the retained folder details before continuing recovery."]
        }
        let replacements = try store.replacementRecoveryList().filter { params["path"] == nil || $0.path == params["path"] as? String }
        let page = try store.recoveryList(path: params["path"] as? String, retainedConflicts: retainedConflicts)
        let assets = try store.recoveryAssets()
        return ["folderSyncMoves": folderSyncMoves, "folderRenames": folderRenames.map(folderRenamePayload), "entries": page.entries.map { ["id": $0.id, "path": $0.path, "kind": $0.kind, "savedAt": $0.savedAt, "hash": $0.hash] }, "truncated": page.truncated,
            "replacements": replacements.map { ["id": $0.id, "path": $0.path, "itemId": $0.itemId, "identityMode": $0.identityMode, "kind": $0.kind, "captured": $0.captured, "resolutionBlocked": ($0.resolutionBlocked as Any?) ?? NSNull(), "sourcePath": ($0.sourcePath as Any?) ?? NSNull(), "sourcePresent": ($0.sourcePresent as Any?) ?? NSNull(), "sourceHash": ($0.sourceHash as Any?) ?? NSNull(), "currentPresent": $0.currentPresent, "currentHash": ($0.currentHash as Any?) ?? NSNull(), "preparedHash": $0.preparedHash, "displacedHash": ($0.displacedHash as Any?) ?? NSNull(), "savedAt": $0.savedAt, "resolved": $0.resolved] as [String: Any] },
            "assets": assets.entries.map { ["id": $0.id, "filename": $0.filename, "byteLength": $0.byteLength, "hash": $0.hash, "savedAt": $0.savedAt, "entryPath": ($0.entryPath as Any?) ?? NSNull(), "itemPath": ($0.itemPath as Any?) ?? NSNull(), "provenanceError": ($0.provenanceError as Any?) ?? NSNull()] as [String: Any] }, "assetsTruncated": assets.truncated]
    }
    private func handleFolderSyncRecovery(id: String, method: String, params: [String: Any], root: URL) {
        let capturedConnection = connection, capturedAttachmentGeneration = watcherGeneration
        let account = credentials(), engine = connection?.collaborationEngine, capturedEpoch = pageBridge.epoch
        do {
            let request = try LocalVaultSyncRecoveryBridge.Request(method: method, params: params)
            guard let engine else { throw VaultBridgeError("The workspace connection is unavailable. Reconnect and inspect again.") }
            let queue = io
            let bridge = LocalVaultSyncRecoveryBridge(engine: engine, fileRecovery: { path, rowBytes, retainedConflicts in
                try await withCheckedThrowingContinuation { continuation in
                    queue.async {
                        do {
                            guard let rows = try JSONSerialization.jsonObject(with: rowBytes) as? [[String: Any]] else { throw CancellationError() }
                            let payload = try Self.recoveryPayload(root: root, params: path.map { ["path": $0] } ?? [:], folderSyncMoves: rows, retainedConflicts: retainedConflicts)
                            continuation.resume(returning: try JSONSerialization.data(withJSONObject: payload))
                        } catch { continuation.resume(throwing: error) }
                    }
                }
            })
            Task { @MainActor [weak self] in
                let check: @MainActor @Sendable () throws -> Void = { [weak self] in
                    guard let self, !self.shutDown, !self.rendererUnavailable, self.attachmentReady,
                          self.pageBridge.epoch == capturedEpoch, self.watcherGeneration == capturedAttachmentGeneration,
                          self.root == root, self.connection === capturedConnection,
                          self.connection?.collaborationEngine === engine,
                          let account, account.accountId != nil, let current = self.credentials(),
                          account.sameAccount(as: current) else { throw CancellationError() }
                }
                do {
                    let bytes = try await bridge.perform(request, authority: .init(root: root, check: check))
                    guard let payload = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw CancellationError() }
                    if request.changesRecovery { capturedConnection?.schedule() }
                    self?.reply(id, result: .success(payload))
                } catch {
                    // An obsolete page must never send a reply into its replacement.
                    guard self?.pageBridge.epoch == capturedEpoch else { return }
                    self?.reply(id, result: .failure(error))
                }
            }
        } catch { reply(id, result: .failure(error)) }
    }

    private static func folderRenamePayload(_ entry: FolderRenameRecoveryEntry) -> [String: Any] {
        ["id": entry.id, "fromPath": entry.fromPath, "toPath": entry.toPath, "expectedIdentity": entry.expectedIdentity,
         "from": ["present": entry.from.present, "identity": (entry.from.identity as Any?) ?? NSNull()] as [String: Any],
         "to": ["present": entry.to.present, "identity": (entry.to.identity as Any?) ?? NSNull()] as [String: Any],
         "inspection": entry.inspection, "summary": entry.summary,
         "resolutionBlocked": (entry.resolutionBlocked as Any?) ?? NSNull(), "resolved": entry.resolved]
    }

    private static func payload(_ document: LocalVaultDocumentStore.Document) -> [String: Any] {
        let contents = document.contents
        return ["path": document.path, "hash": document.hash, "markdown": contents.markdown,
            "documentJSON": contents.documentJSON as Any? ?? NSNull(),
            "templateJSON": contents.templateJSON as Any? ?? NSNull(),
            "templateAuthoringSourceJSON": contents.templateAuthoringSourceJSON as Any? ?? NSNull(),
            "projectionJSON": contents.projectionJSON as Any? ?? NSNull(),
            "assets": contents.assets.map { ["filename": $0.filename,
                "contentType": $0.contentType ?? "application/octet-stream", "data": $0.data.base64EncodedString(),
                "remoteURL": $0.remoteURL ?? "assets/\($0.filename)"] }]
    }
    static func preview(_ document: LocalVaultDocumentStore.Document, metadataOnly: Bool = false) throws -> [String: Any] {
        let contents = document.contents
        let snapshot = contents.documentJSON.flatMap {
            (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any]
        }
        let content = (snapshot?["schemaVersion"] as? Int) == 1
            ? snapshot?["content"] as? [String: Any] : nil
        // text.md can be edited outside the app without updating document.json.
        let markdown = TextTextMarkdownPreviewRenderer.parse(contents.markdown)
        func bounded(_ value: String, to count: Int) -> String {
            let text = value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
            // A single grapheme can contain arbitrarily many combining scalars.
            let byteBounded = String(decoding: text.utf8.prefix(8_192), as: UTF8.self)
            return String(byteBounded.prefix(count))
        }
        func rawBounded(_ value: String, to count: Int) -> String {
            String(String(decoding: value.utf8.prefix(8192), as: UTF8.self).prefix(count))
        }
        let title = markdown.frontMatter["title"] ?? content?["title"] as? String
            ?? URL(fileURLWithPath: document.path).deletingPathExtension().lastPathComponent
        var result: [String: Any] = ["title": rawBounded(title, to: 240),
                                   "excerpt": bounded(markdown.body, to: 400)]
        if let publishedAt = document.publishedAt { result["publishedAt"] = publishedAt }
        if !metadataOnly { result["cardBody"] = rawBounded(markdown.body, to: 1200) }
        var fields: [String: Any] = [:]
        for (key, value) in (content?["fields"] as? [String: Any] ?? [:]).sorted(by: { $0.key < $1.key }).prefix(64) where key.utf8.count <= 120 {
            if let text = value as? String { fields[key] = rawBounded(text, to: 2048) }
            else if value is NSNumber || value is NSNull { fields[key] = value }
        }
        let originalFields = content?["fields"] as? [String: Any] ?? [:]
        var incomplete: [String] = []
        if title != result["title"] as? String { incomplete.append("title") }
        if markdown.body != result["excerpt"] as? String { incomplete.append("body") }
        for (key, value) in originalFields.sorted(by: { $0.key < $1.key }) {
            let changed: Bool
            if let text = value as? String { changed = fields[key] as? String != text }
            else { changed = fields[key] == nil }
            if changed { incomplete.append("content.fields." + key) }
            if incomplete.count > 2048 { break }
        }
        let storedTags = content?["tags"] as? [String] ?? []
        let originalTags = markdown.frontMatter["tags"] == nil ? storedTags : TextTextProjectionBaseline.previewTags(
            markdown: contents.markdown, documentJSON: contents.documentJSON, projectionJSON: contents.projectionJSON,
            storedTags: storedTags)
        let tags = originalTags.prefix(100).map { rawBounded($0, to: 120) }.filter { !$0.isEmpty }
        if tags != originalTags { incomplete.append("tags") }
        let originalSubtitle = content?["subtitle"] as? String
        let subtitle = originalSubtitle.map { rawBounded($0, to: 300) }
        if subtitle != originalSubtitle { incomplete.append("subtitle") }
        result["incompleteFields"] = incomplete.count > 2048 ? ["*"] : incomplete
        if !incomplete.isEmpty { result["metadataTruncated"] = true }
        var projectedContent: [String: Any] = ["title": result["title"]!, "body": result["excerpt"]!, "fields": fields, "tags": tags, "assets": []]
        if let subtitle { projectedContent["subtitle"] = subtitle }
        var projectedTemplate: [String: Any] = ["id": "texttext.note", "version": 1]
        if let presentation = snapshot?["presentation"] as? [String: Any],
           let reference = presentation["template"] as? [String: Any],
           let id = reference["id"] as? String, id.range(of: "^[a-z][a-z0-9.-]{2,159}$", options: .regularExpression) != nil,
           let version = reference["version"] as? Int, version > 0 {
            projectedTemplate = ["id": id, "version": version]
        }
        result["document"] = ["schemaVersion": 1,
            "content": projectedContent,
            "presentation": ["template": projectedTemplate, "theme": [:]] as [String: Any]] as [String: Any]
        if let fields = content?["fields"] as? [String: Any],
           let raw = fields["sourceUrl"] as? String, raw.utf8.count <= 4096,
           let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
           url.host != nil, url.user == nil, url.password == nil {
            result["sourceURL"] = raw
        }
        if let assets = content?["assets"] as? [[String: Any]],
           let first = assets.first(where: {
               ($0["kind"] as? String) == "image" &&
               ($0["src"] as? String) == (originalFields["texttextFeaturedImage"] as? String) &&
               ((($0["src"] as? String).map { markdown.body.contains($0) } ?? false) ||
                ($0["src"] as? String) == (originalFields["cover"] as? String))
           }) ?? assets.first(where: { ($0["kind"] as? String) == "image" }) {
            func embedded(_ reference: String?) -> TextTextTextBundleAsset? {
                guard let reference else { return nil }
                return contents.assets.first {
                    reference == "assets/\($0.filename)" || reference == $0.remoteURL
                }
            }
            // Resolve only bytes carried inside the package, including a poster
            // whose canonical URL happens to be remote. Never fetch that URL.
            let asset = embedded(first["poster"] as? String) ?? embedded(first["src"] as? String)
            if let asset, let image = previewImage(asset.data) { result["image"] = image }
            if assets.filter({ ($0["kind"] as? String) == "image" }).count > 1 {
                var images: [[String: String]] = []
                for entry in assets.filter({ ($0["kind"] as? String) == "image" }).prefix(8) {
                    let source = embedded(entry["poster"] as? String) ?? embedded(entry["src"] as? String)
                    if let source, let image = previewImage(source.data, maximumPixelSize: 280) { images.append(image) }
                }
                if images.count > 1 { result["images"] = images }
            }
        }
        try fitPreviewImages(&result)
        return result
    }
    static func fitPreviewImages(_ result: inout [String: Any], byteLimit: Int = 512 * 1024) throws {
        while try JSONSerialization.data(withJSONObject: result).count > byteLimit,
              let images = result["images"] as? [[String: String]], !images.isEmpty {
            // Keep the primary thumbnail when a multi-image pack exceeds the
            // bridge budget, and retain as many grid tiles as will fit.
            if images.count <= 2 { result.removeValue(forKey: "images") }
            else { result["images"] = Array(images.dropLast()) }
        }
        if try JSONSerialization.data(withJSONObject: result).count > byteLimit {
            result.removeValue(forKey: "image")
        }
    }
    private static func previewImage(_ data: Data, maximumPixelSize: Int = 480) -> [String: String]? {
        guard let source = CGImageSourceCreateWithData(data as CFData,
                [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0, width <= 16_000_000 / height,
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maximumPixelSize,
                kCGImageSourceShouldCacheImmediately: true,
              ] as CFDictionary) else { return nil }
        let encoded = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, thumbnail,
            [kCGImageDestinationLossyCompressionQuality: 0.75] as CFDictionary)
        guard CGImageDestinationFinalize(destination), encoded.length <= 300 * 1024 else { return nil }
        return ["data": (encoded as Data).base64EncodedString(), "contentType": "image/jpeg"]
    }
    private func reply(_ id: String, result: Result<[String: Any], Error>, current: [String: Any]? = nil) {
        switch result {
        case .success(let value): emit("texttext:vault-reply", value: ["id": id, "result": value])
        case .failure(let error):
            let conflict = (error as? LocalVaultDocumentStore.Failure).map { if case .changed = $0 { return true }; return false } ?? false
            var detail: [String: Any] = ["code": conflict ? "conflict" : "file-error", "message": error.localizedDescription]
            if let current { detail["current"] = current }
            emit("texttext:vault-reply", value: ["id": id, "error": detail])
        }
    }
    private func startNativeOperation(_ id: String) {
        emit("texttext:vault-operation-start", value: ["id": id])
    }
    private func beginNativePicker(_ id: String) {
        emit("texttext:vault-picker-open", value: ["id": id])
    }
    private func emit(_ event: String, value: [String: Any]) {
        guard let value = pageBridge.event(event, value: value),
              let data = try? JSONSerialization.data(withJSONObject: value), let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('\(event)',{detail:\(json)}))", completionHandler: nil)
    }
    /// Where a vault navigation goes. Anchor clicks with a `download` attribute
    /// (the recovery JSON the editor builds from a blob URL) become WKDownloads
    /// instead of being cancelled; the vault entry loads; web links open in the
    /// browser; everything else is refused.
    enum NavigationDecision: Equatable { case allow, download, openExternally(URL), cancel }
    static func navigationDecision(url: URL?, shouldPerformDownload: Bool, entry: URL) -> NavigationDecision {
        if shouldPerformDownload { return .download }
        guard let url else { return .cancel }
        if url.standardizedFileURL == entry.standardizedFileURL { return .allow }
        if ["http", "https", "mailto"].contains(url.scheme ?? "") { return .openExternally(url) }
        return .cancel
    }
    /// The save-panel name for a download: the last path component only, never empty.
    static func downloadFileName(suggested: String) -> String {
        let name = (suggested as NSString).lastPathComponent
        return name.isEmpty || name == "." || name == ".." ? "TextText download" : name
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        switch Self.navigationDecision(url: action.request.url, shouldPerformDownload: action.shouldPerformDownload, entry: entry) {
        case .allow: decisionHandler(.allow)
        case .download: decisionHandler(.download)
        case .openExternally(let url): NSWorkspace.shared.open(url); decisionHandler(.cancel)
        case .cancel: decisionHandler(.cancel)
        }
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = Self.downloadFileName(suggested: suggestedFilename)
        let finish: (NSApplication.ModalResponse) -> Void = { answer in
            // WebKit refuses to overwrite; an existing file is reported as a failure instead of replaced.
            guard answer == .OK, let destination = panel.url, !FileManager.default.fileExists(atPath: destination.path) else {
                completionHandler(nil); return
            }
            completionHandler(destination)
        }
        if let window { panel.beginSheetModal(for: window, completionHandler: finish) } else { panel.begin(completionHandler: finish) }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let alert = NSAlert()
        alert.messageText = "The download could not be saved."
        alert.informativeText = error.localizedDescription
        if let window {
            BlockingErrorLog.showSheet(alert, on: window, operation: "save-workspace-download", reason: "download-failed", error: error)
        } else {
            BlockingErrorLog.showModal(alert, operation: "save-workspace-download", reason: "download-failed", error: error)
        }
    }
}

@MainActor
private final class PooledWindowAttachment {
    let lease: WorkspaceConnectionLease
    private var retiredRelays: [Task<Void, Never>] = []
    private var retirement: Task<Void, Never>?
    var collaboration: LocalVaultCollaboration? {
        willSet {
            if let previous = collaboration, previous !== newValue {
                retiredRelays.append(Task { @MainActor in await previous.retireAndWait() })
            }
        }
    }
    init(lease: WorkspaceConnectionLease) { self.lease = lease }
    func retireAndWait() async {
        if let retirement { await retirement.value; return }
        collaboration = nil
        let pending = retiredRelays
        let task = Task { @MainActor in for task in pending { await task.value } }
        retirement = task
        await task.value
    }
}

private struct VaultBridgeError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
private final class VaultMessageProxy: NSObject, WKScriptMessageHandler {
    weak var owner: LocalVaultWindowController?
    init(_ owner: LocalVaultWindowController) { self.owner = owner }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.userContentController(controller, didReceive: message)
    }
}
