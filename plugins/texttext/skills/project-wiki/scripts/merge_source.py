"""Merge one reviewed project source into an existing topic with a guarded edit."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys


def merge(call, project_id, topic_id, source_id, topic_hash, source_hash, proposed):
    if source_id == topic_id:
        raise ValueError("Choose a distinct source and topic.")
    project = call("get_workspace", project_id=project_id)["project"]
    if project["project_id"] != project_id or project["status"] != "ready" or not project["private"]:
        raise ValueError("Choose a verified private project notebook.")
    folder = project["folder_path"]
    topic, source = [call("read_item", id=item_id)["item"] for item_id in (topic_id, source_id)]
    for item, expected in ((topic, topic_id), (source, source_id)):
        if item["id"] != expected or not (item["folder_path"] == folder or item["folder_path"].startswith(folder + "/")):
            raise ValueError("Source and topic must belong to this project.")
    if source["hash"] != source_hash or not re.fullmatch("[0-9a-f]{64}", source_hash):
        raise ValueError("The source changed. Review the new evidence first.")
    url = source["url"]
    if not url:
        raise ValueError("The source needs a stable workspace link.")
    citation = re.compile(r'\(' + re.escape(url) + r'(?: "TextText revision ([0-9a-f]{64})")?\)')
    cited = citation.findall(topic["body"])
    receipt = {"id": topic_id, "url": topic["url"], "hash": topic["hash"]}
    if source_hash in cited or "" in cited:
        return {**receipt, "status": "already_cited"}
    if topic["hash"] != topic_hash:
        raise ValueError("The topic changed. Read the human edits and reconcile first.")
    if not citation.search(proposed):
        raise ValueError("Cite the exact source URL in a Markdown link beside its evidence.")
    versioned = citation.sub(lambda _: f'({url} "TextText revision {source_hash}")', proposed)
    key = hashlib.sha256(json.dumps([project_id, topic_id, source_id, source_hash]).encode()).hexdigest()
    call("update_item", id=topic_id, if_match_hash=topic_hash, body=versioned, idempotency_key="wiki-" + key)
    saved = call("read_item", id=topic_id)["item"]
    if source_hash not in citation.findall(saved["body"]):
        raise ValueError("The saved source revision could not be confirmed.")
    return {"id": topic_id, "url": saved["url"], "hash": saved["hash"], "status": "merged"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("project_id", "topic_id", "source_id", "topic_hash", "source_hash"):
        parser.add_argument(field)
    args = parser.parse_args()
    proposed = sys.stdin.read(2000001)
    if len(proposed) > 2000000:
        raise ValueError("The proposed topic exceeds the supported body size.")
    cli = shutil.which("texttext") or "/Applications/TextText.app/Contents/Helpers/texttext"

    def call(name, **fields):
        raw = subprocess.run([cli, "do", name, "--args", json.dumps(fields),
                              "--as", "Codex", "--message", "Maintain the project wiki"],
                             check=True, text=True, stdout=subprocess.PIPE, timeout=30)
        return json.loads(raw.stdout)

    print(json.dumps(merge(call, args.project_id, args.topic_id, args.source_id,
                           args.topic_hash, args.source_hash, proposed)))


if __name__ == "__main__":
    try:
        main()
    except subprocess.SubprocessError:
        sys.exit("The TextText command failed. Check its diagnostic and read the current state before retrying.")
    except (KeyError, TypeError, ValueError, OSError) as error:
        sys.exit(str(error))
