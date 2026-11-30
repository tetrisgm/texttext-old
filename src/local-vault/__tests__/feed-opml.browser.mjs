import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "texttext-feed-opml-"));
const payload = '<opml><body><outline xmlUrl="https://publisher.example/rss"/></body></opml>';
let browser;
try {
  const root = process.cwd();
  await symlink(path.join(root, "node_modules"), path.join(dir, "node_modules"));
  await writeFile(path.join(dir, "entry.tsx"), `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {FeedSubscribeDialog} from "${root}/src/local-vault/VaultFeeds";
    import {setVaultTransport} from "${root}/src/local-vault/bridge";
    import {createWebVaultTransport} from "${root}/src/local-vault/web-transport";
    setVaultTransport(createWebVaultTransport("workspace").request);
    window.refreshes = 0;
    createRoot(document.getElementById("root")).render(
      <main className="vault-app"><FeedSubscribeDialog folder="Topics" folders={["Topics", "Topics/Feeds"]}
        canManageOpml={location.search !== "?editor"} onImported={() => window.refreshes++}
        onClose={() => {}} onSaved={() => {}} /></main>
    );
  `);
  await buildLocalVault({ entry: path.join(dir, "entry.tsx"), output: dir });
  browser = await chromium.launch();
  const page = await browser.newPage({ acceptDownloads: true });
  await page.route(/https:\/\/feeds\.test\/(\?editor)?$/, route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  let imports = 0;
  await page.route("https://feeds.test/api/vault/workspace/feeds/opml", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { opml: payload } });
    assert.deepEqual(route.request().postDataJSON(), { folder: "Topics/Feeds", opml: payload });
    imports++;
    return route.fulfill({ json: {
      results: [{ title: "Publisher", url: "https://publisher.example/rss", status: "added" },
                { title: "Unavailable", url: "https://unavailable.example/rss", status: "failed", detail: "Publisher unavailable" }], skipped: 1,
    } });
  });
  const app = await readFile(path.join(dir, "app.js"), "utf8");
  await page.goto("https://feeds.test/");
  await page.addScriptTag({ content: app });
  await page.getByText("Destination folder", { exact: true }).click();
  await page.getByLabel("Folder", { exact: true }).fill("Topics/Feeds");
  await page.locator('input[type="file"]').setInputFiles({
    name: "subscriptions.opml", mimeType: "text/x-opml", buffer: Buffer.from(payload),
  });
  await page.getByRole("status").getByText("1 added, 0 already subscribed, 1 failed, 1 skipped.").waitFor();
  await page.getByText("Unavailable. Publisher unavailable").waitFor();
  assert.equal(imports, 1);
  assert.equal(await page.evaluate(() => window.refreshes), 1);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export OPML" }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "TextText subscriptions.opml");
  assert.equal(await readFile(await download.path(), "utf8"), payload);
  await page.goto("https://feeds.test/?editor");
  await page.addScriptTag({ content: app });
  await page.getByRole("dialog", { name: "Subscribe to a feed" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Import OPML|Export OPML/ }).count(), 0);
  console.log("Feed dialog imported a foldered OPML file, reported partial results, downloaded the exact export, and hid owner actions from editors.");
} finally {
  await browser?.close();
  await rm(dir, { recursive: true, force: true });
}
