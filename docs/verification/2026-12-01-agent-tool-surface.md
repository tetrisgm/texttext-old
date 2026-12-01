# Agent tool catalog measurement

December 1 source measurement, including in-progress shared-memory definitions. This describes a local catalog, not deployed client context.

Running `node --import tsx scripts/measure-agent-tool-surface.ts` serialized 36 tools to 80,083 bytes. The twelve existing proposed core tools serialized to 33,354 bytes. These counts exclude any future discovery and dispatch schemas. The script first compared two identical catalogs and required exact serialization equality.

TypeScript passed. No production discovery behavior changed. Reducing the catalog remains open because hosted-only clients need a supported route to advanced operations, and a generic dispatcher changes per-tool permission prompts. The [Fable consultation](../reviews/2026-12-01-claude-tool-surface.md) records those tradeoffs. The capture pilots had zero tool calls, which provides no evidence of incorrect selection among tools.
