# Workspace browser walkthrough

The isolated Chromium `--shell-only` run of `src/local-vault/__tests__/verify-browser.mjs` passed on December 1. It exercises the existing walkthrough through navigation, local editing and concurrent writes, assistant target changes after rename, saved-template creation, and reopening persisted content. It uses the locally built workspace UI and a synthetic native bridge, not the installed signed Mac app.

The isolated saved-label run passed remount caching and invalidation after an external edit. The cold-folder preview run also passed: loading placeholders, failed preview and automatic refresh recovery. It enters Notes explicitly because Workspace home no longer flattens descendant files.

The fixture now expects Workspace home and supplies valid hexadecimal template revisions, matching the guarded template import contract. Link capture must not introduce the retired Bookmark filters sidebar.

The isolated `--capture-reading-only` run also passed. A saved link opens as an ordinary document. The test edits its annotation, returns to Read, creates a cited highlight, reopens it through the containing folder and checks the retained note and quote. It also verifies that a clean externally deleted document closes, while a dirty externally deleted document saves its pending writing as a separate copy. Both network-attempt counters remained empty.

The isolated `--image-import-only` run passed. A single image opens its lightbox directly, with the original GIF bytes preserved and a valid PNG preview. The test checks image dimensions, explicit folder-design preview and cancel, and synthetic drop and paste imports. These synthetic browser events do not prove physical Finder drag and drop.

The isolated `--folder-workspace-only` run passed the preceding checks plus bounded pagination inside Large, saved folder-design preview/commit and unchanged member content, navigation and narrow light/dark layout checks. The fixture enters Large before checking its pages; Workspace home is not a flattened descendant inventory.

The isolated `--bookmark-library-only` run passed after explicitly selecting and keeping the bookmark-library design and leaving design editing with Done. It covers search and its shortcut, cited highlights, private per-account read status, favorites, tags, summaries, filters, light/dark rendering and reader pagination. The native bridge fixture supplies stable item IDs and account/workspace scope for personal reading; its read-status state is separate from document bytes. The test verifies that marking read does not add `texttextBookmarkReadAt` to shared content. The existing `--bookmark-conflict-only` regression also passed with this fixture.

The isolated `--bookmark-workflow-only` run passed the complete bookmark section. Inline Add link remains part of the explicitly chosen collection design; Cmd-K Save bookmark and B use the common capture dialog. Clipboard capture, invalid-address rejection without a new file, normalized link saving, synthetic link drop, and the narrow reader/back transition passed. This is a one-account synthetic bridge fixture; it does not establish cross-account authorization.

The isolated `--publication-workflow-only` run passed the preceding sections and the publication workflow. It explicitly selects Publication and the article default, then uses the ordinary New note action. Story filtering, author and subtitle rendering, editing and formatting, image caption/alt/placement persistence, and return navigation passed.

The runs used local `mac/build/LocalVault/app.js` SHA-256 `02d03c829eb3eb93981569e10b149b5d73f9a769d356520b8ea6358b2eecadf6`. This identifies the local UI payload; these checks are not evidence of a newly signed installation or a later hosted release.

The isolated `--gallery-workflow-only` run passed on the newly rebuilt UI, SHA-256 `7cf24ca10f25fbc3dfb110280c7c53a05e6701205be70e51c72946595b2f8c81`. It chooses the image-library design explicitly and opens image capture through shared actions. Grid search and tags, uncropped image ratios, light/dark and narrow layouts, viewer navigation, metadata changes, and preservation of original asset bytes passed.

A real spacing defect was corrected: the old global overview section margin added 32 pixels to every folder presentation. Removing that margin and using 12-pixel gallery top padding reduced the observed header-to-grid gap from 98 to 54 pixels. Both color modes were visually inspected. The complete preceding shell, capture, bookmark and publication sections passed again in this run.

The unrestricted walkthrough is **not passed**. It now reaches a later gallery assertion that still expects Add images to be the first command, instead of the common New note action. The remaining gallery, feed and recovery assertions still need reconciliation. Do not restore implicit folder-name behavior to satisfy this fixture, and do not use focused results as evidence for the remaining walkthrough or installed Mac workflows.
