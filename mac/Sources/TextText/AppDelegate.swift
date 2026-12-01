import AppKit
import Carbon.HIToolbox
import CoreSpotlight
import FileProvider
import ServiceManagement
import TextTextFileProviderKit
import TextTextShareCore
import TextTextWorkspaceCore

/// Opens the bundled file workspace and coordinates native app lifecycle,
/// account sign-in, Finder integration, and incoming files.
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate,
    NSMenuItemValidation
{
    private static let productionBundleIdentifier = "app.texttext.mac"
    private static let moveToApplicationsRelaunchArgument = "--texttext-moved-to-applications"
    private static let duplicateInstanceRecheckDelay: TimeInterval = 0.5
    // Set once we have applied the launch-at-login default, so turning it off
    // in the menu is never overridden by the default on a later launch.
    private static let loginItemDefaultAppliedKey = "TextTextLoginItemDefaultApplied"

    private enum WorkspaceRuntime {
        case canonical(entry: URL)
        case repair
    }

    private let store: StateStore
    // Window and account transitions keep the runtime chosen for this launch.
    private let workspaceRuntime: WorkspaceRuntime
    private let revealCodexSetup: (AppDelegate) -> Void
    private let canonicalFinderDomain = CanonicalFinderDomainController()
    override convenience init() { self.init(store: StateStore()) }
    init(store: StateStore, localVaultWindow: LocalVaultWindowController? = nil,
         bundledVaultEntry: URL? = LocalVaultWindowController.entryURL,
         authSession: AuthSessionController? = nil,
         revealCodexSetup: @escaping (AppDelegate) -> Void = { $0.showMainWindow() }) {
        self.store = store
        self.revealCodexSetup = revealCodexSetup
        if let entry = localVaultWindow?.entry ?? bundledVaultEntry {
            workspaceRuntime = .canonical(entry: entry)
        } else {
            workspaceRuntime = .repair
        }
        self.authSession = authSession ?? AuthSessionController(store: store)
        #if TEXTTEXT_STORE
        self.nativeAppleSignIn = NativeAppleSignInController(store: store)
        #endif
        self.localVaultWindow = localVaultWindow
        super.init()
        configureSignInControllers()
    }
    private let authSession: AuthSessionController
    #if TEXTTEXT_STORE
    private let nativeAppleSignIn: NativeAppleSignInController
    #endif
    private var updater: Updater?          // created AFTER the move check; Sparkle must
                                           // never download into a translocated/Downloads copy
    private var statusItem: NSStatusItem?
    private var statusWindow: StatusWindowController?
    private var localVaultWindow: LocalVaultWindowController?
    private var terminationPending = false
    private var accountGateWindow: AccountGateWindowController?
    private(set) var workspaceRepairWindow: WorkspaceRepairWindowController?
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
    // Launch Services can deliver setup links and files before the app has
    // configured its device state and windows. Nil means startup finished.
    private(set) var pendingLaunchURLBatches: [[URL]]? = []
    // Main-thread generations for remote workspace metadata refreshes. A slower
    // older response may fill the cache after a newer request fails, but may not
    // overwrite a newer response that already landed.
    private var workspaceMetadataRefreshGeneration: UInt64 = 0
    private var workspaceMetadataAppliedGeneration: UInt64 = 0
    private var healthReporter: AppHealthReporter?
    private var accountActionFailure: String?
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
        if needsWorkspaceRepair {
            let menu = buildMainMenu()
            NSApp.mainMenu = menu
            NSApp.windowsMenu = menu.item(withTitle: "Window")?.submenu
            warmMainWindow()
            if NSApp.isActive { showMainWindow() }
            deliverPendingLaunchURLs()
            return
        }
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
                self?.canonicalFinderDomain.healthSnapshot.severity == .working })
        }
        let mainMenu = buildMainMenu()
        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = mainMenu.item(withTitle: "Window")?.submenu

        applyLoginItemDefaultIfNeeded()
        if NSApp.isActive {
            showMainWindow()
        }

        setupStatusItem()
        // The Share extension's durable inbox belongs to every app window mode.
        // A file-based workspace must still drain captures, and signed-out
        // startup keeps them queued until handleSignedIn retries the drain.
        configureShareInbox()
        // Older device credentials still need a verified account ID before
        // the canonical Finder domain can register.
        if localVaultWindow != nil {
            refreshLegacyAccountIdentityIfNeeded()
            refreshCanonicalFinderDomain()
        } else if accountGateWindow != nil, canonicalFinderAllowed {
            canonicalFinderDomain.suspend()
        }

        canonicalFinderDomain.onHealthChange = { [weak self] snapshot in
            guard let self else { return }
            let busy = snapshot.severity == .working
            if self.wasBusy && !busy {
                self.updater?.busyDidEnd()
            }
            self.wasBusy = busy
            self.refreshUI()
        }
        healthReporter = AppHealthReporter(
            stateStore: store,
            syncRootProvider: { [weak self] in
                guard let self else { return nil }
                if Thread.isMainThread { return self.canonicalFinderDomain.healthRoot }
                return DispatchQueue.main.sync { self.canonicalFinderDomain.healthRoot }
            },
            finderStatusProvider: { [weak self] in
                guard let self else { return .unavailable }
                if Thread.isMainThread {
                    return self.canonicalFinderDomain.healthSnapshot
                }
                return DispatchQueue.main.sync {
                    self.canonicalFinderDomain.healthSnapshot
                }
            },
            fileProviderDomainEnabledProvider: { [weak self] in
                guard let self else { return nil }
                if Thread.isMainThread {
                    return self.canonicalFinderDomain.healthDomainEnabled
                }
                return DispatchQueue.main.sync {
                    self.canonicalFinderDomain.healthDomainEnabled
                }
            },
            canonicalFinder: true)
        if localVaultWindow == nil { healthReporter?.start() }

        let workspaceCenter = NSWorkspace.shared.notificationCenter
        workspaceCenter.addObserver(
            self, selector: #selector(systemDidResume(_:)),
            name: NSWorkspace.didWakeNotification, object: nil)
        workspaceCenter.addObserver(
            self, selector: #selector(systemDidResume(_:)),
            name: NSWorkspace.sessionDidBecomeActiveNotification, object: nil)

        deliverPendingLaunchURLs()
    }

    func deliverPendingLaunchURLs() {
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
        guard !needsWorkspaceRepair else { return }
        for url in urls where url.scheme == "texttext-app" {
#if !TEXTTEXT_STORE
            if AuthSessionController.isCodexSetupURL(url) {
                if store.loadCredentials() == nil { revealCodexSetup(self) }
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
        if !urlDrops.isEmpty {
            let account = externalImportAccount
            let root = localVaultWindow?.externalImportRoot
            for url in urlDrops {
                if let item = OpenFileHandler.externalBookmarkImport(for: url) {
                    retainExternalImport(item, account: account, root: root)
                }
            }
            showMainWindow()
            if root == nil { appendActivity("Open a workspace folder to file the pending links.") }
            drainPendingExternalImports()
        }
        for url in fileURLs where url.isFileURL || !NativeItemDrop.accepts(url) {
            guard OpenFileHandler.isSupported(url) else {
                appendActivity("Could not open \(url.lastPathComponent): unsupported file type")
                continue
            }
            openExternalOrFileProviderItem(url)
        }
    }

    private func openExternalOrFileProviderItem(_ url: URL) {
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
                } else if domain?.rawValue == Self.retainedFinderDomainID {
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

    private func retainExternalImport(_ item: ExternalNoteImport, account: LocalVaultAccountCredential?, root: URL?) {
        let bytes = pendingExternalImports.reduce(item.body.utf8.count) { $0 + $1.item.body.utf8.count }
        guard pendingExternalImports.count < 32, bytes <= OpenFileHandler.maximumPendingImportBytes else {
            appendActivity("The import queue is full. Open the original file again after filing the pending imports.")
            return
        }
        pendingExternalImports.append(PendingExternalImport(item: item, account: account, root: root))
    }

    private func enqueueExternalImport(_ item: ExternalNoteImport, account: LocalVaultAccountCredential?, root: URL?) {
        retainExternalImport(item, account: account, root: root)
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
        guard let itemId = target.itemId,
              let link = Self.storedItemLink(id: itemId, mode: mode) else { showMainWindow(); return }
        openTextTextItem(link)
    }

    static func storedItemLink(id: String, mode: TextTextItemOpenMode? = nil) -> TextTextItemLink? {
        guard TextTextItemLink.isValidItemId(id) else { return nil }
        var parts = URLComponents()
        parts.scheme = "texttext-app"
        parts.host = "item"
        parts.path = "/\(id)"
        parts.queryItems = mode.map { [URLQueryItem(name: "mode", value: $0.rawValue)] }
        return parts.url.flatMap(TextTextItemLink.init(url:))
    }

    func application(
        _ application: NSApplication,
        continue userActivity: NSUserActivity,
        restorationHandler: @escaping ([any NSUserActivityRestoring]) -> Void
    ) -> Bool {
        guard !needsWorkspaceRepair, userActivity.activityType == CSSearchableItemActionType,
              let id = userActivity.userInfo?[CSSearchableItemActivityIdentifier] as? String else {
            return false
        }
        guard let link = Self.storedItemLink(id: id) else { return false }
        openTextTextItem(link)
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        cancelSignInForTermination()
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
        cancelSignInForTermination()
        guard !needsWorkspaceRepair else { return }
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        quickCaptureRetry?.cancel()
        quickCaptureHotKey?.unregister()
        quickBookmarkHotKey?.unregister()
        toggleWindowHotKey?.unregister()
        clipboardCaptureHotKey?.unregister()
    }

    private func cancelSignInForTermination() {
        if authSession.isPresenting { authSession.cancel() }
        #if TEXTTEXT_STORE
        if nativeAppleSignIn.isPresenting { nativeAppleSignIn.cancel() }
        #endif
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
        guard !needsWorkspaceRepair else { return }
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
        if localVaultWindow != nil {
            refreshLegacyAccountIdentityIfNeeded()
            refreshCanonicalFinderDomain()
        }
    }

    private var needsWorkspaceRepair: Bool {
        if case .repair = workspaceRuntime { return true }
        return false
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
                self?.signalCanonicalFinderDomain()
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
                    self.signalCanonicalFinderDomain()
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
                self.refreshCanonicalFinderDomain()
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
        guard let accountId = credentials.accountId else { return }
        let account = LocalVaultAccountCredential(origin: resolveServerOrigin(credentials: credentials),
            token: credentials.token, accountId: accountId)
        DispatchQueue.main.async { [weak self] in
            self?.localVaultWindow?.fileShareInbox(records, reader: reader, account: account) { [weak self] failures in
                for failure in failures { self?.appendActivity("Share inbox: \(failure)") }
            }
        }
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
                openTextTextItem(link, manageAccess: true)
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
        if let button = statusItem?.button {
            picker.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        } else {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(url.absoluteString, forType: .string)
            appendActivity("Copied the TextText link")
        }
    }

    /// Resolve stable IDs only through the active, verified workspace mirror.
    private func openTextTextItem(_ link: TextTextItemLink, manageAccess: Bool = false) {
        warmMainWindow()
        localVaultWindow?.openItemLink(link, manageAccess: manageAccess)
        showMainWindow()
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

    // MARK: Account

    /// Switch the app to its signed-in workspace after credentials are saved.
    private func handleSignedIn(_ credentials: Credentials) {
        accountActionFailure = nil
        accountGateWindow?.close()
        accountGateWindow = nil
        warmMainWindow()
        guard let localVaultWindow else { return }
        refreshLegacyAccountIdentityIfNeeded()
        refreshCanonicalFinderDomain()
        localVaultWindow.credentialsChanged()
        retryShareInboxDrain()
        drainPendingExternalImports()
        localVaultWindow.present()
        refreshUI()
    }

    private func signIn(providerHost: String? = nil, preferNativeApple: Bool = true) {
        guard !needsWorkspaceRepair, !authSession.isPresenting else { return }
        accountActionFailure = nil
        showMainWindow()
        #if TEXTTEXT_STORE
        if preferNativeApple && (providerHost == nil || providerHost?.lowercased() == "appleid.apple.com") {
            authSession.cancel()
            nativeAppleSignIn.begin(serverOrigin: resolveServerOrigin(credentials: nil), presentationWindow: accountGateWindow?.window ?? localVaultWindow?.window)
            return
        }
        nativeAppleSignIn.cancel()
        #endif
        authSession.begin(serverOrigin: resolveServerOrigin(credentials: nil),
                          presentationWindow: accountGateWindow?.window ?? localVaultWindow?.window)
    }

    func signOut(completion: @escaping (Result<Void, Error>) -> Void = { _ in }) {
        guard !needsWorkspaceRepair else { completion(.failure(CancellationError())); return }
        let expected = store.loadCredentials()
        if let localVaultWindow {
            localVaultWindow.flushForSignOut { [weak self, weak localVaultWindow] saved in
                guard let self, let localVaultWindow, self.localVaultWindow === localVaultWindow else {
                    completion(.failure(CancellationError())); return
                }
                guard saved else {
                    self.failSignOut("TextText could not finish saving the open document. Resolve its save warning and try again.", completion: completion)
                    return
                }
                self.finishSignOut(expected: expected, completion: completion)
            }
            return
        }
        finishSignOut(expected: expected, completion: completion)
    }

    private func failSignOut(_ message: String, completion: (Result<Void, Error>) -> Void) {
        accountActionFailure = message
        appendActivity(message)
        completion(.failure(NSError(domain: "TextTextAccount", code: 1, userInfo: [NSLocalizedDescriptionKey: message])))
    }

    private func finishSignOut(expected: Credentials?, completion: (Result<Void, Error>) -> Void) {
        authSession.cancel()
        #if TEXTTEXT_STORE
        nativeAppleSignIn.cancel()
        #endif
        guard store.deleteCredentials(ifMatches: expected) else {
            // A concurrent account change or partial filesystem failure must
            // fence this window against the credential that actually remains.
            localVaultWindow?.credentialsChanged()
            failSignOut("TextText could not remove this Mac's saved session. Your local files are kept. Resolve the session storage problem and try signing out again.", completion: completion)
            return
        }
        accountActionFailure = nil
        completion(.success(()))
        if canonicalFinderAllowed { DispatchQueue.main.async { self.canonicalFinderDomain.suspend() } }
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
        refreshUI()
    }

    // MARK: File Provider domain

    /// Verify the principal on older device credentials without changing the workspace.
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
                if let data = result.1 { self.store.cacheWorkspace(data, for: credentials) }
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

    // Used only to recognize OS open events from the retained Finder mount.
    private static let retainedFinderDomainID = "texttext"

    @MainActor
    private func signalCanonicalFinderDomain() {
        guard canonicalFinderAllowed, localVaultWindow != nil else { return }
        if !canonicalFinderDomain.signal() { refreshCanonicalFinderDomain() }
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
        menu.removeAllItems()
        if needsWorkspaceRepair {
            menu.addItem(item("Open TextText", #selector(showMainWindowAction)))
            menu.addItem(item("Quit \(appName)", #selector(quit)))
            return
        }
        if accountGateWindow != nil {
            menu.addItem(item("Open TextText", #selector(showMainWindowAction)))
            menu.addItem(item("Sign in", #selector(signInAction)))
            menu.addItem(.separator())
            menu.addItem(item("Quit \(appName)", #selector(quit)))
            return
        }
        let signedIn = store.loadCredentials() != nil
        if accountActionFailure != nil {
            let failure = NSMenuItem(title: "Sign-out needs attention", action: nil, keyEquivalent: "")
            failure.isEnabled = false
            menu.addItem(failure)
        }
        menu.addItem(item("Open TextText", #selector(showMainWindowAction)))
        menu.addItem(item("Open workspace folder…", #selector(openLocalVaultAction)))
        menu.addItem(item("New note", #selector(newNoteAction)))
        menu.addItem(item(signedIn ? "Sign out" : "Sign in", signedIn ? #selector(signOutAction) : #selector(signInAction)))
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

    private func accountHeadline() -> String {
        if store.loadCredentials() != nil {
            if let blog = store.cachedWorkspace()?.blog, !blog.name.isEmpty {
                return "Linked as \(blog.name)"
            }
            return "Linked"
        }
        return "Not linked"
    }

    // MARK: Menu actions

    @objc private func newNoteAction() {
        localVaultWindow?.newDocument()
    }

    @objc private func openLocalVaultAction() {
        guard store.loadCredentials() != nil else { showMainWindow(); return }
        guard case let .canonical(entry) = workspaceRuntime else {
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
        controller.onSignOut = { [weak self] completion in
            guard let self else { completion(.failure(CancellationError())); return }
            self.signOut(completion: completion)
        }
        controller.onSettings = { [weak self] in self?.showStatusWindow() }
        controller.onSelectedFolder = { [weak self, weak controller] in
            guard let self, let controller else { return }
            self.localVaultWindow = controller
            self.quickCaptureRetry?.cancel()
            self.healthReporter = nil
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

    @objc private func openBlogAction() {
        guard let blog = store.cachedWorkspace()?.blog else { return }
        let origin = resolveServerOrigin(credentials: store.loadCredentials())
        if let url = URL(string: "\(origin.absoluteString)/t/\(blog.handle)") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func showMainWindowAction() { showMainWindow() }
    @objc private func recoverOlderDraftsAction() { localVaultWindow?.recoverOlderDrafts(captureBaseDirs: store.legacyCaptureBaseDirs) }
    @objc private func reviewSavedWorkAction() { localVaultWindow?.reviewSavedWork() }

    @objc private func toggleMainWindowAction() {
        if let localVaultWindow {
            if localVaultWindow.window?.isKeyWindow == true { localVaultWindow.window?.orderOut(nil) }
            else { localVaultWindow.present() }
            return
        }
        showMainWindow()
    }

    @objc private func showStatusWindowAction() { showStatusWindow() }

    @objc private func signInAction() { signIn() }
    @objc private func signOutAction() { signOut() }

    @objc private func closeTabAction() { NSApp.keyWindow?.performClose(nil) }

    @objc private func undoAction() { localVaultWindow?.editHistory("undo") }

    @objc private func redoAction() { localVaultWindow?.editHistory("redo") }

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

    // MARK: Workspace window

    private func showMainWindow() {
        warmMainWindow()
        hasRevealedInitialWindow = true
        if let accountGateWindow { accountGateWindow.present(); return }
        if let localVaultWindow { localVaultWindow.present(); return }
        if let workspaceRepairWindow { workspaceRepairWindow.present(); return }
        #if DEBUG
        DebugLaunchMetric.mark("window-present")
        #endif
    }

    @objc private func newWorkspaceWindowAction() { showMainWindow() }

    func makeAccountGateWindow() -> AccountGateWindowController {
        let controller = AccountGateWindowController()
        controller.onSignIn = { [weak self] in self?.signIn() }
        controller.onOtherSignIn = { [weak self] in self?.signIn(preferNativeApple: false) }
        controller.onCancelSignIn = { [weak self] in self?.authSession.cancel() }
        controller.setSignInState(authSession.state)
        return controller
    }

    func warmMainWindow() {
        if accountGateWindow != nil || localVaultWindow != nil || workspaceRepairWindow != nil { return }
        if case let .canonical(entry) = workspaceRuntime {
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
                    self?.signalCanonicalFinderDomain()
                }
            }
            localVaultWindow?.onSelectedFolder = { [weak self] in
                self?.retryShareInboxDrain()
                DispatchQueue.main.async { self?.drainPendingExternalImports() }
            }
            localVaultWindow?.onSignIn = { [weak self] in self?.signIn() }
            localVaultWindow?.onSignOut = { [weak self] completion in
                guard let self else { completion(.failure(CancellationError())); return }
                self.signOut(completion: completion)
            }
            localVaultWindow?.onSettings = { [weak self] in self?.showStatusWindow() }
            return
        }
        workspaceRepairWindow = WorkspaceRepairWindowController()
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
                cancelSignIn: { [weak self] in
                    guard let self else { return }
                    #if TEXTTEXT_STORE
                    if self.nativeAppleSignIn.isPresenting {
                        self.nativeAppleSignIn.cancel()
                        return
                    }
                    #endif
                    self.authSession.cancel()
                },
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

        let signedIn = store.loadCredentials() != nil
        var accountLine = signedIn ? "Signed in to TextText" : "Not signed in"
        var signInHint: String?
        var signInFailed = false
        var signingIn = authSession.isPresenting

        if let presentation = AuthSessionController.presentation(for: authSession.state) {
            accountLine = presentation.headline
            signInHint = presentation.hint
            signInFailed = presentation.failed
        }
        #if TEXTTEXT_STORE
        switch nativeAppleSignIn.state {
        case .presenting:
            accountLine = "Finish signing in with Apple"
            signInHint = "Complete sign-in in the Apple sheet."
            signInFailed = false
            signingIn = true
        case .failed(let message):
            accountLine = message
            signInHint = "Try signing in again."
            signInFailed = true
        case .idle:
            break
        }
        #endif

        if let accountActionFailure {
            accountLine = "Sign-out needs attention"
            signInHint = accountActionFailure
            signInFailed = false
        }
        statusWindow.refresh(StatusModel(
            accountLine: accountLine,
            signInHint: signInHint,
            signedIn: signedIn,
            signingIn: signingIn,
            signInFailed: signInFailed,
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

    func buildMainMenu() -> NSMenu {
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
        if needsWorkspaceRepair {
            let close = file.addItem(withTitle: "Close", action: #selector(closeTabAction), keyEquivalent: "w")
            close.target = self
            return main
        }
        let newWindow = file.addItem(withTitle: "New window", action: #selector(newWorkspaceWindowAction), keyEquivalent: "n")
        newWindow.keyEquivalentModifierMask = [.command, .option]
        newWindow.target = self
        let openVault = file.addItem(withTitle: "Open workspace folder…", action: #selector(openLocalVaultAction), keyEquivalent: "o")
        openVault.keyEquivalentModifierMask = [.command, .shift]
        openVault.target = self
        let reveal = file.addItem(withTitle: "Show in Finder", action: #selector(showInFinderAction), keyEquivalent: "")
        reveal.target = self
        let review = file.addItem(withTitle: "Review saved work…", action: #selector(reviewSavedWorkAction), keyEquivalent: "")
        review.target = self
        let older = file.addItem(withTitle: "Recover older drafts…", action: #selector(recoverOlderDraftsAction), keyEquivalent: "")
        older.target = self
        let newNote = file.addItem(withTitle: "New note", action: #selector(newNoteAction), keyEquivalent: "n")
        newNote.target = self
        file.addItem(.separator())


        let editItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        editItem.submenu = edit
        let undo = edit.addItem(withTitle: "Undo", action: #selector(undoAction), keyEquivalent: "z")
        undo.target = self
        let redo = edit.addItem(withTitle: "Redo", action: #selector(redoAction), keyEquivalent: "z")
        redo.target = self; redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        _ = edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        _ = edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        _ = edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        _ = edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let viewItem = NSMenuItem(title: "View", action: nil, keyEquivalent: "")
        main.addItem(viewItem)
        let view = NSMenu(title: "View")
        viewItem.submenu = view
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
