import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const actionBarSource = readFileSync(
  new URL("../../PostActionBar.tsx", import.meta.url),
  "utf8",
);
const folderSource = readFileSync(
  new URL("../../FolderPage.tsx", import.meta.url),
  "utf8",
);
const composerSource = readFileSync(
  new URL("../UniversalItemComposer.tsx", import.meta.url),
  "utf8",
);
const generatedTemplateSource = readFileSync(
  new URL(
    "../../../lib/presentation/generated-builtin-templates.ts",
    import.meta.url,
  ),
  "utf8",
);
const rendererSource = readFileSync(
  new URL("../../document/DocumentRenderer.tsx", import.meta.url),
  "utf8",
);
const rootPageSource = readFileSync(new URL("../WorkspaceRootPages.tsx", import.meta.url), "utf8");
const shellSource = [
  "../../PostWorkspaceShell.tsx",
  "../WorkspaceSidebarChrome.tsx",
  "../WorkspaceRootPages.tsx",
  "../WorkspaceSpecialPages.tsx",
  "../WorkspaceItemViews.tsx",
  // The editor moved into its own module so it can be loaded on demand;
  // these contracts follow it.
  "../WorkspaceItemEditor.tsx",
  // Presence moved into the participant row on the action bar; the optimistic
  // exclusion follows it.
  "../ParticipantsRow.tsx",
  "../../../lib/workspace/local-view.ts",
  "../../../lib/workspace/draft-sessions.ts",
]
  .map((p) => readFileSync(new URL(p, import.meta.url), "utf8"))
  .join("\n");
// The workspace list row moved out of the shell monolith.
const rowSource = readFileSync(
  new URL("../WorkspacePostOption.tsx", import.meta.url),
  "utf8",
);
const viewModeSource = readFileSync(
  new URL("../WorkspaceViewModeControl.tsx", import.meta.url),
  "utf8",
);
const broadsheetStyles = readFileSync(
  new URL("../../../styles/broadsheet.css", import.meta.url),
  "utf8",
);
const spatialCardSource = readFileSync(
  new URL("../spatial-card.ts", import.meta.url),
  "utf8",
);

describe("batch 4 workspace UI contract", () => {
  it("offers a dismissible writing starter and the welcome guide to new workspace owners", () => {
    expect(rootPageSource).toContain('canManageItems && showStartHere && !hasPersonalItems');
    const startHere = rootPageSource.match(/<section className="workspace-start-here"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(startHere).toContain('aria-label="Start here"');
    expect(startHere).toContain("onClick={openFirstNote}");
    expect(startHere).toContain("Write a note");
    expect(startHere).toContain("Create a notes folder");
    expect(startHere).toContain("onOpenPost(welcomePost.id)");
    expect(startHere).toContain('aria-label="Dismiss Start here" onClick={dismissStartHere}');
    expect(rootPageSource).toContain("texttext:start-here:");
  });

  it("keeps reader prose selectable instead of starting marquee selection", () => {
    expect(shellSource).toContain(
      ".reader, .reader-prose, [data-static-prose]",
    );
  });

  it("uses anchored reader comments without mounting the retired sheet", () => {
    expect(shellSource).toContain("<ReaderComments");
    expect(shellSource).toContain(
      "usePresence(postId && !isOptimisticPostId(postId) ? postId : null)",
    );
    expect(shellSource).toContain("post.id && !optimistic && document");
    expect(actionBarSource).not.toContain("CommentsDialog");
    expect(actionBarSource).not.toContain("post-comments-button");
  });

  it("gives the editor the item's real revision, not the pool list's missing one", () => {
    // The pool payload omits revision; the body fetch has it. An undefined
    // revision keyed the Yjs baseline on 0, silenced the provider's baseline
    // check, and made every inline AI action fail as "not saved yet".
    expect(shellSource).toContain(
      "{ document: cached.document, revision: cached.revision }",
    );
    expect(shellSource).toContain("Body and revision travel together.");
    expect(shellSource).toMatch(/const post = \{[\s\S]*?document,\s*revision,\s*\}/);
  });

  it("keeps bookmark recapture edit-only and exposes only Reader and Full views", () => {
    expect(actionBarSource).toMatch(
      /canManagePost\s*&&\s*props\.mode === "edit"[\s\S]*?<BookmarkRecaptureControl/,
    );
    expect(actionBarSource).toMatch(/>\s*Reader\s*</);
    expect(actionBarSource).toMatch(/>\s*Full\s*</);
    expect(actionBarSource).not.toContain("Show full capture");
    expect(actionBarSource).not.toContain("post-bookmark-original-button");
    expect(generatedTemplateSource).toContain(
      '"href": "content.fields.sourceUrl"',
    );
    expect(rendererSource).toContain("href && isSafeLinkHref(href)");
  });

  it("keeps search available in the news header, folders, and items", () => {
    expect(shellSource).toContain('className="artifact-search"');
    expect(folderSource).toContain("<WorkspaceActionSearch");
    expect(actionBarSource).toContain("<WorkspaceActionSearch");
    expect(shellSource).toContain("<ReaderFindHighlights query={findQuery}");
  });

  it("names the image-led grid Cards and uses the shared document collection renderer", () => {
    expect(viewModeSource).toContain('grid: "Cards"');
    expect(folderSource).toContain("<FolderCollectionItem");
    expect(folderSource).toContain(
      "className={`universal-item-collection is-${viewMode}`}",
    );
    expect(folderSource).toContain('folder.mode !== "blog"');
    expect(broadsheetStyles).toContain(".blog-folder-feed-item");
    expect(broadsheetStyles).toContain(".blog-folder-feed-cover");
    expect(rowSource).toContain("onPointerMove={updateSpatialCardTilt}");
    expect(broadsheetStyles).toContain(
      ".workspace-recent.is-view-grid .workspace-item-option",
    );
    expect(broadsheetStyles).toContain("perspective: 1800px");
    expect(broadsheetStyles).toContain("rotateX(var(--card-rx))");
    expect(broadsheetStyles).toContain("translate3d(0, -3px, 0)");
    expect(broadsheetStyles).toContain(
      ".workspace-recent.is-view-grid .workspace-item-option.is-spatial-hover",
    );
    expect(broadsheetStyles).not.toContain(
      ".workspace-item-option:hover {\n    transform: none;",
    );
    expect(spatialCardSource).toContain(
      'card.classList.add("is-spatial-hover")',
    );
    expect(spatialCardSource).toContain("requestAnimationFrame");
    expect(spatialCardSource).toContain("new WeakMap");
    expect(spatialCardSource).toContain("card.getBoundingClientRect()");
    expect(spatialCardSource).toContain('event.pointerType === "touch"');
    expect(spatialCardSource).not.toContain(
      'event.pointerType !== "mouse"',
    );
  });

  it("reuses the universal item composer in folders and personal Home", () => {
    // Home no longer carries a capture row: the Library page is the list and
    // nothing else (owner, 2026-09-04). Creating from anywhere still goes
    // through this one composer, in the folder that will hold the item.
    expect(composerSource).toContain("export function UniversalItemComposer");
    expect(folderSource).toContain("<UniversalItemComposer");
    expect(shellSource).toContain("<UniversalItemComposer");
    expect(shellSource).not.toContain('className="workspace-root-create"');
  });

  it("keeps the library collection-first and embeds the destination in the capture row", () => {
    // The "Library" heading went with the capture row: the page announces
    // itself well enough through the sidebar and the filters.
    expect(shellSource).not.toContain('id="workspace-root-title">Library</h1>');
    // A library view choice belongs to the viewer, not every collaborator.
    expect(shellSource).toContain("useWorkspaceViewMode(");
    expect(shellSource).toContain("`library:${pool.blog.handle}`");
    expect(shellSource).not.toContain("updateBlogAction({ homeLayout }, pool.blog.handle)");
    expect(shellSource).toContain(">Folders</p>");
    expect(shellSource).toContain('aria-label="Filter library items"');
    expect(shellSource).toContain('className="workspace-library-toolbar"');
    expect(shellSource).toContain("{itemCounts[value]}");
    expect(shellSource).toMatch(
      /workspace-library-toolbar[\s\S]*?workspace-library-filters[\s\S]*?workspace-library-controls/,
    );
    // Creating is one action: the capture row has no destination or look
    // control to answer before you can type.
    expect(shellSource).not.toContain("workspace-root-create-destination");
    expect(shellSource).not.toContain('aria-label="Choose a folder"');
    expect(folderSource).not.toContain('aria-label="Choose a look"');
    expect(folderSource).toContain("`folder:v3:${folder.id}`");
    expect(folderSource).toContain('className="post-folder-page-count"');
    // The Items count excludes imported articles shown in the separate News view.
    expect(folderSource).toMatch(/\{personalItems\.length\} \{personalItems\.length/);
    expect(folderSource).toContain('aria-label="Folder content"');
    expect(broadsheetStyles).toContain(
      "Home and folder cards use one collection shell.",
    );
  });
});
