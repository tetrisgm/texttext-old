---
name: live-document
description: Use one TextText item as a live shared canvas while the user and an agent work together. Trigger when the user wants to watch a document develop, co-write in TextText, or keep a durable project document current throughout a task.
---

# Use a live TextText document

## With the local command

Resolve `TEXTTEXT_CMD` from `texttext` on PATH, then fall back to
`/Applications/TextText.app/Contents/Helpers/texttext`. Verify it with
`"$TEXTTEXT_CMD" ls` before continuing.

This skill is what the CLI is built for: the person watches the document change
while you work in it.

```sh
"$TEXTTEXT_CMD" open "<doc>" --as codex           # put it on their screen
"$TEXTTEXT_CMD" read "<doc>" --json                # retain markdown and hash
"$TEXTTEXT_CMD" edit "<doc>" --section "## Plan" --if-match-hash "<hash>" \
  --as codex --message "Draft the plan"
```

Passing `--as` labels the durable action audit and may show short-lived
collaborator presence during a connected edit. Keep working section by section
so the person can watch progress arrive in place, rather than the whole document
being replaced under them. Do not treat presence as proof that the edit landed;
read the document back and report the durable result.

Re-read before each write, retain the returned hash, and pass it to the edit.
The person is editing the same document at the same time, and their changes
must survive yours. If TextText reports a conflict, read the latest document,
reconcile only the intended section, and retry with its new hash.

## With MCP, when it is already connected and the CLI is not available

1. Search for the document by project identity and title before creating it.
   Do not list folders first for this lookup.
2. Create the item only when no correct match exists. Use a stable
   `idempotency_key` based on the project and purpose.
3. Keep the exact item ID for the rest of the task. Use `read_item` to get the
   current hash and text before each edit.
4. Use `update_item` with `text_edit` for a selected passage. Supply the
   field, UTF-16 start and end offsets, exact expected text, replacement text,
   current `if_match_hash`, and a stable `idempotency_key`. Apply one meaningful
   edit at a time and confirm each received write before continuing.
5. Use `append_to_item` for durable milestones. Give every retryable append a
   stable `idempotency_key`. A person with the note open can see accepted text
   arrive. TextText briefly labels a targeted write at its saved location as
   a recent edit by the authenticated connection.
6. Preserve concurrent human edits. If a guarded update conflicts, read the
   latest item and reconcile instead of replacing it with stale content.
7. Keep the item useful as a standalone document. Do not paste raw chat logs or
   internal reasoning unless the user asks for them.

Open TextText editors and agent mutations share the same collaborative document.
Do not create a detached replacement because the document is currently open.

### When several agents share a connection

On hosted servers that advertise `subagent`, each delegated worker passes its
own stable name on `read_item` and `update_item`. The parent omits this field.
For example, if Research and Editor are both working in one note, each keeps
its own name while choosing passages and making edits.

To point to a passage before changing it, pass `agent_target` on a subsequent
`read_item` for that item. Include the field, UTF-16 start and end offsets,
exact `expected_text`, and `if_match_hash` from your previous read. Use this
when you have a real passage to inspect. If a collaborator changes the note,
use the fresh read to locate the passage again before sending a guarded edit.
