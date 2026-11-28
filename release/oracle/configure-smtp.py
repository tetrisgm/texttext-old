#!/usr/bin/env python3
"""Authenticate the dedicated TextText sender, then set its URL in the private runtime."""
import fcntl
import os
from pathlib import Path
import re
import smtplib
import ssl
import stat
import sys
import tempfile
from urllib.parse import unquote, urlsplit

RUNTIME = Path("/etc/texttext/runtime.env")
LOCK = Path("/run/lock/texttext-provision-runtime.lock")
SETTING = b"AUTH_EMAIL_SERVER="


def configure(url):
    endpoint = urlsplit(url)
    if (
        endpoint.scheme != "smtps"
        or not re.fullmatch(r"[a-z0-9-]+\.(?:mxrouting\.net|mxlogin\.com)", endpoint.hostname or "")
        or endpoint.port not in (None, 465)
        or unquote(endpoint.username or "") != "noreply@texttext.app"
        or not endpoint.password
        or endpoint.path not in ("", "/")
        or endpoint.query
        or endpoint.fragment
        or not url.isascii()
        or any(character.isspace() for character in url)
    ):
        raise ValueError("Expected the dedicated TextText MXroute SMTP URL over implicit TLS.")

    details = RUNTIME.lstat()
    if not stat.S_ISREG(details.st_mode) or stat.S_IMODE(details.st_mode) != 0o600 or (details.st_uid, details.st_gid) != (0, 0):
        raise ValueError("Expected a root-owned regular runtime file with mode 0600.")
    runtime = RUNTIME.read_bytes()
    setting = SETTING + url.encode("ascii")
    current = [line for line in runtime.splitlines() if re.match(rb"\s*AUTH_EMAIL_SERVER\s*=", line)]
    if current and current != [setting]:
        raise ValueError("Runtime already has a different SMTP setting.")

    with smtplib.SMTP_SSL(endpoint.hostname, endpoint.port or 465, context=ssl.create_default_context(), timeout=10) as smtp:
        smtp.login(unquote(endpoint.username), unquote(endpoint.password))
    if not current:
        descriptor, staged = tempfile.mkstemp(prefix=".runtime-env.", dir=RUNTIME.parent)
        try:
            with os.fdopen(descriptor, "wb") as file:
                file.write(runtime)
                if runtime and not runtime.endswith(b"\n"):
                    file.write(b"\n")
                file.write(setting + b"\n")
                file.flush()
                os.fsync(file.fileno())
            os.replace(staged, RUNTIME)
        finally:
            Path(staged).unlink(missing_ok=True)
    print("MXroute SMTP AUTH passed. The dedicated sender is configured.")


def main():
    if os.geteuid() != 0 or len(sys.argv) != 1:
        raise ValueError("Run as root and provide the dedicated SMTP URL on stdin.")
    url = sys.stdin.read(4097)
    if len(url) > 4096 or len(url.splitlines()) != 1:
        raise ValueError("Provide one SMTP URL on stdin.")
    os.umask(0o077)
    with LOCK.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        configure(url.removesuffix("\n"))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, smtplib.SMTPException):
        print("SMTP configuration failed. Check the dedicated sender, TLS connectivity and runtime file.", file=sys.stderr)
        sys.exit(1)
