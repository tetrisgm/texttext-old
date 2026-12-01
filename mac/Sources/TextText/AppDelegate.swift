import AppKit
import Carbon.HIToolbox
import CoreSpotlight
import FileProvider
import ServiceManagement
import TextTextFileProviderKit
import TextTextShareCore
import TextTextSpotlight
import TextTextWorkspaceCore

/// Regular Dock app + a menu-bar status item (menu rebuilt on open, the
/// partyparty shape; SwiftUI MenuBarExtra is deliberately avoided). The app
/// keeps the File Provider workspace and web app available from one process.
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate,
    NSMenuItemValidation
{
    private static let productionBundleIdentifier = "app.texttext.mac"
    private static let moveToApplicationsRelaunchArgument = "--texttext-moved-to-applications"
    private static let duplicateInstanceRecheckDelay: TimeInterval = 0.5
    // Bumped 10 -> 11 to rebuild the File Provider replica once more, converting
    // posts to `.textpack` (a single zipped textbundle) - the owner's create
    // format. A .textpack is one leaf file, so it keeps the phantom-free guarantee
    // of the interim flat `.md` (name and content are one node) while bundling
    // assets and importing into Bear/Ulysses. (9->10 was the flat `.md` step.) The
    // rebuild waits for zero pending local edits, so no in-flight edit is stranded.
    // 11 -> 12: refill leaf .textpack files that materialized as 0 bytes (a leaf
    // must advertise documentSize; see TextTextItem).
    static let fileProviderSchemaVersion = 13
    private static let fileProviderSchemaVersionKey = "TextTextFileProviderSchemaVersion"
    // Set once we have applied the launch-at-login default, so turning it off
    // in the menu is never overridden by the default on a later launch.
    private static let loginItemDefaultAppliedKey = "TextTextLoginItemDefaultApplied"

    private let store: StateStore
    private let canonicalFinderDomain = CanonicalFinderDomainController()
    override convenience init() { self.init(store: StateStore()) }
    init(store: StateStore, localVaultWindow: LocalVaultWindowController? = nil) {
        self.store = store
        self.authSession = AuthSessionController(store: store)
        self.linkController = LinkController(store: store)
        #if TEXTTEXT_STORE
        self.nativeAppleSignIn = NativeAppleSignInController(store: store)
        #endif
        self.localVaultWindow = localVaultWindow
        super.init()
        configureSignInControllers()
    }
    private var changeListener: ChangeListener?
    private var captureAgent: CaptureAgent?
    private let linkController: LinkController
    private let authSession: AuthSessionController
    #if TEXTTEXT_STORE
    private let nativeAppleSignIn: NativeAppleSignInController
    #endif
    private var updater: Updater?          // created AFTER the move check; Sparkle must
                                           // never download into a translocated/Downloads copy
    private var statusItem: NSStatusItem?
    private var statusWindow: StatusWindowController?
    private var primaryWebWindow: WebAppWindowController?
    private var localVaultWindow: LocalVaultWindowController?
    private var terminationPending = false
    private var accountGateWindow: AccountGateWindowController?
    private var additionalWebWindows: [WebAppWindowController] = []
    private var webWindow: WebAppWindowController? {
        get {
            if let controller = NSApp.keyWindow?.windowController as? WebAppWindowController { return controller }
            return primaryWebWindow
        }
        set { primaryWebWindow = newValue }
    }
    private let nativeMenu = NativeWorkspaceMenu()
    private var sharingServicePicker: NSSharingServicePicker?
    private var quickCaptureController: QuickCaptureController?
    private var quickCaptureRecoveryController: QuickCaptureRecoveryController?
    private var quickCaptureFeedback: QuickCaptureFeedback = .ready
    private var quickCaptureHotKey: GlobalHotKey?
    private var quickBookmarkHotKey: GlobalHotKey?
    private var toggleWindowHotKey: GlobalHotKey?
    private var clipboardCaptureHotKey: GlobalHotKey?
    private var quickCaptureOutbox: QuickCaptureOutbox?
    private var quickCaptureRetry: DispatchWorkItem?
    private let quickCaptureQueue = DispatchQueue(
        label: "app.texttext.quick-capture", qos: .userInitiated)
    private let openFileQueue = DispatchQueue(
        label: "com.example.texttext.mac.open-files", qos: .userInitiated)
    private var pendingExternalImports: [PendingExternalImport] = []
    // Spotlight state is owned by spotlightQueue exclusively; the main
    // thread only ever schedules work onto it.
    private var spotlightIndexer: WorkspaceSpotlightIndexer?
    private var spotlightWatcher: WorkspaceFolderWatcher?
    private var spotlightIndexRootPath: String?
    private var spotlightIndexedIds = Set<String>()
    private var spotlightIndexedSignatures: [String: String] = [:]
    // Spotlight indexes from the server manifest (the mount's .textpack bodies are
    // zipped and carry no textTextId). Cache per-folder etags + items so an unchanged
    // folder is a cheap 304. Failed refreshes clear this access evidence.
    private var spotlightFolderETags: [String: String] = [:]
    private var spotlightManifestCache: [String: [ManifestItem]] = [:]
    private let spotlightQueue = DispatchQueue(label: "com.example.texttext.mac.spotlight", qos: .utility)
    private var spotlightDebounce: DispatchWorkItem?
    private var shareInboxWatcher: WorkspaceFolderWatcher?
    private var shareContainerAppearanceWatcher: WorkspaceFolderWatcher?
    private var shareInboxDebounce: DispatchWorkItem?
    private let shareInboxQueue = DispatchQueue(label: "com.example.texttext.mac.share-inbox", qos: .utility)
    private var activityLog: [String] = []
    private var wasBusy = false
    // The workspace window is warmed at launch but revealed only once, when
    // the app first becomes active. A login launch stays in the background, so
    // its window waits warm and hidden until the person summons it.
    private var hasRevealedInitialWindow = false
    // The one File Provider domain registered for the signed-in workspace, if any.
    private var registeredFileProviderDomain: NSFileProviderDomain?
    // Launch Services can deliver setup links and files before the app has
    // configured its device state and windows. Nil means startup finished.
    private(set) var pendingLaunchURLBatches: [[URL]]? = []
    private var pendingItemLinks = PendingTextTextItemLinks()
    private let fileProviderStatusMonitor = FileProviderStatusMonitor()
    // Main-thread generations for remote workspace metadata refreshes. A slower
    // older response may fill the cache after a newer request fails, but may not
    // overwrite a newer response that already landed.
    private var workspaceMetadataRefreshGeneration: UInt64 = 0
    private var workspaceMetadataAppliedGeneration: UInt64 = 0
    private var healthReporter: AppHealthReporter?
    private var fileProviderUserVisibleURL: URL?
    private var fileProviderDomainEpoch = 0
    private var fileProviderDesiredIdentity: String?
    private var fileProviderReconcileIdentity: String?
    private var fileProviderRemovalInFlight = false
    private var fileProviderRetry: DispatchWorkItem?
    private var fileProviderSchemaRepairRetry: DispatchWorkItem?
    private var fileProviderSchemaRepairInFlight = false
    private var fileProviderSchemaPendingEnumeration:
        (any FileProviderPendingEnumeration)?
    private var materializationEpoch = 0
    private var materializationRetry: DispatchWorkItem?
    private var isMaterializing = false
    /// What the walk still owes, for the campaign that is running. A new
    /// campaign always starts a fresh walk from the root, the way the walk this
    /// replaced did on every trigger, so a folder that was deleted or renamed
    /// stops being discovered and files added since the last campaign are
    /// found. The position is only worth keeping between the retries of one
    /// campaign.
    private var materializationCursor: MaterializationCursor?
    private var materializationCancellation: MaterializationCancellation?
    private let launchedAt = Date()
    /// How long after launch the walk stays out of the way.
    ///
    /// Launch is the one time this must yield. The web view's first load is
    /// several serialized round trips on a slow link, and a walk beside it
    /// competes for the same link: bounding the walk cut it from over five
    /// minutes to under one, and that alone moved a cold launch from a 2.8 s
    /// median to 4.2 s, because the walk went from too slow to issue requests
    /// to fast enough to saturate. Nothing waits on materialization, so it can
    /// wait for the window. Ten seconds clears a measured first paint with
    /// room to spare.
    private static let materializationLaunchHold: TimeInterval = 10

    // MARK: Lifecycle

    private var installationPolicy: AppInstallationPolicy {
        AppInstallationPolicy(
            bundleURL: Bundle.main.bundleURL,
            homeDirectory: FileManager.default.homeDirectoryForCurrentUser,
            environment: ProcessInfo.processInfo.environment,
            usesLoopbackServer: StateStore.configuredLocalOrigin() != nil
        )
    }

    private func configureSignInControllers() {
        // The File Provider mount is the only document sync path. Sign-in
        // seeds and registers the domain; the extension owns file operations,
        // and remote changes re-materialize the mount.

        linkController.onChange = { [weak self] in self?.refreshUI() }
        linkController.onActivity = { [weak self] message in self?.appendActivity(message) }
        linkController.onLinked = { [weak self] credentials in
            self?.handleSignedIn(credentials)
        }

        // The sheet is how a person signs in; LinkController stays for the CLI
        // and anything headless, where a device code is the right answer.
        authSession.onChange = { [weak self] in
            guard let self else { return }
            self.accountGateWindow?.setSignInState(self.authSession.state)
            if case .failed = self.authSession.state, self.accountGateWindow == nil { self.showStatusWindow() }
            else { self.refreshUI() }
        }
        authSession.onActivity = { [weak self] message in self?.appendActivity(message) }
        authSession.onLinked = { [weak self] credentials in
            self?.handleSignedIn(credentials)
        }
        #if TEXTTEXT_STORE
        nativeAppleSignIn.onChange = { [weak self] in
            guard let self else { return }
            if case .failed = self.nativeAppleSignIn.state { self.showStatusWindow() }
            else { self.refreshUI() }
        }
        nativeAppleSignIn.onActivity = { [weak self] message in self?.appendActivity(message) }
        nativeAppleSignIn.onLinked = { [weak self] credentials in self?.handleSignedIn(credentials) }
        #endif
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Before ANYTHING: offer to relocate to /Applications. Running from
        // ~/Downloads breaks Sparkle updates and triggers Gatekeeper
        // app-translocation; one click here fixes both (the LetsMove pattern).
        //
        // Not in the Store edition. The store installs to /Applications itself,
        // so the prompt can never be right, and the move copies the bundle and
        // spawns /usr/bin/xattr to strip com.apple.quarantine: two things a
        // sandboxed app cannot do and a reviewer should never be shown.
        #if !TEXTTEXT_STORE
        if moveToApplicationsIfNeeded() { return } // relaunching from the new home
        #endif

        if terminateIfAnotherInstanceIsAlreadyRunning() { return }

        LocalVaultDeviceState.configure(base: store.deviceStateBaseDir)

        WebAppWindowController.configureURLCacheForStartup()

        // The first network request is the launch's critical path; everything
        // else in this method can wait the few milliseconds it takes to start
        // it. Warming here rather than after the updater, menu, and
        // controllers puts the workspace request on the wire first.
        //
        // A user launch reveals the window as soon as the app becomes active
        // (right away when someone opens it); a login launch stays in the
        // background, so its window waits warm and hidden until the person
        // presses the summon shortcut. Either way the web content is already
        // loading, so the first time the window appears it is not a cold
        // start.
        warmMainWindow()

        installationPolicy.linkBundledCLIIfNeeded()

        // Only when the build carries a real feed + key; otherwise the
        // updater stays dormant and invisible (no Sparkle, no launch alert).
        if Updater.isConfigured {
            updater = Updater(isBusy: { [weak self] in
                self?.fileProviderStatusMonitor.snapshot.severity == .working })
        }
        let mainMenu = buildMainMenu(legacy: usesLegacyWorkspace)
        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = mainMenu.item(withTitle: "Window")?.submenu
        if localVaultWindow == nil && accountGateWindow == nil { nativeMenu.install(on: NSApp.mainMenu!) }
        nativeMenu.requestState = { [weak self] in self?.webWindow?.requestNativeMenuState() }
        nativeMenu.invoke = { [weak self] id in self?.webWindow?.runNativeMenuCommand(id) }
        nativeMenu.isWorkspaceKey = { [weak self] in self?.webWindow?.window?.isKeyWindow == true }
        if let window = webWindow { configureNativeWindow(window) }

        applyLoginItemDefaultIfNeeded()
        if NSApp.isActive {
            showMainWindow()
        }

        setupStatusItem()
        // The Share extension's durable inbox belongs to every app window mode.
        // A file-based workspace must still drain captures, and signed-out
        // startup keeps them queued until handleSignedIn retries the drain.
        configureShareInbox()
        // Warm account.json for a returning user so the File Provider domain can
        // register on launch. Best effort and file-free.
        if localVaultWindow != nil {
            refreshLegacyAccountIdentityIfNeeded()
            refreshCanonicalFinderDomain()
        } else if accountGateWindow != nil, canonicalFinderAllowed {
            canonicalFinderDomain.suspend()
        }
        if usesLegacyWorkspace {
            configureQuickCapture()
            seedCachedWorkspaceIfNeeded()
            configureSpotlightIndexing()
            syncFileProviderDomain()

            let agent = CaptureAgent(store: store)
            agent.onActivity = { [weak self] message in self?.appendActivity(message) }
            let listener = ChangeListener(store: store)
            listener.onRemoteChange = { [weak self] in
                guard let self, self.usesLegacyWorkspace else { return }
                self.captureAgent?.poke()
                self.refreshWorkspaceMetadataAfterRemoteChange()
            }
            captureAgent = agent
            changeListener = listener
            listener.start()
            agent.start()
        }

        fileProviderStatusMonitor.onChange = { [weak self] snapshot in
            guard let self else { return }
            // The mount is the sole writer, so its status drives what the engine's
            // onStateChange used to: let a Sparkle update deferred mid-sync surface
            // once sync settles, and reindex Spotlight after content lands.
            let busy = snapshot.severity == .working
            if self.wasBusy && !busy {
                self.updater?.busyDidEnd()
                self.scheduleSpotlightReindex()
            }
            self.wasBusy = busy
            self.refreshUI()
        }
        let canonicalFinder = LocalVaultWindowController.entryURL != nil
        healthReporter = AppHealthReporter(
            stateStore: store,
            syncRootProvider: { [weak self] in
                guard let self else { return nil }
                if canonicalFinder {
                    if Thread.isMainThread { return self.canonicalFinderDomain.healthRoot }
                    return DispatchQueue.main.sync { self.canonicalFinderDomain.healthRoot }
                }
                return self.fileProviderUserVisibleURL
            },
            finderStatusProvider: { [weak self] in
                guard let self else { return .unavailable }
                if Thread.isMainThread {
                    return canonicalFinder ? self.canonicalFinderDomain.healthSnapshot : self.fileProviderStatusMonitor.snapshot
                }
                return DispatchQueue.main.sync {
                    canonicalFinder ? self.canonicalFinderDomain.healthSnapshot : self.fileProviderStatusMonitor.snapshot
                }
            },
            fileProviderDomainEnabledProvider: { [weak self] in
                guard let self else { return nil }
                if Thread.isMainThread {
                    return canonicalFinder ? self.canonicalFinderDomain.healthDomainEnabled : self.registeredFileProviderDomain?.userEnabled
                }
                return DispatchQueue.main.sync {
                    canonicalFinder ? self.canonicalFinderDomain.healthDomainEnabled : self.registeredFileProviderDomain?.userEnabled
                }
            },
            canonicalFinder: canonicalFinder)
        if localVaultWindow == nil { healthReporter?.start() }

        let workspaceCenter = NSWorkspace.shared.notificationCenter
        workspaceCenter.addObserver(
            self, selector: #selector(systemDidResume(_:)),
            name: NSWorkspace.didWakeNotification, object: nil)
        workspaceCenter.addObserver(
            self, selector: #selector(systemDidResume(_:)),
            name: NSWorkspace.sessionDidBecomeActiveNotification, object: nil)

        let pendingURLs = pendingLaunchURLBatches ?? []
        pendingLaunchURLBatches = nil
        for urls in pendingURLs { handleOpenURLs(urls) }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if pendingLaunchURLBatches != nil {
            pendingLaunchURLBatches?.append(urls)
            return
        }
        handleOpenURLs(urls)
    }

    private func handleOpenURLs(_ urls: [URL]) {
        for url in urls where url.scheme == "texttext-app" {
#if !TEXTTEXT_STORE
            if AuthSessionController.isCodexSetupURL(url) {
                if store.loadCredentials() == nil { signIn(preferNativeApple: false) }
                continue
            }
#endif
            openTextTextItemURL(url)
        }
        let fileURLs = urls.filter { $0.scheme != "texttext-app" }
        guard !fileURLs.isEmpty else { return }
        // The legacy syncRoot()/kind() classification is gone: with the File
        // Provider as the sole writer, every managed file lives in the mount, so
        // ask the system which items it owns. openExternalOrFileProviderItem
        // routes TextText items to the managed opener and everything else to
        // external import.
        let urlDrops = fileURLs.filter { !$0.isFileURL && NativeItemDrop.accepts($0) }
        if let localVaultWindow { for url in urlDrops { localVaultWindow.captureURL(url) } }
        else if !urlDrops.isEmpty { importDroppedURLs(urlDrops) }
        for url in fileURLs where url.isFileURL || !NativeItemDrop.accepts(url) {
            guard OpenFileHandler.isSupported(url) else {
                appendActivity("Could not open \(url.lastPathComponent): unsupported file type")
                continue
            }
            openExternalOrFileProviderItem(url)
        }
    }

    private func openExternalOrFileProviderItem(_ url: URL) {
        if !usesLegacyWorkspace {
            if let localVaultWindow, localVaultWindow.openFile(url) { return }
            let account = externalImportAccount
            let root = localVaultWindow?.externalImportRoot
            NSFileProviderManager.getIdentifierForUserVisibleFile(at: url) { [weak self] identifier, domain, _ in
                DispatchQueue.main.async {
                    guard let self else { return }
                    if let scope = domain?.rawValue, scope.hasPrefix(CanonicalFinderWorkspace.domainPrefix) {
                        guard let identifier, case let .file(handle, itemId)? = TextTextItemIdentifier(rawValue: identifier.rawValue),
                              handle == scope, let workspaceId = self.canonicalFinderDomain.workspaceId(for: scope),
                              self.localVaultWindow?.openMirroredFile(itemId: itemId, workspaceId: workspaceId) == true else {
                            self.appendActivity("Open the matching TextText workspace and wait for the file to sync.")
                            self.showMainWindow()
                            return
                        }
                    } else if domain?.rawValue == Self.fileProviderDomainId {
                        self.resolveAndOpenManagedFile(url, fileProviderIdentifier: identifier?.rawValue)
                    } else if OpenFileHandler.isTextTextFileProviderItem(identifier?.rawValue) {
                        self.appendActivity("Open the matching TextText workspace and wait for the file to sync.")
                        self.showMainWindow()
                    } else if OpenFileHandler.isPlainTextSource(url) {
                        self.prepareExternalImport(url, account: account, root: root)
                    } else {
                        self.appendActivity("Open the folder containing this TextText file, or choose Import file in your workspace to keep a copy.")
                        self.showMainWindow()
                    }
                }
            }
            return
        }
        NSFileProviderManager.getIdentifierForUserVisibleFile(at: url) {
            [weak self] identifier, domainIdentifier, _ in
            guard let self else { return }
            let belongsToTextText = OpenFileHandler.isTextTextFileProviderItem(identifier?.rawValue)
                || domainIdentifier?.rawValue == Self.fileProviderDomainId
            if belongsToTextText {
                self.resolveAndOpenManagedFile(
                    url, fileProviderIdentifier: identifier?.rawValue)
            } else {
                self.appendActivity("The file editor is unavailable. Open the original file again after restoring the app.")
            }
        }
    }

    private func resolveAndOpenManagedFile(
        _ url: URL,
        fileProviderIdentifier: String? = nil,
        openMode: TextTextItemOpenMode? = nil
    ) {
        let fallbackHandle = store.cachedWorkspace()?.blog.handle
        openFileQueue.async { [weak self] in
            guard let self else { return }
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            let target = OpenFileHandler.managedTarget(
                for: url,
                fallbackHandle: fallbackHandle,
                fileProviderIdentifier: fileProviderIdentifier
            )
            DispatchQueue.main.async {
                guard let target else {
                    self.appendActivity(
                        "Could not match \(url.lastPathComponent) to a TextText item")
                    self.showMainWindow()
                    return
                }
                self.openInMainWindow(target, mode: openMode)
            }
        }
    }

    private func prepareExternalImport(_ url: URL, account: LocalVaultAccountCredential?, root: URL?) {
        openFileQueue.async { [weak self] in
            guard let self else { return }
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            do {
                let item = try OpenFileHandler.externalPlainTextImport(for: url)
                DispatchQueue.main.async { self.enqueueExternalImport(item, account: account, root: root) }
            } catch {
                DispatchQueue.main.async {
                    self.appendActivity(
                        "Could not import \(url.lastPathComponent): \(error.localizedDescription)")
                    self.showMainWindow()
                }
            }
        }
    }

    private var externalImportAccount: LocalVaultAccountCredential? {
        guard let credentials = store.loadCredentials() else { return nil }
        return LocalVaultAccountCredential(origin: resolveServerOrigin(credentials: credentials),
            token: credentials.token, accountId: credentials.accountId)
    }

    private func enqueueExternalImport(_ item: ExternalNoteImport, account: LocalVaultAccountCredential?, root: URL?) {
        let bytes = pendingExternalImports.reduce(item.body.utf8.count) { $0 + $1.item.body.utf8.count }
        guard pendingExternalImports.count < 32, bytes <= OpenFileHandler.maximumPendingImportBytes else {
            appendActivity("The import queue is full. Open the original file again after filing the pending imports.")
            return
        }
        pendingExternalImports.append(PendingExternalImport(item: item, account: account, root: root))
        showMainWindow()
        if localVaultWindow?.externalImportRoot == nil {
            appendActivity("Open a workspace folder to file the pending import.")
        }
        drainPendingExternalImports()
    }

    private func openInMainWindow(
        _ target: TextTextItemOpenTarget,
        mode: TextTextItemOpenMode? = nil
    ) {
        showMainWindow(path: target.appPath(mode: mode))
    }

    func application(
        _ application: NSApplication,
        continue userActivity: NSUserActivity,
        restorationHandler: @escaping ([any NSUserActivityRestoring]) -> Void
    ) -> Bool {
        guard userActivity.activityType == CSSearchableItemActionType,
              let id = userActivity.userInfo?[CSSearchableItemActivityIdentifier] as? String else {
            return false
        }
        openTextTextItem(id: id)
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let localVaultWindow else { return .terminateNow }
        if terminationPending { return .terminateLater }
        terminationPending = true
        Task { @MainActor [weak self, weak localVaultWindow] in
            guard let self, let localVaultWindow else {
                sender.reply(toApplicationShouldTerminate: false)
                return
            }
            localVaultWindow.flushForTermination { [weak self, weak localVaultWindow] saved in
                self?.terminationPending = false
                sender.reply(toApplicationShouldTerminate: saved)
                if !saved { localVaultWindow?.presentSaveFailure() }
            }
        }
        return .terminateLater
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }

    func applicationWillTerminate(_ notification: Notification) {
        primaryWebWindow?.stopAgentForApplicationExit()
        for window in additionalWebWindows { window.stopAgentForApplicationExit() }
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        changeListener?.stop()
        materializationRetry?.cancel()
        fileProviderRetry?.cancel()
        quickCaptureRetry?.cancel()
        quickCaptureHotKey?.unregister()
        quickBookmarkHotKey?.unregister()
        toggleWindowHotKey?.unregister()
        clipboardCaptureHotKey?.unregister()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { showMainWindow() }
        return true
    }

    @discardableResult
    private func terminateIfAnotherInstanceIsAlreadyRunning() -> Bool {
        if ProcessInfo.processInfo.arguments.contains(Self.moveToApplicationsRelaunchArgument) {
            return false
        }
        guard let runningInstance = runningInstanceForSingleInstanceGuard() else { return false }
        activateRunningInstance(runningInstance)

        Thread.sleep(forTimeInterval: Self.duplicateInstanceRecheckDelay)
        guard let confirmedInstance = runningInstanceForSingleInstanceGuard() else { return false }
        activateRunningInstance(confirmedInstance)
        NSApp.terminate(nil)
        return true
    }

    private func runningInstanceForSingleInstanceGuard() -> NSRunningApplication? {
        guard let bundleIdentifier = Bundle.main.bundleIdentifier
                ?? (Bundle.main.bundleURL.path.hasSuffix(".app") ? Self.productionBundleIdentifier : nil) else {
            return nil
        }
        let current = NSRunningApplication.current
        let currentProcessIdentifier = current.processIdentifier
        let currentLaunchDate = current.launchDate

        return NSRunningApplication
            .runningApplications(withBundleIdentifier: bundleIdentifier)
            .filter { app in
                app.processIdentifier != currentProcessIdentifier
                    && !app.isTerminated
                    && wasLaunchedBeforeCurrent(app,
                                                currentLaunchDate: currentLaunchDate,
                                                currentProcessIdentifier: currentProcessIdentifier)
            }
            .sorted(by: launchedEarlier)
            .first
    }

    private func activateRunningInstance(_ app: NSRunningApplication) {
        app.activate(options: [.activateAllWindows])
    }

    private func wasLaunchedBeforeCurrent(_ app: NSRunningApplication,
                                          currentLaunchDate: Date?,
                                          currentProcessIdentifier: pid_t) -> Bool {
        if let appLaunchDate = app.launchDate, let currentLaunchDate, appLaunchDate != currentLaunchDate {
            return appLaunchDate < currentLaunchDate
        }
        return app.processIdentifier < currentProcessIdentifier
    }

    private func launchedEarlier(_ lhs: NSRunningApplication, _ rhs: NSRunningApplication) -> Bool {
        if let lhsLaunchDate = lhs.launchDate,
           let rhsLaunchDate = rhs.launchDate,
           lhsLaunchDate != rhsLaunchDate {
            return lhsLaunchDate < rhsLaunchDate
        }
        return lhs.processIdentifier < rhs.processIdentifier
    }

    // Foreground check, throttled to one per 5 minutes (the partyparty rule).
    private var lastForegroundCheck = Date.distantPast
    private var lastBackgroundRecoveryUptime: TimeInterval?
    func applicationDidBecomeActive(_ notification: Notification) {
        // The first activation is the signal that this launch was the person
        // opening the app, not the login system starting it in the background.
        // Reveal the warm window exactly once here; later activations (Cmd-Tab
        // back, Dock click) must not re-summon a window the person just hid.
        if !hasRevealedInitialWindow {
            showMainWindow()
        }
        recoverBackgroundSync()
        healthReporter?.runIfNeededAsync()
        guard Date().timeIntervalSince(lastForegroundCheck) > 300 else { return }
        lastForegroundCheck = Date()
        updater?.checkNow()
    }

    @objc private func systemDidResume(_ notification: Notification) {
        recoverBackgroundSync()
    }

    /// Wake, unlock, network recovery, and foregrounding all converge here. The
    /// operations coalesce in their respective owners, so this never reloads the
    /// web view, replaces local state, or redraws Finder before a sync pass has
    /// established that mirrored content actually changed.
    private func recoverBackgroundSync() {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in self?.recoverBackgroundSync() }
            return
        }
        let uptime = ProcessInfo.processInfo.systemUptime
        guard Self.shouldRunBackgroundRecovery(
            lastRunUptime: lastBackgroundRecoveryUptime,
            nowUptime: uptime
        ) else { return }
        lastBackgroundRecoveryUptime = uptime
        guard usesLegacyWorkspace else {
            if localVaultWindow != nil {
                refreshLegacyAccountIdentityIfNeeded()
                refreshCanonicalFinderDomain()
            }
            return
        }
        // Recover a domain that never registered (e.g. a transient sign-in fetch);
        // a no-op once the workspace is cached and the domain is up.
        seedCachedWorkspaceIfNeeded()
        changeListener?.nudge()
        signalFileProviderChange(serverReachable: true)
        captureAgent?.poke()
        retryQuickCaptureDrain()
        fileProviderStatusMonitor.refresh()
    }

    private var usesLegacyWorkspace: Bool {
        Self.usesLegacyBackgroundSync(
            bundledVaultEntry: LocalVaultWindowController.entryURL,
            hasLocalVaultWindow: localVaultWindow != nil,
            hasAccountGateWindow: accountGateWindow != nil
        )
    }

    static func usesLegacyBackgroundSync(
        bundledVaultEntry: URL?, hasLocalVaultWindow: Bool, hasAccountGateWindow: Bool = false
    ) -> Bool {
        // A packaged launch can remain inactive without either window.
        bundledVaultEntry == nil && !hasLocalVaultWindow && !hasAccountGateWindow
    }

    static func shouldRunBackgroundRecovery(
        lastRunUptime: TimeInterval?,
        nowUptime: TimeInterval,
        coalescingWindow: TimeInterval = 1
    ) -> Bool {
        guard let lastRunUptime else { return true }
        return nowUptime - lastRunUptime >= coalescingWindow
    }

    // MARK: Quick capture

    private func configureQuickCapture() {
        do {
            quickCaptureOutbox = try QuickCaptureOutbox(baseDirectory: store.baseDir)
            refreshQuickCaptureFeedback()
        } catch {
            appendActivity(error.localizedDescription)
        }

        // Cmd+Shift+Space summons the workspace window, the way a launcher
        // opens on one chord. Quick capture moves to Cmd+Shift+C so the two
        // do not share a key.
        do {
            quickCaptureHotKey = try GlobalHotKey(keyCode: UInt32(kVK_ANSI_C)) {
                [weak self] in
                DispatchQueue.main.async { self?.presentQuickCapture() }
            }
        } catch {
            appendActivity(error.localizedDescription)
        }

        quickBookmarkHotKey = registerQuickCaptureHotKey(
            keyCode: UInt32(kVK_ANSI_B)) { [weak self] in
                self?.newBookmarkAction()
            }
        toggleWindowHotKey = registerQuickCaptureHotKey(
            keyCode: UInt32(kVK_Space)) { [weak self] in
                self?.toggleMainWindowAction()
            }
        clipboardCaptureHotKey = registerQuickCaptureHotKey(
            keyCode: UInt32(kVK_ANSI_V)) { [weak self] in
                self?.captureClipboardAction()
            }

        // A prior offline session may have left durable records. A returning
        // signed-in app should file them without requiring another capture.
        retryQuickCaptureDrain()
    }

    @objc private func quickCaptureAction() {
        presentQuickCapture()
    }

    private func registerQuickCaptureHotKey(
        keyCode: UInt32,
        action: @escaping () -> Void
    ) -> GlobalHotKey? {
        do {
            return try GlobalHotKey(keyCode: keyCode) {
                DispatchQueue.main.async(execute: action)
            }
        } catch {
            appendActivity(error.localizedDescription)
            return nil
        }
    }

    @objc private func newBookmarkAction() {
        guard let text = NSPasteboard.general.string(forType: .string),
            let capture = QuickCaptureIntent(text), capture.target == .bookmarks
        else {
            presentQuickCapture()
            return
        }
        enqueueQuickCapture(capture)
    }

    @objc private func captureClipboardAction() {
        guard let text = NSPasteboard.general.string(forType: .string),
            let capture = QuickCaptureIntent(text)
        else {
            presentQuickCapture()
            return
        }
        enqueueQuickCapture(capture)
    }

    private func enqueueQuickCapture(_ capture: QuickCaptureIntent) {
        guard let outbox = quickCaptureOutbox else {
            appendActivity("The capture outbox is unavailable")
            return
        }
        do {
            try outbox.enqueue(
                capture,
                workspaceHandle: store.cachedWorkspace()?.blog.handle)
            refreshQuickCaptureFeedback()
            retryQuickCaptureDrain()
        } catch {
            updateQuickCaptureFeedback(.failed(1))
            appendActivity(error.localizedDescription)
        }
    }

    private func presentQuickCapture() {
        if quickCaptureController == nil {
            quickCaptureController = QuickCaptureController { [weak self] capture in
                guard let self, let outbox = self.quickCaptureOutbox else {
                    throw QuickCaptureOutboxError.couldNotPersist(
                        "The capture outbox is unavailable")
                }
                try outbox.enqueue(
                    capture,
                    workspaceHandle: self.store.cachedWorkspace()?.blog.handle)
                self.refreshQuickCaptureFeedback()
                self.retryQuickCaptureDrain()
            }
        }
        NSApp.activate(ignoringOtherApps: true)
        quickCaptureController?.present()
    }

    private func retryQuickCaptureDrain(delay: TimeInterval = 0) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in
                self?.retryQuickCaptureDrain(delay: delay)
            }
            return
        }
        guard quickCaptureOutbox != nil else { return }
        quickCaptureRetry?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.quickCaptureQueue.async { [weak self] in
                self?.drainQuickCaptureOutbox()
            }
        }
        quickCaptureRetry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    /// Runs away from the main thread because ServerClient is synchronous. The
    /// outbox record remains untouched on every transient failure and is retried
    /// with the same key, including after a later device link.
    private func drainQuickCaptureOutbox() {
        guard let outbox = quickCaptureOutbox,
              !outbox.pendingRecords().isEmpty else { return }
        guard let credentials = store.loadCredentials() else { return }

        let client = ServerClient(
            origin: resolveServerOrigin(credentials: credentials),
            token: credentials.token)
        let workspace: Workspace
        let usedCachedWorkspace: Bool
        if let cached = store.cachedWorkspace() {
            workspace = cached
            usedCachedWorkspace = true
        } else {
            switch client.workspace() {
            case .success(let (fetched, data)):
                workspace = fetched
                usedCachedWorkspace = false
                store.cacheWorkspace(data)
            case .failure(let error):
                appendActivity("Could not file capture: \(error.description)")
                refreshQuickCaptureFeedback()
                retryQuickCaptureDrain(delay: 15)
                return
            }
        }

        let drainer = QuickCaptureOutboxDrainer(outbox: outbox)
        var summary = drainer.drain(
            workspace: workspace,
            client: client,
            deferRejections: usedCachedWorkspace
        )
        if usedCachedWorkspace
            && (summary.shouldRetry || !summary.deferredMessages.isEmpty)
        {
            switch client.workspace() {
            case .success(let (freshWorkspace, data)):
                store.cacheWorkspace(data)
                let refreshed = drainer.drain(
                    workspace: freshWorkspace,
                    client: client)
                summary.savedItems.append(contentsOf: refreshed.savedItems)
                summary.savedReceipts.append(contentsOf: refreshed.savedReceipts)
                summary.rejectedMessages.append(
                    contentsOf: refreshed.rejectedMessages)
                summary.deferredMessages = refreshed.deferredMessages
                summary.retryMessages = refreshed.retryMessages
            case .failure:
                break
            }
        }
        if !summary.savedItems.isEmpty {
            appendActivity(
                "Filed \(summary.savedItems.count) capture\(summary.savedItems.count == 1 ? "" : "s")")
            DispatchQueue.main.async { [weak self] in
                self?.signalFileProviderChange(serverReachable: true)
            }
        }
        for message in summary.rejectedMessages {
            appendActivity("Capture failed: \(message); kept for recovery")
        }
        for message in summary.deferredMessages {
            appendActivity("Capture waiting: \(message)")
        }
        if summary.shouldRetry {
            if let message = summary.retryMessages.first {
                appendActivity("Could not file capture: \(message); will retry")
            }
            retryQuickCaptureDrain(delay: 15)
        }
        refreshQuickCaptureFeedback()
    }

    private func refreshQuickCaptureFeedback() {
        guard let outbox = quickCaptureOutbox else {
            updateQuickCaptureFeedback(.failed(1))
            return
        }
        let failed = outbox.rejectedRecordCount()
        let queued = outbox.pendingRecords().count
        let handle = store.cachedWorkspace()?.blog.handle
        let receipts = handle.map {
            outbox.recentSavedReceipts(workspaceHandle: $0)
        } ?? []
        if failed > 0 {
            updateQuickCaptureFeedback(.failed(failed))
        } else if queued > 0 {
            updateQuickCaptureFeedback(.queued(queued))
        } else if !receipts.isEmpty {
            updateQuickCaptureFeedback(.saved(receipts))
        } else {
            updateQuickCaptureFeedback(.ready)
        }
    }

    private func updateQuickCaptureFeedback(_ feedback: QuickCaptureFeedback) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in
                self?.updateQuickCaptureFeedback(feedback)
            }
            return
        }
        quickCaptureFeedback = feedback
        statusItem?.button?.toolTip = "\(appName): \(feedback.title)"
    }

    @objc private func openLastQuickCaptureAction() {
        guard let handle = store.cachedWorkspace()?.blog.handle,
            let receipt = quickCaptureOutbox?.recentSavedReceipts(
                workspaceHandle: handle).first
        else { return }
        openInMainWindow(
            TextTextItemOpenTarget(
                handle: handle,
                itemId: receipt.itemId,
                slug: receipt.slug,
                kind: receipt.kind))
    }

    @objc private func undoLastQuickCaptureAction() {
        guard let handle = store.cachedWorkspace()?.blog.handle,
            let receipt = quickCaptureOutbox?.recentSavedReceipts(
                workspaceHandle: handle).first,
            receipt.canUndo
        else { return }

        let confirmation = NSAlert()
        confirmation.messageText = "Undo this capture?"
        confirmation.informativeText =
            "\(receipt.title) will be removed from \(receipt.folderPath)."
        confirmation.alertStyle = .warning
        confirmation.addButton(withTitle: "Undo capture")
        confirmation.addButton(withTitle: "Cancel")
        guard confirmation.runModal() == .alertFirstButtonReturn else { return }

        quickCaptureQueue.async { [weak self] in
            guard let self, let outbox = self.quickCaptureOutbox,
                let credentials = self.store.loadCredentials()
            else {
                DispatchQueue.main.async { [weak self] in
                    self?.presentQuickCaptureUndoError(
                        "Sign in again, then retry Undo. Nothing changed.")
                }
                return
            }
            let client = ServerClient(
                origin: resolveServerOrigin(credentials: credentials),
                token: credentials.token)
            let result = QuickCaptureUndoer(outbox: outbox).undo(
                receipt, workspaceHandle: handle, client: client)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                switch result {
                case .success:
                    self.updateQuickCaptureFeedback(.undone(receipt.title))
                    self.appendActivity("Undid capture \(receipt.title)")
                    self.signalFileProviderChange(serverReachable: true)
                case .failure(.workspaceMismatch):
                    self.presentQuickCaptureUndoError(
                        "Switch back to \(handle), then retry Undo. Nothing changed.")
                case .failure(.unavailable):
                    self.presentQuickCaptureUndoError(
                        "This older receipt cannot be undone safely. Open the item to review it.")
                case .failure(.couldNotPersist):
                    self.presentQuickCaptureUndoError(
                        "The item was removed, but TextText could not clear its receipt. Retry Undo to reconcile it.")
                case .failure(.server):
                    self.presentQuickCaptureUndoError(
                        "The server did not confirm Undo. Nothing changed.")
                }
            }
        }
    }

    private func presentQuickCaptureUndoError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Could not undo the capture"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }

    @objc private func reviewFailedCapturesAction() {
        if quickCaptureRecoveryController == nil {
            quickCaptureRecoveryController = QuickCaptureRecoveryController(
                loadRecords: { [weak self] in
                    self?.quickCaptureOutbox?.rejectedRecords() ?? []
                },
                retryOne: { [weak self] id in
                    guard let self, let outbox = self.quickCaptureOutbox else {
                        throw QuickCaptureOutboxError.couldNotPersist(
                            "The capture outbox is unavailable")
                    }
                    let restored = try outbox.retryRejectedRecord(id: id)
                    self.refreshQuickCaptureFeedback()
                    self.retryQuickCaptureDrain()
                    return restored
                },
                discardOne: { [weak self] id in
                    guard let self, let outbox = self.quickCaptureOutbox else {
                        throw QuickCaptureOutboxError.couldNotPersist(
                            "The capture outbox is unavailable")
                    }
                    let discarded = try outbox.discardRejectedRecord(id: id)
                    self.refreshQuickCaptureFeedback()
                    return discarded
                },
                retryAll: { [weak self] in
                    guard let self, let outbox = self.quickCaptureOutbox else {
                        throw QuickCaptureOutboxError.couldNotPersist(
                            "The capture outbox is unavailable")
                    }
                    let count = try outbox.retryRejectedRecords()
                    self.refreshQuickCaptureFeedback()
                    self.retryQuickCaptureDrain()
                    return count
                }
            )
        }
        quickCaptureRecoveryController?.present()
    }

    // MARK: Share inbox

    private func configureShareInbox() {
        guard let container = shareInboxContainerURL() else {
            // The group container does not exist until the Share extension runs
            // for the first time. Watch the Group Containers root so the very
            // first shared item is picked up without an app restart.
            watchForShareContainerCreation()
            return
        }
        shareContainerAppearanceWatcher?.stop()
        shareContainerAppearanceWatcher = nil
        let inboxURL = InboxReader.inboxURL(containerURL: container)
        try? FileManager.default.createDirectory(at: inboxURL, withIntermediateDirectories: true)

        shareInboxWatcher?.stop()
        shareInboxWatcher = WorkspaceFolderWatcher(
            path: inboxURL.path,
            queue: shareInboxQueue
        ) { [weak self] in
            self?.scheduleShareInboxDrain(containerURL: container)
        }
        scheduleShareInboxDrain(containerURL: container, delay: 0)
    }

    /// The system group-containers directory; TEXTTEXT_GROUP_CONTAINERS_DIR
    /// overrides it for isolated tests (the real path ignores $HOME).
    private func watchForShareContainerCreation() {
        guard shareContainerAppearanceWatcher == nil else { return }
        // Watching Group Containers itself is the same privacy problem as
        // listing it. Watch our own container when it exists; when it does not,
        // there is nothing of ours to watch yet and configureShareInbox retries
        // when the extension next runs.
        guard let groupIdentifier = Self.shareInboxGroupIdentifier(),
              let ours = Self.shareInboxCandidates(for: groupIdentifier)
                  .first(where: { FileManager.default.fileExists(atPath: $0.path) })
        else { return }
        shareContainerAppearanceWatcher = WorkspaceFolderWatcher(
            path: ours.path,
            queue: shareInboxQueue
        ) { [weak self] in
            guard let self, self.shareInboxContainerURL() != nil else { return }
            DispatchQueue.main.async {
                self.configureShareInbox()
                // The container now exists: (re)publish the matching handoff.
                if self.localVaultWindow != nil { self.refreshCanonicalFinderDomain() }
                else if self.accountGateWindow == nil { self.syncFileProviderDomain() }
            }
        }
    }

    private static func shareInboxGroupIdentifier() -> String? {
        AppGroupContainer.identifier()
    }

    private func shareInboxContainerURL() -> URL? {
        AppGroupContainer.resolve()
    }

    private static func shareInboxCandidates(for groupIdentifier: String) -> [URL] {
        AppGroupContainer.candidates(for: groupIdentifier)
    }

    private func scheduleShareInboxDrain(containerURL: URL, delay: TimeInterval = 0.5) {
        shareInboxQueue.async { [weak self] in
            guard let self else { return }
            self.shareInboxDebounce?.cancel()
            let work = DispatchWorkItem { [weak self] in self?.drainShareInbox(containerURL: containerURL) }
            self.shareInboxDebounce = work
            self.shareInboxQueue.asyncAfter(deadline: .now() + delay, execute: work)
        }
    }

    /// Re-drive the share inbox after credentials arrive (called from sign-in).
    private func retryShareInboxDrain() {
        guard let container = shareInboxContainerURL() else { return }
        scheduleShareInboxDrain(containerURL: container, delay: 0)
    }

    /// Drain shared items straight to the server (the sole writer now creates
    /// nothing in the legacy mirror). Runs on shareInboxQueue, so the
    /// synchronous ServerClient calls are safe here.
    private func drainShareInbox(containerURL: URL) {
        let reader = InboxReader(containerURL: containerURL)
        let records: [InboxRecord]
        do {
            records = try reader.completeItems()
        } catch {
            appendActivity("Share inbox read failed: \(error.localizedDescription)")
            return
        }
        guard !records.isEmpty else { return }

        // Signed out: keep the items (do NOT deleteConsumed) so they drain after
        // the next sign-in via retryShareInboxDrain().
        guard let credentials = store.loadCredentials() else {
            appendActivity("Sign in to file shared items")
            return
        }
        if DispatchQueue.main.sync(execute: { !self.usesLegacyWorkspace }) {
            guard let accountId = credentials.accountId else { return }
            let account = LocalVaultAccountCredential(origin: resolveServerOrigin(credentials: credentials),
                token: credentials.token, accountId: accountId)
            DispatchQueue.main.async { [weak self] in
                self?.localVaultWindow?.fileShareInbox(records, reader: reader, account: account) { [weak self] failures in
                    for failure in failures { self?.appendActivity("Share inbox: \(failure)") }
                }
            }
            return
        }

        let client = ServerClient(
            origin: resolveServerOrigin(credentials: credentials),
            token: credentials.token)
        let workspace: Workspace
        if let cached = store.cachedWorkspace() {
            workspace = cached
        } else {
            switch client.workspace() {
            case .success(let (ws, data)):
                workspace = ws
                store.cacheWorkspace(data)
            case .failure(let error):
                appendActivity("Share inbox filing failed: \(error.description)")
                return
            }
        }

        let filer = InboxFiler()
        var filed = 0
        for record in records where !LocalShareInboxFiler.hasLocalDestination(record) {
            do {
                switch try filer.prepare(record) {
                case let .create(folderMode, body, representation, idempotencyKey):
                    let folderId = workspace.folders.first { $0.mode == folderMode }?.id
                    switch client.postFile(
                        body: body, folderId: folderId,
                        representation: representation, idempotencyKey: idempotencyKey
                    ) {
                    case .success(.saved):
                        try reader.deleteConsumed(record)
                        filed += 1
                    case .success(.conflict):
                        // Do not drop it; the next drain retries the POST.
                        appendActivity("A shared item conflicted on the server; will retry")
                    case .success(.rejected(let message)):
                        // Retrying identical bytes is futile, but the shared text
                        // may be the user's only copy: park it, never destroy it.
                        appendActivity("Shared item rejected: \(message); kept in Inbox Rejected")
                        try reader.moveToDeadLetter(record)
                    case .failure(let error):
                        appendActivity("Could not file a shared item: \(error.description)")
                    }
                case let .append(targetTextTextId, text):
                    if appendSharedText(
                        text, toDocument: targetTextTextId, client: client,
                        appliedMarkerURL: record.directoryURL
                            .appendingPathComponent(".append-applied")
                    ) {
                        try reader.deleteConsumed(record)
                        filed += 1
                    }
                case let .unsupported(reason):
                    appendActivity("Skipped a shared item: \(reason)")
                    try reader.deleteConsumed(record)
                }
            } catch {
                appendActivity("Share inbox filing failed: \(error.localizedDescription)")
            }
        }
        guard filed > 0 else { return }
        DispatchQueue.main.async { [weak self] in
            self?.appendActivity("Filed \(filed) shared item\(filed == 1 ? "" : "s")")
            // A signed-in workspace is always File-Provider-backed; re-materialize.
            self?.signalFileProviderChange(serverReachable: true)
            self?.scheduleSpotlightReindex()
            self?.refreshUI()
        }
    }

    /// Append shared text to an existing server document with If-Match, so a
    /// stale hash surfaces as a conflict (retried next drain) rather than a
    /// silent drop. Returns true only when the append landed.
    private func appendSharedText(
        _ text: String, toDocument id: String, client: ServerClient,
        appliedMarkerURL: URL? = nil
    ) -> Bool {
        // A prior drain PUT this record's text and crashed before consuming the
        // record: the applied marker is definitive proof, so consume without
        // appending again. (Content is never sniffed; a deliberate second share
        // of identical text has its own record directory and no marker.)
        if let appliedMarkerURL,
           FileManager.default.fileExists(atPath: appliedMarkerURL.path) {
            return true
        }
        switch client.fileText(postId: id) {
        case .failure(let error):
            appendActivity("Could not load the shared target: \(error.description)")
            return false
        case .success(let (existing, hash)):
            guard let hash else {
                appendActivity("Could not append shared text: the server sent no version")
                return false
            }
            var body = existing
            if !body.hasSuffix("\n") { body += "\n" }
            body += text
            if !body.hasSuffix("\n") { body += "\n" }
            switch client.putFile(postId: id, body: body, ifMatch: hash) {
            case .success(.saved):
                // Record that THIS record's append landed, before the caller's
                // deleteConsumed. A crash in between re-drains the record, and
                // the marker (definitive, keyed to this record, never inferred
                // from document content) lets the retry consume it without
                // doubling the text. A crash mid-PUT leaves no marker and the
                // retry simply PUTs again: the residual double-append window is
                // the local marker write, not the network round-trip.
                if let appliedMarkerURL {
                    try? Data("applied".utf8).write(to: appliedMarkerURL)
                }
                return true
            case .success(.conflict):
                appendActivity("The shared target changed on the server; will retry the append")
                return false
            case .success(.rejected(let message)):
                appendActivity("Append rejected: \(message)")
                return false
            case .failure(let error):
                appendActivity("Could not append shared text: \(error.description)")
                return false
            }
        }
    }

    // MARK: Spotlight and deep links

    private struct SpotlightPersistedState: Codable {
        var rootPath: String
        var indexedIds: [String]
    }

    private var spotlightStateURL: URL {
        store.baseDir.appendingPathComponent("spotlight-index.json")
    }

    /// Resolve the File Provider root, then configure indexing against it.
    private func configureSpotlightIndexing() {
        resolveFileProviderRoot { [weak self] root in
            guard let self, let root else { return }
            self.configureSpotlightIndexing(root: root)
        }
    }

    /// Completion runs on the main thread. nil means the domain has not
    /// materialized yet.
    private func resolveFileProviderRoot(completion: @escaping (URL?) -> Void) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in
                self?.resolveFileProviderRoot(completion: completion)
            }
            return
        }
        if let cached = fileProviderUserVisibleURL {
            completion(cached)
            return
        }
        guard let domain = registeredFileProviderDomain,
              let manager = NSFileProviderManager(for: domain) else {
            // No File Provider domain yet: the mount is the sole writer, so there
            // is no mirror to index; wait for the domain to materialize.
            completion(nil)
            return
        }
        manager.getUserVisibleURL(for: .rootContainer) { [weak self] url, _ in
            DispatchQueue.main.async {
                if let url { self?.fileProviderUserVisibleURL = url }
                completion(url)
            }
        }
    }

    private func configureSpotlightIndexing(root: URL) {
        spotlightQueue.async { [weak self] in
            guard let self else { return }
            let rootPath = root.standardizedFileURL.path
            // Same root already wired: a cheap incremental reindex, no rebuild
            // of the indexer/watcher. Covers the re-drive on every remote change.
            if self.spotlightIndexRootPath == rootPath, self.spotlightIndexer != nil {
                self.scheduleSpotlightReindexOnQueue()
                return
            }
            self.spotlightWatcher?.stop()
            self.spotlightIndexer = WorkspaceSpotlightIndexer()
            self.spotlightIndexRootPath = rootPath
            self.spotlightIndexedSignatures = [:]
            self.spotlightFolderETags = [:]
            self.spotlightManifestCache = [:]
            // Reconcile with what earlier runs indexed: a changed root drops
            // the whole domain; the same root seeds the known-id set so items
            // deleted while the app was not running get removed on the first
            // refresh instead of persisting forever.
            if let data = try? Data(contentsOf: self.spotlightStateURL),
               let persisted = try? JSONDecoder().decode(SpotlightPersistedState.self, from: data),
               persisted.rootPath == rootPath {
                self.spotlightIndexedIds = Set(persisted.indexedIds)
            } else {
                self.spotlightIndexer?.removeAll()
                self.spotlightIndexedIds = []
            }
            self.spotlightWatcher = WorkspaceFolderWatcher(
                path: root.path, queue: self.spotlightQueue
            ) { [weak self] in
                self?.scheduleSpotlightReindexOnQueue()
            }
            self.scheduleSpotlightReindexOnQueue()
        }
    }

    /// Safe from any thread.
    private func scheduleSpotlightReindex() {
        spotlightQueue.async { [weak self] in
            self?.scheduleSpotlightReindexOnQueue()
        }
    }

    /// spotlightQueue only.
    private func scheduleSpotlightReindexOnQueue() {
        spotlightDebounce?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.refreshSpotlightIndex() }
        spotlightDebounce = work
        spotlightQueue.asyncAfter(deadline: .now() + 1, execute: work)
    }

    /// spotlightQueue only. Missing access evidence clears the index.
    private func clearSpotlightIndex() {
        (spotlightIndexer ?? WorkspaceSpotlightIndexer()).removeAll()
        spotlightIndexedIds = []
        spotlightIndexedSignatures = [:]
        spotlightFolderETags = [:]
        spotlightManifestCache = [:]
        try? FileManager.default.removeItem(at: spotlightStateURL)
    }

    private func refreshSpotlightIndex() {
        guard let indexer = spotlightIndexer else { return }
        // Source of truth is the server manifest, not a file scan: the mount's
        // .textpack bodies are zipped and carry no textTextId. Signed-out or
        // unavailable workspace state cannot authorize a local index.
        guard let credentials = store.loadCredentials(),
              let workspace = store.cachedWorkspace() else { clearSpotlightIndex(); return }
        let client = ServerClient(
            origin: resolveServerOrigin(credentials: credentials),
            token: credentials.token)
        let mountRoot = spotlightIndexRootPath.map {
            URL(fileURLWithPath: $0, isDirectory: true)
        }

        var documents: [WorkspaceSpotlightDocument] = []
        var signatures: [String: String] = [:]
        let foldersById = Dictionary(
            uniqueKeysWithValues: workspace.folders.map { ($0.id, $0) })
        for folder in workspace.folders {
            let items: [ManifestItem]
            switch client.manifest(
                folderId: folder.id, etag: spotlightFolderETags[folder.id]
            ) {
            case .success(.manifest(let fetched, let etag)):
                spotlightFolderETags[folder.id] = etag
                spotlightManifestCache[folder.id] = fetched
                items = fetched
            case .success(.notModified):
                items = spotlightManifestCache[folder.id] ?? []
            case .failure:
                // An offline cache cannot prove continued access. Remove indexed
                // content even on transient failures; the next change repopulates it.
                clearSpotlightIndex()
                return
            }
            for item in items {
                guard item.spotlightEligible == true, let id = item.id, !id.isEmpty else { continue }
                let relativePath = Self.spotlightRelativePath(
                    item: item, folder: folder, workspace: workspace,
                    foldersById: foldersById)
                let signature = Self.spotlightSignature(
                    item: item, folder: folder,
                    workspaceHandle: workspace.blog.handle,
                    relativePath: relativePath)
                var document = makeSpotlightDocument(
                    item: item, workspaceHandle: workspace.blog.handle,
                    relativePath: relativePath, mountRoot: mountRoot)
                if spotlightIndexedSignatures[id] != signature {
                    do {
                        let read = try client.command("read_item", args: ["id": id])
                        guard let markdown = read["markdown"] as? String else { clearSpotlightIndex(); return }
                        document.textContent = String(TextTextMarkdownPreviewRenderer.parse(markdown).body.prefix(100_000))
                    } catch { clearSpotlightIndex(); return }
                }
                documents.append(document)
                signatures[id] = signature
            }
        }

        guard store.loadCredentials()?.token == credentials.token else {
            clearSpotlightIndex()
            return
        }
        let currentIds = Set(signatures.keys)
        let changed = documents.filter {
            spotlightIndexedSignatures[$0.textTextId] != signatures[$0.textTextId]
        }
        let removed = spotlightIndexedIds.subtracting(currentIds)
        if !removed.isEmpty {
            let done = DispatchSemaphore(value: 0)
            var succeeded = false
            indexer.remove(ids: Array(removed)) { error in succeeded = error == nil; done.signal() }
            guard done.wait(timeout: .now() + 15) == .success, succeeded else { return }
            // Forget removed signatures so a reappearing id is indexed again.
            for id in removed { spotlightIndexedSignatures[id] = nil }
        }
        if !changed.isEmpty {
            let done = DispatchSemaphore(value: 0)
            var succeeded = false
            indexer.indexDocuments(changed) { error in succeeded = error == nil; done.signal() }
            guard done.wait(timeout: .now() + 15) == .success, succeeded else { return }
        }

        let knownIds = currentIds
        spotlightIndexedIds = knownIds
        for (id, signature) in signatures {
            spotlightIndexedSignatures[id] = signature
        }
        let persisted = SpotlightPersistedState(
            rootPath: spotlightIndexRootPath ?? "",
            indexedIds: Array(knownIds)
        )
        if let data = try? JSONEncoder().encode(persisted) {
            try? data.write(to: spotlightStateURL, options: .atomic)
        }
    }

    /// Build typed Spotlight metadata directly from the authoritative manifest.
    /// A Spotlight click routes by textTextId to openTextTextItem(id:), so no
    /// on-disk body or resolved URL is required.
    private func makeSpotlightDocument(
        item: ManifestItem, workspaceHandle: String,
        relativePath: String, mountRoot: URL?
    ) -> WorkspaceSpotlightDocument {
        let fileURL = (mountRoot ?? URL(fileURLWithPath: "/"))
            .appendingPathComponent(relativePath)
        return WorkspaceSpotlightDocument(
            textTextId: item.id ?? "",
            workspaceHandle: workspaceHandle,
            title: item.title,
            kind: item.kind,
            status: item.status,
            canonicalURL: item.canonicalUrl,
            relativePath: relativePath,
            fileURL: fileURL)
    }

    /// Spotlight metadata changes when an item moves even if its Markdown hash
    /// does not. Include every manifest field used to build the searchable item,
    /// plus its reconstructed File Provider path.
    static func spotlightSignature(
        item: ManifestItem, folder: WorkspaceFolder, workspace: Workspace
    ) -> String {
        spotlightSignature(
            item: item, folder: folder,
            workspaceHandle: workspace.blog.handle,
            relativePath: spotlightRelativePath(
                item: item, folder: folder, workspace: workspace))
    }

    private static func spotlightSignature(
        item: ManifestItem, folder: WorkspaceFolder,
        workspaceHandle: String, relativePath: String
    ) -> String {
        [
            item.hash, item.title, item.kind, item.status, item.slug,
            item.canonicalUrl ?? "", folder.id, workspaceHandle, relativePath,
        ].map { "\($0.utf8.count):\($0)" }.joined()
    }

    /// Reconstruct the File Provider mount path from user-visible workspace,
    /// folder, and title components. The sync manifest's `posts/<slug>` path is
    /// a transport path and does not exist in Finder.
    static func spotlightRelativePath(
        item: ManifestItem, folder: WorkspaceFolder, workspace: Workspace
    ) -> String {
        let foldersById = Dictionary(
            uniqueKeysWithValues: workspace.folders.map { ($0.id, $0) })
        return spotlightRelativePath(
            item: item, folder: folder, workspace: workspace,
            foldersById: foldersById)
    }

    private static func spotlightRelativePath(
        item: ManifestItem, folder: WorkspaceFolder, workspace: Workspace,
        foldersById: [String: WorkspaceFolder]
    ) -> String {
        var chain: [String] = []
        var current: WorkspaceFolder? = folder
        var visited = Set<String>()
        while let value = current, visited.insert(value.id).inserted {
            chain.append(TextTextFilename.encodeComponent(value.name))
            current = value.parentId.flatMap { foldersById[$0] }
        }
        let representation = TextTextFileRepresentation.inferred(
            fromFilename: item.file) ?? .textpack
        let filename = TextTextFilename.filename(
            title: item.title, slug: item.slug, representation: representation)
        let workspaceName = TextTextFilename.encodeComponent(workspace.blog.name)
        return ([workspaceName] + Array(chain.reversed()) + [filename])
            .joined(separator: "/")
    }

    /// Main thread. Resolution happens off-main and only through the known
    /// indexes: the scheme is invokable by any app on the system, so an
    /// unknown id must cost a dictionary miss, never a workspace scan.
    private func openTextTextItemURL(_ url: URL) {
        guard let link = TextTextItemLink(url: url) else {
            appendActivity("Ignored malformed TextText link \(url.absoluteString)")
            return
        }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let action = query.first(where: { $0.name == "action" })?.value
        if let action {
            guard let rawTarget = query.first(where: { $0.name == "url" })?.value,
                  let target = validatedTextTextWebURL(rawTarget) else {
                appendActivity("Ignored TextText action with an invalid target")
                return
            }
            switch action {
            case "share":
                presentSharePicker(for: target)
            case "manage-access":
                presentAccessManagement(for: target)
            default:
                appendActivity("Ignored unknown TextText action \(action)")
            }
            return
        }
        openTextTextItem(link)
    }

    private func validatedTextTextWebURL(_ value: String) -> URL? {
        guard let url = URL(string: value),
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = url.host?.lowercased() else { return nil }
        let origin = resolveServerOrigin(credentials: store.loadCredentials())
        guard host == origin.host?.lowercased(),
              url.port == origin.port else { return nil }
        return url
    }

    private func presentSharePicker(for url: URL) {
        NSApp.activate(ignoringOtherApps: true)
        let picker = NSSharingServicePicker(items: [url])
        sharingServicePicker = picker
        if let view = webWindow?.window?.contentView {
            picker.show(relativeTo: NSRect(x: view.bounds.midX, y: view.bounds.maxY - 30, width: 1, height: 1), of: view, preferredEdge: .minY)
        } else if let button = statusItem?.button {
            picker.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        } else {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(url.absoluteString, forType: .string)
            appendActivity("Copied the TextText link")
        }
    }

    private func presentAccessManagement(for url: URL) {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return }
        var query = components.queryItems ?? []
        query.removeAll(where: { $0.name == "manageAccess" })
        query.append(URLQueryItem(name: "manageAccess", value: "1"))
        components.queryItems = query
        guard components.url != nil else { return }
        showMainWindow()
        let querySuffix = components.percentEncodedQuery.map { "?\($0)" } ?? ""
        let path = components.percentEncodedPath + querySuffix
        webWindow?.load(path: path)
    }

    /// Main thread. Resolve a TextText deep link through the File Provider: the
    /// item's stable identifier maps to a user-visible URL the managed opener
    /// then interprets. A cold, freshly-created item may not be enumerated yet,
    /// so a nil URL nudges the enumerator and retries briefly before giving up.
    private func openTextTextItem(_ link: TextTextItemLink) {
        guard registeredFileProviderDomain != nil else {
            pendingItemLinks.enqueue(link)
            appendActivity("Queued a TextText item while files finish loading")
            showMainWindow()
            syncFileProviderDomain()
            return
        }
        openTextTextItem(
            id: link.itemId,
            handle: link.workspaceHandle,
            mode: link.mode
        )
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        if menuItem.action == #selector(showInFinderAction) {
            return localVaultWindow?.finderSelectionURL != nil
        }
        switch menuItem.action {
        case #selector(newNoteAction), #selector(reviewSavedWorkAction), #selector(recoverOlderDraftsAction),
             #selector(undoAction), #selector(redoAction):
            return localVaultWindow != nil
        default: break
        }
        guard menuItem.action == #selector(openLastQuickCaptureAction)
            || menuItem.action == #selector(undoLastQuickCaptureAction)
        else {
            return true
        }
        guard let handle = store.cachedWorkspace()?.blog.handle else {
            return false
        }
        guard let receipt = quickCaptureOutbox?.recentSavedReceipts(
            workspaceHandle: handle).first
        else { return false }
        if menuItem.action == #selector(undoLastQuickCaptureAction) {
            return receipt.canUndo
        }
        return true
    }

    private func drainPendingItemLinks() {
        for link in pendingItemLinks.drain() {
            openTextTextItem(
                id: link.itemId,
                handle: link.workspaceHandle,
                mode: link.mode
            )
        }
    }

    private func openTextTextItem(
        id: String,
        handle explicitHandle: String? = nil,
        mode: TextTextItemOpenMode? = nil
    ) {
        guard TextTextItemLink.isValidItemId(id) else {
            appendActivity("Ignored TextText link with an invalid item id")
            return
        }
        guard let handle = explicitHandle ?? store.cachedWorkspace()?.blog.handle,
              TextTextItemLink.isValidWorkspaceHandle(handle),
              let domain = registeredFileProviderDomain,
              let manager = NSFileProviderManager(for: domain) else {
            appendActivity("No item found for TextText link")
            return
        }
        let identifier = NSFileProviderItemIdentifier(
            rawValue: TextTextItemIdentifier.file(handle: handle, id: id).rawValue)
        resolveTextTextFileProviderURL(identifier, manager: manager) { [weak self] url in
            guard let self else { return }
            guard let url else {
                self.appendActivity("No item found for TextText link")
                return
            }
            self.resolveAndOpenManagedFile(
                url,
                fileProviderIdentifier: identifier.rawValue,
                openMode: mode
            )
        }
    }

    /// Ask the File Provider for an item's user-visible URL, nudging the
    /// enumerator and retrying a couple of times for a just-created cold item.
    /// Completion runs on the main thread.
    private func resolveTextTextFileProviderURL(
        _ identifier: NSFileProviderItemIdentifier,
        manager: NSFileProviderManager,
        attempt: Int = 0,
        completion: @escaping (URL?) -> Void
    ) {
        manager.getUserVisibleURL(for: identifier) { [weak self] url, _ in
            if let url {
                DispatchQueue.main.async { completion(url) }
                return
            }
            guard let self, attempt < 2 else {
                DispatchQueue.main.async { completion(nil) }
                return
            }
            // Not enumerated yet: nudge the working set and retry shortly.
            manager.signalEnumerator(for: .workingSet) { _ in }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) {
                self.resolveTextTextFileProviderURL(
                    identifier, manager: manager,
                    attempt: attempt + 1, completion: completion)
            }
        }
    }

    // MARK: Account

    /// Everything that has to happen once credentials exist, whichever way they
    /// arrived: the sheet, or a device link from the CLI.
    private func handleSignedIn(_ credentials: Credentials) {
        if accountGateWindow != nil {
            accountGateWindow?.close()
            accountGateWindow = nil
            warmMainWindow()
        }
        if let localVaultWindow {
            refreshLegacyAccountIdentityIfNeeded()
            refreshCanonicalFinderDomain()
            localVaultWindow.credentialsChanged()
            retryShareInboxDrain()
            drainPendingExternalImports()
            localVaultWindow.present()
            refreshUI()
            return
        }
        primaryWebWindow?.establishSession(token: credentials.token)
        for controller in additionalWebWindows { controller.establishSession(token: credentials.token) }
        // Fetch+cache the workspace, then register the File Provider domain
        // (never a mirror pass). seedCachedWorkspaceIfNeeded calls
        // syncFileProviderDomain() once account.json is cached.
        seedCachedWorkspaceIfNeeded()
        healthReporter?.flushAsync()
        // Shared items filed while signed out could not reach the server;
        // drain them now that credentials exist.
        retryShareInboxDrain()
        retryQuickCaptureDrain()
        drainPendingExternalImports()
        refreshUI()
        // Signing in configures folder sync; bring the workspace forward.
        NSApp.activate(ignoringOtherApps: true)
        showMainWindow()
    }

    private func signIn(providerHost: String? = nil, preferNativeApple: Bool = true, restartActive: Bool = false) {
        // An ordinary click leaves the current browser attempt valid.
        guard !linkController.isLinking, restartActive || !authSession.isPresenting else { return }
        if restartActive && !authSession.isPresenting { return }
        showMainWindow()
        #if TEXTTEXT_STORE
        if preferNativeApple && (providerHost == nil || providerHost?.lowercased() == "appleid.apple.com") {
            authSession.cancel()
            nativeAppleSignIn.begin(serverOrigin: resolveServerOrigin(credentials: nil), presentationWindow: accountGateWindow?.window ?? localVaultWindow?.window ?? webWindow?.window)
            return
        }
        nativeAppleSignIn.cancel()
        #endif
        authSession.begin(serverOrigin: resolveServerOrigin(credentials: nil), restartActive: restartActive,
                          presentationWindow: accountGateWindow?.window ?? localVaultWindow?.window ?? webWindow?.window)
    }

    private func signOut() {
        if let localVaultWindow {
            localVaultWindow.flushForSignOut { [weak self, weak localVaultWindow] saved in
                guard let self, let localVaultWindow, self.localVaultWindow === localVaultWindow else { return }
                guard saved else {
                    let alert = NSAlert()
                    alert.messageText = "Save this document before signing out"
                    alert.informativeText = "TextText could not finish saving the open document. Resolve the save warning and try again."
                    alert.runModal()
                    return
                }
                self.finishSignOut()
            }
            return
        }
        finishSignOut()
    }

    private func finishSignOut() {
        // Local-only by design: the server-side revoke route may not exist
        // yet; degrade gracefully. The folder and its files stay put.
        authSession.cancel()
        #if TEXTTEXT_STORE
        nativeAppleSignIn.cancel()
        #endif
        if let credentials = store.loadCredentials() {
            UserDefaults.standard.removeObject(forKey: NativeWindowRestoration.linkedFallbackKey(
                origin: resolveServerOrigin(credentials: credentials), token: credentials.token))
        }
        store.deleteCredentials()
        spotlightQueue.async { [weak self] in self?.clearSpotlightIndex() }
        if localVaultWindow != nil || accountGateWindow != nil {
            if canonicalFinderAllowed { DispatchQueue.main.async { self.canonicalFinderDomain.suspend() } }
        } else {
            removeFileProviderDomain()
        }
        appendActivity("Signed out; local files kept")
        if let localVaultWindow {
            localVaultWindow.shutdown()
            localVaultWindow.close()
            self.localVaultWindow = nil
            warmMainWindow()
            showMainWindow()
            refreshUI()
            return
        }
        // Take the window somewhere that says what happened. Clearing the
        // credential used to leave the web view sitting on the workspace URL,
        // which without a session renders the PUBLIC page for that workspace:
        // a person who had just pressed Sign out was shown their own blog with
        // nothing in it, because nothing of theirs is published. It reads
        // exactly like the account being emptied.
        primaryWebWindow?.signOut()
        for controller in additionalWebWindows { controller.signOut() }
        refreshUI()
    }

    // MARK: File Provider domain

    /// Signal content immediately, then refresh account.json from the server.
    /// Keep newly-created folders and workspace renames visible to Spotlight
    /// and the File Provider handoff without waiting for an app relaunch.
    func refreshLegacyAccountIdentityIfNeeded(fetch: ((Credentials) -> (String?, Data?))? = nil) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in self?.refreshLegacyAccountIdentityIfNeeded(fetch: fetch) }
            return
        }
        guard let credentials = store.loadCredentials(), credentials.accountId == nil else { return }
        refreshWorkspaceMetadataAfterRemoteChange(fetch: fetch)
    }

    private func refreshWorkspaceMetadataAfterRemoteChange(fetch: ((Credentials) -> (String?, Data?))? = nil) {
        guard let credentials = store.loadCredentials() else { return }
        // A local window owns its own mirror. Identity verification must not
        // start the legacy File Provider/background writer beside it.
        if localVaultWindow == nil { signalFileProviderChange(serverReachable: true) }
        workspaceMetadataRefreshGeneration &+= 1
        let generation = workspaceMetadataRefreshGeneration
        DispatchQueue.global(qos: .utility).async { [weak self] in
            guard let self else { return }
            let result: (String?, Data?)
            if let fetch { result = fetch(credentials) }
            else {
                let client = ServerClient(origin: resolveServerOrigin(credentials: credentials), token: credentials.token)
                let accountId = try? client.accountIdentity(cachedAccountId: credentials.accountId)
                if case .success(let (_, data)) = client.workspace() { result = (accountId, data) }
                else { result = (accountId, nil) }
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, generation == self.workspaceMetadataRefreshGeneration,
                      generation > self.workspaceMetadataAppliedGeneration,
                      let current = self.store.loadCredentials(), current.token == credentials.token,
                      current.serverOrigin == credentials.serverOrigin else { return }
                self.workspaceMetadataAppliedGeneration = generation
                if current.accountId == nil, let verifiedAccountId = result.0 {
                    guard self.store.cacheVerifiedAccountId(verifiedAccountId, for: credentials) else { return }
                    self.localVaultWindow?.credentialsChanged()
                    self.localVaultWindow?.accountIdentityVerificationStatus(verified: true)
                    if self.localVaultWindow != nil {
                        self.retryShareInboxDrain()
                        self.drainPendingExternalImports()
                    }
                    self.refreshCanonicalFinderDomain()
                } else if current.accountId == nil {
                    self.localVaultWindow?.accountIdentityVerificationStatus(verified: false)
                }
                // A failed workspace read cannot discard an independently
                // authenticated principal or authorize account-state adoption.
                guard let data = result.1, self.store.cacheWorkspace(data, for: credentials) else { return }
                guard self.localVaultWindow == nil else { return }
                self.syncFileProviderDomain(signalExistingDomain: true)
                self.scheduleSpotlightReindex()
                self.refreshUI()
            }
        }
    }

    private var canonicalFinderAllowed: Bool {
        // Preview bundles must not mutate the installed provider's account.
        Bundle.main.bundleIdentifier == Self.productionBundleIdentifier
            && ProcessInfo.processInfo.environment["TEXTTEXT_SERVER"] == nil
    }

    private func refreshCanonicalFinderDomain() {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.canonicalFinderAllowed, self.localVaultWindow != nil,
                  let credentials = self.store.loadCredentials() else { return }
            self.canonicalFinderDomain.refresh(credentials: credentials, origin: resolveServerOrigin(credentials: credentials))
        }
    }

    /// One stable "TextText" File Provider domain now spans every workspace: the
    /// root lists a folder per workspace, so the Finder Locations entry is a
    /// single "TextText" and the workspace name lives on the folder inside it.
    private static let fileProviderDomainId = "texttext"
    private static let fileProviderDomainName = "TextText"

    /// Warm account.json so the File Provider domain can register: syncFileProvider-
    /// Domain() needs a cached workspace handle, which a fresh sign-in does not yet
    /// have (the retired mirror engine's first pass used to populate it). A
    /// lightweight workspace fetch, no local writes; on success it drives the
    /// File Provider domain forward now that the identity is known.
    ///
    /// The GUI no longer has the mirror engine's 60s timer to auto-recover a
    /// transient sign-in fetch failure, so retry with bounded backoff; otherwise a
    /// single hiccup at sign-in would leave the user unsynced (no mount, no mirror)
    /// for the whole session. When identity is already cached, just (re)drive the
    /// domain - this also makes "Sync Now"/wake a recovery lever.
    private func seedCachedWorkspaceIfNeeded(attempt: Int = 0) {
        guard usesLegacyWorkspace, let credentials = store.loadCredentials() else { return }
        if credentials.accountId == nil { refreshWorkspaceMetadataAfterRemoteChange(); return }
        guard store.cachedWorkspace() == nil else {
            syncFileProviderDomain()
            return
        }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            guard let self else { return }
            let client = ServerClient(
                origin: resolveServerOrigin(credentials: credentials),
                token: credentials.token)
            switch client.workspace() {
            case .success(let (_, data)):
                guard self.store.cacheWorkspace(data, for: credentials) else { return }
                DispatchQueue.main.async { [weak self] in
                    self?.syncFileProviderDomain()
                }
            case .failure(let error):
                DispatchQueue.main.async { [weak self] in
                    guard let self,
                          self.store.loadCredentials() != nil,
                          self.store.cachedWorkspace() == nil else { return }
                    guard attempt < 5 else {
                        self.appendActivity(
                            "Could not reach TextText to set up sync (\(error.description)); "
                            + "use Sync Now to retry")
                        return
                    }
                    let delay = pow(2, Double(attempt)) // 1, 2, 4, 8, 16s
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                        self?.seedCachedWorkspaceIfNeeded(attempt: attempt + 1)
                    }
                }
            }
        }
    }

    /// Reconcile the single "TextText" File Provider domain with sign-in + cached
    /// workspace state, and (re)publish the credential handoff for the extension.
    /// The app holds one workspace token today, so the handoff carries a
    /// one-element workspace list; the extension already fans out per handle, so
    /// joining more workspaces later just appends descriptors.
    /// Whether this process may write the File Provider handoff or touch the
    /// registered domain. The mount is one shared resource on this Mac, and
    /// the handoff origin comes from `resolveServerOrigin`, so a development
    /// run with TEXTTEXT_SERVER set would repoint the REAL extension at a dev
    /// server that will later stop existing: that exact accident broke Finder
    /// sync on the owner's Mac on 2026-09-02, with every fetch failing once
    /// the dev server was gone. A dev preview keeps its hands off the domain
    /// entirely; TEXTTEXT_DEV_FILEPROVIDER=1 is the deliberate escape hatch
    /// for working on the File Provider itself against a local server.
    static func fileProviderDomainWritesAllowed(
        environment: [String: String]
    ) -> Bool {
        guard let override = environment["TEXTTEXT_SERVER"],
              !override.isEmpty else { return true }
        return environment["TEXTTEXT_DEV_FILEPROVIDER"] == "1"
    }

    private func syncFileProviderDomain(
        signalExistingDomain: Bool = false
    ) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in
                self?.syncFileProviderDomain(
                    signalExistingDomain: signalExistingDomain)
            }
            return
        }
        guard usesLegacyWorkspace else { return }
        guard Self.fileProviderDomainWritesAllowed(
            environment: ProcessInfo.processInfo.environment
        ) else {
            appendActivity(
                "Dev server override: leaving the File Provider mount alone")
            return
        }
        guard let credentials = store.loadCredentials() else {
            removeFileProviderDomain()
            return
        }
        // A completed sync repopulates transient workspace metadata. Keep the
        // existing domain while that cache is unavailable so wake/focus cannot
        // turn a temporary read failure into a destructive Finder reimport.
        guard let blog = store.cachedWorkspace()?.blog,
              !blog.handle.isEmpty else { return }
        let origin = resolveServerOrigin(credentials: credentials).absoluteString
        let handoff = FileProviderHandoff(version: 1, workspaces: [
            TextTextFileProviderKit.FileProviderWorkspace(
                name: blog.name.isEmpty ? blog.handle : blog.name,
                handle: blog.handle, origin: origin, token: credentials.token)
        ])
        let identity = [origin, blog.handle, blog.name, credentials.token]
            .joined(separator: "\u{0}")

        if fileProviderDesiredIdentity == identity {
            guard persistFileProviderHandoff(handoff) else {
                scheduleFileProviderRetry(identity: identity)
                return
            }
            if signalExistingDomain, registeredFileProviderDomain != nil {
                signalFileProviderChange()
            }
            return
        }

        fileProviderDesiredIdentity = identity
        fileProviderRemovalInFlight = false
        fileProviderDomainEpoch += 1
        let epoch = fileProviderDomainEpoch
        invalidateMaterialization()
        fileProviderRetry?.cancel()
        fileProviderRetry = nil
        fileProviderReconcileIdentity = identity

        guard persistFileProviderHandoff(handoff) else {
            fileProviderReconcileIdentity = nil
            appendActivity("File Provider credentials could not be published; retrying")
            scheduleFileProviderRetry(identity: identity)
            return
        }

        let identifier = NSFileProviderDomainIdentifier(rawValue: Self.fileProviderDomainId)
        NSFileProviderManager.getDomainsWithCompletionHandler { [weak self] domains, _ in
            DispatchQueue.main.async {
                guard let self,
                      self.fileProviderDomainEpoch == epoch,
                      self.fileProviderDesiredIdentity == identity else { return }
                // Only remove domains created by the old per-workspace scheme.
                // Other identifiers must never be treated as ours by accident.
                for domain in domains where domain.identifier.rawValue.hasPrefix("workspace-") {
                    self.removeFileProviderDomainPreservingLocalData(domain)
                }
                if let existing = domains.first(where: { $0.identifier == identifier }) {
                    // The domain is intentionally stable across app updates. An
                    // upgrade signals the existing cache; it never destroys the
                    // user's local replica or pending changes.
                    self.finishFileProviderReconcile(
                        domain: existing, handoff: handoff, epoch: epoch, identity: identity,
                        existingDomain: true)
                    return
                }
                self.addFileProviderDomain(
                    identifier: identifier, handoff: handoff,
                    epoch: epoch, identity: identity)
            }
        }
    }

    /// Legacy key (workspace name once labelled the mount); cleared on sign-out.
    private static let fpDomainNameKey = "fpDomainName"

    private func addFileProviderDomain(
        identifier: NSFileProviderDomainIdentifier, handoff: FileProviderHandoff,
        epoch: Int, identity: String
    ) {
        let domain = NSFileProviderDomain(
            identifier: identifier, displayName: Self.fileProviderDomainName)
        NSFileProviderManager.add(domain) { [weak self] error in
            DispatchQueue.main.async {
                guard let self else { return }
                guard self.fileProviderDomainEpoch == epoch,
                      self.fileProviderDesiredIdentity == identity else {
                    if error == nil, self.fileProviderDesiredIdentity == nil {
                        self.removeFileProviderDomainPreservingLocalData(domain)
                    }
                    return
                }
                if let error, (error as NSError).code != NSFileWriteFileExistsError {
                    self.appendActivity(
                        "File Provider register failed: \(error.localizedDescription)")
                    self.fileProviderReconcileIdentity = nil
                    self.scheduleFileProviderRetry(identity: identity)
                    return
                }
                self.finishFileProviderReconcile(
                    domain: domain, handoff: handoff, epoch: epoch, identity: identity,
                    existingDomain: false)
            }
        }
    }

    private func finishFileProviderReconcile(
        domain: NSFileProviderDomain, handoff: FileProviderHandoff,
        epoch: Int, identity: String, existingDomain: Bool
    ) {
        guard fileProviderDomainEpoch == epoch,
              fileProviderDesiredIdentity == identity else { return }
        guard persistFileProviderHandoff(handoff) else {
            fileProviderReconcileIdentity = nil
            scheduleFileProviderRetry(identity: identity)
            return
        }
        registeredFileProviderDomain = domain
        fileProviderStatusMonitor.bind(to: domain)
        fileProviderReconcileIdentity = nil
        // Where the mount lives is a cheap question, and everything that wants
        // an answer (Open Folder, Spotlight, the health check) is blocked until
        // it has one. It used to be answered only as a side effect of the
        // materialization walk, so holding that walk until ten seconds past
        // launch also withheld the mount's location for ten seconds, and the
        // launch health report failed because the mount had not resolved yet.
        resolveFileProviderRoot(domain: domain)
        if existingDomain, !handoff.workspaces.isEmpty,
           Self.needsFileProviderSchemaRepair(
            storedVersion: UserDefaults.standard.integer(
                forKey: Self.fileProviderSchemaVersionKey)
           ) {
            repairFileProviderSchema(
                domain: domain, handoff: handoff,
                epoch: epoch, identity: identity)
            return
        }
        UserDefaults.standard.set(
            Self.fileProviderSchemaVersion, forKey: Self.fileProviderSchemaVersionKey)
        signalFileProviderChange()
        scheduleFileProviderMaterialization(epoch: epoch, identity: identity)
        drainPendingItemLinks()
    }

    static func needsFileProviderSchemaRepair(storedVersion: Int) -> Bool {
        storedVersion < fileProviderSchemaVersion
    }

    enum FileProviderSchemaRepairDecision: Equatable {
        case rebuildCache
        case waitForPendingItems
        case retry
    }

    static func fileProviderSchemaRepairDecision(
        pendingCount: Int, error: Error?
    ) -> FileProviderSchemaRepairDecision {
        if error != nil { return .retry }
        return pendingCount == 0 ? .rebuildCache : .waitForPendingItems
    }

    /// A representation migration can leave Finder's downloaded replica with
    /// old `.md` files while the provider now advertises `.textbundle` packages.
    /// Reimporting preserves those stale paths, so File Provider can never create
    /// the replacement items. Rebuild the disposable provider cache only after
    /// Finder confirms there are no pending local edits. The server-backed
    /// workspace remains authoritative and is materialized again immediately.
    private func repairFileProviderSchema(
        domain: NSFileProviderDomain, handoff: FileProviderHandoff,
        epoch: Int, identity: String, attempt: Int = 0
    ) {
        guard fileProviderDomainEpoch == epoch,
              fileProviderDesiredIdentity == identity,
              !fileProviderSchemaRepairInFlight else { return }
        guard let provider = SystemFileProviderStatusProvider(domain) else {
            scheduleFileProviderSchemaRepair(
                domain: domain, handoff: handoff,
                epoch: epoch, identity: identity, attempt: attempt + 1)
            return
        }
        fileProviderSchemaRepairRetry?.cancel()
        fileProviderSchemaRepairRetry = nil
        fileProviderSchemaRepairInFlight = true
        fileProviderSchemaPendingEnumeration = provider.enumeratePendingItems {
            [weak self] pendingCount, error in
            DispatchQueue.main.async {
                guard let self else { return }
                self.fileProviderSchemaPendingEnumeration = nil
                guard self.fileProviderDomainEpoch == epoch,
                      self.fileProviderDesiredIdentity == identity else { return }
                switch Self.fileProviderSchemaRepairDecision(
                    pendingCount: pendingCount, error: error
                ) {
                case .retry:
                    self.fileProviderSchemaRepairInFlight = false
                    self.appendActivity(
                        "Finder migration check failed: "
                        + (error?.localizedDescription ?? "Unknown error"))
                    self.scheduleFileProviderSchemaRepair(
                        domain: domain, handoff: handoff,
                        epoch: epoch, identity: identity,
                        attempt: attempt + 1)
                case .waitForPendingItems:
                    self.fileProviderSchemaRepairInFlight = false
                    self.appendActivity(
                        "Waiting for \(pendingCount) Finder change"
                        + (pendingCount == 1 ? "" : "s")
                        + " before upgrading the local cache")
                    self.signalFileProviderChange()
                    self.scheduleFileProviderSchemaRepair(
                        domain: domain, handoff: handoff,
                        epoch: epoch, identity: identity,
                        attempt: attempt + 1)
                case .rebuildCache:
                    self.rebuildFileProviderCache(
                        domain: domain, handoff: handoff,
                        epoch: epoch, identity: identity,
                        attempt: attempt)
                }
            }
        }
    }

    private func rebuildFileProviderCache(
        domain: NSFileProviderDomain, handoff: FileProviderHandoff,
        epoch: Int, identity: String, attempt: Int
    ) {
        NSFileProviderManager.remove(domain, mode: .removeAll) {
            [weak self] _, error in
            DispatchQueue.main.async {
                guard let self else { return }
                self.fileProviderSchemaRepairInFlight = false
                guard self.fileProviderDomainEpoch == epoch,
                      self.fileProviderDesiredIdentity == identity else { return }
                if let error {
                    self.appendActivity(
                        "Finder cache upgrade failed: \(error.localizedDescription)")
                    self.scheduleFileProviderSchemaRepair(
                        domain: domain, handoff: handoff,
                        epoch: epoch, identity: identity,
                        attempt: attempt + 1)
                    return
                }

                self.registeredFileProviderDomain = nil
                self.fileProviderStatusMonitor.unbind()
                self.fileProviderUserVisibleURL = nil
                self.invalidateMaterialization()
                UserDefaults.standard.set(
                    Self.fileProviderSchemaVersion,
                    forKey: Self.fileProviderSchemaVersionKey)
                self.appendActivity("Upgraded Finder's local TextText cache")
                self.addFileProviderDomain(
                    identifier: domain.identifier, handoff: handoff,
                    epoch: epoch, identity: identity)
            }
        }
    }

    private func scheduleFileProviderSchemaRepair(
        domain: NSFileProviderDomain, handoff: FileProviderHandoff,
        epoch: Int, identity: String, attempt: Int
    ) {
        guard fileProviderDomainEpoch == epoch,
              fileProviderDesiredIdentity == identity else { return }
        fileProviderSchemaRepairRetry?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.repairFileProviderSchema(
                domain: domain, handoff: handoff,
                epoch: epoch, identity: identity, attempt: attempt)
        }
        fileProviderSchemaRepairRetry = work
        let delay = min(pow(2, Double(min(attempt, 4))), 30)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func scheduleFileProviderMaterialization(
        epoch: Int, identity: String, delay: TimeInterval = 2
    ) {
        let work = DispatchWorkItem { [weak self] in
            guard let self,
                  self.fileProviderDomainEpoch == epoch,
                  self.fileProviderDesiredIdentity == identity else { return }
            self.materializeWorkspace()
        }
        // Not just a cancel: cancelling the retry of a live campaign leaves
        // isMaterializing true, and the work item below calls in at attempt 0,
        // where the gate drops it. Invalidating ends the campaign and fences
        // any pass still running, so the fresh one can actually start.
        invalidateMaterialization()
        materializationRetry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func scheduleFileProviderRetry(identity: String) {
        guard fileProviderDesiredIdentity == identity else { return }
        fileProviderRetry?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.fileProviderDesiredIdentity == identity else { return }
            self.fileProviderDesiredIdentity = nil
            self.syncFileProviderDomain()
        }
        fileProviderRetry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: work)
    }

    private func removeFileProviderDomain() {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in self?.removeFileProviderDomain() }
            return
        }
        // A dev-server run may not remove the real mount either: signing out
        // of a preview instance must not unregister the installed app's
        // Finder domain.
        guard Self.fileProviderDomainWritesAllowed(
            environment: ProcessInfo.processInfo.environment
        ) else {
            appendActivity(
                "Dev server override: leaving the File Provider mount alone")
            return
        }
        guard !fileProviderRemovalInFlight else { return }
        fileProviderRemovalInFlight = true
        fileProviderDomainEpoch += 1
        let epoch = fileProviderDomainEpoch
        fileProviderDesiredIdentity = nil
        fileProviderReconcileIdentity = nil
        fileProviderRetry?.cancel()
        fileProviderRetry = nil
        fileProviderSchemaRepairRetry?.cancel()
        fileProviderSchemaRepairRetry = nil
        fileProviderSchemaPendingEnumeration?.cancel()
        fileProviderSchemaPendingEnumeration = nil
        fileProviderSchemaRepairInFlight = false
        invalidateMaterialization()
        registeredFileProviderDomain = nil
        fileProviderStatusMonitor.unbind()
        fileProviderUserVisibleURL = nil
        UserDefaults.standard.removeObject(forKey: Self.fileProviderSchemaVersionKey)
        UserDefaults.standard.removeObject(forKey: Self.fpDomainNameKey)
        FileProviderHandoffStore.clear()
        NSFileProviderManager.getDomainsWithCompletionHandler { [weak self] domains, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                guard self.fileProviderDomainEpoch == epoch else { return }
                self.fileProviderRemovalInFlight = false
                // Sign-out removes TextText from Locations, but all downloaded files
                // and any dirty local edits are preserved by File Provider.
                for domain in domains where
                    domain.identifier.rawValue == Self.fileProviderDomainId
                    || domain.identifier.rawValue.hasPrefix("workspace-") {
                    self.removeFileProviderDomainPreservingLocalData(domain)
                }
            }
        }
    }

    private func removeFileProviderDomainPreservingLocalData(_ domain: NSFileProviderDomain) {
        NSFileProviderManager.remove(
            domain, mode: .preserveDownloadedUserData
        ) { [weak self] preservedLocation, error in
            guard let error else {
                if let preservedLocation {
                    self?.appendActivity(
                        "Preserved local TextText files at \(preservedLocation.path)")
                }
                return
            }
            self?.appendActivity(
                "Could not remove old File Provider domain: \(error.localizedDescription)")
        }
    }

    /// Signal the registered domain that the workspace changed. Called from the
    /// app's existing long-poll; the long-poll lives here, not in the extension.
    private func signalFileProviderChange(serverReachable: Bool = false) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in
                self?.signalFileProviderChange(serverReachable: serverReachable)
            }
            return
        }
        guard let domain = registeredFileProviderDomain,
              let manager = NSFileProviderManager(for: domain) else { return }
        if serverReachable {
            let error = NSError(
                domain: NSFileProviderErrorDomain,
                code: NSFileProviderError.serverUnreachable.rawValue)
            manager.signalErrorResolved(error) { _ in }
        }
        manager.signalEnumerator(for: .rootContainer) { _ in }
        manager.signalEnumerator(for: .workingSet) { _ in }
        if let workspace = store.cachedWorkspace() {
            let handle = workspace.blog.handle
            manager.signalEnumerator(
                for: NSFileProviderItemIdentifier(
                    rawValue: TextTextItemIdentifier.workspace(handle).rawValue)
            ) { _ in }
            for folder in workspace.folders {
                manager.signalEnumerator(
                    for: NSFileProviderItemIdentifier(
                        rawValue: TextTextItemIdentifier.folder(
                            handle: handle, id: folder.id
                        ).rawValue)
                ) { _ in }
            }
        }
        // A remote change can add files; keep the workspace fully downloaded.
        materializeWorkspace()
    }

    /// Keep the workspace materialized on disk instead of dataless cloud
    /// placeholders: walk every folder (root -> workspace -> system folders ->
    /// posts) and read each file so the system downloads it (a dataless File
    /// Provider file materializes on read). Off the main thread, coalesced, and
    /// retried on a delay: a COLD first enumeration right after a domain
    /// (re)register can time out and cache a folder as empty, so we re-drive the
    /// walk until the tree lists fully and no file is still dataless.
    ///
    /// One pass is bounded and resumable, and WorkspaceMaterialization says why.
    /// What matters here is that a pass now ends on a budget instead of running
    /// until the tree is exhausted, so this can no longer hold the File Provider
    /// path open for minutes, and that the position survives the pass, so the
    /// bound costs progress rather than repeating it.
    private func materializeWorkspace(attempt: Int = 0, generation: Int? = nil) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in
                self?.materializeWorkspace(attempt: attempt, generation: generation)
            }
            return
        }
        guard let domain = registeredFileProviderDomain,
              let manager = NSFileProviderManager(for: domain) else {
            // A retry owns a campaign. Walking away from one without ending it
            // leaves isMaterializing true, and every later trigger is then
            // dropped by the gate below for the life of the process.
            if attempt > 0 { endMaterializationCampaign() }
            return
        }
        let activeGeneration: Int
        if attempt == 0 {
            if isMaterializing { return }
            let sinceLaunch = Date().timeIntervalSince(launchedAt)
            if sinceLaunch < Self.materializationLaunchHold {
                // Not yet. Hold the first campaign until the window has had the
                // link to itself, and coalesce every trigger that arrives in
                // the meantime onto one deferred start.
                let work = DispatchWorkItem { [weak self] in self?.materializeWorkspace() }
                materializationRetry?.cancel()
                materializationRetry = work
                DispatchQueue.main.asyncAfter(
                    deadline: .now() + (Self.materializationLaunchHold - sinceLaunch),
                    execute: work)
                return
            }
            isMaterializing = true
            materializationEpoch += 1
            activeGeneration = materializationEpoch
            materializationCancellation = MaterializationCancellation()
            // A campaign is a fresh walk. See materializationCursor.
            materializationCursor = nil
        } else {
            guard let generation, generation == materializationEpoch else { return }
            activeGeneration = generation
        }
        manager.getUserVisibleURL(for: .rootContainer) { [weak self] rootURL, _ in
            DispatchQueue.main.async {
                guard let self, activeGeneration == self.materializationEpoch else { return }
                guard let root = rootURL else {
                    self.endMaterializationCampaign()
                    return
                }
                self.fileProviderUserVisibleURL = root
                // The mount is the sole content source now: (re)point Spotlight
                // at it here so the launch race and every remote change re-drive
                // indexing against the freshly-resolved root.
                self.configureSpotlightIndexing(root: root)
                self.refreshUI()
                // A cursor for a different root describes a tree that is gone,
                // so `resumed(at:)` keeps the position only when the mount is
                // the same one.
                let cursor = self.materializationCursor?.resumed(at: root)
                    ?? MaterializationCursor.starting(at: root)
                let cancellation = self.materializationCancellation
                DispatchQueue.global(qos: .utility).async {
                let scoped = root.startAccessingSecurityScopedResource()
                let outcome = WorkspaceMaterialization.runPass(
                    cursor: cursor,
                    budget: .standard,
                    filesystem: LiveMaterializationFilesystem(),
                    now: Date.init,
                    isCancelled: { cancellation?.isCancelled ?? false })
                if scoped { root.stopAccessingSecurityScopedResource() }
                DispatchQueue.main.async {
                    guard activeGeneration == self.materializationEpoch else { return }
                    self.materializationCursor =
                        outcome.cursor.isFinished ? nil : outcome.cursor
                    self.reportMaterialization(outcome)
                    // A pass that got somewhere does not count against the
                    // attempt cap. The cap is there to stop a campaign that is
                    // retrying a cold tree forever, and a bounded pass now ends
                    // on its budget with work still owed, which is the opposite
                    // case: stopping there would leave the mount half
                    // downloaded until some unrelated trigger came along.
                    // Progress is finite, so a productive campaign still ends.
                    let progressed = outcome.downloaded > 0
                        || outcome.cursor.visited.count > cursor.visited.count
                    let nextAttempt = progressed ? 0 : attempt + 1
                    if outcome.incomplete && nextAttempt <= 5 {
                        let work = DispatchWorkItem { [weak self] in
                            self?.materializeWorkspace(
                                attempt: max(nextAttempt, 1), generation: activeGeneration)
                        }
                        self.materializationRetry?.cancel()
                        self.materializationRetry = work
                        DispatchQueue.main.asyncAfter(deadline: .now() + 6, execute: work)
                    } else {
                        self.isMaterializing = false
                        self.materializationRetry = nil
                    }
                }
            }
            }
        }
    }

    /// Stop the campaign that is running, if one is. Every path that abandons a
    /// campaign has to come through here: isMaterializing is the gate every
    /// trigger is tested against, so a campaign that ends without clearing it
    /// silently turns materialization off for the rest of the process.
    private func endMaterializationCampaign() {
        materializationRetry?.cancel()
        materializationRetry = nil
        // A pass already on the queue cannot be pulled back, so tell it to stop
        // between listings instead of leaving it to finish a tree the app has
        // stopped believing in.
        materializationCancellation?.cancel()
        materializationCancellation = nil
        materializationCursor = nil
        isMaterializing = false
    }

    /// End the campaign and make any pass still in flight unable to report:
    /// the epoch it was started under is gone, so its result is discarded
    /// instead of scheduling a retry for a tree that has been replaced.
    /// Publish where the mount is, independent of whether anything is being
    /// downloaded into it.
    private func resolveFileProviderRoot(domain: NSFileProviderDomain) {
        guard let manager = NSFileProviderManager(for: domain) else { return }
        let epoch = fileProviderDomainEpoch
        manager.getUserVisibleURL(for: .rootContainer) { [weak self] url, _ in
            DispatchQueue.main.async {
                guard let self, let url,
                      self.fileProviderDomainEpoch == epoch else { return }
                guard self.fileProviderUserVisibleURL != url else { return }
                self.fileProviderUserVisibleURL = url
                self.configureSpotlightIndexing(root: url)
                self.refreshUI()
            }
        }
    }

    private func invalidateMaterialization() {
        materializationEpoch += 1
        endMaterializationCampaign()
    }

    /// Say what a pass cost, because nothing did. A walk that ran for five
    /// minutes on every launch went unnoticed for months partly because it
    /// reported nothing at all, and every number in the budget is a guess until
    /// there is something to read it against.
    private func reportMaterialization(_ outcome: MaterializationOutcome) {
        guard !outcome.wasCancelled else { return }
        guard outcome.stoppedOnBudget || outcome.failedListings > 0
            || outcome.stillDataless > 0 || outcome.unclassified > 0 else {
            if outcome.downloaded > 0 {
                appendActivity("Downloaded \(outcome.downloaded) items for offline use")
            }
            return
        }
        var parts: [String] = []
        if outcome.downloaded > 0 {
            parts.append("downloaded \(outcome.downloaded)")
        }
        if !outcome.cursor.isFinished {
            parts.append("\(outcome.cursor.pending.count) folders to go")
        }
        if outcome.failedListings > 0 {
            parts.append("\(outcome.failedListings) did not list yet")
        }
        if outcome.stillDataless > 0 {
            parts.append("\(outcome.stillDataless) did not download yet")
        }
        if outcome.unclassified > 0 {
            parts.append("\(outcome.unclassified) unreadable")
        }
        let detail = parts.isEmpty ? "nothing to do yet" : parts.joined(separator: ", ")
        appendActivity("Still setting up offline files: \(detail)")
    }

    /// Publish the credential handoff to the shared keychain group the File
    /// Provider extension reads. Keychain, not the app-group container: a
    /// non-sandboxed app is blocked from writing a Group Container even when
    /// entitled (that write is sandbox-gated, EPERM), but the keychain is not.
    @discardableResult
    private func persistFileProviderHandoff(_ handoff: FileProviderHandoff) -> Bool {
        FileProviderHandoffStore.save(handoff)
    }

    // MARK: Self-install (move to /Applications), copied from partyparty

    private var isInstalled: Bool { installationPolicy.isInstalled }

    // Compiled out of the Store edition entirely, not merely left uncalled: the
    // copy and the /usr/bin/xattr spawn that strips com.apple.quarantine should
    // not be present in a sandboxed bundle at all.
    #if !TEXTTEXT_STORE
    /// Returns true when a move+relaunch is underway and this instance should
    /// do nothing further. `interactive` = invoked from a menu action (always
    /// prompt); otherwise it is the launch check (skippable only in dev).
    @discardableResult
    private func moveToApplicationsIfNeeded(interactive: Bool = false) -> Bool {
        let policy = installationPolicy
        guard policy.shouldOfferMove(interactive: interactive) else { return false }
        let src = policy.bundleURL

        let fm = FileManager.default
        var destDir = URL(fileURLWithPath: "/Applications", isDirectory: true)
        if !fm.isWritableFile(atPath: destDir.path) {
            // Non-admin account: fall back to the per-user Applications folder.
            destDir = fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)
            try? fm.createDirectory(at: destDir, withIntermediateDirectories: true)
        }
        let dest = destDir.appendingPathComponent(src.lastPathComponent)

        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Move \(appName) to the Applications folder?"
        alert.informativeText = "It will relaunch from there. Updates and permissions work best that way; takes a second, nothing to drag."
        alert.addButton(withTitle: "Move to Applications")
        alert.addButton(withTitle: "Not Now")
        guard alert.runModal() == .alertFirstButtonReturn else { return false }

        do {
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.copyItem(at: src, to: dest) // COPY works even from a translocated read-only mount
            // Strip quarantine on the new copy: the user already approved the
            // Gatekeeper first-open, and without this a programmatic move
            // (unlike a Finder drag) would still be app-translocated.
            let xattr = Process()
            xattr.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
            xattr.arguments = ["-dr", "com.apple.quarantine", dest.path]
            try? xattr.run()
            xattr.waitUntilExit()

            let cfg = NSWorkspace.OpenConfiguration()
            cfg.createsNewApplicationInstance = true
            cfg.arguments = [Self.moveToApplicationsRelaunchArgument]
            NSWorkspace.shared.openApplication(at: dest, configuration: cfg) { app, err in
                DispatchQueue.main.async {
                    // Only hand over if the new copy actually launched;
                    // terminating blindly could leave the user with NOTHING.
                    if app != nil { NSApp.terminate(nil); return }
                    let e = NSAlert()
                    e.messageText = "Couldn't relaunch from Applications"
                    e.informativeText = (err?.localizedDescription ?? "Unknown error")
                        + "\n\nThe copy IS in Applications; open it from there when you're ready."
                    e.runModal()
                    NSApp.terminate(nil) // this instance did no setup; don't linger half-alive
                }
            }
            return true
        } catch {
            let e = NSAlert()
            e.messageText = "Couldn't move \(appName)"
            e.informativeText = "\(error.localizedDescription)\n\nYou can drag it to Applications yourself; it keeps working from here meanwhile."
            e.runModal()
            return false
        }
    }
    #endif

    // MARK: Login item

    /// Opening at login is opt-in, through the menu toggle. The app used to
    /// enrol itself on first launch from an installed location and leave the
    /// toggle as the opt-out, which meant it added itself to System Settings >
    /// General > Login Items without ever asking.
    private var loginItemEnabled: Bool { SMAppService.mainApp.status == .enabled }

    /// Launch at login is on by default so the app is already resident and its
    /// window warm when the person first presses the summon shortcut, the way
    /// a launcher is always ready. Applied once: a person who turns it off in
    /// the menu is not overridden on the next launch. Only for a real install,
    /// never a dev build or a copy still running from Downloads, where a login
    /// item would point at a path that should not persist.
    private func applyLoginItemDefaultIfNeeded() {
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: Self.loginItemDefaultAppliedKey) else { return }
        guard isInstalled else { return }
        defaults.set(true, forKey: Self.loginItemDefaultAppliedKey)
        guard SMAppService.mainApp.status != .enabled else { return }
        do {
            try SMAppService.mainApp.register()
        } catch {
            appendActivity(
                "Could not enable launch at login: \(error.localizedDescription)")
        }
    }

    @objc private func toggleLoginItem() {
        do {
            if loginItemEnabled {
                try SMAppService.mainApp.unregister()
            } else {
                try SMAppService.mainApp.register()
            }
        } catch {
            appendActivity("Login item change failed: \(error.localizedDescription)")
        }
    }

    // MARK: Status item + menu

    private func setupStatusItem() {
        let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        self.statusItem = statusItem
        if let button = statusItem.button {
            // Keep the menu-bar identity aligned with the app icon: publishing
            // and text, not a generic compose control.
            button.image = nil
            button.title = "📰"
            button.toolTip = appName
        }
        let menu = NSMenu()
        menu.delegate = self // rebuilt on open so state is fresh
        statusItem.menu = menu
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        updateStatusMenu(menu, legacy: usesLegacyWorkspace)
    }

    func updateStatusMenu(_ menu: NSMenu, legacy: Bool) {
        menu.removeAllItems()
        if accountGateWindow != nil {
            menu.addItem(item("Open TextText", #selector(showMainWindowAction)))
            menu.addItem(item("Sign in", #selector(signInAction)))
            menu.addItem(.separator())
            menu.addItem(item("Quit \(appName)", #selector(quit)))
            return
        }
        if !legacy {
            let signedIn = store.loadCredentials() != nil
            menu.addItem(item("Open TextText", #selector(showMainWindowAction)))
            menu.addItem(item("Open workspace folder…", #selector(openLocalVaultAction)))
            menu.addItem(item("New note", #selector(newNoteAction)))
            menu.addItem(item(signedIn ? "Sign out" : "Sign in", signedIn ? #selector(signOutAction) : #selector(signInAction)))
            menu.addItem(.separator())
            menu.addItem(item("Quit \(appName)", #selector(quit)))
            return
        }

        let header = NSMenuItem(title: "\(linkHeadline())  ·  v\(appVersion)", action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)

        if case .waiting(let code, _, _) = linkController.state {
            let codeItem = NSMenuItem(title: "Code: \(code) (confirm in your browser)", action: nil, keyEquivalent: "")
            codeItem.isEnabled = false
            menu.addItem(codeItem)
            menu.addItem(item("Open Approval Page", #selector(reopenApprovalAction)))
        }
        if case .failed = linkController.state {
            menu.addItem(item("Try Linking Again", #selector(signInAction)))
        }

        if quickCaptureFeedback != .ready {
            let captureStatus = NSMenuItem(
                title: quickCaptureFeedback.title,
                action: #selector(openLastQuickCaptureAction),
                keyEquivalent: "")
            captureStatus.target = self
            captureStatus.isEnabled = {
                if case .saved(let receipts) = quickCaptureFeedback {
                    return !receipts.isEmpty
                }
                return false
            }()
            captureStatus.image = NSImage(
                systemSymbolName: quickCaptureFeedback.symbolName,
                accessibilityDescription: quickCaptureFeedback.title)
            menu.addItem(captureStatus)
        }
        if case .saved = quickCaptureFeedback {
            // The saved status row above opens the same exact artifact.
        } else if let handle = store.cachedWorkspace()?.blog.handle,
            let receipt = quickCaptureOutbox?.recentSavedReceipts(
                workspaceHandle: handle).first
        {
            menu.addItem(item(
                "Open \(receipt.title) in \(receipt.folderPath)",
                #selector(openLastQuickCaptureAction)))
        }
        if let handle = store.cachedWorkspace()?.blog.handle,
            let receipt = quickCaptureOutbox?.recentSavedReceipts(
                workspaceHandle: handle).first,
            receipt.canUndo
        {
            menu.addItem(item(
                "Undo capture \(receipt.title)",
                #selector(undoLastQuickCaptureAction)))
        }
        if case .failed(let count) = quickCaptureFeedback, count > 0 {
            menu.addItem(item(
                "Review failed captures…",
                #selector(reviewFailedCapturesAction)))
        }
        menu.addItem(.separator())

        // The primary action: the full workspace in a native window.
        let windowVisible = webWindow?.window?.isVisible == true
        menu.addItem(item(
            windowVisible ? "Hide TextText" : "Open TextText",
            #selector(toggleMainWindowAction),
            keyEquivalent: " ",
            modifiers: [.command, .shift]))
        menu.addItem(item(
            "Quick capture", #selector(quickCaptureAction),
            keyEquivalent: "c", modifiers: [.command, .shift]))
        menu.addItem(item(
            "Capture link", #selector(newBookmarkAction),
            keyEquivalent: "b", modifiers: [.command, .shift]))
        menu.addItem(item(
            "Capture clipboard", #selector(captureClipboardAction),
            keyEquivalent: "v", modifiers: [.command, .shift]))
        menu.addItem(.separator())

        menu.addItem(item("Open Folder", #selector(openFolderAction)))
        if let blog = store.cachedWorkspace()?.blog {
            menu.addItem(item("Open \(blog.name.isEmpty ? "Blog" : blog.name) in browser", #selector(openBlogAction)))
        }
        menu.addItem(item("Settings…", #selector(showStatusWindowAction)))
        menu.addItem(.separator())

        let login = item("Start \(appName) at Login", #selector(toggleLoginItem))
        login.state = loginItemEnabled ? .on : .off
        menu.addItem(login)
        // Dev builds carry no update config; the item would only apologize.
        if updater != nil {
            menu.addItem(item("Check for Updates…", #selector(checkUpdates)))
        }
        menu.addItem(.separator())
        menu.addItem(item("Quit \(appName)", #selector(quit)))
    }

    private func item(
        _ title: String,
        _ selector: Selector,
        keyEquivalent: String = "",
        modifiers: NSEvent.ModifierFlags = []
    ) -> NSMenuItem {
        let i = NSMenuItem(
            title: title, action: selector, keyEquivalent: keyEquivalent)
        i.keyEquivalentModifierMask = modifiers
        i.target = self
        return i
    }

    private func linkHeadline() -> String {
        if store.loadCredentials() != nil {
            if let blog = store.cachedWorkspace()?.blog, !blog.name.isEmpty {
                return "Linked as \(blog.name)"
            }
            return "Linked"
        }
        switch linkController.state {
        case .starting, .waiting: return "Linking…"
        default: return "Not linked"
        }
    }

    // MARK: Menu actions

    @objc private func newNoteAction() {
        localVaultWindow?.newDocument()
    }

    @objc private func openLocalVaultAction() {
        guard store.loadCredentials() != nil else { showMainWindow(); return }
        guard let entry = LocalVaultWindowController.entryURL else {
            let alert = NSAlert()
            alert.messageText = "The local editor is missing from this build"
            alert.informativeText = "Rebuild TextText with its bundled workspace resources."
            alert.runModal(); return
        }
        let controller = localVaultWindow ?? LocalVaultWindowController(entry: entry, verifiedCredentials: { [weak self] in
            guard let account = self?.store.loadCredentials() else { return nil }
            return LocalVaultAccountCredential(origin: resolveServerOrigin(credentials: account), token: account.token, accountId: account.accountId)
        })
        controller.onVerifyAccount = { [weak self] in
            self?.refreshLegacyAccountIdentityIfNeeded()
            return self?.store.loadCredentials()?.accountId != nil
        }
        controller.onSignIn = { [weak self] in self?.signIn() }
        controller.onSignOut = { [weak self] in self?.signOut() }
        controller.onSettings = { [weak self] in self?.showStatusWindow() }
        controller.onSelectedFolder = { [weak self, weak controller] in
            guard let self, let controller else { return }
            self.localVaultWindow = controller
            self.changeListener?.stop()
            self.materializationRetry?.cancel()
            self.fileProviderRetry?.cancel()
            self.quickCaptureRetry?.cancel()
            self.healthReporter = nil
            self.webWindow?.hide()
            self.retryShareInboxDrain()
            self.drainPendingExternalImports()
            controller.present()
        }
        // Hold the picker/controller until completion, including on first use.
        controller.chooseFolder { [weak self, controller] result in
            if case .failure(let error) = result, (error as NSError).code != NSUserCancelledError {
                self?.appendActivity(error.localizedDescription)
            }
            _ = controller
        }
    }

    @objc private func showInFinderAction() {
        guard let url = localVaultWindow?.finderSelectionURL else { return }
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    @objc private func openFolderAction() {
        if let selected = try? LocalVaultConfiguration.load(), let root = try? selected.resolvingRoot() {
            NSWorkspace.shared.open(root); return
        }
        // Only ever open the File Provider mount (the sole location now). Never
        // create/open a legacy `~/TextText` mirror.
        if let fileProviderUserVisibleURL {
            NSWorkspace.shared.open(fileProviderUserVisibleURL)
            return
        }
        guard let domain = registeredFileProviderDomain,
              let manager = NSFileProviderManager(for: domain) else {
            appendActivity(store.loadCredentials() == nil
                ? "Sign in to open your TextText folder"
                : "TextText folder is still setting up; try again in a moment")
            materializeWorkspace()
            return
        }
        manager.getUserVisibleURL(for: .rootContainer) { [weak self] url, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                if let url {
                    self.fileProviderUserVisibleURL = url
                    NSWorkspace.shared.open(url)
                } else {
                    self.appendActivity(
                        "TextText folder is still setting up; try again in a moment")
                    self.materializeWorkspace()
                }
            }
        }
    }

    @objc private func openBlogAction() {
        guard let blog = store.cachedWorkspace()?.blog else { return }
        let origin = resolveServerOrigin(credentials: store.loadCredentials())
        if let url = URL(string: "\(origin.absoluteString)/t/\(blog.handle)") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func showMainWindowAction() { showMainWindow() }
    @objc private func recoverOlderDraftsAction() { localVaultWindow?.recoverOlderDrafts() }
    @objc private func reviewSavedWorkAction() { localVaultWindow?.reviewSavedWork() }

    @objc private func toggleMainWindowAction() {
        if let localVaultWindow {
            if localVaultWindow.window?.isKeyWindow == true { localVaultWindow.window?.orderOut(nil) }
            else { localVaultWindow.present() }
            return
        }
        // Hide only when the window is actually in front of the person: it is
        // visible, the app is active, and it is the key window. Otherwise the
        // press is a summon, whether the app was in the background, on another
        // Space, or behind another window. Hiding a window the person cannot
        // see would make the shortcut feel dead every other press.
        let window = webWindow?.window
        let inFront = window?.isVisible == true
            && NSApp.isActive
            && window?.isKeyWindow == true
        if inFront {
            webWindow?.hide()
        } else {
            showMainWindow()
        }
    }

    @objc private func showStatusWindowAction() { showStatusWindow() }

    @objc private func signInAction() { signIn() }
    @objc private func signOutAction() { signOut() }

    @objc private func reopenApprovalAction() { linkController.reopenApproval() }

    @objc private func reloadWebWindowAction() { webWindow?.reloadFromOrigin() }

    @objc private func closeTabAction() {
        guard let webWindow, webWindow.window?.isKeyWindow == true else {
            NSApp.keyWindow?.performClose(nil)
            return
        }
        webWindow.closeTabOrWindow()
    }

    @objc private func undoAction() { if let localVaultWindow { localVaultWindow.editHistory("undo") } else { webWindow?.editHistory("undo") } }

    @objc private func redoAction() { if let localVaultWindow { localVaultWindow.editHistory("redo") } else { webWindow?.editHistory("redo") } }

    @objc private func goBackAction() { webWindow?.navigateHistory("back") }

    @objc private func goForwardAction() { webWindow?.navigateHistory("forward") }

    @objc private func checkUpdates() {
        guard let updater else { return } // dev build: the menu item is hidden anyway
        NSApp.activate(ignoringOtherApps: true) // Sparkle's alert needs a frontmost app
        // Sparkle can't update an app running from Downloads or a
        // translocated mount; offer the move first, it relaunches from
        // /Applications where the update just works.
        #if !TEXTTEXT_STORE
        if !isInstalled && Bundle.main.bundleURL.path.hasSuffix(".app") {
            if moveToApplicationsIfNeeded(interactive: true) { return } // relaunching
        }
        #endif
        updater.checkForUpdates()
    }

    @objc private func quit() { NSApp.terminate(nil) }

    // MARK: Main window (the web app)

    /// The full TextText web experience in a native window. The app is
    /// account-gated: it restores the last safe item or folder when available,
    /// or opens workspace home (`/start?to=home`). Stored app credentials are
    /// exchanged for a web session. An unlinked or
    /// expired installation completes account sign-in and approval in the
    /// system browser before returning here.
    private func showMainWindow(path: String? = nil) {
        warmMainWindow(path: path)
        hasRevealedInitialWindow = true
        if let accountGateWindow { accountGateWindow.present(); return }
        if let localVaultWindow { localVaultWindow.present(); return }
        webWindow?.present()
        #if DEBUG
        DebugLaunchMetric.mark("window-present")
        #endif
    }

    /// Builds the workspace window and starts loading its content without
    /// bringing it to the front. Called at launch so the first summon shows a
    /// window that is already warm, and so a login launch can wait hidden in
    /// the background instead of stealing focus the moment the session starts.
    private func configureNativeWindow(_ controller: WebAppWindowController) {
        controller.onNativeMenuState = { [weak self, weak controller] entries in
            guard let self, let controller, controller === self.webWindow, let menu = NSApp.mainMenu else { return }
            self.nativeMenu.update(entries, main: menu)
        }
        controller.onDropURLs = { [weak self] in self?.importDroppedURLs($0) }
        controller.onSharePath = { [weak self] path in
            guard let self, let url = URL(string: path, relativeTo: resolveServerOrigin(credentials: self.store.loadCredentials())) else { return }
            self.presentSharePicker(for: url.absoluteURL)
        }
        controller.makeExportPromise = { [weak self] id, title in
            guard let self else { return nil }
            return NativeTextPackPromise(title: title) { [weak self] completion in
                guard let self else { completion(nil, CocoaError(.userCancelled)); return }
                self.exportItem(id: id, completion: completion)
            }
        }
        controller.onClose = { [weak self, weak controller] in
            guard let self, let controller else { return }
            self.additionalWebWindows.removeAll { $0 === controller }
        }
        controller.requestNativeMenuState()
    }

    @objc private func newWorkspaceWindowAction() {
        guard usesLegacyWorkspace else { showMainWindow(); return }
        let credentials = store.loadCredentials()
        let origin = resolveServerOrigin(credentials: credentials)
        let home = store.cachedWorkspace().map { "/@" + $0.blog.handle }
        let controller = WebAppWindowController(
            origin: origin, startPath: "/start?to=home",
            appToken: credentials?.token, workspaceHomePath: home,
            onSystemSignInRequested: { [weak self] url in self?.signIn(providerHost: url.host) },
            onSignOutRequested: { [weak self] in self?.signOut() },
            onLinked: { [weak self] token, origin in self?.handleAppLinked(token: token, origin: origin) })
        // Secondary windows keep independent page state; only the primary frame is restored.
        controller.window?.setFrameAutosaveName("")
        additionalWebWindows.append(controller)
        configureNativeWindow(controller)
        controller.window?.cascadeTopLeft(from: webWindow?.window?.frame.origin ?? .zero)
        controller.present()
    }

    static func restoredWorkspacePath(origin: URL, handle: String?, token: String?) -> String? {
        guard let token else { return nil }
        let linkedPath = UserDefaults.standard.string(forKey: NativeWindowRestoration.linkedFallbackKey(origin: origin, token: token))
        if let linkedPath, NativeWindowRestoration.acceptsCookieSessionPath(linkedPath),
           handle.map({ NativeWindowRestoration.accepts(linkedPath, homePath: "/@" + $0) }) ?? true {
            return linkedPath
        }
        if let handle {
            let home = "/@" + handle
            let path = UserDefaults.standard.string(forKey: NativeWindowRestoration.key(origin: origin, homePath: home))
            if let path, NativeWindowRestoration.accepts(path, homePath: home) { return path }
        }
        return nil
    }

    private func importDroppedURLs(_ urls: [URL]) {
        guard urls.count <= 20 else {
            let alert = NSAlert()
            alert.messageText = "Import up to 20 items at a time"
            alert.runModal()
            return
        }
        guard let credentials = store.loadCredentials() else {
            let alert = NSAlert()
            alert.messageText = "Sign in to import dropped items"
            alert.informativeText = "These items were not imported. After signing in, drop them again."
            alert.runModal()
            signIn()
            return
        }
        let client = ServerClient(origin: resolveServerOrigin(credentials: credentials), token: credentials.token)
        // Refresh the destination window for this batch even if another becomes key.
        let destination = webWindow
        openFileQueue.async { [weak self, weak destination] in
            let result = NativeItemDrop.importBatch(urls) { args in
                _ = try client.command("create_item", args: args)
            }
            DispatchQueue.main.async {
                guard let self else { return }
                for name in result.imported { self.appendActivity("Imported \(name)") }
                if !result.imported.isEmpty { destination?.reloadFromOrigin() }
                if !result.failures.isEmpty {
                    let alert = NSAlert()
                    alert.messageText = "Could not import dropped items"
                    alert.informativeText = result.failures.joined(separator: "\n")
                    alert.runModal()
                }
            }
        }
    }

    private func exportItem(id: String, completion: @escaping (URL?, Error?) -> Void) {
        guard let credentials = store.loadCredentials(), let handle = store.cachedWorkspace()?.blog.handle,
              let domain = registeredFileProviderDomain, let manager = NSFileProviderManager(for: domain) else {
            completion(nil, CocoaError(.fileReadNoPermission)); return
        }
        openFileQueue.async { [weak self] in
            do {
                _ = try ServerClient(origin: resolveServerOrigin(credentials: credentials), token: credentials.token).command("read_item", args: ["id": id])
            } catch { completion(nil, error); return }
            let identifier = NSFileProviderItemIdentifier(rawValue: TextTextItemIdentifier.file(handle: handle, id: id).rawValue)
            manager.getUserVisibleURL(for: identifier) { url, error in
                guard let url else { completion(nil, error ?? CocoaError(.fileNoSuchFile)); return }
                guard url.pathExtension.lowercased() == "textpack", self?.store.loadCredentials()?.token == credentials.token else {
                    completion(nil, CocoaError(.fileReadNoPermission)); return
                }
                // NativeTextPackPromise advertises a coordinated representation.
                // Let the consumer coordinate at read time instead of lending it
                // a URL under a coordination scope that has already ended.
                completion(url, nil)
            }
        }
    }

    func makeAccountGateWindow() -> AccountGateWindowController {
        let controller = AccountGateWindowController()
        controller.onSignIn = { [weak self] in self?.signIn() }
        controller.onOtherSignIn = { [weak self] in self?.signIn(preferNativeApple: false) }
        controller.onRetrySignIn = { [weak self] in self?.signIn(preferNativeApple: false, restartActive: true) }
        controller.onCancelSignIn = { [weak self] in self?.authSession.cancel() }
        controller.setSignInState(authSession.state)
        return controller
    }

    private func warmMainWindow(path: String? = nil) {
        if accountGateWindow != nil || localVaultWindow != nil { return }
        if let entry = LocalVaultWindowController.entryURL {
            guard store.loadCredentials() != nil else {
                accountGateWindow = makeAccountGateWindow()
                return
            }
            localVaultWindow = LocalVaultWindowController(entry: entry, verifiedCredentials: { [weak self] in
            guard let account = self?.store.loadCredentials() else { return nil }
            return LocalVaultAccountCredential(origin: resolveServerOrigin(credentials: account), token: account.token, accountId: account.accountId)
        })
            localVaultWindow?.onVerifyAccount = { [weak self] in
                self?.refreshLegacyAccountIdentityIfNeeded()
                return self?.store.loadCredentials()?.accountId != nil
            }
            localVaultWindow?.onRemoteFilesChanged = { [weak self] in
                DispatchQueue.main.async {
                    guard let self, self.canonicalFinderAllowed else { return }
                    if !self.canonicalFinderDomain.signal() { self.refreshCanonicalFinderDomain() }
                }
            }
            localVaultWindow?.onSelectedFolder = { [weak self] in
                self?.retryShareInboxDrain()
                DispatchQueue.main.async { self?.drainPendingExternalImports() }
            }
            localVaultWindow?.onSignIn = { [weak self] in self?.signIn() }
            localVaultWindow?.onSignOut = { [weak self] in self?.signOut() }
            localVaultWindow?.onSettings = { [weak self] in self?.showStatusWindow() }
            return
        }
        if webWindow == nil {
            let credentials = store.loadCredentials()
            let origin = resolveServerOrigin(credentials: credentials)
            let cachedHandle = store.cachedWorkspace()?.blog.handle
            webWindow = WebAppWindowController(
                origin: origin,
                startPath: path ?? Self.restoredWorkspacePath(origin: origin, handle: cachedHandle, token: credentials?.token) ?? "/start?to=home",
                appToken: credentials?.token,
                // Lets the cookie fast path land on the workspace directly
                // instead of paying the /start redirect hop.
                workspaceHomePath: cachedHandle.flatMap {
                    $0.isEmpty ? nil : "/@\($0)"
                },
                onSystemSignInRequested: { [weak self] url in
                    self?.signIn(providerHost: url.host)
                },
                onSignOutRequested: { [weak self] in
                    self?.signOut()
                },
                onLinked: { [weak self] token, linkedOrigin in
                    self?.handleAppLinked(token: token, origin: linkedOrigin)
                })
        } else if let path {
            webWindow?.load(path: path)
        }
    }

    /// The web view minted a sync token in the background: store it and start
    /// syncing. No navigation here; the user is already on their workspace (the
    /// mint happens on that page), so reloading would only flicker.
    private func handleAppLinked(token: String, origin: URL) {
        guard store.loadCredentials() == nil else { return } // mint at most once
        let device = Host.current().localizedName ?? "this Mac"
        store.saveCredentials(Credentials(
            token: token,
            serverOrigin: origin.absoluteString,
            tokenName: "TextText on \(device)",
            linkedAt: Date()))
        appendActivity("Linked this Mac")
        // Fetch+cache the workspace, then register the File Provider domain
        // (the sole writer); no legacy mirror pass.
        seedCachedWorkspaceIfNeeded()
        captureAgent?.poke()
        // Drain anything shared before this Mac was linked.
        retryShareInboxDrain()
        retryQuickCaptureDrain()
        drainPendingExternalImports()
        refreshUI()
    }

    private func drainPendingExternalImports() {
        guard !pendingExternalImports.isEmpty, let window = localVaultWindow,
              let account = externalImportAccount else { return }
        for index in pendingExternalImports.indices where !pendingExternalImports[index].filing {
            let destination = pendingExternalImports[index].destination(account: account, root: window.externalImportRoot)
            guard let destination, window.acceptsQueuedFiling(account: account, root: destination) else { continue }
            pendingExternalImports[index].filing = true
            let pending = pendingExternalImports[index]
            window.importExternalNote(pending.item, account: account, root: destination) { [weak self] result in
                guard let self, let index = self.pendingExternalImports.firstIndex(where: { $0.id == pending.id }) else { return }
                switch result {
                case .success:
                    self.pendingExternalImports.remove(at: index)
                case .failure(let error):
                    self.pendingExternalImports[index].filing = false
                    self.appendActivity("Could not file the pending import: \(error.localizedDescription)")
                }
            }
        }
    }

    // MARK: Status / settings window

    private func showStatusWindow() {
        if statusWindow == nil {
            statusWindow = StatusWindowController(actions: .init(
                signIn: { [weak self] in self?.signIn() },
                cancelLink: { [weak self] in
                    guard let self else { return }
                    #if TEXTTEXT_STORE
                    if self.nativeAppleSignIn.isPresenting {
                        self.nativeAppleSignIn.cancel()
                        return
                    }
                    #endif
                    if self.authSession.isPresenting { self.authSession.cancel() }
                    else { self.linkController.cancel() }
                },
                reopenApproval: { [weak self] in self?.linkController.reopenApproval() },
                makeDefaultMarkdown: { [weak self] in self?.makeTextTextDefaultForMarkdown() }
            ))
        }
        refreshUI()
        NSApp.activate(ignoringOtherApps: true)
        statusWindow?.showWindow(nil)
        statusWindow?.window?.makeKeyAndOrderFront(nil)
    }

    private func appendActivity(_ message: String) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in self?.appendActivity(message) }
            return
        }
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.dateFormat = "HH:mm"
        activityLog.append("\(df.string(from: Date()))  \(message)")
        if activityLog.count > 100 { activityLog.removeFirst(activityLog.count - 100) }
        refreshUI()
    }

    private func refreshUI() {
        guard let statusWindow else { return }

        var accountLine = "Not signed in"
        var accountDetail: String?
        var linkCode: String?
        var linkHint: String?
        let credentials = store.loadCredentials()
        let linked = credentials != nil

        if credentials != nil {
            accountLine = "Signed in to TextText"
        }
        var linkFailed = false
        var waitingApproval = false
        switch linkController.state {
        case .starting:
            accountLine = "Linking…"
        case .waiting(let code, _, _):
            accountLine = "Waiting for approval"
            waitingApproval = true
            linkCode = code
            linkHint = "Confirm this code matches the one in your browser"
        case .failed(let message):
            // The failure IS the headline; buried small print taught the
            // owner nothing when a code quietly expired.
            accountLine = message
            linkHint = "Click Try Again to get a fresh code."
            linkFailed = true
        case .idle:
            break
        }

        if let presentation = AuthSessionController.presentation(for: authSession.state) {
            accountLine = presentation.headline
            accountDetail = nil
            linkCode = nil
            linkHint = presentation.hint
            linkFailed = presentation.failed
            waitingApproval = false
        }
        #if TEXTTEXT_STORE
        switch nativeAppleSignIn.state {
        case .presenting:
            accountLine = "Finish signing in with Apple"
            accountDetail = nil
            linkCode = nil
            linkHint = "Complete sign-in in the Apple sheet."
            linkFailed = false
            waitingApproval = false
        case .failed(let message):
            accountLine = message
            accountDetail = nil
            linkCode = nil
            linkHint = "Try signing in again."
            linkFailed = true
            waitingApproval = false
        case .idle:
            break
        }
        #endif

        var signingIn = linkController.isLinking || authSession.isPresenting
        #if TEXTTEXT_STORE
        signingIn = signingIn || nativeAppleSignIn.isPresenting
        #endif
        statusWindow.refresh(StatusModel(
            accountLine: accountLine,
            accountDetail: accountDetail,
            linkCode: linkCode,
            linkHint: linkHint,
            linked: linked,
            linking: signingIn,
            linkFailed: linkFailed,
            waitingApproval: waitingApproval,
            isDefaultForMarkdown: MarkdownDefaultHandler.isDefault()
        ))
    }

    /// Make TextText the system default for .md files (from the status window). No
    /// prompt: Launch Services just updates the binding, like a browser claiming
    /// the default. Reflect success/failure in the activity log + button state.
    private func makeTextTextDefaultForMarkdown() {
        MarkdownDefaultHandler.makeDefault { [weak self] error in
            DispatchQueue.main.async {
                if let error {
                    self?.appendActivity("Could not set TextText as the .md default: \(error.localizedDescription)")
                } else {
                    self?.appendActivity("TextText is now the default app for .md files")
                }
                self?.refreshUI()
            }
        }
    }

    // MARK: Main menu (Cmd+W / Cmd+Q / copy-paste for the window)

    func buildMainMenu(legacy: Bool) -> NSMenu {
        let main = NSMenu()

        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        _ = appMenu.addItem(withTitle: "About \(appName)",
                            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        _ = appMenu.addItem(withTitle: "Hide \(appName)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        _ = appMenu.addItem(withTitle: "Quit \(appName)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fileItem = NSMenuItem(title: "File", action: nil, keyEquivalent: "")
        main.addItem(fileItem)
        let file = NSMenu(title: "File")
        fileItem.submenu = file
        let newWindow = file.addItem(withTitle: "New window", action: #selector(newWorkspaceWindowAction), keyEquivalent: "n")
        newWindow.keyEquivalentModifierMask = [.command, .option]
        newWindow.target = self
        let openVault = file.addItem(withTitle: "Open workspace folder…", action: #selector(openLocalVaultAction), keyEquivalent: "o")
        openVault.keyEquivalentModifierMask = [.command, .shift]
        openVault.target = self
        if !legacy {
            let reveal = file.addItem(withTitle: "Show in Finder", action: #selector(showInFinderAction), keyEquivalent: "")
            reveal.target = self
            let review = file.addItem(withTitle: "Review saved work…", action: #selector(reviewSavedWorkAction), keyEquivalent: "")
            review.target = self
            let older = file.addItem(withTitle: "Recover older drafts…", action: #selector(recoverOlderDraftsAction), keyEquivalent: "")
            older.target = self
            let newNote = file.addItem(withTitle: "New note", action: #selector(newNoteAction), keyEquivalent: "n")
            newNote.target = self
        } else {
            let quickCapture = file.addItem(
                withTitle: "Quick capture",
                action: #selector(quickCaptureAction),
                keyEquivalent: " ")
            quickCapture.keyEquivalentModifierMask = [.command, .shift]
            quickCapture.target = self
            let openCapture = file.addItem(
                withTitle: "Open last capture",
                action: #selector(openLastQuickCaptureAction),
                keyEquivalent: "")
            openCapture.target = self
            let undoCapture = file.addItem(
                withTitle: "Undo last capture",
                action: #selector(undoLastQuickCaptureAction),
                keyEquivalent: "")
            undoCapture.target = self
            let failedCaptures = file.addItem(
                withTitle: "Review failed captures…",
                action: #selector(reviewFailedCapturesAction),
                keyEquivalent: "")
            failedCaptures.target = self
        }
        file.addItem(.separator())


        let editItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        editItem.submenu = edit
        if !legacy {
            let undo = edit.addItem(withTitle: "Undo", action: #selector(undoAction), keyEquivalent: "z")
            undo.target = self
            let redo = edit.addItem(withTitle: "Redo", action: #selector(redoAction), keyEquivalent: "z")
            redo.target = self; redo.keyEquivalentModifierMask = [.command, .shift]
            edit.addItem(.separator())
        }
        _ = edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        _ = edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        _ = edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        _ = edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let viewItem = NSMenuItem(title: "View", action: nil, keyEquivalent: "")
        main.addItem(viewItem)
        let view = NSMenu(title: "View")
        viewItem.submenu = view
        if legacy {
            let reload = view.addItem(withTitle: "Reload", action: #selector(reloadWebWindowAction), keyEquivalent: "r")
            reload.target = self
        }
        let fullScreen = view.addItem(withTitle: "Enter full screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullScreen.keyEquivalentModifierMask = [.command, .control]

        let windowItem = NSMenuItem(title: "Window", action: nil, keyEquivalent: "")
        main.addItem(windowItem)
        let window = NSMenu(title: "Window")
        windowItem.submenu = window
        _ = window.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        _ = window.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        _ = window.addItem(withTitle: "Bring all to front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
        let close = file.addItem(withTitle: "Close", action: #selector(closeTabAction), keyEquivalent: "w")
        close.target = self

        return main
    }
}
