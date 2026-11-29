# Live agent project layout and draft preservation

Verified the uncached public build `texttext-oracle-20261129T081130Z-1586e030` on November 29 with the retained disposable private workspace, normal MXroute email sign-in, a temporary OAuth connection to the public MCP endpoint, and Chromium. MCP calls exercised the external agent interface directly.

- Signed-in Connect showed the exact GitHub marketplace installation command. Codex CLI 0.172.0 ran it in a fresh profile and installed `texttext@texttext` version `0.2.0+codex.20261129080000` from public marketplace commit `d0a14fcb`. The installed package contained seven skills and the SessionStart hook. See the [installed-hook receipt](2026-11-29-codex-project-memory-install.md) for model behavior and trust verification.
- An automatic note write to a verified but unprovisioned project folder returned the instruction to call `create_folder`. The next public MCP lookup returned the same missing folder and consent state.
- The agent created a custom typed task layout and attached it to the existing private notebook. The same attachment key returned the same receipt. Its browser link opened the original task under **To do**. A hash-guarded MCP edit moved the card to **In progress**. Both the reopened board and MCP list and exact-item reads agreed on typed status. The task ID and body were preserved.
- The private draft linked to the original task. A human browser edit added a sentence to the draft. Replaying the agent’s original creation key returned the same draft ID and preserved the current body and hash. An independent Chromium reopen showed the exact added sentence. Anonymous draft download returned HTTP 401.

The private fixture notebook was retained for inspection. Both temporary OAuth access tokens and their refresh families were revoked. The repeat token was rejected by the public endpoint after revocation.
