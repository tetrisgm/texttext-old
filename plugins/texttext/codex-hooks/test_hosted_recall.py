import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest

from hosted_recall import ORIGIN, HostedRecallError, call, isolated_servers

HOOK = Path(__file__).with_name("session_start.py")
PROJECT = "fb32fc1e-7cb1-45a6-ba37-f275e49928dd"
FEATURES = {"hooks": False, "plugins": False, "apps": False}
CONFIG = {
    "features": FEATURES,
    "mcp_servers": {
        "texttext": {"url": ORIGIN, "enabled": True, "environment_id": "local"},
        "side": {"url": "https://unrelated.invalid/mcp", "enabled": True},
        "other.tool": {"command": "do-not-start", "enabled": True},
    },
}
CONFIGURED = ["initialize", "initialized", "config/read", "thread/start", "mcpServerStatus/list"]

FAKE_CODEX = r"""
import json, os, sys, time
from pathlib import Path
root = Path(os.environ["FIXTURE"])
(root / "pid").write_text(str(os.getpid()))
assert os.environ["TEXTTEXT_CODEX_MEMORY_CHILD"] == "1"
assert sys.argv[1:] == ["--disable", "hooks", "--disable", "plugins", "--disable", "apps", "app-server"]
assert Path.cwd() != root
for raw in sys.stdin:
    call = json.loads(raw)
    method, params = call["method"], call["params"]
    with (root / "calls").open("a") as f:
        f.write(json.dumps([method, params]) + "\n")
    if method == "initialized":
        continue
    fixture = json.loads((root / "fixture.json").read_text())
    if fixture.get("delay") == method:
        time.sleep(20)
    if fixture.get("oversize") == method:
        print("x" * (256 * 1024 + 1), flush=True)
        continue
    if method == "thread/start":
        assert params["config"] == {"mcp_servers": {"side": {"enabled": False}, "other.tool": {"enabled": False}}}
        assert params["ephemeral"] and params["cwd"] == str(Path.cwd())
    if method == "mcpServerStatus/list":
        assert params["threadId"] == "ephemeral-id" and params["serverName"] == "texttext"
    if method == "mcpServer/tool/call":
        assert params["threadId"] == "ephemeral-id" and params["server"] == "texttext"
        assert params["tool"] == "recall" and "workspace_id" not in params["arguments"]
    result = {
        "initialize": {}, "config/read": {"config": fixture["config"]},
        "thread/start": {"thread": {"id": "ephemeral-id"}},
        "mcpServerStatus/list": {"data": [{"name": "texttext", "authStatus": fixture["status"]}]},
        "mcpServer/tool/call": fixture["reply"],
    }[method]
    print(json.dumps({"id": call["id"], "result": result}), flush=True)
"""


class HostedHookTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.codex = self.root / "codex"
        self.codex.write_text(f"#!{sys.executable}\n" + FAKE_CODEX)
        self.codex.chmod(0o700)
        (self.root / ".texttext.json").write_text(json.dumps({"project_id": PROJECT}))
        self.fixture = {
            "config": CONFIG,
            "status": "oAuth",
            "reply": {"structuredContent": {
                "workspace": {"id": "fixture"}, "project": {"project_id": PROJECT,
                    "status": "ready", "private": True, "memory_enabled": True, "folder_path": "Notebook"},
                "decisions": [], "tasks": [], "last_session_note": None,
            }},
        }
        self.env = os.environ | {
            "PATH": f"{self.root}:/usr/bin:/bin", "FIXTURE": str(self.root),
            "TEXTTEXT_CODEX_MEMORY_TRANSPORT": "hosted",
        }

    def write_fixture(self):
        (self.root / "fixture.json").write_text(json.dumps(self.fixture))

    def hook(self, *, timeout=5, **env):
        self.write_fixture()
        result = subprocess.run([sys.executable, str(HOOK)], env=self.env | env, cwd=self.root,
            input=json.dumps({"hook_event_name": "SessionStart", "source": "startup", "cwd": str(self.root)}),
            capture_output=True, text=True, check=True, timeout=timeout)
        self.assertEqual(result.stderr, "")
        return json.loads(result.stdout) if result.stdout else None

    def methods(self):
        log = self.root / "calls"
        return [json.loads(row)[0] for row in log.read_text().splitlines()] if log.exists() else []

    def assert_child_exited(self):
        with self.assertRaises(ProcessLookupError):
            os.kill(int((self.root / "pid").read_text()), 0)

    def test_hosted_hook_calls_one_private_tool_without_model_or_native_helper(self):
        result = self.hook()
        self.assertIn("active (hosted recall)", result["systemMessage"])
        context = result["hookSpecificOutput"]["additionalContext"]
        self.assertIn("TextText MCP tool remember", context)
        self.assertIn("if that connection allows writes", context)
        self.assertEqual(self.methods(), CONFIGURED + ["mcpServer/tool/call"])
        self.assert_child_exited()

    def test_unsigned_oauth_and_private_pause_emit_only_status(self):
        self.fixture["status"] = "bearerToken"
        result = self.hook()
        self.assertIn("signed out or no Codex OAuth", result["systemMessage"])
        self.assertNotIn("hookSpecificOutput", result)
        self.assertEqual(self.methods(), CONFIGURED)
        (self.root / "calls").unlink()
        self.fixture["status"] = "oAuth"
        self.fixture["reply"]["structuredContent"]["project"]["status"] = "paused"
        self.assertEqual(self.hook(), {"systemMessage": "TextText project memory: paused for this notebook."})
        self.assertEqual(self.methods(), CONFIGURED + ["mcpServer/tool/call"])
        self.assert_child_exited()

    def test_refuses_wrong_origin_and_recursive_invocation(self):
        self.fixture["config"] = CONFIG | {"mcp_servers": {"texttext": {
            **CONFIG["mcp_servers"]["texttext"], "url": "https://other.invalid/mcp"}}}
        self.assertNotIn("hookSpecificOutput", self.hook())
        self.assertEqual(self.methods(), CONFIGURED[:3])
        self.assertIsNone(self.hook(TEXTTEXT_CODEX_MEMORY_CHILD="1"))
        self.assertEqual(self.methods(), CONFIGURED[:3])
        self.assert_child_exited()

    def test_output_overrun_exits_before_any_tool_call(self):
        self.fixture["oversize"] = "config/read"
        self.assertIn("too large", self.hook()["systemMessage"])
        self.assertEqual(self.methods(), CONFIGURED[:3])
        self.assert_child_exited()

    def test_timeout_reaps_private_app_server(self):
        self.fixture["delay"] = "config/read"
        self.write_fixture()
        previous = os.environ.copy()
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(previous)))
        os.environ.update(self.env)
        with self.assertRaisesRegex(HostedRecallError, "timed out"):
            call(str(self.codex), time.monotonic() + 1.5, "recall", {"project_id": PROJECT})
        self.assert_child_exited()

    def test_canceled_hook_reaps_its_app_server(self):
        self.fixture["delay"] = "config/read"
        self.write_fixture()
        event = {"hook_event_name": "SessionStart", "source": "startup", "cwd": str(self.root)}
        with subprocess.Popen([sys.executable, str(HOOK)], cwd=self.root, env=self.env,
                              stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as hook:
            try:
                hook.stdin.write(json.dumps(event).encode())
                hook.stdin.close()
                deadline = time.monotonic() + 3
                while "config/read" not in self.methods() and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertIn("config/read", self.methods())
                hook.terminate()
                self.assertEqual(hook.wait(timeout=2), 0)
            finally:
                if hook.poll() is None:
                    hook.kill()
        self.assert_child_exited()

    def test_never_spawns_for_mutations_or_shared_workspace(self):
        for name, args in (("remember", {}), ("recall", {"workspace_id": "shared"})):
            with self.subTest(name=name, args=args), self.assertRaises(ValueError):
                call(str(self.codex), time.monotonic() + 1, name, args)
        self.assertEqual(self.methods(), [])

    def test_static_auth_and_failed_isolation_are_rejected(self):
        for option in ({"bearer_token_env_var": "VAR"}, {"http_headers_helper": {}}, {"http_headers": {}},
                       {"oauth": {"client_secret": "fixture"}}, {"environment_id": "remote"}):
            with self.subTest(option=option), self.assertRaises(HostedRecallError):
                isolated_servers({"config": CONFIG | {"mcp_servers": {
                    "texttext": CONFIG["mcp_servers"]["texttext"] | option}}})
        with self.assertRaises(HostedRecallError):
            isolated_servers({"config": CONFIG | {"features": FEATURES | {"plugins": True}}})
