import unittest
from unittest.mock import Mock

from attach_board import attach


class BoardTest(unittest.TestCase):
    project = {"project": {"project_id": "p", "private": True, "status": "ready", "folder_path": "Project"}}
    task = {"item": {"id": "t", "folder_path": "Project/Work",
                     "document": {"presentation": {"template": {"id": "local.task", "version": 2}}}}}
    board = {"folder_view": {"layout": "board", "template_id": "local.task",
                             "template_version": 2, "group_by": "state", "url": "board-url"}}
    source = {"templates": [{"scope": "workspace", "source_item_id": "template", "source_hash": "revision",
                             "definition": {"id": "local.task", "version": 2,
                                            "collection": {"layout": "board", "groupBy": "state"}}}]}

    def test_existing_board_has_no_write(self):
        call = Mock(side_effect=[self.project, self.task, self.board])
        self.assertEqual(attach(call, "p", "t")["url"], "board-url")
        self.assertEqual(call.call_count, 3)

    def test_attaches_exact_version_and_returns_verified_page(self):
        call = Mock(side_effect=[self.project, self.task, {"folder_view": {"hash": "old"}},
                                 self.source, {}, self.board])
        self.assertEqual(attach(call, "p", "t"), self.board["folder_view"])
        write = call.call_args_list[4]
        self.assertEqual(write.args, ("set_folder_template",))
        self.assertEqual(write.kwargs["if_match_hash"], "old")
        self.assertEqual(write.kwargs["source_hash"], "revision")
        self.assertEqual(write.kwargs["target"], "collection")

    def test_foreign_task_cannot_change_a_folder(self):
        call = Mock(side_effect=[self.project, {"item": {**self.task["item"], "folder_path": "Project2"}}])
        with self.assertRaisesRegex(ValueError, "different notebook"):
            attach(call, "p", "t")
        self.assertEqual(call.call_count, 2)
