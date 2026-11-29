import unittest
from unittest.mock import Mock

from merge_source import merge


class MergeTest(unittest.TestCase):
    url = "https://notes.example/vault/test?item=source"
    revision = "1" * 64

    def fixture(self, body):
        project = {"project": {"project_id": "project", "folder_path": "Notebook", "status": "ready", "private": True}}
        topic = {"item": {"id": "topic", "folder_path": "Notebook", "body": body, "hash": "original", "url": "topic-url"}}
        source = {"item": {"id": "source", "folder_path": "Notebook", "hash": self.revision, "url": self.url}}
        return [project, topic, source]

    def run_merge(self, call, proposed, topic_hash="original"):
        return merge(call, "project", "topic", "source", topic_hash, self.revision, proposed)

    def test_guarded_first_merge_and_canonical_readback(self):
        proposed = f"Preserve human wording. [Receipt]({self.url})"
        saved = {"item": {"body": proposed.replace(")", f' "TextText revision {self.revision}")'),
                          "url": "topic-url", "hash": "new"}}
        call = Mock(side_effect=[*self.fixture("Preserve human wording."), {}, saved])
        self.assertEqual(self.run_merge(call, proposed)["hash"], "new")
        self.assertEqual(call.call_args_list[3].kwargs["if_match_hash"], "original")

    def test_replay_keeps_human_edit_and_never_writes(self):
        for suffix in ("", f' "TextText revision {self.revision}"'):
            call = Mock(side_effect=self.fixture(f"Human revision [Receipt]({self.url}{suffix})"))
            self.assertEqual(self.run_merge(call, "duplicate", topic_hash="stale")["status"], "already_cited")
            self.assertEqual(call.call_count, 3)

    def test_changed_topic_requires_another_read(self):
        call = Mock(side_effect=self.fixture("Human revision"))
        with self.assertRaisesRegex(ValueError, "topic changed"):
            self.run_merge(call, "proposal", topic_hash="stale")
        self.assertEqual(call.call_count, 3)
