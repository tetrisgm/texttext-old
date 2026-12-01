# Private Mac 1360 staged candidate

Private **0.211 (1360)** was built from executable source `c9fe6555` with the official `mac/scripts/build-app.sh`, the existing Developer ID identity and existing profiles. Installed private 1358 remains closed and unchanged. This is a staged local-development candidate, not an installed or public release.

## Package and health

The main app, CLI, Share, Quick Look and File Provider signatures verified. The official architecture check verified arm64 in the app and all three extensions. No signing prompt occurred. Frozen copy: `/private/tmp/texttext-private-1360-candidate-xawi98zk/TextText.app`. Its sibling `provenance.json` records source/version and executable/UI/plist hashes; `build-Package.resolved.json` preserves the actual compiler resolution. The only embedded helper is `texttext`; no Codex runtime was added. Build log: `/private/tmp/texttext-private-1360-build.log`; copy verification: `/private/tmp/texttext-private-1360-copy-verification.log`.

The strict health wrapper **returned nonzero**. A separate isolated headless report returned **9 pass / 9 warning / 0 fail**, overall warning, across 18 checks. Missing fresh build/workflow attestation accounts for eight warnings; an enabled Finder domain is absent in the isolated profile. Report: `/private/tmp/texttext-private-1360-health-report.json`; wrapper log: `/private/tmp/texttext-private-1360-health-wrapper.log`. The activation-prohibited health entry exits before normal AppDelegate/windows, sign-in, hotkeys and Spotlight. This is not workflow qualification. No stale attestations were recycled and the health gate was not weakened.

## Counted footprint

The same installed bundle was measured twice first and matched exactly. Regular files exclude symlinks to avoid counting framework targets twice.

| Measure | Installed 1358 | Frozen 1359 | Frozen 1360 |
|---|---:|---:|---:|
| Files | 130 | 131 | 131 |
| Bundle bytes | 42,658,191 | 41,300,273 | 41,896,958 |
| Main executable bytes | 15,172,048 | 13,788,752 | 14,381,248 |
| Local UI JavaScript bytes | 1,921,156 | 1,923,113 | 1,923,174 |

1360 adds about 0.6 MB over staged 1359 after the window/export changes and remains below installed 1358. These are package bytes, not runtime memory, latency or crash evidence. Raw comparison: `/private/tmp/texttext-private-1360-footprint.json`.

## Source follow-up and remaining gates

Release compilation exposed actor-isolation warnings in adoption's local scope checker and the pool entry's watcher handoff. Source follow-up `11dc4332` marks those owners explicitly MainActor. Fifteen focused pool/adoption/real-controller tests and a fresh release compilation passed; those new warnings disappeared. Logs: `/private/tmp/texttext-private-1360-actor-followup-tests.log` and `/private/tmp/texttext-private-1360-actor-release-build.log`. This annotation follow-up is **not in the frozen 1360 copy**. Existing dependency/deprecation warnings remain separate.

Source shared-window verification is in the [migration receipt](2026-12-01-pooled-mac-windows.md). Installed two-window/Finder/account/agent/export/recovery workflows, visible controls, sandbox grants and outstanding blueprint work remain unverified. Unfinished capture forms still lack native raw-input recovery; the [next implementation plan](../plans/native-capture-recovery.md) preserves that gap explicitly.

Mac UI approval remains pending. No normal app launch, installation, real sign-in or active-session input occurred. Public Mac releases and Claude implementation tests remain paused; Windows is deferred. All owned build and health jobs terminated. The owner's exact package pin was restored after preserving the compiler resolution and excluded from the commits. No new keychain, identity, profile, account, tunnel or persistent job was created.
