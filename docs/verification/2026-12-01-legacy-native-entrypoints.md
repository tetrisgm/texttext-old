# Legacy native workspace entry points

A bundled Mac can start inactive at login without a workspace window or account gate. Startup previously treated that window state as legacy and could initialize the old capture outbox, Spotlight source and Finder domain. The startup group and legacy Finder entry points now use the bundled-workspace gate. The regression covers the bundled and missing-bundle cases with both window states.

The canonical status menu offers Open TextText, Open workspace folder and New note. It omits the SQL quick-capture, clipboard, link and capture-Undo controls. Those actions used folder modes and SQL file writes. New note, normal document editing, Share, Shortcuts, CLI and MCP retain canonical capture. Pending outbox records and saved receipts remain available to the missing-bundle compatibility path.

- Canonical Finder uses the file workspace for create, update and delete. The demo and historical noncanonical Finder branch retain their compatibility transport.
- The legacy App Intents adapter remains for the read-only Blog entity resolver used by older shortcuts. Current registered actions use the canonical native item commands.
- Canonical CLI and connected assistant paths use workspace inventory and agent commands. The shared transport class also supports historical file operations, so its name alone does not identify the storage used.

Canonical RSS, public readers, supported exports and access grants remain available through their existing routes. This source check creates no new Finder domain. Installed inactive-launch and menu verification remain open.
