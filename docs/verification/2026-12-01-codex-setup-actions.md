# Codex setup action count

The four-action clean-profile exit remains open. The signed-in Connect flow now combines explicit account memory consent with copying a fixed Codex setup command. The command installs the official plugin and opens the TextText app. The standalone app can start its existing browser sign-in when it has no local credentials. Codex retains its own hook review.

With the Connect page already open, a signed-in browser, an already authorized Codex client and trusted project, and no separate OS confirmation, the candidate flow contains four deliberate submissions.

1. Select **Enable project memory and copy Codex setup**.
2. Paste and run the copied installer in Terminal.
3. Review and approve the new hook in Codex.
4. Submit an ordinary decision to save.

A cold run also needs any applicable account sign-in, email request and link opening, macOS authentication confirmation, Codex sign-in or project trust, and manual copying if clipboard access fails. Starting outside Connect adds navigation. With separate memory consent and native sign-in, the prior warm flow with an unsigned TextText app required at least five submissions before any additional prompts. The manual device-link page now also offers explicit combined consent alongside link-only recovery.

A fresh isolated Codex CLI 0.172.0 profile installed the public plugin `0.2.0+codex.20261129113600`, and Codex reported the new hook as untrusted. That run exercised the official installer commands and stopped short of approving the hook or submitting a decision. The earlier [clean public Codex run](2026-11-29-clean-public-codex-memory.md) verifies a real first save under the earlier setup, with explicit consent and the reviewed hook fingerprint supplied in its headless profile. The new combined path has separate source-level evidence.

- Isolated Chromium verified one click requests consent and copies the exact command. It also exercised clipboard denial and a rejected consent request.
- Twenty-four focused web tests and the 122-call PostgreSQL fixture passed. The database fixture confirmed link-only preserves disabled memory, combined linking enables it, and stale approval cannot re-enable it after a later disable.
- The focused Swift suite checked the exact callback and rejection of URL variants. The changed app has yet to be verified in a signed installed build. [Mac provisioning requirements](../reviews/2026-12-01-claude-mac-provisioning.md) track the release prerequisite.

## Hosted Connect and device link

The initial web build `texttext-oracle-20261201T105920Z-75e860fd` rendered the signed-out Connect page at build time. Auth credentials are absent during packaging. [The follow-up](https://github.com/tetrisgm/TextText/commit/2a6ba6a9) moved session resolution for Connect, the landing page, Editor and Shared to request time. The regression failed against the initial archive. The build table and signed-in and anonymous responses verified all four routes on `texttext-oracle-20261201T110640Z-2a6ba6a9`.

In isolated Chromium with an existing disposable account, **Link this app** issued one usable app token and left project memory disabled. Polling again returned no token. One explicit **Enable project memory and copy Codex setup** click enabled the preference and copied the exact installer command into the test clipboard. A fresh page showed the enabled preference. The normal control restored the disabled baseline and both fixture tokens were revoked. The cold-profile action count and signed native deep link still need acceptance.

## Bundled hosted setup

The first bundled setup offered separate copy commands for the Mac helper and the hosted Codex connector. The hosted command installs the public plugin and invokes Codex OAuth. The same explicit click can enable account project memory and copy the command. The Mac command still opens TextText for native sign-in. The browser fixture verified both clipboard paths and consent, as well as clipboard denial and rejected consent. The [public installed-plugin trial](2026-12-01-portable-codex-recall.md#bundled-codex-oauth-connector) verified real authorization and automatic recall separately.

From an already open and signed-in Connect page, hosted first capture requires at least five deliberate submissions. Enable memory and copy the command, run it, approve OAuth, review and trust the hook, and submit the first decision. A shell without a browser adds opening the authorization URL and returning its callback. Cold sign-ins, project trust, and navigation can add actions. The prior standalone recipe displayed both add and login, but Codex 0.172 can launch OAuth directly from add. The bundled connector removes manual registration. The evidence does not establish a reduction in human submissions for clients where add already opened authorization.

## Optional private memory during OAuth

Commit `8f246edb` adds **Authorize and enable private project memory** to the verified Codex read/write approval page. **Authorize** remains the ordinary choice. Hosted setup in Connect now copies the command and leaves memory consent to that OAuth page. The Mac setup command still opens the native helper. The preference changes only when the authorization code is exchanged successfully for tokens. An intervening preference change invalidates the earlier memory consent. The same account audit records the actual transition.

The direct terminal path has four known submissions with the browser already signed in and the model and checkout already ready.

1. Run the one-line public plugin installer and hosted login.
2. Choose **Authorize and enable private project memory**.
3. Review and trust the TextText hook in Codex.
4. Submit the first decision.

Starting at Connect adds a copy action. A remote shell without a browser also requires opening the authorization URL and returning the callback. Cold account and model sign-ins, navigation, and any project-trust prompt count separately. This is a count of the direct path, not an observed cold four-action pass.

Exact archived TypeScript and the isolated Connect clipboard and consent fixture passed. The 52 focused tests include PostgreSQL token issuance, PKCE rejection, unavailable workspace, stale preference revision, and replay. The additive migration was applied twice in a disposable database. On a 320px viewport, the original approval button extended the page to 333px. Commit `58971b3c` kept the page at 320px, with a 50px, untruncated combined button and ordinary approval first in keyboard order. Settled text contrast reached 9.42:1 in light and 7.10:1 in dark.

### Live public-plugin consent

Oracle build `texttext-oracle-20261201T135306Z-58971b3c` passed two fresh public plugin installs using standalone Codex 0.172.0 and a signed-in fixture account whose memory preference was off. Each profile ran the one-line installer and official OAuth login without a manual MCP entry. The ordinary button kept memory off before and after token exchange, and the trusted installed hook reported it disabled. The combined button left memory off until the CLI completed token exchange. The preference then became enabled and the trusted installed hook reported active memory. Both live approval pages showed the two choices without a checkbox and fit the combined button at 320px in the tested light and dark profiles.

The isolated no-browser path exercised one compound shell submission, opening the OAuth URL, one approval selection, returning the callback, reviewing and trusting the hook, and submitting a startup fixture turn with a loopback response. A real first decision and save through this newly enabled connection were outside that trial. The account’s off preference was restored through Connect. The temporary app token and both OAuth families and access tokens were revoked. No paid model requests were made.

### First save after combined authorization

A separate fresh official Codex 0.172.0 profile installed the public package byte for byte on the same hosted build. The retained test account began with memory off. The compound installer started normal hosted OAuth. The combined button kept memory off before the callback exchange and enabled it afterward. Codex reported the installed hook untrusted before its exact fingerprints were reviewed. In a new, verified private project namespace, the trusted hook reported that the first save would create the notebook.

One GPT-6.2 Sol-low turn received an ordinary settled decision without an instruction to remember it. The model made one tool call and saved one decision. An independent recall found the exact statement in the new private project. A no-model repeat of the exact write arguments returned the same item ID, and recall still counted one copy. The downloaded TextPack hash matched the canonical manifest. The trial used 53,897 input tokens including 41,856 cached, and 296 output tokens.

The no-browser fixture exercised the compound terminal submission, opening the authorization URL, choosing combined consent, returning the callback, reviewing the hook fingerprints, and submitting the settled decision. The browser account and model authorization were already available, and the synthetic checkout used a verified marker without a project-trust prompt. This verifies a real first save. A cold four-action run remains unmeasured.

The decision and its new folder went to recoverable Trash. The empty-folder guard initially refused the retained project marker. An exact folder inspection confirmed only the two canonical metadata files before guarded Trash. Readback verified both Trash entries and unchanged IDs, paths, and revisions for the other notes. Connect restored the fixture to memory off, and three temporary app grants and the exact OAuth family and access token were revoked.
