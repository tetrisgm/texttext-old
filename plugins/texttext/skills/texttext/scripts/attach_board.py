"""Attach the existing task's pinned board layout to its current project folder."""
import argparse
import hashlib
import json
import shutil
import subprocess
import sys

BUNDLED = "/Applications/TextText.app/Contents/Helpers/texttext"


def attach(call, project_id, task_id):
    project = call("get_workspace", project_id=project_id)["project"]
    if project["project_id"] != project_id or project["status"] != "ready" or not project["private"]:
        raise ValueError("Choose a verified private project notebook.")
    task = call("read_item", id=task_id)["item"]
    folder = task["folder_path"]
    root = project["folder_path"]
    if task["id"] != task_id or not (folder == root or folder.startswith(root + "/")):
        raise ValueError("The selected task belongs to a different notebook.")
    ref = task["document"]["presentation"]["template"]

    def current():
        return call("list_items", folder_path=folder, include_folder_view=True)["folder_view"]

    def matches(view):
        return (view.get("layout") == "board" and view.get("template_id") == ref["id"]
                and view.get("template_version") == ref["version"] and bool(view.get("group_by")))

    view = current()
    if matches(view):
        return view
    catalog = call("list_document_templates", template_id=ref["id"])
    versions = [entry for entry in catalog["templates"] if entry["definition"]["id"] == ref["id"]
                and entry["definition"]["version"] == ref["version"]]
    if len(versions) != 1:
        raise ValueError("The task's exact template version could not be resolved.")
    source = versions[0]
    collection = source["definition"]["collection"]
    layout = next((v for v in collection.get("views", []) if v["id"] == collection.get("defaultView")), collection)
    if layout["layout"] != "board" or not layout.get("groupBy"):
        raise ValueError("This task's template has no grouped board layout.")
    args = dict(folder_path=folder, target="collection", template_id=ref["id"],
                template_version=ref["version"], if_match_hash=view["hash"])
    if source["scope"] == "workspace":
        args.update(source_item_id=source["source_item_id"], source_hash=source["source_hash"])
    key = hashlib.sha256(json.dumps(args, sort_keys=True).encode()).hexdigest()
    call("set_folder_template", **args, idempotency_key="attach-board-" + key)
    result = current()
    if not matches(result):
        raise ValueError("The saved board could not be confirmed.")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project_id")
    parser.add_argument("task_id")
    parser.add_argument("--as", dest="agent", default="Codex", help="Acting agent label")
    args = parser.parse_args()
    cli = shutil.which("texttext") or BUNDLED

    def call(name, **fields):
        result = subprocess.run([cli, "do", name, "--args", json.dumps(fields),
                                 "--as", args.agent, "--message", "Open project task board"], text=True,
                                stdout=subprocess.PIPE, timeout=30, check=True)
        return json.loads(result.stdout)

    print(json.dumps(attach(call, args.project_id, args.task_id)))


if __name__ == "__main__":
    try:
        main()
    except subprocess.SubprocessError:
        sys.exit("The TextText command failed. Check its diagnostic and read the current state before retrying.")
    except (KeyError, TypeError, ValueError, OSError) as error:
        sys.exit(str(error))
