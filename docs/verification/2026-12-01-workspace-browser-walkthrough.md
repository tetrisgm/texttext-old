# Workspace browser walkthrough

The isolated Chromium `--shell-only` run of `src/local-vault/__tests__/verify-browser.mjs` passed on December 1. It exercises the existing walkthrough through navigation, local editing and concurrent writes, assistant target changes after rename, saved-template creation, and reopening persisted content. It uses the locally built workspace UI and a synthetic native bridge, not the installed signed Mac app.

The isolated saved-label run passed remount caching and invalidation after an external edit. The cold-folder preview run also passed: loading placeholders, failed preview and automatic refresh recovery. It enters Notes explicitly because Workspace home no longer flattens descendant files.

The fixture now expects Workspace home and supplies valid hexadecimal template revisions, matching the guarded template import contract. Link capture must not introduce the retired Bookmark filters sidebar.

The unrestricted walkthrough is **not passed**. It reached the later capture sequence and stopped because that sequence still targets `Bookmark reader` and its old details control. That section needs conversion to the ordinary document reader and current editing controls. Do not restore the retired sidebar to satisfy this fixture, and do not use the focused shell result as evidence for the remaining capture, gallery, feed, or installed Mac workflows.
