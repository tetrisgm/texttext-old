# Workspace reboot audit

The November 30 audit used an existing disposable TextText account. The new records were archived in recoverable Trash after each hosted run. The regular Mac workspace retained its one root changelog.

The ordinary root note editor exposed a stale revision on the initial Oracle build. After the entered title and body were visible through an independent read, **Add subpage** sent the original TextPack hash and received 409. Commit `733a8cc7` uses the open editor's acknowledged revision for that exact item and path. Oracle `texttext-oracle-20261130T133258Z-733a8cc7` accepted the newly edited page on the first attempt.

The complete run on Oracle `texttext-oracle-20261130T133940Z-1cac4e15` verified root note creation and writing, promotion followed by child writing, a separate bare folder introduction, Move to folder, Rename or move, a saved folder design after reopening, folder Trash and restore, and Cmd-K navigation to the restored note. Independent reads checked the parent, child, folder and design identities and the exact saved note bodies. The folder and landing page showed their shared title once, and the TextPack retained its exact title. Different introduction titles and standalone document titles keep their existing display.

Signed private Mac 1343 installed from `1cac4e15`. The installer verified the app, three extensions and the canonical launch. Physical Mac automation timed out on both TextText and Finder before and after fresh installs, although app inventory remained available. This run could therefore verify installed signatures and launch but could not repeat the full workflow, assistant or reopen through the native UI. Earlier signed native runs independently covered [page nesting and introduction](2026-11-29-page-nesting-and-introduction.md), [connected Codex editing](2026-11-30-native-codex-connect.md), and [Back and Quit under a real document lease](2026-11-30-native-startup-navigation.md).

Focused checks passed TypeScript, the production-editor promotion fixture, the light/dark introduction title fixture, and 26 renderer and new-note tests.
