import Foundation
import Security
import os.log

private let handoffLog = Logger(subsystem: "app.texttext", category: "fileprovider-handoff")

/// Stores the File Provider credential handoff in a shared keychain access group
/// so the non-sandboxed app can write it and the sandboxed extension can read it.
///
/// The app-group CONTAINER cannot serve this: a non-sandboxed app is blocked from
/// writing a Group Container even with the app-group entitlement (the write is
/// sandbox-gated, EPERM). The keychain is not sandbox-gated, so a shared keychain
/// access group is the reliable bridge. Both the app and the extension carry the
/// same `keychain-access-groups` entitlement; the access group value
/// (`<TeamID>.app.texttext.fp`) is stamped into each bundle's Info.plist at
/// build time as `TextTextKeychainAccessGroup`.
public enum FileProviderHandoffStore {
    private static let service = "app.texttext.fileprovider"
    private static let account = "handoff"

    /// The shared keychain access group. An env override supports headless tests.
    public static func accessGroup() -> String? {
        if let env = ProcessInfo.processInfo.environment["TEXTTEXT_KEYCHAIN_GROUP"],
           !env.isEmpty {
            return env
        }
        guard let group = Bundle.main
            .object(forInfoDictionaryKey: "TextTextKeychainAccessGroup") as? String,
              !group.isEmpty, group != "TEXTTEXT_KEYCHAIN_GROUP" else {
            return nil
        }
        return group
    }

    private static func baseQuery(_ group: String, account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: group,
            // The data-protection keychain (iOS-style) shares items across apps
            // in the access group WITHOUT per-app ACL prompts. The default macOS
            // file-based keychain uses SecACLs that prompt other apps, which a
            // File Provider extension cannot answer, so it must be forced on.
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    /// TextText (or replace) the handoff. Returns false if there is no access group
    /// or the keychain rejected the item.
    @discardableResult
    public static func save(_ handoff: FileProviderHandoff, domain: String? = nil) -> Bool {
        guard let group = accessGroup(), let data = handoff.encoded() else {
            handoffLog.error("save: no access group or encode failed")
            return false
        }
        let base = baseQuery(group, account: domain ?? account)
        let updateStatus = SecItemUpdate(
            base as CFDictionary,
            [kSecValueData as String: data] as CFDictionary)
        if updateStatus == errSecSuccess {
            handoffLog.debug("save: group=\(group, privacy: .public) workspaces=\(handoff.workspaces.count, privacy: .public)")
            return true
        }
        guard updateStatus == errSecItemNotFound else {
            // Keep the prior handoff intact when an update fails. Deleting it
            // first creates an authentication gap and turns a transient keychain
            // failure into a signed-out File Provider mount.
            handoffLog.error("save UPDATE FAILED: group=\(group, privacy: .public) status=\(updateStatus, privacy: .public)")
            return false
        }

        var add = base
        add[kSecValueData as String] = data
        // Available in the background without an interactive unlock, which the
        // extension needs; still device-only (not synced to iCloud keychain).
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let status = SecItemAdd(add as CFDictionary, nil)
        // Fires on every republish (frequent) -> debug level, so it does not drown
        // the --info sync trace. A real failure is surfaced at error level.
        if status == errSecSuccess {
            handoffLog.debug("save: group=\(group, privacy: .public) workspaces=\(handoff.workspaces.count, privacy: .public)")
        } else {
            handoffLog.error("save FAILED: group=\(group, privacy: .public) status=\(status, privacy: .public)")
        }
        return status == errSecSuccess
    }

    /// Read the handoff, or nil if not signed in / not present.
    public static func load(domain: String? = nil) -> FileProviderHandoff? {
        guard let group = accessGroup() else {
            handoffLog.error("load: no access group")
            return nil
        }
        var query = baseQuery(group, account: domain ?? account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        guard status == errSecSuccess, let data = out as? Data else {
            handoffLog.log("load: group=\(group, privacy: .public) status=\(status, privacy: .public) -> not signed in")
            return nil
        }
        let handoff = FileProviderHandoff.decode(data)
        // Fires on every enumerator/item call (very frequent) -> debug level.
        handoffLog.debug("load: ok workspaces=\(handoff?.workspaces.count ?? 0, privacy: .public)")
        return handoff
    }

    /// Remove the handoff (sign-out).
    public static func clear(domain: String? = nil) {
        guard let group = accessGroup() else { return }
        SecItemDelete(baseQuery(group, account: domain ?? account) as CFDictionary)
    }
}
