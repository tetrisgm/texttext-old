# Agent tool catalog measurement

December 1 source measurement, including in-progress shared-memory definitions. This describes a local catalog, not deployed client context.

Running `node --import tsx scripts/measure-agent-tool-surface.ts` serialized 36 tools to 80,083 bytes. The twelve existing proposed core tools serialized to 33,354 bytes. These counts exclude any future discovery and dispatch schemas. The script first compared two identical catalogs and required exact serialization equality.

TypeScript passed. No production discovery behavior changed. Reducing the catalog remains open because hosted-only clients need a supported route to advanced operations, and a generic dispatcher changes per-tool permission prompts. The [Fable consultation](../reviews/2026-12-01-claude-tool-surface.md) records those tradeoffs. The initial capture pilots had zero tool calls, which supplied no evidence of incorrect selection among tools. The later [model confirmation](2026-12-01-project-memory-model-confirmation.md) passed its separate recall and capture thresholds; it does not isolate the catalog size as a causal variable.

## After external streaming

Re-measuring source `5481e251` after adding `write_passage` passed the same identical-catalog calibration: 37 tools, 81,985 serialized bytes. The twelve-tool candidate is 33,536 bytes and still excludes the discovery/dispatch contract, so it is not a deployable replacement. The three largest definitions are `make_view` (12,689 bytes), `update_item_type` (12,466) and `create_item_type` (11,252). These are serialized bytes, not measured model tokens or client context. No tools were hidden.
