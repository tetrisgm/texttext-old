# Selected passage editing and Stop

- The owner-only web workspace opens the existing assistant from a body selection. Chromium exercised the real WebVault entry, captured the selected text, observed a scoped `/api/ai` request, and used Stop without starting a second request. Its HTTP responses were scripted.
- The `/api/ai` route test used a scripted model stream. It verified same-origin enforcement, the named assistant's editing presence request, the absence of tool access, and that the stream emits saved text and skips a late delta after cancellation.
- The file engine test used one temporary vault, two independent human Yjs clients, and two acknowledged assistant writes. A fresh read preserved both human changes and the accepted assistant prefix. A buffered fragment and a late fragment never reached the saved note. The durable receipt recorded two AI writes.

## Loopback integration

The [browser fixture](../../scripts/verify-live-passage-browser.ts) ran against the full Next app with two separate, authenticated Chromium contexts, a disposable Postgres database and vault, and an Anthropic-shaped scripted provider over loopback. It used the app's existing development provider override and no saved provider configuration.

- Both people saw the first partial replacement in the open note, and the second browser showed the named TextText assistant. Each person then typed outside the selection while the assistant was running. Both edits and the assistant's next acknowledged fragment appeared in both browsers.
- Stop closed the upstream provider stream. Both browsers reopened the exact accepted text, including the human edits and two assistant fragments. A read of the canonical TextPack matched the browser text.
- The isolated database contained two `vault.write` rows attributed to the assistant and three attributed to humans, including the original fixture write.

## Attributed caret

The same full-app fixture ran with one light and one dark Chromium context. Generation showed the assistant's presence without a caret before any text was saved. Both browsers drew the named caret at the exact end of each accepted fragment, including after both humans edited outside the passage. The label met 4.5:1 text contrast, and the caret updates preserved both editors' focus. Stop removed the caret from both open notes.

A real model provider connected to the in-app assistant and a deployed browser session remain unverified.

## Canonical hosted verification setup

Use a disposable workspace on `https://texttext.app` with one owner and one
collaborator who can edit the same note. Create a note named `Disposable live
assistant passage` with this exact body:

```text
The reference clock is green. Replace this passage only. The reference door is blue.
```

The owner can configure a purpose-scoped Anthropic or OpenAI credential in
**Workspace Settings → AI → AI provider keys → Add key**. Choose a model from
the offered list. The setting reports **Ready** after a real provider
generation check and stores the key encrypted. Remove the key from the
workspace and revoke the disposable key with the provider after verification.
For a Mac-only run, the [development setup](../AI-DEVELOPMENT.md) accepts its
documented Keychain item. Native Codex and external MCP runs use different
transports and do not exercise the hosted in-app provider path.

Save the two disposable signed-in Chromium contexts as distinct user-owned
Playwright storage-state files with mode 0600, outside the checkout. Run:

```sh
node scripts/verify-hosted-live-passage.mjs <workspace-uuid> <owner-state> <collaborator-state>
```

The harness checks named presence, partial replacement, concurrent human edits,
Stop, and exact reopening through the live app. The canonical server has a
workspace credential-encryption secret configured. There is no authorized test
provider key available for this run, so the hosted model checks remain open.

## Connected Claude Code

The browser fixture's external mode ran two separate Claude Code CLI conversations through hosted MCP on loopback. Each used the normal `read_item` and `update_item` tools with an item-scoped connection. Claude supplied fresh hashes and exact ranges for two targeted writes.

A signed-in Chromium editor displayed both accepted replacements at their saved locations and a short-lived caret labeled as a Claude recent edit. The editor reopened the final TextPack with surrounding text intact, the marker expired, and the isolated database recorded exactly two external-agent writes. TextText attributed the caret using the authenticated connection's stored name.

The external result covers the installed Claude Code client and a disposable local workspace. Codex, remote hosting and a deployed browser session remain outside this check.
