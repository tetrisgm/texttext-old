# Connector parity reachability, November 28

The owner made agent connector parity an initial-release requirement. The current local package already provides Claude Code and Codex plugin install commands in `plugins/texttext/README.md`; the hosted connector is a separate path. Local trials are recorded in `2026-11-28-agent-memory.md` and do not establish cross-machine delivery.

From the Mac, `texttext.app` resolved to `146.235.201.5`, but `curl --max-time 10 https://texttext.app/.well-known/mcp.json` timed out. A direct HTTPS connection to that address timed out after three seconds. Read-only SSH to the documented Oracle address timed out on port 22 after five seconds. No server, account, token or workspace state was changed. The live endpoint identity and hosted agent flow remain unverified.

Next: restore or select a reachable authorized hosted workspace, then install each advertised connector in a fresh agent profile and run the plan's step 4.5 cross-machine save, recall, guarded update, local-file reopen, denied-read and revocation checks. Do not publish a connector listing from local-only evidence.
