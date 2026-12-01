**Verdict:** the repo has no noninteractive way to refresh the Developer ID profiles, and no local check unblocks build 1345 without the owner. The owner needs to do one short portal task; it needs no new certificate, App ID or app group.

I ran no commands, changed nothing, and did not touch the keychain or credentials.

## What the repo supports
- **Profiles are hand-placed files.** `mac/scripts/build-app.sh:97,411` and `mac/scripts/embed-extensions.sh:21-25` only copy them from `mac/profiles/`. Nothing fetches or regenerates them.
- **The documented renewal is the portal.** `docs/file-provider-portal-step.md:26-38` says to generate a Developer ID profile for the existing App ID and replace the file at the exact path.
- **No API route is wired up.** A search for App Store Connect API config, `AuthKey`, `fastlane` and `-allowProvisioningUpdates` in scripts and config found nothing. The only `xcodebuild` call runs with `CODE_SIGNING_ALLOWED=NO` (`build-app.sh:252-254`).
- **`mac/profiles/` is gitignored** (`.gitignore:43`). Overwriting a profile there is unrecoverable, so copy the four old files aside first.

## Owner action
At developer.apple.com, under Profiles, for each of the four existing Developer ID profiles: Edit, tick the current Developer ID Application certificate, Save, Download.

| Local file in `mac/profiles/` | App ID |
| --- | --- |
| `TextText_App_Developer_ID.provisionprofile` | `app.texttext.mac` |
| `TextText_Share_Developer_ID.provisionprofile` | `app.texttext.mac.share` |
| `TextText_QuickLook_Developer_ID.provisionprofile` | `app.texttext.mac.quicklook` |
| `TextText_FileProvider_Developer_ID.provisionprofile` | `app.texttext.mac.fileprovider` |

- **Why all four:** the receipt says the app, File Provider, Quick Look and Share profiles all list the retired certificate `76008d70…`, while the login identity is `83247f5f…`. AMFI honours restricted entitlements (`keychain-access-groups`, app group) only when the embedded profile lists the signing certificate.
- **Which certificate to tick:** the portal shows expiry dates, not SHA-1. If two Developer ID Application certificates are listed, pick the one whose expiry matches the login-keychain certificate; you can read that expiry for the owner.
- **Hand-off:** the owner can leave the downloads in `~/Downloads`. You back up the old four, copy the new ones to the exact paths, rebuild and run isolated health. `build-app.sh` and `embed-extensions.sh` already strip quarantine when embedding.

## Alternative that needs an explicit owner yes
`docs/mac-app-store.md:82-85` says the Store identifiers and profiles were registered "through the App Store Connect API", so a key existed at some point. Using it would mean locating a credential nothing in the current build references, so it is not permitted today. If the owner prefers it, the question to ask is: "May I use the existing App Store Connect API key to regenerate the four Developer ID profiles against the existing certificate?"

## Local checks you can run now
None of these unblocks 1345 on its own.
- **Confirm the diagnosis:** decode each profile with `security cms -D -i` and compare `DeveloperCertificates` with `security find-identity -v -p codesigning`. Both are already used by the build or allowed by the signing reference.
- **Inspect five undecoded profiles:** `~/Library/MobileDevice/Provisioning Profiles/` holds five files I could not decode read-only. They are probably the `_Dev` or Store profiles. If any is a Developer ID profile for these App IDs that lists `83247f5f…`, the portal step is unnecessary for that one.
- **Add a build-time guard:** fail the build when a profile's certificates do not include the signing identity, so this surfaces before AMFI. Calibrate it on a matching pair first, such as installed 1343's embedded profile against its own signature.
- **Continue unblocked work:** source changes and isolated tests can proceed. Ad-hoc builds skip the extensions and drop the gated entitlements (`embed-extensions.sh:41-44`, `prepare-app-capabilities.py`), so they cannot serve as acceptance. Leave 1343 in `/Applications`.

## Proof versus assumption
- **Read directly:** the script behaviour, the gitignore entry, the renewal doc, the absence of API tooling in scripts and config, and the presence of four `_Developer_ID` files.
- **From the receipt only:** both certificate fingerprints, the AMFI message, and that all four profiles list the old certificate.
- **Inferred:** the app, share and quicklook App IDs come from `mac-app-store.md:83`; only the File Provider ID is documented for Developer ID.
- **Unverified:** that the portal's Edit flow keeps every capability on these profiles, and that the API can create Developer ID profiles. If Edit is unavailable, generate a new Developer ID profile for the same App ID, per the renewal doc.
## Coordinator verification

Local profile decoding confirmed all four Developer ID files still list certificate 76008d70298f…, while the current signing identity is 83247f5fc894…. No matching cached profile was found. The extension App IDs in the recommendation were inferred incorrectly. Their actual current Developer ID profiles identify net.writeapp.write.mac.share, net.writeapp.write.mac.quicklook, and net.writeapp.write.mac.fileprovider. The app identifies app.texttext.mac. Refresh the existing profiles with their established identifiers and capabilities. Do not create new identifiers or certificates.

A December 1 check in a hidden, isolated browser reached Apple Developer sign-in rather than an authenticated profile list. No certificate, profile or active Mac browser session was changed. The remaining access path is an Apple Developer sign-in in an isolated browser, or refreshed copies of the four established profiles.
