#!/usr/bin/env python3
"""Switch only the five origin settings of a provisioned Oracle runtime."""
import fcntl
import os
from pathlib import Path
import re
import stat
import sys
import tempfile

RUNTIME = Path("/etc/texttext/runtime.env")
LOCK = Path("/run/lock/texttext-provision-runtime.lock")
ORIGIN_KEYS = (b"AUTH_URL", b"TEXTTEXT_PRODUCT_ORIGIN", b"MEDIA_ORIGIN")
HOSTNAME_KEYS = (b"ROOT_DOMAIN", b"NEXT_PUBLIC_ROOT_DOMAIN")


def origin_values(origin):
    if not re.fullmatch(r"https://[a-z0-9]+([.-][a-z0-9]+)+", origin):
        raise ValueError("Supply a plain HTTPS origin with a lowercase hostname.")
    hostname = origin.removeprefix("https://").encode("ascii")
    return {**dict.fromkeys(ORIGIN_KEYS, origin.encode("ascii")), **dict.fromkeys(HOSTNAME_KEYS, hostname)}


def switched_runtime(runtime, old, new):
    lines = runtime.splitlines(keepends=True)
    seen = {}
    for index, line in enumerate(lines):
        key, separator, value = line.partition(b"=")
        if not separator or key.strip() not in old:
            continue
        if key != key.strip() or key in seen:
            raise ValueError("Runtime origin settings are ambiguous.")
        setting = value.rstrip(b"\r\n")
        seen[key] = (index, setting, value[len(setting):])
    if seen.keys() != old.keys():
        raise ValueError("Runtime must contain all five origin settings.")
    if all(seen[key][1] == new[key] for key in seen):
        return runtime
    if any(seen[key][1] != old[key] for key in seen):
        raise ValueError("Runtime does not match the expected origin.")
    for key, (index, _, newline) in seen.items():
        lines[index] = key + b"=" + new[key] + newline
    return b"".join(lines)


def main():
    if os.geteuid() != 0 or len(sys.argv) != 3:
        raise ValueError("Usage: sudo python3 switch-runtime-origin.py https://<old-host> https://<new-host>")
    old, new = (origin_values(origin) for origin in sys.argv[1:])
    os.umask(0o077)
    with LOCK.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        details = RUNTIME.lstat()
        if not stat.S_ISREG(details.st_mode) or stat.S_IMODE(details.st_mode) != 0o600 or (details.st_uid, details.st_gid) != (0, 0):
            raise ValueError("Expected a root-owned regular runtime file with mode 0600.")
        original = RUNTIME.read_bytes()
        updated = switched_runtime(original, old, new)
        if updated == original:
            print("Runtime already uses the requested origin.")
            return
        descriptor, staged = tempfile.mkstemp(prefix=".runtime-env.", dir=RUNTIME.parent)
        try:
            with os.fdopen(descriptor, "wb") as file:
                file.write(updated)
                file.flush()
                os.fsync(file.fileno())
            os.replace(staged, RUNTIME)
        finally:
            Path(staged).unlink(missing_ok=True)
    print("All five runtime origin settings now use the requested origin.")


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        print(error, file=sys.stderr)
        sys.exit(1)
    except OSError:
        print("Unable to update the protected TextText runtime environment.", file=sys.stderr)
        sys.exit(1)
