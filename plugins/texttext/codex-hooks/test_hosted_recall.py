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
CONFIGURED = ["initialize", "initialized", "config/read", "config/read", "thread/start", "mcpServerStatus/list"]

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
        expected = {"side": {"enabled": False}, "other.tool": {"enabled": False}}
        if "texttext" not in fixture["config"]["mcp_servers"]:
            expected["texttext"] = {"url": "https://texttext.app/api/mcp", "auth": "oauth"}
        assert params["config"] == {"mcp_servers": expected}
        assert params["ephemeral"] and params["cwd"] == str(Path.cwd())
    if method == "mcpServerStatus/list":
        assert params["threadId"] == "ephemeral-id" and params["serverName"] == "texttext"
    if method == "mcpServer/tool/call":
        assert params["threadId"] == "ephemeral-id" and params["server"] == "texttext"
        assert params["tool"] == "recall" and "workspace_id" not in params["arguments"]
    scoped = method == "config/read" and Path(params["cwd"]) == root
    result = {
        "initialize": {}, "config/read": {"config": fixture.get("scope_config", fixture["config"]) if scoped else fixture["config"]},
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

    def hook(self, *, timeout=5, default_transport=False, bundled=None, **env):
        self.write_fixture()
        process_env = self.env | env
        command = [sys.executable, str(HOOK)]
        if default_transport or bundled is not None:
            # Keep the Mac's installed bundle outside this disposable fixture.
            command = [sys.executable, "-c",
                "import sys; sys.path.insert(0, sys.argv[1]); import session_start as hook;"
                "hook.BUNDLED_CLI = sys.argv[2]; hook.main()",
                str(HOOK.parent), str(bundled or self.root / "missing-bundle")]
        if default_transport:
            process_env.pop("TEXTTEXT_CODEX_MEMORY_TRANSPORT")
        result = subprocess.run(command, env=process_env, cwd=self.root,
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

    def native_helper(self, executable):
        executable.write_text(f"#!{sys.executable}\n" + """
import json, os, sys
from pathlib import Path
root = Path(os.environ["FIXTURE"])
(root / "native-called").touch()
if problem := os.environ.get("NATIVE_ERROR"):
    sys.exit(problem)
fixture = json.loads((root / "fixture.json").read_text())
print(json.dumps(fixture["reply"]["structuredContent"]))
""")
        executable.chmod(0o700)

    def test_default_prefers_path_and_bundled_native_helper(self):
        native = self.root / "texttext"
        self.native_helper(native)
        self.assertEqual(self.hook(default_transport=True)["systemMessage"],
                         "TextText project memory: active.")
        self.assertTrue((self.root / "native-called").exists())
        self.assertEqual(self.methods(), [])
        bundled = self.root / "bundled-helper"
        native.rename(bundled)
        self.assertEqual(self.hook(default_transport=True, bundled=bundled)["systemMessage"],
                         "TextText project memory: active.")
        self.assertEqual(self.methods(), [])

    def test_native_error_or_signed_out_never_attempts_hosted(self):
        self.native_helper(self.root / "texttext")
        for problem, status in (("generic helper error", "unavailable (account helper"),
                                ("HTTP 401: signed out", "signed out or no account connection")):
            with self.subTest(problem=problem):
                result = self.hook(default_transport=True, NATIVE_ERROR=problem)
                self.assertIn(status, result["systemMessage"])
                self.assertNotIn("hookSpecificOutput", result)
                self.assertEqual(self.methods(), [])

    def test_default_uses_hosted_only_without_native_helper(self):
        result = self.hook(default_transport=True)
        self.assertIn("active (hosted recall)", result["systemMessage"])
        self.assertEqual(self.methods(), CONFIGURED + ["mcpServer/tool/call"])
        self.assert_child_exited()

    def test_default_honors_account_off_and_pause_on_both_transports(self):
        decision = {"statement": "Private marker must not be injected"}
        self.fixture["reply"]["structuredContent"]["decisions"] = [decision]
        native = self.root / "texttext"
        for status, message in (("disabled", "disabled for this account"),
                                ("paused", "paused for this notebook")):
            self.fixture["reply"]["structuredContent"]["project"]["status"] = status
            for native_present in (False, True):
                with self.subTest(status=status, native=native_present):
                    if native_present:
                        self.native_helper(native)
                    self.assertEqual(self.hook(default_transport=True),
                                     {"systemMessage": f"TextText project memory: {message}."})
                    expected = [] if native_present else CONFIGURED + ["mcpServer/tool/call"]
                    self.assertEqual(self.methods(), expected)
                    native.unlink(missing_ok=True)
                    (self.root / "calls").unlink(missing_ok=True)

    def test_explicit_overrides_do_not_switch_transports(self):
        missing_bundle = self.root / "missing-bundle"
        self.assertIn("account helper missing", self.hook(bundled=missing_bundle,
            TEXTTEXT_CODEX_MEMORY_TRANSPORT="native")["systemMessage"])
        self.assertIn("invalid TextText memory transport", self.hook(bundled=missing_bundle,
            TEXTTEXT_CODEX_MEMORY_TRANSPORT="invalid")["systemMessage"])
        self.assertEqual(self.methods(), [])
        self.native_helper(self.root / "texttext")
        self.assertIn("active (hosted recall)", self.hook()["systemMessage"])
        self.assertFalse((self.root / "native-called").exists())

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

    def test_plugin_connector_uses_only_canonical_ephemeral_registration(self):
        self.fixture["config"] = CONFIG | {"mcp_servers": {
            name: value for name, value in CONFIG["mcp_servers"].items() if name != "texttext"
        }}
        self.assertIn("active (hosted recall)", self.hook()["systemMessage"])
        self.assertEqual(self.methods(), CONFIGURED + ["mcpServer/tool/call"])
        self.assert_child_exited()

    def test_explicit_checkout_overrides_are_never_replaced(self):
        self.fixture["config"] = CONFIG | {"mcp_servers": {
            name: value for name, value in CONFIG["mcp_servers"].items() if name != "texttext"
        }}
        for override in ({"enabled": False}, {"url": "https://other.invalid/mcp"},
                         {"http_headers": {"X-Fixture": "example"}}):
            with self.subTest(override=override):
                self.fixture["scope_config"] = CONFIG | {"mcp_servers": {
                    "texttext": CONFIG["mcp_servers"]["texttext"] | override}}
                result = self.hook()
                self.assertIn("on request", result["systemMessage"])
                self.assertNotIn("hookSpecificOutput", result)
                self.assertEqual(self.methods(), CONFIGURED[:4])
                self.assert_child_exited()
                (self.root / "calls").unlink()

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
