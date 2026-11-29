#!/usr/bin/env python3
"""Report the TextText skills seen by Codex in the current checkout."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from threading import Timer


TEXTTEXT_SKILLS = {
    "capture-conversation", "live-document", "project-changelog", "project-memory",
    "project-wiki", "publish-collaborate", "texttext",
}


def request(server, method, params=None, request_id=None):
    message = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        message["params"] = params
    if request_id is not None:
        message["id"] = request_id
    server.stdin.write(json.dumps(message) + "\n")
    server.stdin.flush()
    if request_id is None:
        return None
    for line in server.stdout:
        reply = json.loads(line)
        if reply.get("id") == request_id and ("result" in reply or "error" in reply):
            return reply["result"]
    raise ValueError("Codex closed its response stream.")


def inventory(codex, cwd):
    with subprocess.Popen(
        [codex, "app-server"], cwd=cwd, stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, encoding="utf-8",
    ) as server:
        deadline = Timer(8, server.kill)
        deadline.start()
        try:
            request(server, "initialize", {
                "clientInfo": {"name": "texttext-skill-check", "version": "1"},
            }, 1)
            request(server, "initialized")
            result = request(server, "skills/list", {"cwds": [str(cwd)]}, 2)
            return next(entry for entry in result["data"] if Path(entry["cwd"]).resolve() == cwd)
        finally:
            deadline.cancel()
            deadline.join()
            if server.poll() is None:
                server.kill()


def enabled_texttext_skills(skills, cache):
    names = set()
    for skill in skills:
        name = skill.get("name", "")
        if skill.get("enabled") is not True or not name.startswith("texttext:"):
            continue
        short = name.removeprefix("texttext:")
        if short not in TEXTTEXT_SKILLS:
            continue
        try:
            parts = Path(skill["path"]).relative_to(cache).parts
        except (KeyError, ValueError):
            continue
        if len(parts) == 4 and parts[1:] == ("skills", short, "SKILL.md"):
            names.add(name)
    return sorted(names)


def main():
    path = os.pathsep.join(entry for entry in os.get_exec_path() if os.path.isabs(entry))
    codex = shutil.which("codex", path=path)
    if not codex:
        print("Install Codex CLI or add it to PATH, then run this check again.", file=sys.stderr)
        return 1
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser().resolve()
    cache = home / "plugins" / "cache" / "texttext" / "texttext"
    try:
        report = inventory(codex, Path.cwd())
        skills = enabled_texttext_skills(report["skills"], cache)
        incomplete = bool(report.get("errors"))
    except (AttributeError, KeyError, OSError, StopIteration, TypeError, ValueError):
        print("Codex could not report its skill inventory. Check the CLI installation and try again.", file=sys.stderr)
        return 1
    if skills:
        print("TextText skills enabled in this Codex checkout")
        print("\n".join(f"  {name}" for name in skills))
    elif not incomplete:
        print("Codex found no enabled TextText skills in this checkout.")
    if incomplete:
        print("Codex reported incomplete skill discovery for this checkout.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
