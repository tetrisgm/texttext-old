**Recommendation: defer the cut. The safe next commit is measurement only (count and bytes of `tools/list`, plus a frozen-name test).** Nothing in the receipts ties the open capture gap to tool count, and the blueprint's "reachable via `texttext do`" premise is false for nine of the tools. This is from reading the code only; nothing was run, so there are no byte figures yet.

## What the code says

- **Surface size:** `VAULT_TOOL_NAMES` has 36 tools (`src/lib/mcp/vault-contract.ts:3`); the blueprint counted 32.
- **One list, three consumers:** `listTools()` returns `vaultToolDefinitions()` directly (`src/lib/mcp/registry.ts:111`). The CLI catalog filters on the same list and its POST rejects names outside `VAULT_TOOL_NAMES` (`src/app/api/agent/commands/route.ts:103`, `:162`). Trimming that constant breaks `texttext do`, so a default list has to be a separate constant.
- **Hidden tools still execute server-side:** `callTool` checks `VAULT_TOOL_NAMES`, not the advertised list (`registry.ts:129`). Scripts and cached catalogs calling by name keep working.
- **But models cannot reach them:** hosted clients only let the model call advertised tools. The server declares `tools: {}` with no `listChanged`, and the catalog is cached and static per token. Unlisted means unreachable without a listed dispatcher.
- **CLI is not a full fallback:** `LOCAL_AGENT_DENIED` (`src/lib/agent-command-access.ts:99`) refuses `add_feed`, `delete_item`, `restore_item`, `add_item_asset`, `remove_item_asset`, `retire_document_template` and the three folder-tree tools. Hosted MCP is their only direct path, and clients on another machine or tools-only Linux have no CLI at all.
- **Timing:** `vault-contract.ts`, `vault-tools.ts` and `src/lib/ai/tools.ts` are staged and modified in the tree (shared-memory work). A contract change now collides with that worker.

## Is reduction warranted now

No. The open capture numbers are 4/5 initial automatic captures and zero automatic saves on tools-only Linux. Those are activation failures; no receipt attributes a miss to wrong-tool selection or catalog size. Cutting first would also change the surface under the 30+30 capture pilot and confound it.

## Next commit (no behavior change)

1. A test that freezes the 36 names in order and records `JSON.stringify(listTools())` bytes, total and per tool.
2. The same count for a candidate 14 list, so the saving is a number before anything ships.
3. Optionally tighten the longest descriptions (`update_item`, `list_items`, `set_folder_template`). I expect that to recover much of the byte cost with zero compatibility risk, but it needs step 1 to confirm.

Gate for the real cut: the pilot shows tool-selection errors, or the measured catalog is a material share of context on a target client.

## Design if the cut is made later

Add `MCP_DEFAULT_TOOL_NAMES` and leave `VAULT_TOOL_NAMES` and the CLI alone.

- **Default 14:** `get_workspace`, `recall`, `remember`, `search`, `list_folders`, `list_items`, `read_item`, `create_item`, `update_item`, `append_to_item`, `create_folder`, `make_view`, `describe_tools`, `call_tool`.
- **Why those:** the first twelve are every tool named in `WORKSPACE_INSTRUCTIONS` and the MCP path of the `texttext` skill, so neither breaks. `read_item` keeps its `_meta.ui` resource.
- **Advanced 24, via `call_tool`:** `supersede_decision`, `bind_project`, `add_feed`, the two asset tools, three comment tools, `move_item`, `delete_item`, `list_trash`, `restore_item`, eight template tools, three folder-tree tools, `promote_page`.
- **`describe_tools({names?})`:** read-only. With no names it returns name, one-line summary and mutability for tools this token's scope can run (same two-condition filter as the commands route). With names it returns full `inputSchema` for only those. No cursor is needed for 24 entries.
- **`call_tool({name, arguments})`:** routes through the existing `callTool`, so item-scope checks, hosted proposals, audit and scope errors apply to the inner name. Refuse nesting and unknown names; return the inner schema on invalid arguments so the model can retry once.
- **Naming:** do not reuse `run_command`; it already exists as the sentence mapper in the workspace registry.
- **Retry and auth:** idempotency keys and `if_match_hash` stay inner arguments, unchanged. `tools/list` stays static for caching; only `describe_tools` output varies by scope.
- **Cost to accept:** `call_tool` carries one coarse annotation, so client permission prompts and always-allow settings lose per-tool granularity for destructive tools. This is the main reason to keep the default list generous.
- **Skill edits:** the hosted lines for `add_feed`, `delete_item` and `trash_folder_tree` in `plugins/texttext/skills/texttext/SKILL.md` must point at `call_tool`. The "if the server does not advertise `make_view`" fallback stays valid.

## Tests for the cut

- **Calibration first:** the same read and the same staged write, direct versus via `call_tool`, on one fixture, must return identical results.
- **Coverage:** every `VAULT_TOOL_NAMES` entry is either default or returned by `describe_tools` for a full-scope token.
- **Denials:** read-only scope refuses an inner write; item-agent scope is judged on the inner name and arguments; nested `call_tool` is refused.
- **Compatibility:** direct `tools/call` of a hidden name still succeeds.
- **Counted:** list bytes before and after, and calls per task (a hidden tool costs up to two extra calls).

Not inspected: `src/lib/mcp/local-tools.ts`, the Windows agent tools, `scripts/sync-tool-docs.ts` (which hand-tracks tool names) and whether `remember` fully covers `supersede_decision`. Check those before hiding anything.