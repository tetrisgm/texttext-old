# Private Mac 1359 staged candidate

Private **0.211 (1359)** was built from executable source `6d21e360` using the official `mac/scripts/build-app.sh`, the existing Developer ID identity and existing profiles. This is a local-development candidate, not a public release or completed release qualification. Installed 1358 remains unchanged and closed.

## Package evidence

- Build/sign/architecture verification passed. Main app, Share, Quick Look and File Provider extension signatures were verified; arm64 is present throughout. No signing prompt occurred.
- Frozen signed copy: `/private/tmp/texttext-private-1359-candidate-f_0693as/TextText.app`. `provenance.json` records source/version/build and executable/UI hashes; `build-Package.resolved.json` preserves the actual compiler resolution separately from the owner's source pin. Copy signature verification passed.
- Build log: `/private/tmp/texttext-private-1359-build.log`. Two Xcode diagnostic lines said a command failed with exit code zero/no further output; the official build completed successfully and its final signature/architecture checks passed. These diagnostics do not replace workflow qualification.
- The existing Sparkle version is 2.10.1 in both installed and staged bundles. No new identity, certificate, keychain, profile, tunnel or persistent job was created.

## Health gate remains open

The official `verify-app-health.sh` invocation returned nonzero. A separately captured isolated headless report establishes **9 pass, 9 warning, zero fail**, overall warning. The entry point sets activation policy prohibited and returns before AppDelegate or normal windows, auth, hotkeys and Spotlight publishing are started. No regular app launch, installation or real authorization was performed.

Missing fresh build/workflow attestation causes the attestation and seven workflow warnings; the fresh isolated profile has no enabled Finder domain. Do not turn these warnings green by recycling old workflow receipts, weakening the health contract or claiming offscreen tests prove installed behavior. Report: `/private/tmp/texttext-private-1359-health-report.json`; wrapper log: `/private/tmp/texttext-private-1359-health.log`.

| Check | Status |
|---|---|
| bundle.release | pass |
| build.attestation | warning |
| bundle.extensions | pass |
| selftest.markdown_identity | pass |
| selftest.filename_codec | pass |
| selftest.document_assets | pass |
| selftest.document_projection | pass |
| selftest.public_link | pass |
| workflow.document_engine | warning |
| workflow.collaboration | warning |
| workflow.folder_trash_restore | warning |
| workflow.sharing_access | warning |
| workflow.comments | warning |
| workflow.bookmark_recapture | warning |
| workflow.cover_assets | warning |
| state.persistence | pass |
| workspace.storage | pass |
| finder.provider | warning |

## Settled package footprint

The count-based comparison first measured the identical installed bundle twice and reported no difference. Against that calibrated baseline:

| Regular-file measure | Installed 1358 | Staged 1359 |
|---|---:|---:|
| File count | 130 | 131 |
| Bundle bytes | 42,658,191 | 41,300,273 |
| Main executable bytes | 15,172,048 | 13,788,752 |
| Local UI JavaScript bytes | 1,921,156 | 1,923,113 |

The main executable is about 9.1% smaller; total regular-file bytes are about 3.2% smaller. This is package footprint, not runtime-memory, latency or crash-reliability evidence. Symlink targets were not counted twice. Raw comparison: `/private/tmp/texttext-private-1359-footprint.json`.

## Remaining acceptance and gates

Fresh required workflow qualification and controlled Mac acceptance remain open: existing-session launch; explicit sign-in/cancel behavior without repeating real consent trials; crash/reopen and unsaved capture Close/Quit; canonical capture/hotkeys; Spotlight query/edit/rename/Trash/revoke; Finder/collaboration, agent interactions and recovery/export. Actual active-session input still requires the owner's approval under the supplied contract. Packaging and process checks do not prove the earlier floating consent box disappeared.

Public Mac releases and Claude implementation tests remain paused; Windows stays deferred. Drag export, independent windows and remaining state/bridge architecture are still tracked in the execution matrix. The owner subsequently removed the fixed ten-working-day use period as a release gate; elapsed days are not an acceptance requirement. The existing live project record contains exactly one staging checkpoint. No changelog entry claims a shipped 1359.

All build/diagnostic jobs terminated. The exact pre-existing owner package pin (`eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`) was restored after saving the compiler resolution. `git diff --check` passed. There is no new installer or build/release watcher.
