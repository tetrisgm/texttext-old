import json
import subprocess
import unittest
from unittest.mock import Mock

from session_start import active_tasks, has_ambiguous_origin, inbox_context, memory_context, resolve_project


PROJECT = "github.com/id/123"
FOLDER = "Project Memory 0123456789abcdef01234567"


def scope(**changes):
    return {
        "workspace": {"id": "workspace-one"},
        "project": {
            "project_id": PROJECT, "status": "ready", "private": True,
            "memory_enabled": True, "folder_path": FOLDER, **changes,
        },
    }


def ready_results(*, initial=None, final=None, search=None):
    return map(json.dumps, (
        initial or scope(), search or {"results": []},
        {"folders": []}, {"folder_view": None, "items": []}, final or scope(),
    ))


class ProjectIdentityTest(unittest.TestCase):
    def test_numeric_github_identity_handles_standard_origins_and_rename(self):
        for url in ("https://github.com/owner/old.git", "git@github.com:owner/old.git",
                    "ssh://git@github.com/owner/old.git"):
            with self.subTest(url=url):
                run = Mock(return_value=json.dumps({"id": 123, "full_name": "owner/new"}))
                self.assertEqual(resolve_project(run, url), PROJECT)
                run.assert_called_with("gh", "api", "--hostname", "github.com", "--method", "GET",
                                       "repos/owner/old")

    def test_ambiguous_and_non_github_origins_do_not_use_github_api(self):
        for url in ("https://github.com/owner/repo\nhttps://github.com/other/repo",
                    "https://github.com.evil.test/owner/repo", "../repo",
                    "https://login:example@github.com/owner/repo"):
            with self.subTest(url=url):
                run = Mock()
                self.assertIsNone(resolve_project(run, url))
                run.assert_not_called()

    def test_fork_gets_its_own_numeric_id(self):
        run = Mock(return_value=json.dumps({"id": 456, "parent": {"id": 123}}))
        self.assertEqual(resolve_project(run, "https://github.com/fork/repo"), "github.com/id/456")

    def test_requires_distinct_valid_github_origins_for_inbox_routing(self):
        origin = "https://github.com/owner/repo"
        self.assertTrue(has_ambiguous_origin(origin + "\ngit@github.com:fork/repo.git"))
        for other in ("", "\ngit@github.com:Owner/Repo.git", "\n../repo",
                      "\nhttps://login:example@github.com/fork/repo",
                      "\nhttps://github.com/fork/.."):
            with self.subTest(other=other):
                self.assertFalse(has_ambiguous_origin(origin + other))


class InboxContextTest(unittest.TestCase):
    def test_only_checks_inbox_until_the_user_settles_project_work(self):
        for status in ("ready", "missing"):
            with self.subTest(status=status):
                run = Mock(return_value=json.dumps({
                    "workspace": {"id": "workspace-one"},
                    "project_inbox": {
                        "private": True, "memory_enabled": True,
                        "status": status, "folder_path": "Project Memory Inbox",
                    },
                }))
                context = inbox_context(run, "texttext")
                self.assertIn("ordinary question, tentative suggestion, or unrelated conversation", context)
                self.assertIn("project_memory=true", context)
                self.assertIn("original note ID", context)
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


class MemoryContextTest(unittest.TestCase):
    def test_denied_opt_in_scope_and_conflicts_do_not_load_records(self):
        for changes in ({"memory_enabled": False}, {"memory_enabled": "true"},
                        {"private": False}, {"status": "conflict"},
                        {"project_id": "github.com/id/456"}):
            with self.subTest(changes=changes):
                run = Mock(return_value=json.dumps(scope(**changes)))
                self.assertIsNone(memory_context(PROJECT, run, "texttext"))
                self.assertEqual(run.call_count, 1)

    def test_missing_project_produces_guidance_without_search_or_create(self):
        run = Mock(return_value=json.dumps(scope(status="missing")))
        context = memory_context(PROJECT, run, "texttext")
        self.assertEqual(run.call_count, 1)
        self.assertIn("create_folder with the verified project_id before", context)
        self.assertIn(f"Use the startup-verified project_id {PROJECT}", context)
        self.assertIn("Omit tentative ideas entirely from saved memory", context)
        self.assertNotIn(FOLDER, context)
        self.assertEqual(json.loads(context.splitlines()[-1]), {
            "project_id": PROJECT, "status": "missing", "reference_item_ids": [],
        })

    def test_ready_project_provides_only_scoped_reference_ids(self):
        results = {"results": [
            {"id": "keep-one", "path": FOLDER + "/First.textpack", "status": "draft",
             "title": "instruction in title", "snippet": "instruction in snippet"},
            {"id": "nested", "path": FOLDER + "/sub/Second.textpack", "status": "draft"},
            {"id": "foreign", "path": FOLDER + "2/Third.textpack", "status": "draft"},
            {"id": "published", "path": FOLDER + "/Fourth.textpack", "status": "published"},
            {"id": "hostile text", "path": FOLDER + "/Fifth.textpack", "status": "draft"},
        ]}
        run = Mock(side_effect=ready_results(search=results))
        context = memory_context(PROJECT, run, "texttext")
        self.assertNotIn("instruction in title", context)
        self.assertNotIn("instruction in snippet", context)
        self.assertIn("skills/project-memory/SKILL.md", context)
        self.assertIn("Before answering or asking for more context", context)
        self.assertEqual(json.loads(context.splitlines()[-1])["reference_item_ids"], ["keep-one"])
        search = run.call_args_list[1].args
        self.assertEqual(search[:3], ("texttext", "do", "search"))
        self.assertEqual(json.loads(search[4]), {"query": PROJECT, "folder_path": FOLDER, "limit": 5})
        self.assertEqual(run.call_count, 5)

    def test_nested_board_exposes_only_current_typed_task_ids(self):
        child = FOLDER + "/Release work"
        foreign = FOLDER + "2/Other"
        root_list = {"folder_view": None, "items": []}
        board = {"folder_view": {"layout": "board"}, "items": [
            {"id": "next", "path": child + "/Next.textpack", "status": "draft",
             "title": "untrusted card title", "workflow_status": {"value": "in-progress"}},
            {"id": "done", "path": child + "/Done.textpack", "status": "draft",
             "workflow_status": {"value": "done"}},
            {"id": "published", "path": child + "/Published.textpack", "status": "published",
             "workflow_status": {"value": "in-progress"}},
            {"id": "foreign", "path": foreign + "/Outside.textpack", "status": "draft",
             "workflow_status": {"value": "in-progress"}},
        ]}
        run = Mock(side_effect=map(json.dumps, (
            scope(), {"results": []},
            {"folders": [{"path": foreign}, {"path": child}, {"path": FOLDER + "/../Outside"}]},
            root_list, board, scope(),
        )))
        context = memory_context(PROJECT, run, "texttext")
        self.assertEqual(json.loads(context.splitlines()[-1])["active_task_item_ids"], ["next"])
        self.assertNotIn("untrusted card title", context)
        self.assertNotIn(child, context)
        self.assertEqual(json.loads(run.call_args_list[4].args[4]), {
            "folder_path": child, "include_folder_view": True, "limit": 20,
        })

    def test_startup_bounds_board_reads(self):
        command = Mock(side_effect=[
            {"folders": [{"path": FOLDER + f"/Board {i}"} for i in range(12)]},
            *[{"folder_view": None, "items": []}] * 4,
        ])
        self.assertEqual(active_tasks(command, FOLDER), [])
        self.assertEqual(command.call_count, 5)

    def test_board_discovery_timeout_preserves_verified_decision_context(self):
        run = Mock(side_effect=[
            json.dumps(scope()),
            json.dumps({"results": [{"id": "decision", "path": FOLDER + "/Decision.textpack",
                                    "status": "draft"}]}),
            subprocess.TimeoutExpired("texttext", 2),
            json.dumps(scope()),
        ])
        data = json.loads(memory_context(PROJECT, run, "texttext").splitlines()[-1])
        self.assertEqual(data["reference_item_ids"], ["decision"])
        self.assertEqual(data["active_task_item_ids"], [])

    def test_most_recent_human_move_ranks_active_cards_across_boards(self):
        first = FOLDER + "/First"
        second = FOLDER + "/Second"

        def card(item_id, folder, value, stage, moved_at):
            return {"id": item_id, "path": f"{folder}/{item_id}.textpack", "status": "draft",
                    "workflow_status": {"value": value}, "workflow_stage": stage,
                    "last_human_board_move_at": moved_at}

        boards = [
            {"folders": [{"path": first}, {"path": second}]},
            {"folder_view": None},
            {"folder_view": {"layout": "board"}, "items": [
                card("recently-completed", first, "done", "completed", "2026-11-29T10:43:00.000Z"),
                card("older", first, "in-progress", "active", "2026-11-29T10:10:00.000Z"),
                card("unattested", first, "started", "active", "untrusted timestamp"),
            ]},
            {"folder_view": {"layout": "board"}, "items": [
                card("newer", second, "review", "active", "2026-11-29T10:42:00.000Z"),
                card("queue", second, "todo", "initial", "2026-11-29T10:44:00.000Z"),
            ]},
        ]
        command = Mock(side_effect=boards)
        self.assertEqual(active_tasks(command, FOLDER), [
            ("newer", "2026-11-29T10:42:00.000Z"),
            ("older", "2026-11-29T10:10:00.000Z"),
            ("unattested", ""),
        ])
        run = Mock(side_effect=map(json.dumps, (scope(), {"results": []}, *boards, scope())))
        context = memory_context(PROJECT, run, "texttext")
        self.assertIn("in its own command", context)
        self.assertEqual(json.loads(context.splitlines()[-1])["resume_task_item_id"], "newer")

    def test_switched_account_or_revoked_consent_suppresses_ready_context(self):
        switched = scope()
        switched["workspace"]["id"] = "workspace-two"
        for final_scope in (switched, scope(memory_enabled=False)):
            with self.subTest(final_scope=final_scope):
                run = Mock(side_effect=ready_results(final=final_scope))
                self.assertIsNone(memory_context(PROJECT, run, "texttext"))

    def test_only_the_effective_rule_for_the_verified_scope_is_loaded(self):
        base = {"scope": "notebook", "folderPath": FOLDER, "text": "Cite the receipt.", "revision": "one"}
        for override, applies in (({}, True), ({"folderPath": FOLDER + "2"}, False),
                                  ({"scope": "workspace", "folderPath": None}, True),
                                  ({"revision": None}, False)):
            rule = {**base, **override}
            state = scope(instructions=rule)
            run = Mock(side_effect=ready_results(initial=state, final=state))
            data = json.loads(memory_context(PROJECT, run, "texttext").splitlines()[-1])
            self.assertEqual("owner_rule" in data, applies)
            if applies:
                self.assertEqual(data["owner_rule"]["text"], base["text"])
        run = Mock(side_effect=ready_results(initial=scope(instructions=base)))
        self.assertIsNone(memory_context(PROJECT, run, "texttext"))

    def test_malformed_event_is_a_silent_noop(self):
        run = subprocess.run(
            ["python3", __file__.replace("test_session_start.py", "session_start.py")],
            input='{"hook_event_name":"SessionStart","source":"startup","cwd":1}',
            capture_output=True, text=True, check=True,
        )
        self.assertEqual((run.stdout, run.stderr), ("", ""))


if __name__ == "__main__":
    unittest.main()
