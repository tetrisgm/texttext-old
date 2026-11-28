# Connector parity reachability, November 28

The owner made agent connector parity an initial-release requirement. The current local package already provides Claude Code and Codex plugin install commands in `plugins/texttext/README.md`; the hosted connector is a separate path. Local trials are recorded in `2026-11-28-agent-memory.md` and do not establish cross-machine delivery.

From the Mac, `texttext.app` resolved to `146.235.201.5`, but `curl --max-time 10 https://texttext.app/.well-known/mcp.json` timed out. A direct HTTPS connection to that address timed out after three seconds. Read-only SSH to the documented Oracle address timed out on port 22 after five seconds. No server, account, token or workspace state was changed. The live endpoint identity and hosted agent flow remain unverified.

Repeat check: the Mac's route to the address used its normal `192.168.1.1` gateway on `en0`. The NAS, reached through its existing SSH profile, independently timed out after three seconds connecting to the TextText discovery endpoint. The Mac also timed out connecting to `algorave.app`, another service documented on the same Oracle host. This evidence points to the shared Oracle host or its upstream path; it does not establish the VM's power or service state. No restart or configuration change was attempted.

Next: restore or select a reachable authorized hosted workspace, then install each advertised connector in a fresh agent profile and run the plan's step 4.5 cross-machine save, recall, guarded update, local-file reopen, denied-read and revocation checks. Do not publish a connector listing from local-only evidence.
