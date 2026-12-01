#!/usr/bin/env python3
"""Validate each profile against the bundle and entitlements that will use it."""

import argparse
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import plistlib
import re
import subprocess
import sys


def allows(grants, value):
    return isinstance(grants, list) and any(
        grant == value or (grant.endswith(".*") and value.startswith(grant[:-1]))
        for grant in grants if isinstance(grant, str)
    )


def validate(profile, *, app_id, team, certificate, profile_type, app_group="", keychain_group=""):
    entitlements = profile["Entitlements"]
    if (team not in profile["TeamIdentifier"]
            or entitlements.get("com.apple.developer.team-identifier") != team
            or entitlements.get("com.apple.application-identifier") != app_id):
        raise ValueError(f"expected a profile for {app_id}")
    if "OSX" not in profile["Platform"]:
        raise ValueError("expected a macOS profile")
    all_devices = profile.get("ProvisionsAllDevices") is True
    specific_devices = bool(profile.get("ProvisionedDevices"))
    if (all_devices, specific_devices) != {
        "Developer_ID": (True, False), "AppStore": (False, False), "Dev": (False, True)
    }[profile_type]:
        raise ValueError(f"expected a {profile_type} profile")
    expires = profile["ExpirationDate"].replace(tzinfo=timezone.utc)
    if expires <= datetime.now(timezone.utc):
        raise ValueError("the profile has expired")
    if certificate.lower() not in [hashlib.sha1(cert).hexdigest() for cert in profile["DeveloperCertificates"]]:
        raise ValueError("the profile does not contain the selected signing certificate")
    for key, value in (
        ("com.apple.security.application-groups", app_group),
        ("keychain-access-groups", keychain_group),
    ):
        if value and not allows(entitlements.get(key), value):
            raise ValueError(f"the profile does not authorize {key} value {value}")


def certificate_fingerprint(signing_id, identities):
    matches = set()
    for fingerprint, name in re.findall(r'^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"([^"]+)"', identities, re.MULTILINE):
        if signing_id == name or signing_id.lower() == fingerprint.lower():
            matches.add(fingerprint.lower())
    if len(matches) != 1:
        raise ValueError("the selected identity does not identify one valid code signing certificate")
    return matches.pop()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profiles", required=True, type=Path)
    parser.add_argument("--profile-type", choices=("Developer_ID", "AppStore", "Dev"), required=True)
    parser.add_argument("--team", required=True)
    parser.add_argument("--bundle-id", required=True)
    parser.add_argument("--group", required=True)
    parser.add_argument("--identity", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Z0-9]{10}", args.team) or not args.group.startswith(f"{args.team}.group."):
        raise ValueError("the app group must use the provisioning team's prefix")
    identities = subprocess.check_output(["/usr/bin/security", "find-identity", "-p", "codesigning", "-v"], text=True)
    certificate = certificate_fingerprint(args.identity, identities)
    keychain = f"{args.team}.app.texttext.fp"
    for name, suffix, group, keychain_group in (
        ("App", "", args.group, keychain),
        ("Share", ".share", args.group, ""),
        ("FileProvider", ".fileprovider", args.group, keychain),
        ("QuickLook", ".quicklook", "", ""),
    ):
        path = args.profiles / f"TextText_{name}_{args.profile_type}.provisionprofile"
        try:
            if not path.is_file():
                raise ValueError("the profile is missing")
            profile = plistlib.loads(subprocess.check_output(["/usr/bin/security", "cms", "-D", "-i", str(path)]))
            validate(profile, app_id=f"{args.team}.{args.bundle_id}{suffix}", team=args.team,
                     certificate=certificate, profile_type=args.profile_type, app_group=group,
                     keychain_group=keychain_group)
            if name == "App" and args.profile_type != "Developer_ID":
                if profile["Entitlements"].get("com.apple.developer.applesignin") != ["Default"]:
                    raise ValueError("the profile does not authorize Sign in with Apple")
        except (ValueError, KeyError, TypeError, AttributeError, subprocess.CalledProcessError) as exc:
            raise ValueError(f"{path.name}: {exc}") from exc


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        print(f"Refusing: {exc}", file=sys.stderr)
        sys.exit(1)
