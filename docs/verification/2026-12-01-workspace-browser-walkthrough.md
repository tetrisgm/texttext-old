# Workspace browser walkthrough

The isolated Chromium `--shell-only` run of `src/local-vault/__tests__/verify-browser.mjs` passed on December 1. It exercises the existing walkthrough through navigation, local editing and concurrent writes, assistant target changes after rename, saved-template creation, and reopening persisted content. It uses the locally built workspace UI and a synthetic native bridge, not the installed signed Mac app.

The isolated saved-label run passed remount caching and invalidation after an external edit. The cold-folder preview run also passed: loading placeholders, failed preview and automatic refresh recovery. It enters Notes explicitly because Workspace home no longer flattens descendant files.

The fixture now expects Workspace home and supplies valid hexadecimal template revisions, matching the guarded template import contract. Link capture must not introduce the retired Bookmark filters sidebar.

The isolated `--capture-reading-only` run also passed. A saved link opens as an ordinary document. The test edits its annotation, returns to Read, creates a cited highlight, reopens it through the containing folder and checks the retained note and quote. It also verifies that a clean externally deleted document closes, while a dirty externally deleted document saves its pending writing as a separate copy. Both network-attempt counters remained empty.

The unrestricted walkthrough is **not passed**. It now reaches the later image import sequence and stops waiting for its import status. The remaining image, gallery, explicit collection-template, feed and later recovery assertions still need reconciliation. The bookmark collection reader remains an explicit folder-template surface, not a mode inferred from a folder name. Do not restore an implicit folder-name sidebar to satisfy this fixture, and do not use focused results as evidence for the remaining walkthrough or installed Mac workflows.
