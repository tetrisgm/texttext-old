# Finder structural edits and OPML

Oracle and private signed Mac build 1336 ran source `ebc44836`. The tests used the existing disposable workspace and a named app connection. The original owner and previously revoked Finder domains were left in place.

## Finder

Build 1335 created folders and a TextPack, moved the file, and moved it to recoverable Trash. A folder rename immediately after its child moved out reported a local version conflict. A second trial renamed an empty folder successfully and could not finish moving the folder to Trash after changing its children.

Build 1336 created a root and nested folder, created a 1,810-byte TextPack with its exact hosted revision, moved and renamed the file, and renamed the original folder after its child moved out. The file and folder kept their IDs. Finder removed the file, empty child folder, and parent folder. Independent hosted reads confirmed all three recoverable records. A separate HTTP run verified folder create and move replay. [Finder fixes](https://github.com/tetrisgm/TextText/commit/dab614f1)

The two incomplete build 1335 fixture subtrees were moved to recoverable Trash. The default owner app relaunched, and the original Finder changelog's byte digest matched the live hosted revision. The named disposable connection was revoked, verified to return HTTP 401, and its scratch credentials were removed.

## OPML

An authenticated owner imported one public fixture feed into a nested folder. Retrying returned the existing subscription. Export returned the same URL exactly once in the same hierarchy. Anonymous requests and a separately signed-in account could neither import nor export the owner workspace. The OPML subtree was moved to recoverable Trash. [Canonical OPML implementation](https://github.com/tetrisgm/TextText/commit/66984769)

Thirty-nine focused Swift tests and twelve Vitest cases passed. A browser fixture checked file selection, partial import feedback, download bytes, and owner-only controls. [Finder regression](../../mac/Tests/TextTextFileProviderExtensionCoreTests/CanonicalFinderTests.swift) · [OPML browser regression](../../src/local-vault/__tests__/feed-opml.browser.mjs)
