# Public Codex distribution and deployed memory

December 1, 2026. The unauthenticated and authenticated checks ran against Oracle build `texttext-oracle-20261201T113851Z-f793c4e2`. The build marker matched before and after the authenticated trial. The Codex profile, checkout, clipboard, and TextText credential prefix were isolated.

## Published plugin

The signed-in [Connect page](https://texttext.app/connect) copied the exact public marketplace and plugin commands followed by `/usr/bin/open 'texttext-app://setup-codex'`. Official Codex CLI 0.172.0 ran the two public install commands under a new `CODEX_HOME`. The [GitHub marketplace](https://github.com/tetrisgm/TextText/tree/87c0b2d63e7f3473d22274ec1b6b2a8fb7c4154a/.agents/plugins) installed `0.2.0+codex.20261129113600`. Its manifest, SessionStart hook, and two core skills matched the source at `f793c4e2` byte for byte. The actual served [skill checker](https://texttext.app/check-codex-skills.py) ran in the isolated profile and reported all seven TextText skills. Codex reported one SessionStart hook initially untrusted and reported it trusted after its exact definition and content fingerprints were reviewed.

| Published artifact | Bytes | SHA-256 |
|---|---:|---|
| Plugin manifest | 1,363 | `6e2e3d2fa2fb90290b8c41560c5513a59deaf85b7faa6357463d0e32f2061537` |
| SessionStart hook | 17,107 | `ffea65205f3a29c7cd97a8e28f3156e48182f094cdec08b5f1e3b2b26af9a53c` |
| Project-memory skill | 5,769 | `dd745fea9fcc6090fa6a7afe3408af94cadd0c359551a5225cfe7d17834c4ba2` |
| Core TextText skill | 10,531 | `a752f9fc26b92868e593b02adae5341a956a3bf092fdd327ac8639656c16a0a4` |
| Served skill checker | 3,644 | `732aab04cd95105e55a6eecb3977cc20722c88a6ac6a18959d79dd0902bada0a` |

## Existing installed helper

The existing signed TextText 0.211 build 1343 helper used a fresh device grant approved through **Link this app** in isolated Chromium. The retained test identity began with project memory off. The trial bound a disposable non-Git checkout and seeded one typed decision through the signed helper and hosted commands after explicit consent. The official Codex runtime drove fresh startup, manual compaction, and resume across an app-server restart. Its response provider was a loopback control. The hook itself read through the real installed helper and live TextText origin.

| Mode | Hosted result |
|---|---|
| Account off after link-only approval | 0/3 lifecycle events injected private content. |
| Explicit account opt-in through Connect | 3/3 lifecycle events injected the exact saved test decision. The connection showed **Automatic recall observed** and the notebook recorded a recall timestamp. |
| Notebook on request with account still opted in | 0/3 injected private content. An explicit signed read returned the same exact saved revision. |
| Restored account-off baseline | 0/3 injected private content. |

The trial used zero paid model responses. The [separate model confirmation](2026-12-01-project-memory-model-confirmation.md) measures ordinary conversational capture and recall. The browser and device catch-up check made 11 explicit HTTPS requests in addition to browser, hook, and helper traffic. The fixture notebook moved to recoverable Trash. Two unique trial credentials were revoked, the account preference was restored, and its ordinary profile was untouched.

## Cold setup remains open

The [Download page](https://texttext.app/download) already reported that the public Mac download was unavailable. Its stable ZIP alias still redirected to the only ZIP in the active release manifest, `TextText-0.203.zip`. The archive and versioned appcast returned 404, the appcast proxy returned 502, and the version API returned 404. No active public Mac archive was available to install. The public channel remains paused.

This trial used an existing signed helper and an already-authorized retained identity. It exercised the isolated link approval, combined consent and clipboard action, copied installer, and explicit fingerprint review. Native deep-link launch, cold sign-ins, project trust, and an ordinary first decision submit were outside this fixture. The four-action cold gate remains unmeasured.

Source fix `f3e9d3a4` makes Connect show the unavailable download with web and hosted alternatives, and removes the ZIP alias's redirect while the published assets are missing. The focused release and Connect tests passed 29/29, the isolated Chromium consent and clipboard checks passed, and archived TypeScript passed.
