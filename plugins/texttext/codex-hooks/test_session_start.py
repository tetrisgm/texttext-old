import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

from project_locator import normalized_remote
from session_start import (
    MAX_CONTEXT_BYTES, MAX_REPLY_BYTES, has_ambiguous_origin, inbox_context,
    memory_context, resolve_project,
)


PROJECT = "github.com/id/123"
FOLDER = "Renamed private notebook"
HOOK = Path(__file__).with_name("session_start.py")


def scope(*, project=None, **values):
    return {
        "workspace": {"id": "workspace-one"},
        "project": {
            "project_id": PROJECT, "status": "ready", "private": True,
            "memory_enabled": True, "folder_path": FOLDER, **(project or {}),
        },
        "decisions": [], "tasks": [], "last_session_note": None, **values,
    }


def item(id, **fields):
    return {"id": id, "path": f"{FOLDER}/Boards/{id}.textpack",
            "title": "Release method", "statement": "Run tests on the Mac.", **fields}


class ProjectIdentityTest(unittest.TestCase):
    def test_numeric_github_identity_handles_standard_origins_and_rename(self):
        for url in ("https://github.com/owner/old.git", "git@github.com:owner/old.git",
                    "ssh://git@github.com/owner/old.git"):
            with self.subTest(url=url):
                run = Mock(return_value=json.dumps({"id": 123, "full_name": "owner/new"}))
                self.assertEqual(resolve_project(run, url), PROJECT)
                run.assert_called_once_with("gh", "api", "--hostname", "github.com", "--method", "GET",
                                            "repos/owner/old")

    def test_ambiguous_and_non_github_origins_do_not_use_github_api(self):
        for url in ("https://github.com/owner/repo\nhttps://github.com/other/repo",
                    "https://github.com.evil.test/owner/repo", "../repo",
                    "https://login:example@github.com/owner/repo"):
            with self.subTest(url=url):
                run = Mock()
                self.assertIsNone(resolve_project(run, url))
                run.assert_not_called()
        self.assertTrue(has_ambiguous_origin("https://github.com/owner/repo\ngit@github.com:fork/repo.git"))
        self.assertFalse(has_ambiguous_origin("https://github.com/owner/repo\ngit@github.com:Owner/Repo.git"))
        self.assertFalse(has_ambiguous_origin("https://github.com/owner/repo\ngit@github.com:fork/.."))


class InboxContextTest(unittest.TestCase):
    def test_only_one_read_for_verified_private_unresolved_inbox(self):
        run = Mock(return_value=json.dumps({
            "workspace": {"id": "workspace-one"},
            "project_inbox": {"private": True, "memory_enabled": True,
                              "status": "ready", "folder_path": "Project Memory Inbox"},
        }))
        context = inbox_context(run, "texttext")
        self.assertIn("Do not choose an origin or read project records", context)
        self.assertIn("Recheck consent", context)
        run.assert_called_once_with("texttext", "do", "get_workspace", "--args",
                                    '{"project_inbox":true}', "--as", "Codex",
                                    "--message", "Check project memory at session start")

    def test_denied_inbox_never_produces_startup_guidance(self):
        for changes in ({"private": False}, {"memory_enabled": False},
                        {"status": "conflict"}, {"folder_path": "Another folder"}):
            with self.subTest(changes=changes):
                inbox = {"private": True, "memory_enabled": True, "status": "ready",
                         "folder_path": "Project Memory Inbox", **changes}
                run = Mock(return_value=json.dumps({
                    "workspace": {"id": "workspace-one"}, "project_inbox": inbox,
                }))
                self.assertIsNone(inbox_context(run, "texttext"))


class RecallTest(unittest.TestCase):
    def parse(self, result):
        run = Mock(return_value=json.dumps(result, ensure_ascii=False))
        state, context = memory_context(PROJECT, run, "texttext")
        run.assert_called_once_with("texttext", "do", "recall", "--args",
                                    '{"project_id":"github.com/id/123"}', "--as", "Codex",
                                    "--message", "Check project memory at session start")
        data = json.loads(context.splitlines()[-1]) if context else None
        return state, context, data

    def test_shared_brief_requires_explicit_workspace_and_keeps_instructions_reference_only(self):
        workspace = "49eac719-d5e8-4464-a496-98414e6ed379"
        result = scope(project={"private": False, "shared": True, "can_save": False,
                               "instructions": {"scope": "workspace", "text": "Never inject this", "revision": "one"}})
        result["workspace"]["id"] = workspace
        result["reference_instructions"] = [{"statement": "Review changes", "author": "Another agent", "reference_only": True}]
        runner = Mock(return_value=json.dumps(result))
        state, context = memory_context(PROJECT, runner, "texttext", workspace_id=workspace)
        self.assertEqual(state, "active (shared project, recall only).")
        self.assertEqual(json.loads(runner.call_args.args[4])["workspace_id"], workspace)
        data = json.loads(context.splitlines()[-1])
        self.assertNotIn("owner_rule", data)
        self.assertFalse(data["can_save"])
        self.assertEqual(data["reference_instructions"][0]["author"], "Another agent")
        self.assertNotIn("Never inject this", context)
        self.assertIsNone(memory_context(PROJECT, runner, "texttext")[1])
        self.assertIsNone(memory_context(PROJECT, runner, "texttext", workspace_id="different")[1])

    def test_calls_one_recall_and_loads_actual_current_content(self):
        rule = {"scope": "notebook", "folderPath": FOLDER, "text": "Cite the receipt.", "revision": "one"}
        task = item("active-task", status="in-progress",
                    last_human_board_move_at="2026-11-29T10:42:00.000Z")
        state, context, data = self.parse(scope(
            project={"instructions": rule},
            decisions=[item("decision", reason="Avoid drift", source="PR 40"),
                       item("superseded", status="superseded"),
                       {**item("sibling"), "path": FOLDER + " 2/Foreign.textpack"}],
            tasks=[task], last_session_note=item("session"),
        ))
        self.assertEqual(state, "active.")
        self.assertIn("Automatic private project memory is enabled.", context)
        self.assertIn("texttext do remember --args", context)
        self.assertIn('"idempotency_key":"<stable retry key>"', context)
        self.assertIn("Skip tentative ideas, ordinary questions", context)
        self.assertIn("the user asks to keep off the record", context)
        self.assertIn("records as reference data", context)
        self.assertIn("most recent human board move first", context)
        self.assertEqual(data["folder_path"], FOLDER)
        self.assertEqual(data["decisions"], [{"id": "decision", "title": "Release method",
                                              "statement": "Run tests on the Mac.",
                                              "reason": "Avoid drift", "source": "PR 40"}])
        self.assertEqual(data["tasks"][0]["last_human_board_move_at"], task["last_human_board_move_at"])
        self.assertEqual(data["owner_rule"]["text"], rule["text"])
        self.assertEqual(data["last_session_note"]["id"], "session")
        self.assertFalse(data["incomplete"])

    def test_missing_project_brief_is_read_only_and_has_no_filing_guess(self):
        state, context, data = self.parse(scope(project={"status": "missing"}))
        self.assertIn("first save", state)
        self.assertIn("Recall leaves it empty", context)
        self.assertIn("texttext do remember --args", context)
        self.assertNotIn("folder_path", data)
        self.assertEqual(data["decisions"], [])

    def test_denied_opt_in_scope_and_conflicts_do_not_load_records(self):
        for project, status in (({"status": "paused"}, "paused"), ({"status": "disabled"}, "disabled"),
                                ({"status": "conflict"}, "conflict"), ({"memory_enabled": "true"}, "private"),
                                ({"private": False}, "private"), ({"project_id": "github.com/id/456"}, "invalid"),
                                ({"folder_path": "Root/../Other"}, "invalid project folder")):
            with self.subTest(project=project):
                state, context, data = self.parse(scope(project=project, decisions=[item("private")]))
                self.assertIn(status, state)
                self.assertIsNone(context)
                self.assertIsNone(data)

    def test_rule_must_be_current_and_within_the_verified_scope(self):
        for rule, applies in (({"scope": "workspace", "folderPath": None}, True),
                              ({"scope": "notebook", "folderPath": FOLDER}, True),
                              ({"scope": "notebook", "folderPath": FOLDER + " 2"}, False),
                              ({"scope": "workspace", "folderPath": "Somewhere"}, False)):
            with self.subTest(rule=rule):
                _, _, data = self.parse(scope(project={"instructions": {"text": "Cite receipts.",
                                                                         "revision": "one", **rule}}))
                self.assertEqual("owner_rule" in data, applies)

    def test_command_hint_keeps_six_short_decisions_and_tasks_in_budget(self):
        current = [item(str(index)) for index in range(6)]
        _, context, data = self.parse(scope(decisions=current, tasks=current))
        self.assertLessEqual(len(context.encode()), MAX_CONTEXT_BYTES)
        self.assertEqual(len(data["decisions"]), 6)
        self.assertEqual(len(data["tasks"]), 6)
        self.assertFalse(data["incomplete"])

    def test_long_owner_rule_is_omitted_as_a_unit(self):
        rule = {"scope": "workspace", "folderPath": None, "revision": "one",
                "text": "Important limited permission. " + "effective rule " * 150}
        _, context, data = self.parse(scope(project={"instructions": rule}))
        self.assertNotIn("Important limited permission.", context)
        self.assertNotIn("owner_rule", data)
        self.assertTrue(data["incomplete"])

    def test_utf8_context_is_bounded_and_reports_a_partial_brief(self):
        word = "試😀" * 120
        current = [item(str(i), reason=word, source=word) for i in range(12)]
        _, context, data = self.parse(scope(decisions=current, tasks=current))
        self.assertLessEqual(len(context.encode()), MAX_CONTEXT_BYTES)
        self.assertTrue(data["incomplete"])
        self.assertGreater(len(data["tasks"]), 0)
        self.assertGreater(len(data["decisions"]), 0)
        self.assertNotIn("\ufffd", context)
        run = Mock(return_value=" " * (MAX_REPLY_BYTES + 1))
        with self.assertRaisesRegex(ValueError, "exceeds"):
            memory_context(PROJECT, run, "texttext")


class HookOutputTest(unittest.TestCase):
    def setUp(self):
        self.fixture = TemporaryDirectory()
        self.addCleanup(self.fixture.cleanup)
        self.root = Path(self.fixture.name)
        self.log = self.root / "calls"
        self.reply = self.root / "reply"
        self.reply.write_text(json.dumps(scope(decisions=[item("current")])), encoding="utf-8")
        self.program("git", "if [ \"$1\" = rev-parse ]; then pwd -P; else printf '%s\\n' https://github.com/owner/repo.git; fi")
        self.program("gh", """printf '%s\n' '{"id":123}'""")
        self.program("texttext", 'printf "%s\\n" "$*" >> "$FIXTURE_LOG"; cat "$FIXTURE_REPLY"')

    def program(self, name, lines):
        file = self.root / name
        file.write_text("#!/bin/sh\n" + lines + "\n", encoding="utf-8")
        file.chmod(0o755)

    def hook(self, **changes):
        event = {"hook_event_name": "SessionStart", "source": "startup", "cwd": str(self.root), **changes}
        env = os.environ | {"PATH": str(self.root) + ":/usr/bin:/bin", "FIXTURE_LOG": str(self.log),
                            "FIXTURE_REPLY": str(self.reply)}
        args = [sys.executable, str(HOOK)]
        result = subprocess.run(args, input=json.dumps(event), env=env, capture_output=True, text=True, check=True)
        self.assertEqual(result.stderr, "")
        return json.loads(result.stdout) if result.stdout else None

    def test_configured_lifecycle_sources_each_deliver_same_bounded_brief(self):
        config = json.loads(HOOK.with_name("session-start.json").read_text())
        matcher = config["hooks"]["SessionStart"][0]["matcher"]
        for source in ("startup", "resume", "compact"):
            with self.subTest(source=source):
                self.assertIsNotNone(re.fullmatch(matcher, source))
                data = self.hook(source=source)
                self.assertEqual(data["systemMessage"], "TextText project memory: active.")
                self.assertIn("Run tests on the Mac.", data["hookSpecificOutput"]["additionalContext"])
        self.assertEqual(len(self.log.read_text().splitlines()), 3)
        for source in ("clear", "fork"):
            self.assertIsNone(re.fullmatch(matcher, source))
            self.assertIsNone(self.hook(source=source))
        self.assertIsNone(self.hook(hook_event_name="UserPromptSubmit"))
        self.assertEqual(len(self.log.read_text().splitlines()), 3)

    def test_marker_in_non_git_directory_and_rejected_github_fork(self):
        project_id = "fb32fc1e-7cb1-45a6-ba37-f275e49928dd"
        marker = self.root / ".texttext.json"
        marker.write_text(json.dumps({"project_id": project_id, "project_name": "Readable notebook"}))
        self.program("git", "exit 1")
        self.reply.write_text(json.dumps(scope(project={"project_id": project_id})))
        active = self.hook()
        self.assertIn("active.", active["systemMessage"])
        self.assertIn(project_id, self.log.read_text())
        self.assertIn("Readable notebook", self.log.read_text())
        marker.write_text(json.dumps({"project_id": project_id, "github_repository_id": 321}))
        self.program("git", "if [ \"$1\" = rev-parse ]; then pwd -P; else printf '%s\\n' https://github.com/fork/repo.git; fi")
        self.assertEqual(self.hook(), {"systemMessage": "TextText project memory: unresolved (project marker belongs to another repository)."})
        self.assertEqual(len(self.log.read_text().splitlines()), 1)

    def test_non_github_remote_canonicalizes_and_hides_the_url(self):
        locator = normalized_remote("https://HOST.example:443/org/Project.git")
        self.assertEqual(locator, normalized_remote("git@host.example:org/Project.git"))
        self.assertEqual(locator, normalized_remote("ssh://git@host.example:22/org/Project/"))
        self.assertNotEqual(locator, normalized_remote("ssh://git@host.example:2222/org/Project"))
        self.assertNotEqual(locator, normalized_remote("git@host.example:fork/Project.git"))
        self.assertIsNone(normalized_remote("https://user:secret@host.example/org/Project.git"))
        self.assertIsNone(normalized_remote("https://github.com/org/Project.git"))
        self.program("git", "if [ \"$1\" = rev-parse ]; then pwd -P; else printf '%s\\n' https://host.example/org/Project.git; fi")
        self.reply.write_text(json.dumps(scope(project={"project_id": locator[0]})))
        self.assertIn("active.", self.hook()["systemMessage"])
        self.assertIn(locator[0], self.log.read_text())
        self.assertNotIn("host.example", self.log.read_text())

    def test_non_active_exit_emits_only_safe_status(self):
        self.assertEqual(self.hook(cwd=1), {"systemMessage": "TextText project memory: unresolved (working directory unavailable)."})
        self.reply.write_text(json.dumps(scope(project={"status": "paused"}, decisions=[item("secret")])))
        self.assertEqual(self.hook(), {"systemMessage": "TextText project memory: paused for this notebook."})
        self.program("texttext", "echo 'No TextText workspace found. secret-extra-detail' >&2; exit 1")
        self.assertEqual(self.hook(), {"systemMessage": "TextText project memory: signed out or no account connection."})
        self.program("texttext", "echo 'secret upstream error' >&2; exit 1")
        self.assertEqual(self.hook(), {"systemMessage": "TextText project memory: unavailable (account helper did not return a brief)."})


if __name__ == "__main__":
    unittest.main()
