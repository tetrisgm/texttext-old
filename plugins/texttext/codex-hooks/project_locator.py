"""Project markers and credential-free checkout locators."""

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
from urllib.parse import urlsplit


PROJECT_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
REMOTE_PATH = re.compile(r"/[A-Za-z0-9._~/-]+")
SCP_REMOTE = re.compile(r"git@([A-Za-z0-9.-]+):([A-Za-z0-9._~/-]+)")


def normalized_remote(origin):
    scp = SCP_REMOTE.fullmatch(origin)
    if scp:
        host, path = scp.groups()
        path, port = "/" + path.lstrip("/"), None
    else:
        if "@" in origin or "%" in origin:
            # Only SSH's literal service account is a supported username.
            if not origin.startswith("ssh://git@") or "%" in origin or origin.count("@") != 1:
                return None
        url = urlsplit(origin)
        if (url.scheme not in ("https", "ssh") or not url.hostname or url.password
                or (url.username and (url.scheme != "ssh" or url.username != "git"))
                or url.query or url.fragment):
            return None
        host, path, port = url.hostname, url.path, url.port
        if port == (443 if url.scheme == "https" else 22):
            port = None
    host = host.lower().removesuffix(".")
    path = path.rstrip("/").removesuffix(".git")
    if (not re.fullmatch(r"[a-z0-9][a-z0-9.-]+", host) or host == "github.com" or not REMOTE_PATH.fullmatch(path)
            or any(component in ("", ".", "..") for component in path[1:].split("/"))):
        return None
    canonical = host + (f":{port}" if port else "") + path
    return "remote/" + hashlib.sha256(canonical.encode()).hexdigest(), folder_name(path.rsplit("/", 1)[-1])


def folder_name(name):
    clean = re.sub(r'[\\/\x00-\x1f:?*"<>|]', "-", name).strip(" .")[:40].rstrip(" .")
    if not clean or clean.lower().endswith(".textpack") or re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", clean, re.I):
        return None
    if re.fullmatch(r"Project Memory (?:Inbox|[a-f0-9]{24})", clean, re.I):
        return None
    return clean


def project_marker(directory):
    candidate = directory / ".texttext.json"
    try:
        # Do not open a symlink, pipe or a large checkout-controlled file.
        fd = os.open(candidate, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 4096:
            raise ValueError("Invalid TextText project marker")
        marker = json.loads(file.read(4097))
    if (not isinstance(marker, dict) or not isinstance(marker.get("project_id"), str)
            or not PROJECT_UUID.fullmatch(marker["project_id"])
            or set(marker) - {"project_id", "project_name", "github_repository_id", "workspace_id"}):
        raise ValueError("Invalid TextText project marker")
    workspace_id = marker.get("workspace_id")
    if workspace_id is not None and (not isinstance(workspace_id, str) or not PROJECT_UUID.fullmatch(workspace_id)):
        raise ValueError("Invalid TextText shared workspace")
    repository_id = marker.get("github_repository_id")
    if repository_id is not None and (type(repository_id) is not int or repository_id < 1):
        raise ValueError("Invalid GitHub repository ID in project marker")
    supplied_name = marker.get("project_name", directory.name)
    if not isinstance(supplied_name, str):
        raise ValueError("Invalid TextText project name")
    return marker["project_id"], folder_name(supplied_name), repository_id, workspace_id


def checkout_directory(run, cwd):
    current = Path(cwd).resolve()
    try:
        output = run("git", "rev-parse", "--show-toplevel")
    except (OSError, ValueError, subprocess.SubprocessError):
        return current, False
    directory = Path(output).resolve()
    if not Path(output).is_absolute() or not (directory == current or directory in current.parents):
        return current, False
    return directory, True
