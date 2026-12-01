# TextText for AI agents

TextText gives Claude and Codex a direct way to create and edit durable notes,
articles, bookmarks, and project records.

## Mac helper setup

Install the standalone TextText app at `/Applications/TextText.app` and sign in
once. The plugin uses the `texttext` command shipped inside that app. It does not
start an MCP server, ask for a workspace token, or depend on the Terminal session
that installed it.

The skills discover the command in this order:

```text
texttext
/Applications/TextText.app/Contents/Helpers/texttext
```

The first available command is verified with a read-only `texttext ls`. If you
want the short command available to every shell, run `texttext install` once.

## Install in Claude Code

```sh
claude plugin marketplace add tetrisgm/TextText
claude plugin install texttext@texttext
```

Restart Claude Code, then ask it to list your TextText workspace. The plugin
includes reusable skills and two slash commands. No MCP connection or
credential setup is part of the local install.

Use `/texttext:canvas project-name` to maintain one document while you work.
Use `/texttext:changelog release-details` to append a release exactly once.

## Install in Codex

```sh
codex plugin marketplace add tetrisgm/TextText
codex plugin add texttext@texttext
```

On a Mac with the signed-in TextText helper, restart Codex and ask it to list
your workspace. On standalone Codex without the helper, install the plugin
and start hosted sign-in in one command.

```sh
codex plugin marketplace add tetrisgm/TextText && codex plugin add texttext@texttext && codex mcp login texttext
```

The plugin registers the hosted `texttext` connector. Choose **Authorize and
enable private project memory** to use automatic recall, or **Authorize** to
keep the current memory preference. For a remote shell, add `--no-browser` to the login command and follow its
authorization and callback instructions. The hook uses the hosted connection
for private recall when the helper is absent. Use
`TEXTTEXT_CODEX_MEMORY_TRANSPORT=native` or `hosted` when you intentionally
want to choose one transport. [Manual plugin installation][codex-plugins]
also lets supported Codex clients use the bundled session hook.

### Automatic project memory in Codex

1. Enable project memory during hosted Codex authorization, or in
   [TextText Connect](https://texttext.app/connect) if you use the Mac helper.
2. In Codex, open [/hooks][codex-hooks] and review and trust the TextText
   **Checking TextText project memory** hook. A plugin update can require a
   new review.
3. Open a fresh Codex session in a project directory. The hook uses
   `python3` and can identify a project from a `.texttext.json` marker, a
   GitHub ID from an authorized `gh`, or a single supported non-GitHub remote
   from `git`.

On startup, resume, and after compaction, the trusted hook resolves the project
and calls TextText for a bounded brief. TextText checks
account consent and private project access before returning current decisions,
active tasks, the latest session note, and the effective owner rule. Codex
shows a one-line result when the hook runs. A new project's notebook is
created on the first agreed save. The hook itself is read-only. If the hook
requires trust review or automatic recall is unavailable, you can still
request TextText directly.

[codex-plugins]: https://developers.openai.com/plugins/build/plugins
[codex-hooks]: https://learn.chatgpt.com/docs/hooks

After either install, use the same visible connection proof:

> Use TextText to capture this private note with a stable idempotency key:
> Agent connection check, then a new line, then Connected through [your agent
> name], replacing the brackets with your name. Report the exact receipt title,
> item id, and saved location. Read that exact item id back, confirm the saved
> line, and do not publish or share it.

The first useful loop is three commands:

```sh
printf '%s\n' 'Launch brief' '' 'Keep evidence beside each claim.' \
  | texttext capture --json --as Codex --message "Save the launch brief" \
      --idempotency-key "launch-brief:first-capture"
texttext search "launch brief evidence" --json
texttext read "<returned item id>" --json
```

Capture files at the workspace root by default. Text becomes a private note
and a standalone URL becomes a private bookmark. Use `--folder` when you have
a specific destination. The JSON receipt gives the title, item ID, and saved
location. An empty `saved_to` means the workspace root. For multiline text, the
first line becomes the title and the remaining text becomes the body. Reuse the
idempotency key after a timeout.

For retrieval, ask "find my notes about pricing." The plugin calls
`texttext search "pricing" --json` directly, then reads the exact returned item
id. It does not crawl every folder before answering. A JSON read also returns
the current content hash. Pass that hash as `--if-match-hash` on a prepared
write or section edit so TextText refuses stale work instead of overwriting a
person's newer edit.

## Verify the local connection

This is the harmless read the skills run before doing any work:

```sh
if command -v texttext >/dev/null 2>&1; then
  texttext ls
else
  /Applications/TextText.app/Contents/Helpers/texttext ls
fi
```

If neither command exists, install the standalone TextText build. If the read
reports that TextText is not signed in, open the app and sign in. Do not create a
token or start a server to repair a local setup.

## Included skills

- `texttext`: create, capture, find, read, and safely edit TextText documents
  through the signed-in local command. Run `texttext commands` to see which
  workspace commands and approval-based proposals the connection can use.
  Hosted MCP also supports comments, template operations, feed subscriptions,
  and recoverable Trash actions where authorized. Use the TextText app or web
  workspace to publish or change access.
- `live-document`: use one open document as a shared canvas for human and agent
  edits.
- `capture-conversation`: turn a useful answer or discussion into a durable note.
- `project-memory`: recall a project's decisions and task changes. With
  account-wide project memory enabled, the skill keeps agreed updates in the
  verified private folder for each project as you work. Enable it on the
  TextText Connect page. The hosted connection provisions a folder on first
  save or uses Project Memory Inbox until you identify the project.
- `project-changelog`: maintain one project record without duplicate entries.
- `project-wiki`: turn records and sources into a private project wiki.
- `publish-collaborate`: prepare a draft with a validated look, use comments for
  review, and identify where to publish or manage access in TextText.

## Remote and TestFlight clients

Hosted MCP is an explicit alternative for an external agent on another
computer, in a browser client, or in an automation. A TestFlight user can keep
the sandboxed TextText app open while a separately connected external client
uses hosted MCP. The TestFlight app itself is not an MCP client, and hosted MCP
is not bundled with the local Claude plugin. The Codex plugin registers the
hosted connector; it requires explicit OAuth authorization before use.

Use `https://texttext.app/api/mcp` as the remote server. Follow the browser
sign-in instructions on [TextText Connect](https://texttext.app/connect) if
your client supports OAuth. For clients that require a workspace token, use
Connect to create one and put it in the client's protected credential field.
TextText applies the same authorization, content rules, and audit logging across clients.
