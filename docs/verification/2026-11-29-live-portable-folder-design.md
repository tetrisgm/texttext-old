# Live portable folder design

November 29, 2026. Chromium and the public MCP connector used the retained disposable workspace on `texttext-oracle-20261129T112320Z-900d60bf`. Two distinct private folders each contained an existing task with its own pinned template identity.

- The earlier live export put the private design TextPack’s UUID in the template ID and filename. Commit `6734792f` derives the portable ID from the scrubbed layout. The 2,695-byte download kept the two workflow choices. Checks found no workspace, folder, task, design-file, or comment IDs, task titles or text, revision hashes, prior text, or comment text. The source revision remained available in recovery.
- Chromium imported the file through **Choose folder design** and **Keep folder design**. A reload showed the original destination task under **To do**. MCP compared both task IDs, paths, hashes, fields and bodies before and after import. The source comment and prior revision remained available. The destination had no copied comments or revisions.
- **Share → Copy link** returned the same stable folder URL as MCP. Anonymous Chromium showed no card and direct anonymous downloads returned HTTP 401. A read-only OAuth connection could list the destination board but received HTTP 403 on write, and the task stayed unchanged. The temporary OAuth families were revoked and their access tokens returned HTTP 401.
- The destination board moved its existing card to **Done**. Independent MCP list and exact-item reads returned the saved status and list readback included the human move time. The destination ID and body and the source hash remained stable.
- The retained MXroute test namespace contained one workspace identity. Live folder grants to a second signed-in collaborator remain unverified. The [reboot collaboration trial](2026-11-28-hosted-reboot-collaboration.md) covers a separate two-account editor revocation test.

Mac checks passed TypeScript, 39 focused tests, both Chromium board and folder-design fixtures, and the isolated [project-memory MCP fixture](2026-11-28-project-memory-mcp.md).
