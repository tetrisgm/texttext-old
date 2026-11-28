# Native development app save and reopen · 2026-11-28

A persistent scratch copy of `5f839e9020da` included the current CLI recovery changes and a copy of the owner's SwiftPM lockfile. The observed Xcode App Intents build exited 0 and emitted eight const-value files. The CoreSimulator version warning did not block this macOS build. The repository assembler produced an ad-hoc-signed arm64 TextText 0.203 build 1150 with zero extensions. Strict signature verification passed.

The app opened a disposable note in its bundled WKWebView. With no verified connection, the app displayed the note read-only. A private loopback service and synthetic owner account then opened an editable workspace. A note seeded through the local MCP route appeared in its native window. Editing the body, selecting Finish, and quitting saved the change. A fresh app process restored the same note and displayed the exact edited text. The native and server TextPacks independently contained the same item ID and one copy of the edit. The loopback endpoint logged three successful collaboration writes.

In a separate native XCTest, the real AppKit window and WKWebView retained four checkpoints through close and reopen. The isolated Swift recovery run also passed 61 cases, with two opt-in performance campaigns skipped. The built CLI and its pinned copy had unchanged identical hashes through both fresh-process write/read diagnostics.

All three app launches exited normally. The private service and PostgreSQL stopped. The owner's package lockfile and CLI symlink were unchanged. This verifies a standalone development bundle against a loopback workspace. It leaves installed release signing, Finder/File Provider behavior, and hosted or multi-person desktop editing open.
