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
