import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "texttext-personal-reading-"));
let browser;
try {
  const root = process.cwd();
  await symlink(path.join(root, "node_modules"), path.join(dir, "node_modules"));
  await writeFile(path.join(dir, "entry.tsx"), `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { VaultBookmarkLibrary } from "${root}/src/local-vault/VaultBookmarkLibrary";
    import { VaultDocumentGrid } from "${root}/src/local-vault/VaultDocumentGrid";
    import { FeedSubscriptionReader } from "${root}/src/local-vault/VaultFeeds";
    import { setVaultTransport } from "${root}/src/local-vault/bridge";
    import { PersonalReadingScope } from "${root}/src/local-vault/personal-reading";
    import { emptyDocumentSnapshot } from "${root}/src/lib/documents/model";
    import { getBuiltinTemplate } from "${root}/src/lib/presentation/templates";
    import { FOLDER_PRESETS } from "${root}/src/local-vault/folder-presets";

    const name = "Saved shared article", itemId = "same-id", oldPath = "Reader/Shared.textpack";
    let viewer = "first", filePath = oldPath, mode = "bookmark";
    const state = new Map([["first", new Set()], ["second", new Set()]]);
    const template = getBuiltinTemplate("texttext.bookmark");
    const snapshot = emptyDocumentSnapshot({ id: template.id, version: template.version });
    snapshot.content.title = name;
    snapshot.content.body = "An ordinary shared saved page.";
    snapshot.content.fields = { sourceUrl: "https://example.com/source", texttextBookmarkReadAt: "2026-10-03T00:00:00Z" };
    const preview = { document: snapshot, title: name, sourceURL: snapshot.content.fields.sourceUrl, excerpt: snapshot.content.body };
    window.calls = [];
    setVaultTransport(async (method, params) => {
      window.calls.push([viewer, method, params]);
      if (method === "personalReadList") return { readIds: params.itemIds.filter(id => state.get(viewer).has(id)) };
      if (method === "personalReadSet") {
        if (params.isRead) state.get(viewer).add(params.itemId);
        else state.get(viewer).delete(params.itemId);
        return { isRead: params.isRead };
      }
      if (method === "feedChildren") return { entries: [{ itemId, title: name, relativePath: filePath, kept: true }] };
      if (method === "preview") return preview;
      if (method === "read") return { path: filePath, hash: "same-hash", markdown: '---\\ntextTextId: "same-id"\\n---\\nAn ordinary shared saved page.', documentJSON: JSON.stringify(snapshot), templateJSON: JSON.stringify(template) };
      throw new Error(method);
    });
    const app = createRoot(document.getElementById("root"));
    function render() {
      const item = { path: filePath, itemId, title: name, canEditContent: false };
      const folder = filePath.split("/")[0];
      app.render(<PersonalReadingScope.Provider value={viewer + ":workspace"}>{
        mode === "bookmark" ? <VaultBookmarkLibrary folder={folder} items={[item]} previews={{ [filePath]: preview }}
          busy={false} previewOnly={false} readOnly onOpen={() => {}} />
          : mode === "feed" ? <FeedSubscriptionReader subscription={{ title: "Publisher", feedURL: "https://example.com/feed" }}
              subscriptionId="publisher-file" canRead canKeep={false} onOpenEntry={() => {}} onChanged={() => {}} />
          : <VaultDocumentGrid folder={folder} listing={{ root:"fixture", items:[item] }}
              busy={false} readOnly folderTemplate={FOLDER_PRESETS.find(look => look.id === "texttext.folder-feed-reader")} onOpen={() => {}} />
      }</PersonalReadingScope.Provider>);
    }
    window.choose = (nextViewer, nextMode, path = oldPath) => { viewer = nextViewer; mode = nextMode; filePath = path; render(); };
    render();
  `);
  await buildLocalVault({ entry: path.join(dir, "entry.tsx"), output: dir });
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route("https://reading.test/", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://reading.test/");
  await page.addScriptTag({ content: await readFile(path.join(dir, "app.js"), "utf8") });
  const button = name => page.getByRole("button", { name, exact: true });
  await page.getByText("An ordinary shared saved page.", { exact: true }).first().waitFor();
  await page.getByLabel("Bookmark details", { exact: true }).click();
  await button("Mark read").click();
  await button("Mark unread").waitFor();
  await page.evaluate(() => window.choose("second", "feed"));
  await button("Mark read").click();
  await button("Mark unread").waitFor();
  await page.evaluate(() => window.choose("first", "list", "Moved/Shared.textpack"));
  await button("Mark unread").click();
  await button("Mark read").waitFor();
  await page.evaluate(() => window.choose("second", "feed", "Moved/Shared.textpack"));
  await button("Mark unread").waitFor();
  const writes = await page.evaluate(() => window.calls.filter(([, method]) => method === "personalReadSet" || method === "write"));
  assert.deepEqual(writes, [["first", "personalReadSet", { itemId: "same-id", isRead: true }],
    ["second", "personalReadSet", { itemId: "same-id", isRead: true }],
    ["first", "personalReadSet", { itemId: "same-id", isRead: false }]]);
  console.log("Two viewers independently mark the same stable ID in bookmarks, source reader, and portable list with no file writes.");
} finally {
  await browser?.close();
  await rm(dir, { recursive: true, force: true });
}
