# Workspace browser walkthrough

The isolated Chromium `--shell-only` run of `src/local-vault/__tests__/verify-browser.mjs` passed on December 1. It exercises the existing walkthrough through navigation, local editing and concurrent writes, assistant target changes after rename, saved-template creation, and reopening persisted content. It uses the locally built workspace UI and a synthetic native bridge, not the installed signed Mac app.

The isolated saved-label run passed remount caching and invalidation after an external edit. The cold-folder preview run also passed: loading placeholders, failed preview and automatic refresh recovery. It enters Notes explicitly because Workspace home no longer flattens descendant files.

The fixture now expects Workspace home and supplies valid hexadecimal template revisions, matching the guarded template import contract. Link capture must not introduce the retired Bookmark filters sidebar.

The isolated `--capture-reading-only` run also passed. A saved link opens as an ordinary document. The test edits its annotation, returns to Read, creates a cited highlight, reopens it through the containing folder and checks the retained note and quote. It also verifies that a clean externally deleted document closes, while a dirty externally deleted document saves its pending writing as a separate copy. Both network-attempt counters remained empty.

The isolated `--image-import-only` run passed. A single image opens its lightbox directly, with the original GIF bytes preserved and a valid PNG preview. The test checks image dimensions, explicit folder-design preview and cancel, and synthetic drop and paste imports. These synthetic browser events do not prove physical Finder drag and drop.

The isolated `--folder-workspace-only` run passed the preceding checks plus bounded pagination inside Large, saved folder-design preview/commit and unchanged member content, navigation and narrow light/dark layout checks. The fixture enters Large before checking its pages; Workspace home is not a flattened descendant inventory.

The unrestricted walkthrough is **not passed**. Explicitly choosing the bookmark-library design now reaches its saved-bookmark list. The next step fails when the old search-shortcut sequence expects a visible searchbox immediately after saving that design. The remaining collection, gallery, feed and later recovery assertions still need reconciliation. Do not restore implicit folder-name behavior to satisfy this fixture, and do not use focused results as evidence for the remaining walkthrough or installed Mac workflows.
