#!/usr/bin/env bash
# Assemble mac/build/TextText.app: the Swift binary + Sparkle.framework, signed
# inside-out (the partyparty recipe, minus the Helpers tree).
#
#   mac/scripts/build-app.sh                 -> auto-detects a Developer ID
#                                               Application identity, else ad-hoc
#   TEXTTEXT_SIGN_ID="Developer ID Application: ... (<TEAMID>)" mac/scripts/build-app.sh
#
# Identity/origin injection happens HERE, on the STAGED plist only; the
# committed mac/Info.plist keeps its neutral placeholders:
#   TEXTTEXT_BUNDLE_ID          -> CFBundleIdentifier
#   TEXTTEXT_PRODUCT_ORIGIN=https://TextText.app
#                            -> TextTextServerOrigin (where the app talks) AND
#                               SUFeedURL = <origin>/appcast.xml (where it looks
#                               for updates). Two keys, because a build without
#                               an updater still has a server.
#   TEXTTEXT_SPARKLE_PUBLIC_KEY -> SUPublicEDKey
set -euo pipefail
cd "$(dirname "$0")/.."
MAC="$(pwd)"
APP="$MAC/build/TextText.app"
# Two editions, two entitlement files, never mixed: the Store edition is
# sandboxed and carries no updater; the standalone edition is Developer ID with
# Sparkle. TEXTTEXT_STORE=1 selects the first.
STORE="${TEXTTEXT_STORE:-0}"
# Source checks run with the change. Building either edition does not launch
# the historical full sync suite as a side effect.
if [ "$STORE" = "1" ]; then
  ENT="$MAC/texttext-app-store.entitlements"
else
  ENT="$MAC/texttext.entitlements"
fi
PB=/usr/libexec/PlistBuddy

require_release_env() {
  local name="$1"
  if [ -z "${!name:-}" ]; then
    echo "Refusing: $name must be set to build TextText.app." >&2
    exit 1
  fi
}

require_release_env TEXTTEXT_BUNDLE_ID
require_release_env TEXTTEXT_PRODUCT_ORIGIN
if [ "${TEXTTEXT_STORE:-0}" != "1" ]; then
  require_release_env TEXTTEXT_SPARKLE_PUBLIC_KEY
fi
LOCAL_DEVELOPMENT_BUILD="${TEXTTEXT_LOCAL_DEVELOPMENT_BUILD:-0}"
if [ "$LOCAL_DEVELOPMENT_BUILD" != "0" ] && [ "$LOCAL_DEVELOPMENT_BUILD" != "1" ]; then
  echo "TEXTTEXT_LOCAL_DEVELOPMENT_BUILD must be 0 or 1." >&2
  exit 1
fi
if [ "$LOCAL_DEVELOPMENT_BUILD" = "1" ]; then
  if [ "$STORE" = "1" ] || [ -n "${TEXTTEXT_BUILD_ATTESTATION:-}" ]; then
    echo "A local development build cannot be a Store or attested release build." >&2
    exit 1
  fi
fi

# Stable signing keeps macOS trust anchored across rebuilds. Prefer an
# explicit TEXTTEXT_SIGN_ID, else auto-detect a local Developer ID Application
# identity, else fall back to ad-hoc.
SIGN_ID="${TEXTTEXT_SIGN_ID:-}"
if [ -z "$SIGN_ID" ]; then
  if [ "$STORE" = "1" ]; then
    # A Store build is signed Apple Distribution; Developer ID is the other
    # lane's identity and Apple rejects a package signed with it.
    SIGN_ID="$(security find-identity -p codesigning -v 2>/dev/null | awk -F'"' '/Apple Distribution/{print $2; exit}')"
  else
    SIGN_ID="$(security find-identity -p codesigning -v 2>/dev/null | awk -F'"' '/Developer ID Application/{print $2; exit}')"
  fi
  [ -z "$SIGN_ID" ] && SIGN_ID="-"
fi

# Use the same team-prefixed macOS group in both editions. The profile's
# "<team>.*" grant does not cover an unprefixed group.
if [ -n "${TEXTTEXT_APP_GROUP:-}" ] \
  && ! [[ "$TEXTTEXT_APP_GROUP" =~ ^([A-Z0-9]{10}\.)?group\.[A-Za-z0-9.-]+$ ]]; then
  echo "Refusing: TEXTTEXT_APP_GROUP is not a valid application group: $TEXTTEXT_APP_GROUP" >&2
  exit 1
fi
# Resolve the signing team before stamping the app group into Info.plist.
#
# The profile is the authority, not the identity name. The parenthetical in
# "Apple Distribution: Name (52WM463HR2)" is the team, but in
# "Apple Development: Created via API (PNPRMWUDTD)" it is not, and prefixing an
# app group with that produces a group no profile grants and an app macOS
# refuses to spawn.
if [ "$STORE" = "1" ]; then
  PROFILE_SUFFIX="${TEXTTEXT_STORE_PROFILE_SUFFIX:-AppStore}"
else
  PROFILE_SUFFIX=Developer_ID
fi
APP_PROFILE="$MAC/profiles/TextText_App_${PROFILE_SUFFIX}.provisionprofile"
TEAM=""
if [ -f "$APP_PROFILE" ]; then
  TEAM="$(security cms -D -i "$APP_PROFILE" 2>/dev/null \
    | plutil -extract Entitlements.com\\.apple\\.developer\\.team-identifier raw -o - - 2>/dev/null || true)"
fi
if [ -z "$TEAM" ]; then
  TEAM="$(printf '%s' "$SIGN_ID" | sed -n 's/.*(\([A-Z0-9]\{8,\}\))$/\1/p')"
fi
if [ "$SIGN_ID" != "-" ]; then
  if [[ "${TEXTTEXT_APP_GROUP:-}" == group.* ]] && [ -n "$TEAM" ]; then
    export TEXTTEXT_APP_GROUP="$TEAM.$TEXTTEXT_APP_GROUP"
  fi
  if [ "$STORE" = "1" ] || compgen -G "$MAC/profiles/TextText_*_${PROFILE_SUFFIX}.provisionprofile" >/dev/null; then
    python3 "$MAC/scripts/validate-provisioning-profiles.py" --profiles "$MAC/profiles" \
      --profile-type "$PROFILE_SUFFIX" --team "$TEAM" --bundle-id "$TEXTTEXT_BUNDLE_ID" \
      --group "${TEXTTEXT_APP_GROUP:-}" --identity "$SIGN_ID"
  fi
fi

echo ">> swift build (release)"
swift build --jobs 2 -c release --triple arm64-apple-macosx14.0 --package-path "$MAC"
BIN="$(swift build --jobs 2 -c release --triple arm64-apple-macosx14.0 \
  --package-path "$MAC" --show-bin-path)"

echo ">> assembling $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APP/Contents/Frameworks"
node "$MAC/../scripts/build-local-vault.mjs"
cp -R "$MAC/build/LocalVault" "$APP/Contents/Resources/LocalVault"
# Editable starter templates retain their complete TextPack assets and source.
cp -R "$MAC/../presets/builtin" "$APP/Contents/Resources/StarterTemplates"
# The product is TextTextApp; the bundle binary keeps the CFBundleExecutable
# name TextText.
cp "$BIN/TextTextApp" "$APP/Contents/MacOS/TextText"
# The agent CLI ships beside the app binary so it is present wherever TextText
# is installed, and so one implementation owns the .textpack format.
# The CLI lives in Helpers, not MacOS. "TextText" and "texttext" are the same
# path on a stock case-insensitive Mac volume, so shipping both in MacOS meant
# the CLI overwrote the app and the bundle's main executable WAS the CLI - it
# printed usage and exited instead of opening a window. Latent until the
# product was renamed from Write to TextText, which is when the two names
# collided.
# The CLI ships in the standalone edition only. The Store rules require every
# nested executable to be sandboxed, and a sandboxed CLI is pointless anyway:
# it would run in its own container rather than the app's, and the symlink that
# puts it on PATH lands inside the container where no shell will find it. So the
# Store edition would be shipping an executable that cannot work, at the cost of
# an upload rejection (ITMS-90296) if it were signed unsandboxed.
if [ "$STORE" != "1" ]; then
  mkdir -p "$APP/Contents/Helpers"
  cp "$BIN/texttext" "$APP/Contents/Helpers/texttext"
fi
# Local WIP builds may carry the official Codex runtime used by the in-app
# assistant. Keep this opt-in: the ordinary release artifact must not silently
# acquire a large, separately versioned executable.
embedded_codex_version() {
  local version pattern='^codex-cli [0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'
  if [[ "${TEXTTEXT_EMBEDDED_CODEX_VERSION+x}" == "x" ]]; then
    # An installed Store helper inherits its parent's sandbox and cannot run
    # from a build shell. The caller supplies its verified bundle metadata.
    version="$TEXTTEXT_EMBEDDED_CODEX_VERSION"
  else
    version="$("$1" --version)" || return $?
  fi
  if ! [[ "$version" =~ $pattern ]]; then
    echo "Invalid embedded Codex version; expected a single codex-cli version." >&2
    return 1
  fi
  printf '%s\n' "$version"
}

EMBEDDED_CODEX="${TEXTTEXT_EMBEDDED_CODEX_RUNTIME:-}"
if [ -n "$EMBEDDED_CODEX" ]; then
  case "$EMBEDDED_CODEX" in /*) ;; *) echo "TEXTTEXT_EMBEDDED_CODEX_RUNTIME must be an absolute path." >&2; exit 1 ;; esac
  [ -x "$EMBEDDED_CODEX" ] || { echo "Codex runtime is not executable: $EMBEDDED_CODEX" >&2; exit 1; }
  codesign --verify --strict "$EMBEDDED_CODEX"
  EMBEDDED_CODEX_VERSION="$(embedded_codex_version "$EMBEDDED_CODEX")"
  mkdir -p "$APP/Contents/Helpers"
  cp -L "$EMBEDDED_CODEX" "$APP/Contents/Helpers/codex"
fi
cp "$MAC/Info.plist" "$APP/Contents/Info.plist"
cp "$MAC/PrivacyInfo.xcprivacy" "$APP/Contents/Resources/PrivacyInfo.xcprivacy"
if [ -f "$MAC/AppIcon.icns" ]; then
  cp "$MAC/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
else
  echo "   (no AppIcon.icns yet; run mac/scripts/make-icon.sh)"
fi

# The App Store requires a compiled asset catalog carrying the icon, not just
# the .icns (error ITMS-90546). actool writes Assets.car and reports the icon
# keys it wants in Info.plist; CFBundleIconName is the one the store looks for.
if [ -d "$MAC/Assets.xcassets" ]; then
  icon_plist="$MAC/build/actool-partial.plist"
  min_macos="$($PB -c 'Print :LSMinimumSystemVersion' "$APP/Contents/Info.plist")"
  xcrun actool "$MAC/Assets.xcassets" \
    --compile "$APP/Contents/Resources" \
    --platform macosx \
    --minimum-deployment-target "$min_macos" \
    --app-icon AppIcon \
    --output-partial-info-plist "$icon_plist" >/dev/null
  icon_name="$($PB -c 'Print :CFBundleIconName' "$icon_plist" 2>/dev/null || true)"
  if [ -n "$icon_name" ]; then
    "$PB" -c "Add :CFBundleIconName string $icon_name" "$APP/Contents/Info.plist" 2>/dev/null \
      || "$PB" -c "Set :CFBundleIconName $icon_name" "$APP/Contents/Info.plist"
  fi
  [ -f "$APP/Contents/Resources/Assets.car" ] || {
    echo "actool ran but produced no Assets.car" >&2
    exit 1
  }
fi
if [ -n "${TEXTTEXT_BUILD_ATTESTATION:-}" ]; then
  [ -f "$TEXTTEXT_BUILD_ATTESTATION" ] || {
    echo "TEXTTEXT_BUILD_ATTESTATION does not exist: $TEXTTEXT_BUILD_ATTESTATION" >&2
    exit 1
  }
  cp "$TEXTTEXT_BUILD_ATTESTATION" \
    "$APP/Contents/Resources/AppHealthBuildAttestation.json"
fi

echo ">> App Intents metadata (xcodebuild const-values pass)"
# SwiftPM cannot emit the .swiftconstvalues the App Intents metadata
# processor requires, so a parallel xcodebuild pass produces them; the shipped
# binary stays the SwiftPM one above. The derived-data cache makes this fast
# after the first release. Metadata failure fails the build: the intents
# would silently be invisible to Shortcuts otherwise.
# Scheme name follows the SwiftPM target, which is TextTextApp: the app target
# and the `texttext` CLI product cannot both be called TextText on a
# case-insensitive volume. A stale name here fails only in the release path,
# where the metadata pass runs.
if [ "${TEXTTEXT_LOCAL_CACHED_APPINTENTS:-0}" = "1" ]; then
  [ "${TEXTTEXT_STORE_LOCAL:-0}" = "1" ] || {
    echo "Cached App Intents values are allowed only for a local Store build." >&2; exit 1;
  }
  intents_values="$MAC/.build/xcode-dd/Build/Intermediates.noindex/TextText.build/Release/TextTextAppIntents-t.build/Objects-normal/arm64/TextTextAppIntents-primary.swiftconstvalues"
  app_values="$MAC/.build/xcode-dd/Build/Intermediates.noindex/TextText.build/Release/TextTextApp-p.build/Objects-normal/arm64/TextTextApp-primary.swiftconstvalues"
  [ -s "$intents_values" ] && [ -s "$app_values" ] || {
    echo "Cached App Intents values are missing." >&2; exit 1;
  }
  [ -z "$(find "$MAC/Sources/TextTextAppIntents" -name '*.swift' -newer "$intents_values" -print -quit)" ] && \
    [ ! "$MAC/Sources/TextText/AppShortcuts.swift" -nt "$app_values" ] || {
      echo "App Intents sources changed since cached values were generated." >&2; exit 1;
    }
  echo ">> Reusing unchanged App Intents const values for this local build"
else
  xcodebuild build -jobs 2 -scheme TextTextApp -destination 'platform=macOS,arch=arm64' \
    -configuration Release -derivedDataPath "$MAC/.build/xcode-dd" \
    SWIFT_EMIT_CONST_VALUES=YES CODE_SIGNING_ALLOWED=NO -quiet
fi
CONSTVALS="$MAC/build/appintents-constvals.txt"
find "$MAC/.build/xcode-dd" -name '*.swiftconstvalues' | sort > "$CONSTVALS"
[ -s "$CONSTVALS" ] || { echo "xcodebuild emitted no .swiftconstvalues" >&2; exit 1; }
APPINTENTS_SWIFT_CONST_VALS_LIST="$CONSTVALS" "$MAC/scripts/appintents-metadata.sh" \
  "$APP/Contents/MacOS/TextText" "$APP"
rm -f "$CONSTVALS"

STAGED="$APP/Contents/Info.plist"
"$PB" -c "Set :CFBundleIdentifier $TEXTTEXT_BUNDLE_ID" "$STAGED"
if [ "$LOCAL_DEVELOPMENT_BUILD" = "1" ]; then
  "$PB" -c 'Add :TextTextLocalDevelopmentBuild bool true' "$STAGED"
fi
if [ -n "$EMBEDDED_CODEX" ]; then
  "$PB" -c 'Add :TextTextEmbeddedAgentRuntime bool true' "$STAGED" 2>/dev/null \
    || "$PB" -c 'Set :TextTextEmbeddedAgentRuntime true' "$STAGED"
  "$PB" -c "Add :TextTextEmbeddedAgentVersion string $EMBEDDED_CODEX_VERSION" "$STAGED" 2>/dev/null \
    || "$PB" -c "Set :TextTextEmbeddedAgentVersion $EMBEDDED_CODEX_VERSION" "$STAGED"
fi

# Build provenance. Xcode stamps these into every bundle it produces; this app
# is assembled by hand from a SwiftPM build, so nothing stamps them and the
# bundle arrives at App Store Connect looking like it was built by no known
# toolchain. Read them from the active toolchain rather than hardcoding, so they
# describe the build that actually happened.
stamp() { # $1=key $2=type $3=value
  [ -z "$3" ] && return 0
  "$PB" -c "Set :$1 $3" "$STAGED" 2>/dev/null || "$PB" -c "Add :$1 $2 $3" "$STAGED"
}
SDK_VERSION="$(xcrun --sdk macosx --show-sdk-version 2>/dev/null || true)"
XCODE_VERSION="$(xcodebuild -version 2>/dev/null | sed -n 's/^Xcode //p' | head -1)"
# Xcode's own encoding: 26.6 becomes 2660, major*100 + minor*10 + patch.
DT_XCODE=""
if [ -n "$XCODE_VERSION" ]; then
  DT_XCODE="$(printf '%s' "$XCODE_VERSION" | awk -F. '{printf "%d%d%d", $1, ($2==""?0:$2), ($3==""?0:$3)}')"
fi
stamp DTPlatformName string "macosx"
stamp DTPlatformVersion string "$SDK_VERSION"
stamp DTSDKName string "macosx$SDK_VERSION"
stamp DTSDKBuild string "$(xcrun --sdk macosx --show-sdk-build-version 2>/dev/null || true)"
stamp DTXcode string "$DT_XCODE"
stamp DTXcodeBuild string "$(xcodebuild -version 2>/dev/null | sed -n 's/^Build version //p' | head -1)"
stamp DTCompiler string "com.apple.compilers.llvm.clang.1_0"
stamp BuildMachineOSBuild string "$(sw_vers -buildVersion 2>/dev/null || true)"
"$PB" -c "Delete :CFBundleSupportedPlatforms" "$STAGED" 2>/dev/null || true
"$PB" -c "Add :CFBundleSupportedPlatforms array" "$STAGED"
"$PB" -c "Add :CFBundleSupportedPlatforms:0 string MacOSX" "$STAGED"
# The server origin is its own key. It used to be inferred from SUFeedURL,
# which silently tied "where this app talks" to "does this build self-update":
# a bundle without a feed fell through to http://localhost:3000. Any build that
# drops Sparkle - a Mac App Store build, for instance - would have shipped
# pointing at localhost.
"$PB" -c "Add :TextTextServerOrigin string ${TEXTTEXT_PRODUCT_ORIGIN%/}" "$STAGED" 2>/dev/null \
  || "$PB" -c "Set :TextTextServerOrigin ${TEXTTEXT_PRODUCT_ORIGIN%/}" "$STAGED"
if [ "${TEXTTEXT_LOCAL_WIP_ORIGIN:-0}" = "1" ]; then
  python3 - "$STAGED" "${TEXTTEXT_PRODUCT_ORIGIN%/}" <<'PY'
import plistlib, sys, urllib.parse
path, origin = sys.argv[1:]
url = urllib.parse.urlsplit(origin)
if (url.scheme != "http" or url.hostname not in ("localhost", "127.0.0.1")
        or url.port is None or url.path not in ("", "/") or url.query or url.fragment
        or url.username or url.password):
    sys.exit("TEXTTEXT_LOCAL_WIP_ORIGIN requires a localhost HTTP origin with a port")
with open(path, "rb") as handle:
    values = plistlib.load(handle)
values["LSEnvironment"] = {"TEXTTEXT_SERVER": origin, "TEXTTEXT_DEV_FILEPROVIDER": "0"}
with open(path, "wb") as handle:
    plistlib.dump(values, handle)
PY
fi
if [ "$STORE" = "1" ]; then
  # No updater keys in a Store bundle: the store does the updating, and their
  # presence alone invites a rejection.
  for k in SUFeedURL SUPublicEDKey SUAutomaticallyUpdate SUEnableAutomaticChecks SUScheduledCheckInterval; do
    "$PB" -c "Delete :$k" "$STAGED" 2>/dev/null || true
  done
else
  "$PB" -c "Set :SUFeedURL ${TEXTTEXT_PRODUCT_ORIGIN%/}/appcast.xml" "$STAGED"
  "$PB" -c "Set :SUPublicEDKey $TEXTTEXT_SPARKLE_PUBLIC_KEY" "$STAGED"
fi
# The app locates the share inbox by this group id. Sandboxed, it asks the
# system and gets the one true container; unsandboxed, it tries the two paths
# the group can live at. If no group is configured, remove the source
# placeholder from the built Info.plist rather than ship an unresolved identity.
if [ -n "${TEXTTEXT_APP_GROUP:-}" ]; then
  "$PB" -c "Set :TextTextAppGroupIdentifier $TEXTTEXT_APP_GROUP" "$STAGED" 2>/dev/null \
    || "$PB" -c "Add :TextTextAppGroupIdentifier string $TEXTTEXT_APP_GROUP" "$STAGED"
else
  "$PB" -c 'Delete :TextTextAppGroupIdentifier' "$STAGED" 2>/dev/null || true
fi
# The app and the File Provider extension share a keychain access group to hand
# the sync token across: the app cannot write the app-group container (that write
# is sandbox-gated), but the keychain is not. The group is
# <TeamID>.app.texttext.fp; stamp the resolved value so both bundles read
# the same string at runtime (Info.plist TextTextKeychainAccessGroup).
if [ -n "$TEAM" ]; then
  KC_GROUP="$TEAM.app.texttext.fp"
  "$PB" -c "Set :TextTextKeychainAccessGroup $KC_GROUP" "$STAGED" 2>/dev/null \
    || "$PB" -c "Add :TextTextKeychainAccessGroup string $KC_GROUP" "$STAGED"
fi
if [ -n "${APP_VERSION:-}" ]; then
  [[ "$APP_VERSION" =~ ^[0-9]+(\.[0-9]+)+$ ]] || {
    echo "APP_VERSION must be dotted numeric, got: $APP_VERSION" >&2
    exit 1
  }
  "$PB" -c "Set :CFBundleShortVersionString $APP_VERSION" "$STAGED"
fi
if [ -n "${APP_BUILD_NUMBER:-}" ]; then
  [[ "$APP_BUILD_NUMBER" =~ ^[1-9][0-9]*$ ]] || {
    echo "APP_BUILD_NUMBER must be a positive integer, got: $APP_BUILD_NUMBER" >&2
    exit 1
  }
  "$PB" -c "Set :CFBundleVersion $APP_BUILD_NUMBER" "$STAGED"
fi

# Sparkle framework (auto-update): embed + make it discoverable via rpath.
# Never in the Store edition - App Review rejects a bundle that carries a
# self-updater whether or not the code runs, and Sparkle's Autoupdate and
# Installer.xpc are not sandboxed, which the store also forbids.
if [ "$STORE" = "1" ]; then
  echo ">> Store edition: no Sparkle"
elif [ -d "$BIN/Sparkle.framework" ]; then
  cp -R "$BIN/Sparkle.framework" "$APP/Contents/Frameworks/Sparkle.framework"
  install_name_tool -add_rpath "@executable_path/../Frameworks" "$APP/Contents/MacOS/TextText" 2>/dev/null || true
else
  echo "!! Sparkle.framework not found in $BIN" >&2
  exit 1
fi
chmod +x "$APP/Contents/MacOS/TextText"
[ -f "$APP/Contents/Helpers/texttext" ] && chmod +x "$APP/Contents/Helpers/texttext"

codesign_one() { # $1=path  $2=entitlements (optional)
  local path="$1" ent="${2:-}"
  local args=(--force)
  if [ "$SIGN_ID" = "-" ]; then
    args+=(--sign -)
  else
    # Hardened runtime + secure timestamp: both required for notarization.
    args+=(--options runtime --timestamp --sign "$SIGN_ID")
  fi
  [ -n "$ent" ] && args+=(--entitlements "$ent")
  codesign "${args[@]}" "$path"
}

# The main app carries the app-group entitlement so it can write the File
# Provider credential handoff into the shared container the sandboxed extension
# reads. That is a restricted entitlement: it needs an embedded Developer ID
# provisioning profile authorizing the group. With the profile present (and a
# real identity + TEXTTEXT_APP_GROUP), sign with the app-group entitlement; without
# it, sign with empty entitlements so dev/ad-hoc builds still succeed (the File
# Provider just cannot authenticate).
MAIN_ENT="$(mktemp -t texttext-main-ent)"
APP_PROFILE_AVAILABLE=no
if [ -f "$APP_PROFILE" ]; then
  APP_PROFILE_AVAILABLE=yes
fi
CAPABILITY_HELPER="$MAC/scripts/prepare-app-capabilities.py"
CAPABILITY_MODE="$(python3 "$CAPABILITY_HELPER" select \
  --edition "$([ "$STORE" = "1" ] && printf store || printf standalone)" \
  --profile-available "$APP_PROFILE_AVAILABLE" \
  --signing-id "$SIGN_ID" \
  --app-group "${TEXTTEXT_APP_GROUP:-}")"
if [ "$CAPABILITY_MODE" = "provisioned" ]; then
  # Downloaded profiles can carry quarantine. App Store Connect rejects that
  # attribute anywhere in the uploaded bundle.
  cp -X "$APP_PROFILE" "$APP/Contents/embedded.provisionprofile"
  /usr/bin/xattr -c "$APP/Contents/embedded.provisionprofile"
fi
PREPARED_MODE="$(python3 "$CAPABILITY_HELPER" prepare \
  --edition "$([ "$STORE" = "1" ] && printf store || printf standalone)" \
  --profile-available "$APP_PROFILE_AVAILABLE" \
  --signing-id "$SIGN_ID" \
  --source-entitlements "$ENT" \
  --output-entitlements "$MAIN_ENT" \
  --info-plist "$STAGED" \
  --bundle-id "$TEXTTEXT_BUNDLE_ID" \
  --team "${TEAM:-}" \
  --app-group "${TEXTTEXT_APP_GROUP:-}" \
  --keychain-group "${KC_GROUP:-}")"
[ "$PREPARED_MODE" = "$CAPABILITY_MODE" ] || {
  echo "Refusing: app capability selection changed during build." >&2
  exit 1
}
case "$CAPABILITY_MODE" in
  provisioned)
    echo ">> main app: profile-authorized capabilities prepared"
    ;;
  local-store)
    echo ">> main app: sandboxed local build; profile-gated capabilities omitted"
    ;;
  local-standalone)
    echo ">> main app: no profile; signing without restricted entitlements"
    ;;
esac

echo ">> codesigning inside-out ($SIGN_ID)"
SPK="$APP/Contents/Frameworks/Sparkle.framework"
if [ "$STORE" = "1" ]; then
  : # Store edition ships no Sparkle, so there is nothing to sign here.
elif [ "$SIGN_ID" = "-" ]; then
  codesign --force --deep --sign - "$SPK"   # ad-hoc: deep is fine for local dev
else
  # Developer ID: Sparkle's nested helpers first, then the framework. Never
  # use --deep with a real identity.
  V="$SPK/Versions/B"
  for n in "XPCServices/Installer.xpc" "XPCServices/Downloader.xpc" "Autoupdate" "Updater.app"; do
    [ -e "$V/$n" ] && codesign_one "$V/$n"
  done
  codesign_one "$SPK"
fi
[ -f "$APP/Contents/Helpers/texttext" ] && codesign_one "$APP/Contents/Helpers/texttext"
if [ -n "$EMBEDDED_CODEX" ]; then
  if [ "$STORE" = "1" ]; then
    CODEX_ENT="$(mktemp -t texttext-codex-ent)"
    cat > "$CODEX_ENT" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.app-sandbox</key><true/>
<key>com.apple.security.inherit</key><true/>
</dict></plist>
EOF
    codesign_one "$APP/Contents/Helpers/codex" "$CODEX_ENT"
    rm -f "$CODEX_ENT"
  else
    codesign_one "$APP/Contents/Helpers/codex"
  fi
fi
codesign_one "$APP/Contents/MacOS/TextText" "$MAIN_ENT"
# Extensions are assembled and signed here, inside-out, so the main app's
# signature (next line) seals them. No-op unless mac/profiles/ holds the
# provisioning profiles and a real Developer ID identity is in use.
TEXTTEXT_STORE_PROFILE_SUFFIX="$PROFILE_SUFFIX" \
  "$MAC/scripts/embed-extensions.sh" "$APP" "$SIGN_ID" "${TEXTTEXT_APP_GROUP:-}" \
  "$TEXTTEXT_BUNDLE_ID" \
  "$("$PB" -c 'Print :CFBundleShortVersionString' "$STAGED")" \
  "$("$PB" -c 'Print :CFBundleVersion' "$STAGED")"
codesign_one "$APP" "$MAIN_ENT"
rm -f "$MAIN_ENT"

echo ">> verify"
codesign --verify --strict --verbose=2 "$APP"
if [ "$SIGN_ID" = "-" ]; then
  "$MAC/scripts/verify-apple-silicon-app.sh" "$APP"
else
  "$MAC/scripts/verify-apple-silicon-app.sh" "$APP" --require-extensions
fi
echo ">> built $APP"
