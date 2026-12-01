# Ranked PostgreSQL item search

Local Mac verification used scratch PostgreSQL and disposable TextPacks. Existing calls continue to use literal substring matching over the path and Markdown. Pass `mode: "ranked"` to MCP or `texttext do search`, or `mode=ranked` to the file workspace HTTP search, for token matches in indexed Markdown. Unknown modes are refused.

- The same canonical request produced identical results through both literal implementations and through explicit and default literal modes. Repeating the identical ranked request returned the same order. The two-word query put near matches first and broke equal scores by item ID. A substring-only record still appeared in literal mode. Punctuation was parsed as text input. [PostgreSQL text search controls](https://www.postgresql.org/docs/16/textsearch-controls.html)
- Warm ranking used two SQL queries and opened zero archives. PostgreSQL applied the existing GIN search expression, ordered by cover-density score, and generated bounded snippets after the hit limit. The 501-candidate boundary issued 18 queries, checked 500 candidates for refresh, and reported incomplete coverage. A large projection also reported incomplete coverage. The MCP adapter performs its existing preview reads for returned records.
- Omitting a high-scoring record from the authorized candidate set kept it out of the results. A stale matching revision was rejected. A fresh direct-file revision and a cold row both reconciled before ranking. Results are tied to the supplied manifest and current path and revision checks.
- The real HTTP, MCP, and agent command fixture verified mode selection, the unchanged default response, and rejection of an unsupported mode. The [ranked search regression](../../src/lib/vault/ranked-search.db.test.ts) and [loopback command fixture](../../scripts/verify-project-memory-mcp.sh) can repeat these checks.

A read-only Fable 5.2 consultation recommended keeping the literal default, using a fixed dictionary, binding query input and checking revisions. The explicit ranked mode uses whole-token selection because the blueprint calls for token search as a distinct capability. Interactive browser search was outside the local check.

## Hosted verification

Oracle served `texttext-oracle-20261201T103822Z-cf210372` from the frozen [ranked-search commit](https://github.com/tetrisgm/TextText/commit/cf210372). The pre-deploy backup, 53 ordered migrations, authenticated scratch smoke and independent HTTPS build read passed. The archive also passed 122 command checks, ten route tests, four PostgreSQL feature tests and the isolated shared-controls browser fixture.

- **Owner.** Five disposable documents returned four ranked and five literal results. Default and explicit literal results matched. Ranked order, the two equal-score IDs, and punctuation treatment repeated exactly. MCP and the CLI command endpoint each returned the same four IDs. Trash reduced the ranked count to three.
- **Viewer and public.** A separate signed-in account saw zero, one and zero ranked results across item grant and revoke, with no other fixture ID or snippet. Anonymous callers could open neither the ranked search nor the private draft. The public workspace search returned zero matches. Invalid modes were refused.
- **Shared controls.** A signed-in owner received 404 for both shared-settings reads and writes, and the shared recall arguments were unavailable. Shared project memory stayed off.

The 50-request hosted fixture revoked its grants and tokens and moved its documents and folders to recoverable Trash. The exact build was recorded once in the existing TextText changelog.

## Scoped search follow-up

Oracle then served `texttext-oracle-20261201T104625Z-acbbc46c`, including [scoped result revalidation](https://github.com/tetrisgm/TextText/commit/30e95543). Twelve targeted route tests passed. A 61-request hosted repeat verified the previous ranking, authorization and public results. A folder-granted viewer also saw one result in both modes before the owner moved the note out of that folder and zero afterward. The independent owner read retained the same ID and hash. Shared settings stayed off. The fixture was moved to recoverable Trash and its grants and tokens were revoked.
