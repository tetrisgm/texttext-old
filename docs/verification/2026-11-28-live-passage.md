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

## Canonical hosted verification setup

Use two authorized disposable identities on `https://texttext.app`. Sign in
as the owner, create a disposable workspace through `/start`, and use
**Settings → Workspace → Invite members** to grant the other identity member
access. Record the UUID from the owner's `/vault/<uuid>` URL. In that workspace,
create a note named `Disposable live assistant passage` with this exact body:

```text
The reference clock is green. Replace this passage only. The reference door is blue.
```

From the selected-passage assistant, the owner can choose **Set up AI in
Settings → AI on the web → Connect provider** and enter a purpose-scoped
Anthropic or OpenAI credential. Choose a model from the offered list. The
setting reports **Connected** after a real provider generation check and stores
the key encrypted. Disconnect the provider from the
workspace and revoke the disposable key with the provider after verification.
For a Mac-only run, the [development setup](../AI-DEVELOPMENT.md) accepts its
documented Keychain item. Native Codex and external MCP runs use different
transports and do not exercise the hosted in-app provider path.

Capture the two browser sessions without printing cookies or links. Each
capture opens a new Chromium window. Request and open the login link in that
window, using the authorized mailbox outside it to retrieve the message.

```sh
fixture_state_dir=$(mktemp -d "${TMPDIR:-/tmp}/texttext-fixture.XXXXXXXX")
node scripts/verify-hosted-live-passage.mjs --capture-session "$fixture_state_dir/owner.json"
node scripts/verify-hosted-live-passage.mjs --capture-session "$fixture_state_dir/collaborator.json"
node scripts/verify-hosted-live-passage.mjs <workspace-uuid> \
  "$fixture_state_dir/owner.json" "$fixture_state_dir/collaborator.json"
```

The capture keeps only the canonical secure session cookies in mode-0600 files.
After the run, remove both files and their temporary directory, revoke the
collaborator's access and remove the disposable workspace.

The canonical keyless check ran with `TEXTTEXT_VERIFY_NO_PROVIDER=1` before the
same command. Separate owner and collaborator sessions opened the exact note.
The owner selected the passage and typed a draft. **Edit passage** stayed
disabled and no generation request started. **Set up AI in Settings** opened
the workspace provider form. Both browsers still showed the original note.
The fixture removed its synthetic identities, grant, workspace, and vault
files, and removed the local session files.

## Real canonical provider and Stop

On November 28, build `texttext-oracle-20261128T222900Z-51c472b0` passed
with Claude Sonnet 5 and one temporary provider connection for an isolated
two-account workspace. The normal canonical settings endpoint completed a
real generation check before the browser trial.

- Two signed-in Chromium editors saw the named TextText assistant. Both
  observed two saved fragment boundaries at matching caret offsets, 205 and
  483, while the turn was still active.
- The two people edited opposite edges outside the selection during the turn.
  Stop removed both assistant carets. Two fresh browser contexts reopened
  the exact same content, and a direct canonical note read matched it.
- The audit recorded 12 assistant writes and three human writes from two
  distinct people. One selected-passage request completed with HTTP 200.
- Before the fix, the live relay returned HTTP 503 during the turn and
  neither client saw the assistant. Commit `7a17c278` avoids a nested
  workspace writer lock during presence authorization. Commit `51c472b0`
  adds bounded, redacted failure categories for interrupted passage writes.

The fixture disconnected the provider through canonical settings and verified
it was unset. It removed the disposable member grant, accounts, workspace,
and underlying fixture files. The original development provider configuration
was read through a read-only transaction.

## Connected Claude Code

The browser fixture's external mode ran two separate Claude Code CLI conversations through hosted MCP on loopback. Each used the normal `read_item` and `update_item` tools with an item-scoped connection. Claude supplied fresh hashes and exact ranges for two targeted writes.

A signed-in Chromium editor displayed both accepted replacements at their saved locations and a short-lived caret labeled as a Claude recent edit. The editor reopened the final TextPack with surrounding text intact, the marker expired, and the isolated database recorded exactly two external-agent writes. TextText attributed the caret using the authenticated connection's stored name.

The external result covers the installed Claude Code client and a disposable local workspace. Codex, remote hosting and a deployed browser session remain outside this check.
