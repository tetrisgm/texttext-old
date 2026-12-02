import TextTextSyncTestSupport
import AppKit
import WebKit
import XCTest
import TextTextWorkspaceCore
import TextTextFileProviderKit
@testable import TextTextApp

final class LocalVaultSessionLifecycleTests: XCTestCase {
    @MainActor
    func testVerifiedWorkspaceWindowTitleRequiresMatchingWorkspaceAndAccount() {
        let status = ["workspaceId": "workspace-a", "accountId": "account-a"]
        let profile = ["workspaceId": "workspace-a", "accountId": "account-a", "workspaceName": "My workspace"]
        let title = LocalVaultWindowController.verifiedWorkspaceWindowTitle
        XCTAssertEqual(title("workspace-a", profile, status), "My workspace · TextText")
        XCTAssertNil(title("workspace-a", profile, ["workspaceId": "workspace-a"]))
        XCTAssertNil(title("workspace-a", profile, ["workspaceId": "workspace-b", "accountId": "account-a"]))
        XCTAssertNil(title("workspace-a", profile, ["workspaceId": "workspace-a", "accountId": "account-b"]))
        XCTAssertNil(title("Local notes", profile, status))
        var nameless = profile
        nameless["workspaceName"] = " \n "
        XCTAssertNil(title("workspace-a", nameless, status))
    }

    @MainActor
    func testWorkspaceWindowTitleFallbackFollowsSelectedFolder() throws {
        _ = NSApplication.shared
        let base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: base) }
        let workspaceId = UUID().uuidString.lowercased()
        let mirror = base.appendingPathComponent(workspaceId)
        let local = base.appendingPathComponent("Local notes")
        for folder in [mirror, local] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: workspaceId)
        try PortableWorkspaceBinding.bindVerified(root: mirror, binding: binding)
        let entry = base.appendingPathComponent("index.html")
        try "<html>Isolated title fixture</html>".write(to: entry, atomically: true, encoding: .utf8)
        var hooks = LocalVaultWindowController.TestDependencies()
        hooks.observesFiles = false
        hooks.connectsAutomatically = false
        let controller = LocalVaultWindowController(entry: entry, root: mirror, websiteDataStore: .nonPersistent(), testDependencies: hooks)
        defer { controller.shutdown(); controller.window?.orderOut(nil) }
        XCTAssertEqual(controller.window?.title, "Workspace · TextText")
        try controller.selectRoot(local)
        XCTAssertEqual(controller.window?.title, "Local notes · TextText")
    }

#if TEXTTEXT_STRESS_ACTOR
    @MainActor
    func testPrivateActorIdentityUsesTheCapturedVerifiedWindowAccount() throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("actor-account-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let entry = root.appendingPathComponent("index.html")
        try "<html><body>Private actor account fixture</body></html>".write(to: entry, atomically: true, encoding: .utf8)
        let origin = URL(string: "https://texttext.test")!
        var current = LocalVaultAccountCredential(origin: origin, token: "fixture-a", accountId: "account-a")
        let controller = LocalVaultWindowController(entry: entry, root: root, websiteDataStore: .nonPersistent(), verifiedCredentials: { current })
        defer { controller.shutdown(); controller.close() }
        XCTAssertEqual(try controller.stressVerifiedAccount(expectedRoot: root).accountId, "account-a")
        XCTAssertThrowsError(try controller.stressVerifiedAccount(expectedRoot: root.appendingPathComponent("other")))
        current = LocalVaultAccountCredential(origin: origin, token: "fixture-refreshed", accountId: "account-a")
        XCTAssertEqual(try controller.stressVerifiedAccount().accountId, "account-a")
        current = LocalVaultAccountCredential(origin: origin, token: "fixture-b", accountId: "account-b")
        XCTAssertThrowsError(try controller.stressVerifiedAccount())
        let legacy = LocalVaultWindowController(entry: entry, root: root, websiteDataStore: .nonPersistent(), credentials: { (origin, "legacy-fixture") })
        defer { legacy.shutdown(); legacy.close() }
        XCTAssertThrowsError(try legacy.stressVerifiedAccount())
    }
#endif
    @MainActor
    func testWKMarkedTextPreservesConcurrentOwnerEdit() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_ISOLATED_GUI_TESTS"] == "1" else {
            throw XCTSkip("Requires an isolated Mac GUI session")
        }
        guard let fixture = ProcessInfo.processInfo.environment["TEXTTEXT_COMPOSITION_BUNDLE"] else { throw XCTSkip("Requires the explicit composition fixture") }
        _ = NSApplication.shared
        let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 700), configuration: config)
        let window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.contentView = view; window.makeKeyAndOrderFront(nil); window.makeFirstResponder(view)
        defer { window.orderOut(nil); view.stopLoading() }
        let base = URL(fileURLWithPath: fixture)
        view.loadFileURL(base.appendingPathComponent("index.html"), allowingReadAccessTo: base)
        func wait(_ expression: String) async throws {
            let deadline = Date().addingTimeInterval(15)
            while (try? await view.evaluateJavaScript(expression)) as? Bool != true {
                if Date() >= deadline {
                    print("Composition timeout: " + expression)
                    print("Composition state: " + ((try? await view.evaluateJavaScript("JSON.stringify({ready:document.readyState,setup:typeof window.peerInsert,reads:window.initialReads,opens:window.nativeOpens,online:navigator.onLine,visibility:document.visibilityState,text:document.body.innerText.slice(0,350)})")) as? String ?? "unavailable"))
                    throw NSError(domain: "CompositionFixture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out: " + expression])
                }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
        }
        try await wait("typeof window.retryOwner==='function'")
        // XCTest's WK page can start hidden; exercise the production deliberate
        // retry boundary, as the shared-owner host fixture does.
        _ = try await view.evaluateJavaScript("window.retryOwner();true")
        try await wait("Boolean(document.querySelector('[data-view=\"b\"] [aria-label=\"Document body\"]'))&&window.initialReads>=1")
        _ = try await view.evaluateJavaScript("window.render(['b']);true")
        try await wait("!document.querySelector('[data-view=\"a\"]')")
        _ = try await view.evaluateJavaScript("window.body=document.querySelector('[aria-label=\"Document body\"]');body.dataset.continuity='kept';body.focus();const range=document.createRange();range.selectNodeContents(body);range.collapse(false);getSelection().removeAllRanges();getSelection().addRange(range);true")
        let input = try XCTUnwrap(window.firstResponder as? NSTextInputClient, "WK content must expose the native marked-text input boundary")
        input.setMarkedText("漢", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
        try await wait("body.textContent.includes('漢')")
        _ = try await view.evaluateJavaScript("window.peerDone=false;window.peerInsert().then(()=>window.peerDone=true);true")
        try await wait("window.peerDone")
        input.insertText("漢字", replacementRange: NSRange(location: NSNotFound, length: 0))
        try await wait("body.textContent==='Peer Original漢字'")
        let kept = try await view.evaluateJavaScript("document.querySelector('[aria-label=\"Document body\"]')===body&&body.dataset.continuity==='kept'&&document.activeElement===body") as? Bool
        XCTAssertEqual(kept, true)
        _ = try await view.evaluateJavaScript("window.render([]);true")
        try await wait("window.nativeCloses===window.nativeOpens")
        _ = try await view.evaluateJavaScript("window.render(['c']);true")
        try await wait("document.querySelector('[aria-label=\"Document body\"]')?.textContent==='Peer Original漢字'")
    }
    @MainActor
    func testSharedOwnerKeepsNativeLeaseUntilWKCheckpointCompletes() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_ISOLATED_GUI_TESTS"] == "1" else {
            throw XCTSkip("Requires an isolated Mac GUI session")
        }
        guard let fixture = ProcessInfo.processInfo.environment["TEXTTEXT_SESSION_OWNER_BUNDLE"] else { throw XCTSkip("Requires the explicit shared-owner browser fixture") }
        _ = NSApplication.shared
        let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
        let window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.contentView = view; window.makeKeyAndOrderFront(nil); window.makeFirstResponder(view)
        defer { window.orderOut(nil); view.stopLoading() }
        let base = URL(fileURLWithPath: fixture)
        view.loadFileURL(base.appendingPathComponent("index.html"), allowingReadAccessTo: base)
        let deadline = Date().addingTimeInterval(20)
        func wait(_ expression: String) async throws {
            while (try? await view.evaluateJavaScript(expression)) as? Bool != true {
                if Date() >= deadline { throw NSError(domain: "SharedOwnerFixture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out: " + expression]) }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
        }
        try await wait("typeof window.edit==='function'")
        _ = try await view.evaluateJavaScript("window.testError='';window.open('a').then(async()=>{window.initialStatus=JSON.stringify({visibility:document.visibilityState,focused:document.hasFocus(),online:navigator.onLine,status:window.handles.a.session.status});await window.handles.a.session.client.retry();window.pause('a');window.hold=true;window.edit('a',' WK retained')}).catch(error=>window.testError=String(error));true")
        try await wait("window.waiting || Boolean(window.testError)")
        let openingError = try await view.evaluateJavaScript("window.testError") as? String
        guard openingError == "" else { XCTFail("Fixture open failed: " + (openingError ?? "unknown")); return }
        let activity = try await view.evaluateJavaScript("window.initialStatus") as? String
        print("WK owner initial activity: " + (activity ?? "unavailable"))
        _ = try await view.evaluateJavaScript("window.done=null;window.release('a').then(value=>window.done=value);true")
        let early = try await view.evaluateJavaScript("window.closes") as? Int
        XCTAssertEqual(early, 0)
        _ = try await view.evaluateJavaScript("window.reattached=false;window.open('b').then(()=>window.reattached=true).catch(error=>window.testError=String(error));true")
        try await wait("window.reattached")
        let same = try await view.evaluateJavaScript("window.same('a','b')") as? Bool
        XCTAssertEqual(same, true)
        _ = try await view.evaluateJavaScript("window.hold=false;window.resume();true")
        try await wait("window.done!==null")
        _ = try await view.evaluateJavaScript("window.finalSaved=null;window.pause('b');window.release('b').then(value=>window.finalSaved=value).catch(error=>window.testError=String(error));true")
        try await wait("window.finalSaved!==null")
        let saved = try await view.evaluateJavaScript("window.finalSaved") as? Bool
        XCTAssertEqual(saved, true)
        let text = try await view.evaluateJavaScript("window.saved()") as? String
        let closes = try await view.evaluateJavaScript("window.closes") as? Int
        XCTAssertEqual(text, "Original WK retained"); XCTAssertEqual(closes, 1)
    }
    @MainActor
    func testLegacyAccountReviewDoesNotSilentlyIgnoreUnverifiedIdentity() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_ISOLATED_GUI_TESTS"] == "1" else {
            throw XCTSkip("Requires an isolated Mac GUI session")
        }
        _ = NSApplication.shared
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("legacy-review-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let entry = base.appendingPathComponent("index.html")
        try "<html>Legacy review fixture</html>".write(to: entry, atomically: true, encoding: .utf8)
        let sentinel = base.appendingPathComponent("pending-original.json")
        let original = Data("unmodified pending fixture".utf8); try original.write(to: sentinel)
        let controller = LocalVaultWindowController(entry: entry, root: base, websiteDataStore: .nonPersistent(), credentials: { (URL(string: "https://legacy-review.test")!, "fixture") })
        defer { controller.shutdown(); controller.window?.orderOut(nil) }
        var retries = 0
        controller.onVerifyAccount = { retries += 1; return false }
        let task = controller.reviewSavedWork()
        XCTAssertNotNil(task, "A legacy signed-in user needs visible verification/retry guidance, not a no-op")
        guard let task else { return }
        let window = try XCTUnwrap(controller.window), deadline = Date().addingTimeInterval(3)
        while window.attachedSheet == nil && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        let sheet = try XCTUnwrap(window.attachedSheet)
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap { descendants($0) } }
        let views = descendants(try XCTUnwrap(sheet.contentView))
        XCTAssertTrue(views.compactMap { ($0 as? NSTextField)?.stringValue }.contains { $0.contains("verify") || $0.contains("Verify") })
        try XCTUnwrap(views.compactMap { $0 as? NSButton }.first { $0.title == "OK" }).performClick(nil)
        await task.value
        XCTAssertEqual(retries, 1)
        XCTAssertEqual(try Data(contentsOf: sentinel), original)
        XCTAssertFalse(FileManager.default.fileExists(atPath: LocalVaultDeviceState.directory(root: base).appendingPathComponent("account-owner.json").path))
    }
    @MainActor
    func testProductionAccountReviewHonorsChoiceIdentityAndFreshPermission() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_ISOLATED_GUI_TESTS"] == "1" else {
            throw XCTSkip("Requires an isolated Mac GUI session")
        }
        _ = NSApplication.shared
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap { descendants($0) } }
        for scenario in ["cancel", "changed", "revoked", "keep"] {
            let base = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-review-" + UUID().uuidString)
            let root = base.appendingPathComponent("workspace")
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: base) }
            let workspace = scenario + "-" + UUID().uuidString
            let binding = try LocalVaultSyncBinding(origin: URL(string: "https://native-review.test")!, workspaceId: workspace)
            try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
            let directory = LocalVaultDeviceState.directory(root: root).appendingPathComponent("sync")
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let original = try JSONSerialization.data(withJSONObject: ["version": 1, "binding": try JSONSerialization.jsonObject(with: JSONEncoder().encode(binding)), "baselines": [:], "outbox": [:], "conflicts": [:], "cursor": 0])
            let state = directory.appendingPathComponent("state.json"); try original.write(to: state)
            let entry = base.appendingPathComponent("index.html")
            try "<html><script>window.texttextFlushForNativeClose=async()=>({ok:true,idle:true,durability:{outcome:'durable'}});</script><p>Isolated native review fixture</p></html>".write(to: entry, atomically: true, encoding: .utf8)
            var credential = LocalVaultAccountCredential(origin: binding.origin, token: "fixture", accountId: "account-a")
            let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [NativeReviewProtocol.self]
            let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
            let controller = LocalVaultWindowController(entry: entry, root: root, websiteDataStore: .nonPersistent(), verifiedCredentials: { credential }, accountReviewSession: session)
            let window = try XCTUnwrap(controller.window), view = try XCTUnwrap(window.contentView as? WKWebView)
            defer { window.orderOut(nil); controller.shutdown() }
            controller.showWindow(nil)
            let deadline = Date().addingTimeInterval(15)
            while (try? await view.evaluateJavaScript("typeof window.texttextFlushForNativeClose==='function'")) as? Bool != true {
                if Date() >= deadline { XCTFail("Review fixture did not load"); return }; try await Task.sleep(nanoseconds: 20_000_000)
            }
            let review = try XCTUnwrap(controller.reviewSavedWork())
            while window.attachedSheet == nil && Date() < deadline { try await Task.sleep(nanoseconds: 20_000_000) }
            let sheet = try XCTUnwrap(window.attachedSheet), content = try XCTUnwrap(sheet.contentView)
            let texts = descendants(content).compactMap { ($0 as? NSTextField)?.stringValue }
            XCTAssertTrue(texts.contains { $0.contains("fixture@example.test") })
            XCTAssertTrue(texts.contains { $0.contains(root.path) })
            if scenario == "cancel", let output = ProcessInfo.processInfo.environment["TEXTTEXT_REVIEW_SCREENSHOT"] {
                try await Task.sleep(nanoseconds: 200_000_000)
                let capture = Process(); capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
                capture.arguments = ["-x", "-l", String(sheet.windowNumber), output]
                try capture.run(); capture.waitUntilExit()
                XCTAssertEqual(capture.terminationStatus, 0, "Capture only the isolated review sheet")
            }
            if scenario == "changed" { credential = LocalVaultAccountCredential(origin: binding.origin, token: "fixture-b", accountId: "account-b") }
            let button = try XCTUnwrap(descendants(content).compactMap { $0 as? NSButton }.first { $0.title == (scenario == "cancel" ? "Cancel" : "Keep saved work") })
            button.performClick(nil)
            var finished = false
            Task { await review.value; finished = true }
            while !finished && Date() < deadline {
                if let failure = window.attachedSheet, failure !== sheet, let content = failure.contentView {
                    if scenario == "keep" { XCTFail("Keep failed: " + descendants(content).compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator: " | ")) }
                    descendants(content).compactMap { $0 as? NSButton }.first { $0.title == "OK" }?.performClick(nil)
                }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            XCTAssertTrue(finished, "Native review must settle after its choice")
            if !finished { review.cancel(); return }
            if scenario == "keep" {
                let adopted = try JSONSerialization.jsonObject(with: Data(contentsOf: state)) as? [String: Any]
                XCTAssertEqual(adopted?["accountId"] as? String, "account-a")
            } else { XCTAssertEqual(try Data(contentsOf: state), original, "\(scenario) must preserve unbound originals") }
            controller.shutdown()
        }
    }
    @MainActor
    func testOlderProfileViewerReadsOriginalWKStorageWithoutReplayingIt() async throws {
        guard let bundle = ProcessInfo.processInfo.environment["TEXTTEXT_LEGACY_VIEWER_BUNDLE"] else { throw XCTSkip("Requires the explicit bundled recovery viewer fixture") }
        _ = NSApplication.shared
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("texttext-older-profile-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: base) }
        for file in ["legacy-recovery.html", "legacy-recovery.js"] { try FileManager.default.copyItem(at: URL(fileURLWithPath: bundle).appendingPathComponent(file), to: base.appendingPathComponent(file)) }
        let entry = base.appendingPathComponent("index.html")
        try "<html><p>Isolated previous profile</p></html>".write(to: entry, atomically: true, encoding: .utf8)
        let store = WKWebsiteDataStore(forIdentifier: UUID()), config = WKWebViewConfiguration(); config.websiteDataStore = store
        let seed = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
        let seedWindow = NSWindow(contentRect: seed.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false); seedWindow.contentView = seed; seedWindow.orderFront(nil)
        defer { seedWindow.orderOut(nil); seed.stopLoading() }
        seed.loadFileURL(entry, allowingReadAccessTo: base)
        let deadline = Date().addingTimeInterval(15)
        while (try? await seed.evaluateJavaScript("document.readyState==='complete' && location.pathname.endsWith('/index.html')")) as? Bool != true {
            if Date() >= deadline { XCTFail("Older profile fixture did not load"); return }; try await Task.sleep(nanoseconds: 20_000_000)
        }
        let raw = "{\"draft\":{\"title\":\"Native older draft\",\"body\":\"Retained WK writing\"}}"
        let key = "texttext:workspace-draft:v1:workspace:item"
        _ = try await seed.callAsyncJavaScript("localStorage.setItem(key,raw);const r=indexedDB.open('texttext-workspace-pool',2);await new Promise((resolve,reject)=>{r.onupgradeneeded=()=>r.result.createObjectStore('drafts');r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,t=db.transaction('drafts','readwrite');t.objectStore('drafts').put(JSON.parse(raw),'workspace:item');t.oncomplete=()=>{db.close();resolve()}}});", arguments: ["key": key, "raw": raw], in: nil, contentWorld: .page)
        seedWindow.orderOut(nil)
        let viewer = LegacyDraftsWindowController(entry: base.appendingPathComponent("legacy-recovery.html"), dataStore: store)
        defer { viewer.close() }; viewer.present()
        while (try? await viewer.webView.evaluateJavaScript("document.querySelector('#status')?.textContent.includes('2 saved records')")) as? Bool != true {
            if Date() >= deadline { XCTFail("Native recovery viewer did not find the old profile: \((try? await viewer.webView.evaluateJavaScript("document.body.innerText")) ?? "unavailable")"); return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let retained = try await viewer.webView.evaluateJavaScript("localStorage.getItem('texttext:workspace-draft:v1:workspace:item')") as? String
        let count = try await viewer.webView.evaluateJavaScript("document.querySelectorAll('#records section').length") as? Int
        let bridge = try await viewer.webView.evaluateJavaScript("typeof window.webkit?.messageHandlers?.localVault") as? String
        XCTAssertEqual(retained, raw); XCTAssertEqual(count, 2); XCTAssertEqual(bridge, "undefined")
        let offline = try await viewer.webView.callAsyncJavaScript("try{await fetch('https://unexpected.test/write');return false}catch{return true}", arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(offline as? Bool, true)
        if let output = ProcessInfo.processInfo.environment["TEXTTEXT_LEGACY_SCREENSHOT"] {
            let snapshot = try await viewer.webView.takeSnapshot(configuration: nil)
            if let tiff = snapshot.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff) { try bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: output)) }
        }
    }
    @MainActor
    func testProductionWindowCloseTimeoutRetainsTheWindowAndAllowsRetry() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_ISOLATED_GUI_TESTS"] == "1" else {
            throw XCTSkip("Requires an isolated Mac GUI session")
        }
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let entry = root.appendingPathComponent("index.html")
        try """
        <!doctype html><title>Isolated close fixture</title><script>
        window.texttextFlushForNativeClose=()=>new Promise(resolve=>{
          window.flushAttempts=(window.flushAttempts||0)+1;
          window.finishFlush=()=>resolve({ok:true,durability:{workspaceId:'fixture',itemId:'item',lifecycle:'life',generation:1,outcome:'durable'}});
        });
        </script><p>Isolated native window close</p><input aria-label="Fixture input" value="before">
        """.write(to: entry, atomically: true, encoding: .utf8)
        let controller = LocalVaultWindowController(entry: entry, root: root, websiteDataStore: .nonPersistent())
        let window = try XCTUnwrap(controller.window)
        let view = try XCTUnwrap(window.contentView as? WKWebView)
        defer { window.orderOut(nil); controller.shutdown() }
        controller.showWindow(nil)
        let deadline = Date().addingTimeInterval(12)
        while (try? await view.evaluateJavaScript("typeof window.texttextFlushForNativeClose==='function'")) as? Bool != true {
            if Date() >= deadline { XCTFail("Isolated renderer did not load"); return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        window.makeKeyAndOrderFront(nil)
        XCTAssertTrue(window.makeFirstResponder(view))
        _ = try await view.evaluateJavaScript("document.querySelector('input').focus()")
        #if TEXTTEXT_STRESS_ACTOR
        let diagnosed = expectation(description: "Save failure logged before its recovery sheet")
        let sheetObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.willBeginSheetNotification, object: window, queue: .main
        ) { notification in
            MainActor.assumeIsolated {
                XCTAssertTrue(BlockingErrorLog.hasDiagnostic(forSheetOn: notification.object as? NSWindow))
                diagnosed.fulfill()
            }
        }
        defer { NotificationCenter.default.removeObserver(sheetObserver) }
        #endif
        let previousResponder = window.firstResponder
        window.performClose(nil)
        guard window.isVisible else { XCTFail("Production close released the window before its durable renderer reply"); return }
        XCTAssertTrue(window.ignoresMouseEvents, "Pending close must prevent pointer input from refocusing the editor")
        if let previousResponder { XCTAssertFalse(window.firstResponder === previousResponder, "Pending close must relinquish editor keyboard focus") }
        while (try? await view.evaluateJavaScript("typeof window.finishFlush==='function'")) as? Bool != true {
            if Date() >= deadline { XCTFail("Production close never requested renderer durability"); return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        while window.attachedSheet == nil && Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let sheet = try XCTUnwrap(window.attachedSheet, "A timed-out window close must show a recovery prompt")
        #if TEXTTEXT_STRESS_ACTOR
        await fulfillment(of: [diagnosed], timeout: 1)
        #endif
        XCTAssertTrue(window.isVisible)
        XCTAssertFalse(window.ignoresMouseEvents, "A refused close must restore input")
        window.endSheet(sheet)
        _ = try await view.evaluateJavaScript("window.finishFlush()")
        XCTAssertTrue(window.isVisible, "A late save receipt must never authorize the expired close")
        let retainedInput = try await view.evaluateJavaScript("document.querySelector('input').value") as? String
        XCTAssertEqual(retainedInput, "before")

        let retryDeadline = Date().addingTimeInterval(4)
        window.performClose(nil)
        while (try? await view.evaluateJavaScript("window.flushAttempts===2")) as? Bool != true {
            if Date() >= retryDeadline { XCTFail("Production close did not request a fresh save receipt"); return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        _ = try await view.evaluateJavaScript("window.finishFlush()")
        while window.isVisible && Date() < retryDeadline { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertFalse(window.isVisible, "A durable renderer reply must complete the pending close")
    }
    @MainActor
    func testAccountReplacementCannotCheckpointOrRetireCapturedLocalSession() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let itemId = UUID().uuidString.lowercased(), path = "Note.textpack"
        let document = try BuiltinTextPackDocument.create(title: "Note", body: "Original")
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "---\ntextTextId: \"\(itemId)\"\n---\nOriginal",
            documentJSON: document.documentJSON, templateJSON: document.templateJSON, assets: [], sourceURL: nil, in: root)
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: root)
        try FileManager.default.moveItem(at: pack, to: root.appendingPathComponent(path))
        let original = try LocalVaultDocumentStore(root: root).read(path: path)
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        let engine = try makeTestSync(root: root, binding: binding, transport: LifecycleTransport(), accountId: "account-a")
        do {
            _ = try await engine.pendingSharedReplayPaths()
            XCTFail("Replay discovery must not claim a workspace")
        } catch LocalVaultAccountRootOwnership.Failure.adoption {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: LocalVaultDeviceState.directory(root: root)
            .appendingPathComponent(LocalVaultAccountRootOwnership.fileName).path))
        try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: "account-a")
        _ = try await engine.sync()
        var credential = LocalVaultAccountCredential(origin: binding.origin, token: "fixture-a", accountId: "account-a")
        let relay = LocalVaultCollaboration(verifiedCredentials: { credential }, expectedLifetime: .captured(credential), engine: { engine })
        let opened = try await request(relay, "collaborationOpen", ["itemId": itemId, "path": path, "hash": original.hash], root)
        let token = try XCTUnwrap(opened["sessionToken"] as? String)
        do {
            _ = try await request(relay, "collaborationOpen", ["itemId": itemId, "path": path, "hash": original.hash], root)
            XCTFail("A second native open cannot replace the active session")
        } catch let error as LocalVaultCollaborationError { XCTAssertEqual(error.code, "local_open_busy") }
        let body = "Original plus the old account's offline edit"
        let edited = try BuiltinTextPackDocument.create(title: "Note", body: body)
        let journal = String(decoding: try JSONSerialization.data(withJSONObject: [
            "version": 1, "journalGeneration": 1, "accountId": "account-a", "epoch": 1, "seq": 0,
            "revision": original.hash, "relativePath": path, "update": "AQ==", "pending": ["AQ=="], "batch": NSNull()
        ]), as: UTF8.self)
        let saved = try await engine.materializeSharedEditing(sessionToken: token, itemId: itemId, expectedHash: original.hash,
            epoch: 1, seq: 0, acknowledgedRevision: original.hash, journalGeneration: 1, journal: journal, pending: true,
            markdown: original.contents.markdown.replacingOccurrences(of: "Original", with: body),
            documentJSON: try XCTUnwrap(edited.documentJSON))
        let savedBytes = try Data(contentsOf: root.appendingPathComponent(path))
        credential = LocalVaultAccountCredential(origin: binding.origin, token: "fixture-b", accountId: "account-b")
        do {
            _ = try await request(relay, "collaborationCheckpoint", ["itemId": itemId, "sessionToken": token], root)
            XCTFail("Replacement account acquired an old local session")
        } catch let error as LocalVaultCollaborationError { XCTAssertEqual(error.code, "account_changed") }
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), savedBytes)
        _ = try await request(relay, "collaborationClose", ["itemId": itemId, "sessionToken": token, "retiredReason": "Replacement account supplied this reason"], root)
        do {
            _ = try await request(relay, "collaborationOpen", ["itemId": itemId, "path": path, "hash": original.hash], root)
            XCTFail("Replacement account opened a new session in the original account workspace")
        } catch let error as LocalVaultCollaborationError { XCTAssertEqual(error.code, "account_changed") }
        let replayPaths = try await engine.pendingSharedReplayPaths()
        XCTAssertEqual(replayPaths, [path])
        credential = LocalVaultAccountCredential(origin: binding.origin, token: "fixture-a", accountId: "account-a")
        let opens: [String: Any] = ["itemId": itemId, "path": path, "hash": saved.document.hash]
        let foreground = LocalVaultCollaboration(verifiedCredentials: { credential }, expectedLifetime: .captured(credential), engine: { engine })
        let replay = try await request(relay, "collaborationOpen", opens.merging(["backgroundReplay": true]) { _, new in new }, root)
        XCTAssertEqual(replay["journal"] as? String, journal)
        XCTAssertTrue(relay.ownsSharedItem(itemId: itemId))
        XCTAssertFalse(relay.ownsSharedItem(itemId: itemId, includeBackground: false))
        do {
            _ = try await request(foreground, "collaborationOpen", opens, root)
            XCTFail("The foreground window must not take the replay window's lease")
        } catch let error as LocalVaultCollaborationError { XCTAssertEqual(error.code, "local_open_busy") }

        // An account transition retires the old relay while its offline journal
        // is pending. Returning to that account must preserve the original edit.
        credential = LocalVaultAccountCredential(origin: binding.origin, token: "fixture-b", accountId: "account-b")
        await relay.retireAndWait()
        XCTAssertFalse(relay.ownsSharedItem(itemId: itemId))
        do {
            _ = try await request(foreground, "collaborationOpen", opens, root)
            XCTFail("The replacement account must not acquire the released replay lease")
        } catch let error as LocalVaultCollaborationError { XCTAssertEqual(error.code, "account_changed") }
        credential = LocalVaultAccountCredential(origin: binding.origin, token: "fixture-a", accountId: "account-a")
        let reopened = try await request(foreground, "collaborationOpen", opens, root)
        XCTAssertEqual(reopened["journal"] as? String, journal)
        let checkpoint = try await engine.readSharedCheckpoint(itemId: itemId)
        XCTAssertEqual(checkpoint?.pending, true)
        XCTAssertNil(checkpoint?.retiredReason)
        let persisted = try LocalVaultDocumentStore(root: root).read(path: path)
        XCTAssertTrue(persisted.contents.markdown.contains(body))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(path)), savedBytes)
        await foreground.retireAndWait()
    }

    func testCacheHydrationDoesNotRelabelAnOpenLegacyWindow() {
        let origin = URL(string: "https://texttext.test")!
        let initial = LocalVaultAccountCredential(origin: origin, token: "fixture-a")
        let verified = LocalVaultAccountCredential(origin: origin, token: "fixture-a", accountId: "account-a")
        XCTAssertNil(LocalVaultAccountCredential.forWindow(initial: initial, current: verified)?.accountId)
        XCTAssertEqual(LocalVaultAccountCredential.forWindow(initial: initial, current: LocalVaultAccountCredential(origin: origin, token: "fixture-b", accountId: "account-b"))?.accountId, "account-b")
        XCTAssertNil(LocalVaultAccountCredential.forWindow(initial: initial, current: nil))
    }

    func testNativeWebProfilesSeparateAccountsAndRemainStableAcrossOriginSpelling() throws {
        let a = try LocalVaultWindowController.accountProfileIdentifier(origin: URL(string: "https://texttext.test")!, accountId: "account-a")
        XCTAssertEqual(a, try LocalVaultWindowController.accountProfileIdentifier(origin: URL(string: "https://texttext.test/")!, accountId: "account-a"))
        XCTAssertNotEqual(a, try LocalVaultWindowController.accountProfileIdentifier(origin: URL(string: "https://texttext.test")!, accountId: "account-b"))
        XCTAssertNotEqual(a, try LocalVaultWindowController.accountProfileIdentifier(origin: URL(string: "https://other.test")!, accountId: "account-a"))
        XCTAssertThrowsError(try LocalVaultWindowController.accountProfileIdentifier(origin: URL(string: "https://texttext.test")!, accountId: "../unverified"))
    }

    func testNativeCloseRequiresTypedDurableResult() {
        let durable: [String: Any] = ["ok": true, "durability": [
            "workspaceId": "workspace", "itemId": "item", "lifecycle": "lifecycle", "generation": 8, "outcome": "durable",
        ]]
        let accepted = LocalVaultWindowController.nativeFlushDecision(durable)
        XCTAssertTrue(accepted.acknowledged)
        XCTAssertEqual(accepted.durability?["generation"] as? Int, 8)

        for outcome in ["pending", "storage-unavailable", "invalid-journal", "stale-lifecycle"] {
            let rejected = LocalVaultWindowController.nativeFlushDecision(["ok": true, "durability": [
                "workspaceId": "workspace", "itemId": "item", "lifecycle": "lifecycle", "generation": 8, "outcome": outcome,
            ]])
            XCTAssertFalse(rejected.acknowledged, "\(outcome) must not release the native close guard")
        }
        XCTAssertFalse(LocalVaultWindowController.nativeFlushDecision(["ok": true, "durability": ["outcome": "durable"]]).acknowledged,
            "A durable label without its lifecycle identity must not release the native close guard")
        XCTAssertTrue(LocalVaultWindowController.nativeFlushDecision(["ok": true, "idle": true, "durability": ["outcome": "durable"]]).acknowledged,
            "An explicitly empty editor can leave the home screen")
        XCTAssertFalse(LocalVaultWindowController.nativeFlushDecision(["ok": false, "idle": true, "durability": ["outcome": "durable"]]).acknowledged)
        XCTAssertFalse(LocalVaultWindowController.nativeFlushDecision(["ok": true, "idle": true, "durability": ["outcome": "durable", "itemId": "item"]]).acknowledged)
        let localFile: [String: Any] = ["ok": true, "durability": [
            "workspaceId": "workspace", "itemId": "item", "lifecycle": "local-file:Notes/Note.textpack",
            "fileHash": "saved-file-hash", "outcome": "local-file-durable",
        ]]
        XCTAssertTrue(LocalVaultWindowController.nativeFlushDecision(localFile).acknowledged)
        XCTAssertFalse(LocalVaultWindowController.nativeFlushDecision(["ok": true, "durability": [
            "workspaceId": "workspace", "itemId": "item", "lifecycle": "local-file:Notes/Note.textpack",
            "outcome": "local-file-durable",
        ]]).acknowledged)
        XCTAssertFalse(LocalVaultWindowController.nativeFlushDecision(true).acknowledged,
            "An untyped Boolean cannot satisfy the native durability contract")
    }

    @MainActor
    func testClosingAndReopeningWindowPreservesPendingCheckpointSession() async throws {
        guard ProcessInfo.processInfo.environment["TEXTTEXT_ISOLATED_GUI_TESTS"] == "1" else {
            throw XCTSkip("Requires an isolated Mac GUI session")
        }
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("session-lifecycle-\(UUID())")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let itemId = UUID().uuidString, path = "Note.textpack"
        let document = try BuiltinTextPackDocument.create(title: "Note", body: "Original")
        let markdown = "---\ntextTextId: \"\(itemId)\"\ntitle: Note\n---\n\nOriginal"
        let package = try TextTextTextBundlePackage.materialize(canonicalMarkdown: markdown,
            documentJSON: document.documentJSON, templateJSON: document.templateJSON,
            assets: [], sourceURL: nil, in: root)
        let pack = try TextTextTextBundlePackage.zipToTextPack(packageURL: package.url, in: root)
        try FileManager.default.moveItem(at: pack, to: root.appendingPathComponent(path))
        let original = try LocalVaultDocumentStore(root: root).read(path: path)
        let binding = try LocalVaultSyncBinding(origin: URL(string: "https://texttext.test")!, workspaceId: "workspace")
        let engine = try makeTestSync(root: root, binding: binding, transport: LifecycleTransport())
        _ = try await engine.sync()
        let relay = LocalVaultCollaboration(credentials: { nil }, engine: { engine })
        let entry = root.appendingPathComponent("index.html")
        try "<html><body>Retained editor</body></html>".write(to: entry, atomically: true, encoding: .utf8)
        let controller = LocalVaultWindowController(entry: entry, root: root, websiteDataStore: .nonPersistent(), collaboration: relay)
        defer { controller.shutdown(); controller.close() }
        controller.showWindow(nil)
        let view = try XCTUnwrap(controller.window?.contentView as? WKWebView)
        let opened = try await request(relay, "collaborationOpen", ["itemId": itemId, "path": path, "hash": original.hash], root)
        let token = try XCTUnwrap(opened["sessionToken"] as? String)
        XCTAssertEqual(opened["capabilities"] as? [String], ["epoch-adoption", "external-body-replacement"], "The shared client keys native recovery and replacement on these capabilities")
        var hash = original.hash
        for generation in 1...4 {
            if generation == 2 {
                // Command-W closes the window but AppDelegate retains its controller
                // and WKWebView. The same editor sends the next checkpoint.
                controller.close()
                XCTAssertFalse(controller.window?.isVisible ?? true, "The native window must actually close")
                // Visibility crosses into WebKit asynchronously after AppKit
                // closes. Await that notification instead of racing one read.
                let visibilityDeadline = Date().addingTimeInterval(2)
                var visibility = try await view.evaluateJavaScript("document.visibilityState") as? String
                while visibility != "hidden" && Date() < visibilityDeadline {
                    try await Task.sleep(nanoseconds: 20_000_000)
                    visibility = try await view.evaluateJavaScript("document.visibilityState") as? String
                }
                XCTAssertEqual(visibility, "hidden", "Hidden windows must suspend the editor's network polling")
            }
            if generation == 3 { controller.present() }
            if generation == 4 { controller.credentialsChanged() }
            let body = "Pending edit \(generation)"
            var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(document.documentJSON.utf8)) as? [String: Any])
            var content = try XCTUnwrap(json["content"] as? [String: Any]); content["body"] = body; json["content"] = content
            let journal: [String: Any] = ["version": 1, "journalGeneration": generation, "epoch": 1, "seq": 0,
                "revision": original.hash, "relativePath": path, "update": "AQ==", "pending": ["AQ=="], "batch": NSNull()]
            let result = try await request(relay, "collaborationCheckpoint", ["itemId": itemId, "sessionToken": token,
                "hash": hash, "epoch": 1, "seq": 0, "revision": original.hash, "journalGeneration": generation,
                "journal": String(decoding: try JSONSerialization.data(withJSONObject: journal), as: UTF8.self),
                "pending": true, "markdown": markdown.replacingOccurrences(of: "Original", with: body),
                "documentJSON": String(decoding: try JSONSerialization.data(withJSONObject: json), as: UTF8.self)], root)
            hash = try XCTUnwrap(result["hash"] as? String)
            XCTAssertTrue(try LocalVaultDocumentStore(root: root).read(path: path).contents.markdown.contains(body))
        }
        XCTAssertTrue(controller.window?.contentView === view)
        let saved = try await engine.readSharedCheckpoint(itemId: itemId)
        XCTAssertEqual(saved?.journalGeneration, 4)
        XCTAssertEqual(saved?.pending, true)
        XCTAssertNil(saved?.retiredReason)
        controller.shutdown()
        do {
            _ = try await request(relay, "collaborationCheckpoint", ["itemId": itemId, "sessionToken": token], root)
            XCTFail("Disposing the editor must invalidate its native session")
        } catch let error as LocalVaultCollaborationError {
            XCTAssertEqual(error.code, "session_closed")
        }
    }

    @MainActor
    func testIsolatedExternalReplacementOverLoopback() async throws {
        guard let fixturePath = ProcessInfo.processInfo.environment["NATIVE_COMPONENT_FIXTURE"] else {
            throw XCTSkip("requires the opt-in disposable local replacement fixture")
        }
        let fixture = URL(fileURLWithPath: fixturePath).resolvingSymlinksInPath()
        guard fixture.deletingLastPathComponent().path == "/Users/Shared",
              fixture.lastPathComponent.hasPrefix("texttext-native-diagnostics-") else {
            throw LocalVaultSyncFailure.invalidResponse
        }
        let state = fixture.appendingPathComponent("native-app-state")
        let credentials = try Data(contentsOf: state.appendingPathComponent("credentials-local-http-127-0-0-1-55483.json"))
        let credential = try XCTUnwrap(JSONSerialization.jsonObject(with: credentials) as? [String: String])
        let receiptData = try Data(contentsOf: fixture.appendingPathComponent("native-connected-item.json"))
        let receipt = try XCTUnwrap(JSONSerialization.jsonObject(with: receiptData) as? [String: Any])
        let workspaceId = try String(contentsOf: fixture.appendingPathComponent("native-workspace-id"), encoding: .utf8)
        let root = fixture.appendingPathComponent(workspaceId, isDirectory: true)
        let itemId = try XCTUnwrap(receipt["itemId"] as? String), path = try XCTUnwrap(receipt["relativePath"] as? String)
        guard UUID(uuidString: workspaceId) != nil, credential["serverOrigin"] == "http://127.0.0.1:55483",
              let token = credential["token"], let accountId = credential["accountId"] else {
            throw LocalVaultSyncFailure.invalidResponse
        }
        let origin = URL(string: "http://127.0.0.1:55483")!
        let account = LocalVaultAccountCredential(origin: origin, token: token, accountId: accountId)
        let other = try String(contentsOf: fixture.appendingPathComponent("native-agent-token"), encoding: .utf8)
        LocalVaultDeviceState.configure(base: state)
        let binding = try LocalVaultSyncBinding(origin: origin, workspaceId: workspaceId)
        let transport = try HTTPLocalVaultSyncTransport(origin: origin, workspaceId: workspaceId, token: token, accountId: accountId)
        let engine = try makeTestSync(root: root, binding: binding, transport: transport, accountId: accountId)
        let relay = LocalVaultCollaboration(verifiedCredentials: { account }, engine: { engine })
        _ = try await engine.sync()
        let file = LocalVaultDocumentStore(root: root)
        let original = try file.read(path: path)
        let opened = try await request(relay, "collaborationOpen", ["itemId": itemId, "path": path, "hash": original.hash], root)
        let session = try XCTUnwrap(opened["sessionToken"] as? String)
        let initial = try await request(relay, "collaborationRead", ["itemId": itemId], root)
        let replacementBytes = try Data(contentsOf: fixture.appendingPathComponent("native-exact-body.textpack"))

        func mcp(_ name: String, _ arguments: [String: Any], _ id: Int) async throws -> [String: Any] {
            let version = ["io.modelcontextprotocol/protocolVersion": "2026-07-28"]
            var outbound = URLRequest(url: origin.appendingPathComponent("api/mcp"))
            outbound.httpMethod = "POST"
            outbound.setValue("Bearer \(other)", forHTTPHeaderField: "Authorization")
            outbound.setValue("application/json", forHTTPHeaderField: "Content-Type")
            outbound.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
            outbound.setValue("2026-07-28", forHTTPHeaderField: "MCP-Protocol-Version")
            outbound.setValue("tools/call", forHTTPHeaderField: "Mcp-Method")
            outbound.setValue(name, forHTTPHeaderField: "Mcp-Name")
            let metadata: [String: Any] = ["io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": [:], "io.modelcontextprotocol/clientInfo": ["name": "Native component fixture", "version": "1"]]
            outbound.httpBody = try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": id, "method": "tools/call",
                "_meta": version, "params": ["name": name, "arguments": arguments, "_meta": metadata]])
            let (data, response) = try await URLSession.shared.data(for: outbound)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            let envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            let result = try XCTUnwrap(envelope["result"] as? [String: Any])
            XCTAssertNotEqual(result["isError"] as? Bool, true)
            return try XCTUnwrap(result["structuredContent"] as? [String: Any])
        }
        _ = try await mcp("update_item", ["id": itemId, "if_match_hash": initial["revision"]!,
            "body": "Independent collaborator replaced the same text.", "idempotency_key": "component-native-independent-\(itemId)"], 1)
        try replacementBytes.write(to: root.appendingPathComponent(path), options: .atomic)
        let observed = try file.read(path: path)
        let operation: [String: Any] = ["itemId": itemId, "epoch": initial["epoch"]!, "operationId": UUID().uuidString,
            "externalBody": "External writer owns the replacement.", "externalPath": path, "externalFileHash": observed.hash]
        let accepted = try await request(relay, "collaborationPush", operation, root)
        XCTAssertEqual(accepted["status"] as? String, "written")
        let exact = try await mcp("read_item", ["id": itemId], 2)
        XCTAssertEqual((exact["item"] as? [String: Any])?["body"] as? String, "External writer owns the replacement.")
        _ = try await mcp("update_item", ["id": itemId, "if_match_hash": accepted["revision"]!,
            "body": "External writer owns the replacement. Later native fixture.", "idempotency_key": "component-native-later-\(itemId)"], 3)
        let replay = try await request(relay, "collaborationPush", operation, root)
        XCTAssertEqual(replay["revision"] as? String, accepted["revision"] as? String)
        let latest = try await request(relay, "collaborationRead", ["itemId": itemId], root)

        let downloaded = try await transport.download(itemId: itemId)
        let standalone = fixture.appendingPathComponent("native-component-readback", isDirectory: true)
        try FileManager.default.createDirectory(at: standalone, withIntermediateDirectories: true)
        try downloaded.data.write(to: standalone.appendingPathComponent("Readback.textpack"))
        let standaloneFiles = LocalVaultDocumentStore(root: standalone)
        let retained = try standaloneFiles.read(path: "Readback.textpack")
        XCTAssertTrue(retained.contents.markdown.contains("External writer owns the replacement. Later native fixture."))
        func readRecovery(_ query: URLQueryItem) async throws -> Data {
            let endpoint = origin.appendingPathComponent("api/vault").appendingPathComponent(workspaceId).appendingPathComponent("recovery")
            var components = try XCTUnwrap(URLComponents(url: endpoint, resolvingAgainstBaseURL: false))
            components.queryItems = [query]
            var outbound = try URLRequest(url: XCTUnwrap(components.url))
            outbound.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let (data, response) = try await URLSession.shared.data(for: outbound)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            return data
        }
        let history = try await readRecovery(URLQueryItem(name: "path", value: path))
        let inventory = try XCTUnwrap(JSONSerialization.jsonObject(with: history) as? [String: Any])
        let entries = try XCTUnwrap(inventory["entries"] as? [[String: Any]])
        var displacedFound = false
        for entry in entries where entry["kind"] as? String == "revision" {
            let id = try XCTUnwrap(entry["id"] as? String)
            let retainedBytes = try await readRecovery(URLQueryItem(name: "id", value: id))
            try retainedBytes.write(to: standalone.appendingPathComponent("Recovery.textpack"))
            let candidate = try standaloneFiles.read(path: "Recovery.textpack")
            if candidate.contents.markdown.contains("Independent collaborator replaced the same text.") {
                XCTAssertFalse(candidate.contents.markdown.contains("External writer owns the replacement."))
                displacedFound = true
                break
            }
        }
        XCTAssertTrue(displacedFound)
        let previous = try await engine.readSharedCheckpoint(itemId: itemId)
        let generation = Int(previous?.journalGeneration ?? 0) + 1
        let journal = try JSONSerialization.data(withJSONObject: ["version": 1, "accountId": accountId,
            "journalGeneration": generation, "epoch": latest["epoch"]!, "seq": latest["seq"]!,
            "revision": latest["revision"]!, "relativePath": path, "update": latest["update"]!, "pending": [], "batch": NSNull()])
        let saved = try await request(relay, "collaborationCheckpoint", ["itemId": itemId, "sessionToken": session,
            "hash": observed.hash, "epoch": latest["epoch"]!, "seq": latest["seq"]!, "revision": latest["revision"]!,
            "journalGeneration": generation, "journal": String(decoding: journal, as: UTF8.self), "pending": false,
            "markdown": retained.contents.markdown, "documentJSON": try XCTUnwrap(retained.contents.documentJSON)], root)
        _ = try await request(relay, "collaborationClose", ["itemId": itemId, "sessionToken": session], root)
        let reopened = LocalVaultCollaboration(verifiedCredentials: { account }, engine: { engine })
        let openedAgain = try await request(reopened, "collaborationOpen", ["itemId": itemId, "path": path, "hash": saved["hash"]!], root)
        XCTAssertTrue(try file.read(path: path).contents.markdown.contains("External writer owns the replacement. Later native fixture."))
        _ = try await request(reopened, "collaborationClose", ["itemId": itemId, "sessionToken": openedAgain["sessionToken"]!], root)
    }

    @MainActor
    private func request(_ relay: LocalVaultCollaboration, _ method: String, _ params: [String: Any], _ root: URL) async throws -> [String: Any] {
        try await withCheckedThrowingContinuation { continuation in
            relay.start(id: UUID().uuidString, method: method, params: params, root: root) { result in
                continuation.resume(with: result.map { $0 ?? [:] })
            }
        }
    }
}

private actor LifecycleTransport: LocalVaultSyncTransport {
    func manifest() async throws -> [LocalVaultRemoteItem] { [] }
    func upload(itemId: String, path: String, data: Data, baseRevision: String?, operationId: String, nativeEditor: Bool) async throws -> String { TextTextStableDigest.sha256Hex(data) }
    func download(itemId: String) async throws -> LocalVaultRemotePack { throw LocalVaultSyncFailure.invalidResponse }
    func rename(itemId: String, from: String, to: String, baseRevision: String, operationId: String) async throws -> String { throw LocalVaultSyncFailure.invalidResponse }
    func delete(itemId: String, path: String, baseRevision: String, operationId: String) async throws { throw LocalVaultSyncFailure.invalidResponse }
}

private final class NativeReviewProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var profiles: [String: Int] = [:]
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "native-review.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path, workspace = request.url!.deletingLastPathComponent().path
        Self.lock.lock()
        if path.hasSuffix("/account") { Self.profiles[workspace, default: 0] += 1 }
        let count = Self.profiles[workspace, default: 0]
        Self.lock.unlock()
        let authorized = request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture" && request.value(forHTTPHeaderField: "X-TextText-Account") == "account-a"
        let status = !authorized || (path.contains("/revoked-") && count >= 2 && path.hasSuffix("/items")) ? 403 : 200
        let body: [String: Any] = path.hasSuffix("/account") ? ["accountId": "account-a", "email": "fixture@example.test"] : ["items": []]
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
