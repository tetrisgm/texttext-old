"""Read one TextText brief through the signed-in Codex MCP connection."""

import json
import os
import re
import select
import signal
import subprocess
import tempfile
import time

SERVER = "texttext"
ORIGIN = "https://texttext.app/api/mcp"
CHILD_ENV = "TEXTTEXT_CODEX_MEMORY_CHILD"
MAX_OUTPUT = 256 * 1024
MAX_RESULT_BYTES = 64 * 1024


class HostedRecallError(ValueError):
    """Status safe to show without exposing config or credential values."""


class CodexConnection:
    def __init__(self, process, deadline):
        self.process = process
        self.deadline = deadline
        self.buffer = b""
        self.remaining_bytes = MAX_OUTPUT
        self.request_id = 0

    def send(self, method, params, request_id=None):
        request = {"method": method, "params": params}
        if request_id is not None:
            request["id"] = request_id
        self.process.stdin.write(json.dumps(request).encode() + b"\n")
        self.process.stdin.flush()

    def request(self, method, params):
        self.request_id += 1
        self.send(method, params, self.request_id)
        while True:
            if b"\n" in self.buffer:
                line, self.buffer = self.buffer.split(b"\n", 1)
                reply = json.loads(line)
                if not isinstance(reply, dict):
                    raise HostedRecallError("unavailable (invalid Codex response).")
                if reply.get("id") == self.request_id and "method" not in reply:
                    result = reply.get("result")
                    if not isinstance(result, dict):
                        raise HostedRecallError("unavailable (the Codex MCP request failed).")
                    return result
                continue
            timeout = self.deadline - time.monotonic()
            if timeout <= 0 or not select.select([self.process.stdout], [], [], timeout)[0]:
                raise HostedRecallError("unavailable (Codex MCP timed out).")
            chunk = os.read(self.process.stdout.fileno(), min(16384, self.remaining_bytes + 1))
            if not chunk or len(chunk) > self.remaining_bytes:
                raise HostedRecallError("unavailable (Codex MCP response missing or too large).")
            self.remaining_bytes -= len(chunk)
            self.buffer += chunk


def isolated_servers(result):
    config = result.get("config") or {}
    if any((config.get("features") or {}).get(feature) is not False for feature in ("hooks", "plugins", "apps")):
        raise HostedRecallError("unavailable (Codex child features could not be isolated).")
    servers = config.get("mcp_servers")
    if not isinstance(servers, dict):
        raise HostedRecallError("unavailable (Codex MCP server configuration could not be isolated).")
    if any(not re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", name) for name in servers):
        raise HostedRecallError("unavailable (Codex MCP server configuration could not be isolated).")
    overrides = {name: {"enabled": False} for name in servers if name != SERVER}
    if SERVER not in servers:
        # Plugins are disabled in the child. Register only our bundled URL
        # for this thread so Codex can use its normal name-and-URL OAuth lookup.
        return {**overrides, SERVER: {"url": ORIGIN, "auth": "oauth"}}
    target = servers[SERVER]
    # Only Codex-managed OAuth is eligible. Reject credential/header helper or
    # alternate routing settings without inspecting any values they may hold.
    if (not isinstance(target, dict) or target.get("url") != ORIGIN or target.get("enabled") is not True
            or target.get("environment_id") != "local"
            or any(target.get(key) is not None for key in (
                "command", "bearer_token_env_var", "http_headers", "env_http_headers", "http_headers_helper",
            ))
            or target.get("auth") not in (None, "oauth")
            or (target.get("oauth") or {}).get("client_secret") is not None):
        raise HostedRecallError("on request (configure canonical TextText MCP with Codex OAuth).")
    return overrides


def call(codex, deadline, name, args, *, scope_cwd=None):
    if (name != "recall" or "workspace_id" in args) and (name != "get_workspace" or args != {"project_inbox": True}):
        raise ValueError("Only private recall and the private inbox lookup are supported")
    env = {**os.environ, CHILD_ENV: "1"}
    with tempfile.TemporaryDirectory(prefix="texttext-mcp-") as directory:
        directory = os.path.realpath(directory)
        with subprocess.Popen(
            [codex, "--disable", "hooks", "--disable", "plugins", "--disable", "apps", "app-server"],
            cwd=directory, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            start_new_session=True,
        ) as process:
            try:
                rpc = CodexConnection(process, deadline)
                rpc.request("initialize", {
                    "clientInfo": {"name": "texttext-portable-recall", "version": "1"},
                    "capabilities": {"experimentalApi": True},
                })
                rpc.send("initialized", {})
                overrides = isolated_servers(rpc.request("config/read", {"includeLayers": False, "cwd": directory}))
                if scope_cwd is not None:
                    # Respect explicit checkout configuration without launching
                    # a server or loading plugins from the checkout.
                    isolated_servers(rpc.request("config/read", {"includeLayers": False, "cwd": scope_cwd}))
                thread = rpc.request("thread/start", {
                    "cwd": directory, "ephemeral": True, "config": {"mcp_servers": overrides},
                })["thread"]["id"]
                status = rpc.request("mcpServerStatus/list", {
                    "threadId": thread, "serverName": SERVER, "detail": "toolsAndAuthOnly",
                })
                if not any(entry.get("name") == SERVER and entry.get("authStatus") == "oAuth"
                           for entry in status.get("data", [])):
                    raise HostedRecallError("signed out or no Codex OAuth connection.")
                result = rpc.request("mcpServer/tool/call", {
                    "threadId": thread, "server": SERVER, "tool": name, "arguments": args,
                })
                if result.get("isError") is True:
                    raise HostedRecallError("unavailable (TextText rejected the MCP request).")
                data = result.get("structuredContent")
                if data is None:
                    content = result.get("content", [])
                    if len(content) == 1 and content[0].get("type") == "text":
                        data = json.loads(content[0]["text"])
                if not isinstance(data, dict) or len(json.dumps(data, ensure_ascii=False).encode()) > MAX_RESULT_BYTES:
                    raise HostedRecallError("unavailable (invalid TextText MCP response).")
                return data
            finally:
                # Reap this app-server and only its private process group.
                if process.poll() is None:
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    except PermissionError:
                        process.kill()
