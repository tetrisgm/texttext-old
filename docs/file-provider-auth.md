# File Provider authentication and Finder actions

TextText appears as a normal Finder Location through a replicated File Provider
extension. The main app owns sign-in and passes the minimum credential needed
by the extension through the shared keychain access group. The app group is
used for File Provider coordination and the signed extension relationship.

## Provisioned identities

The production build uses these explicit identifiers:

- Main app: `app.texttext.mac`
- File Provider: `app.texttext.mac.fileprovider`
- Shared app group: `group.app.texttext`
- Shared keychain group: `<TeamID>.app.texttext.fp`

The Developer ID profiles live in `mac/profiles/`. `build-app.sh` embeds the
main profile and `embed-extensions.sh` embeds the extension profile before the
outer app signature seals both. A signed release fails when the required app
group or profile is absent.

## Legacy and canonical credential handoffs

The legacy domain uses this handoff.

1. The signed-in app stores the `wsk_` sync bearer in the shared keychain group.
2. The File Provider extension reads that bearer and the pinned server origin.
3. The extension sends the bearer only to `/api/sync/v1` endpoints.
4. Sign-out removes the domain and credential handoff without deleting the
   server workspace.

The canonical Mac app adds a separate **TextText Workspace** Finder Location
for the signed-in account's primary workspace. Its domain identifier derives
from the verified account ID, pinned origin and workspace ID. The extension
reads only that domain's shared-keychain entry. It enumerates and fetches through
`/api/vault` and submits content edits against the fetched revision. The legacy
**TextText** demo Location keeps its original registration and credential.

Sign-out clears the canonical domain's credential. macOS keeps downloaded
replicas and pending uploads on disk for that same macOS user. Signing back into
the same account restores the matching handoff. A different account gets its
own domain and cannot read or send pending files through the previous account's
credential. The selected workspace folder remains the native editor's local
workspace. Opening a Finder Location file resolves its stable vault ID into the
matching folder. TextText rejects selecting its own provider as a workspace root.

No token is stored in Markdown, TextBundle metadata, Finder extended
attributes, public URLs, or health reports.

## Finder links and actions

The sync manifest carries two deliberately separate URLs:

- `url` is the authenticated content transport endpoint used by File Provider.
- `canonicalUrl` is the human-facing TextText page used by Finder actions.

Copy TextText Link, Share, and Manage Access use only `canonicalUrl`. The mapper
accepts an older public `url` for compatibility, but rejects any legacy value
whose path starts with `/api/sync/`. This prevents Finder from exposing a URL
that returns `A valid API token is required` in a browser.

Regression coverage:

- `TextTextItemMapperTests` proves the canonical URL wins and a private transport
  URL is never published as item metadata.
- `FileProviderExtensionTests` proves Copy TextText Link copies only the public
  page URL.
- `sync-http.test.ts` proves the server manifest emits both roles correctly.

## Operational checks

The installed app reports `finder.provider` as part of its content-blind app
health suite. Finder also presents native progress and error decorations from File Provider.
The extension asks macOS to keep materialized documents downloaded. The
canonical Location can display placeholders before the first local read.
