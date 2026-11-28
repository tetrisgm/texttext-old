#!/usr/bin/env python3
"""Exercise a freshly built TextText CLI with disposable workspace and state."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def verify(executable: Path, scratch: Path):
    with tempfile.TemporaryDirectory(dir=scratch, prefix="texttext-cli-replacements-") as temporary:
        fixture = Path(temporary)
        vault, state = fixture / "vault", fixture / "state"
        (vault / "notes").mkdir(parents=True)
        state.mkdir()
        environment = {
            **os.environ,
            "TEXTTEXT_WORKSPACE_ROOT": str(vault),
            "TEXTTEXT_STATE_DIR": str(state),
            "TEXTTEXT_CREDENTIALS_PATH": str(fixture / "no-credentials"),
        }

        def invoke(*arguments, body="", private_state=state, accepted=True):
            result = subprocess.run(
                [executable, *arguments],
                input=body,
                env={**environment, "TEXTTEXT_STATE_DIR": str(private_state)},
                cwd=fixture,
                capture_output=True,
                text=True,
                timeout=8,
            )
            if accepted:
                assert result.returncode == 0, result.stderr
            else:
                assert result.returncode != 0 and "legacy or unverified local recovery state" in result.stderr, result.stderr
            return json.loads(result.stdout) if accepted else None

        created = invoke("capture", "Replacement fixture\n\nPrevious content", "--folder", "notes", "--json",
                         "--idempotency-key", "replacement-readback", "--as", "fixture", "--message", "Create validation fixture")
        path = created["document"]
        original = invoke("read", path, "--json")
        invoke("write", path, "--if-match-hash", original["hash"], "--json", "--as", "fixture",
               "--message", "Verify fresh read after replacement", body="Updated content")
        latest = invoke("read", path, "--json")
        assert latest["item_id"] == original["item_id"] and "Updated content" in latest["markdown"]

        visible = vault / path
        stored = visible.read_bytes()
        staging = vault / ".texttext" / "retained-replacements"
        manifests = list(staging.rglob("manifest.json"))
        assert len(manifests) == 1
        operation = manifests[0].parent
        foreign = fixture / "foreign"
        foreign.mkdir()
        invoke("read", path, "--json", private_state=foreign, accepted=False)

        duplicate = operation.parent.parent / operation.name
        shutil.copytree(operation, duplicate)
        invoke("read", path, "--json", accepted=False)
        assert duplicate.is_dir()
        shutil.rmtree(duplicate)
        assert invoke("read", path, "--json") == latest

        unknown = staging / "unknown"
        unknown.write_bytes(b"preserve unrecognized data")
        invoke("read", path, "--json", accepted=False)
        assert unknown.read_bytes() == b"preserve unrecognized data"
        unknown.unlink()

        prepared = operation / "prepared"
        prepared.write_bytes(b"preserve tampered bytes")
        invoke("read", path, "--json", accepted=False)
        assert prepared.read_bytes() == b"preserve tampered bytes"
        assert visible.read_bytes() == stored
        print("CLI replacement continuity passed: same ID, fresh read, four unsafe layouts rejected and preserved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path, help="freshly built texttext executable")
    parser.add_argument("--scratch", type=Path, default=Path("/Users/Shared"), help="non-cloud scratch parent")
    options = parser.parse_args()
    verify(options.executable.resolve(strict=True), options.scratch.resolve(strict=True))
