import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "texttext-feed-children-"));
let browser;
try {
  const root = process.cwd();
  await symlink(path.join(root, "node_modules"), path.join(dir, "node_modules"));
  await writeFile(path.join(dir, "entry.tsx"), `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {FeedSubscriptionReader} from "${root}/src/local-vault/VaultFeeds";
    import {setVaultTransport} from "${root}/src/local-vault/bridge";
    window.calls = [];
    let entries = [{ itemId: "stable-article", relativePath: "Moved/Article.textpack", title: "Publisher article", kept: false }];
    setVaultTransport(async (method, params) => {
      window.calls.push([method, params]);
      if (method === "feedChildren") return { entries: entries.map(entry => ({ ...entry })) };
      if (params.itemId !== "stable-article") throw new Error("Unexpected article ID");
      if (method === "feedKeep") { entries[0].kept = true; return { status: "kept" }; }
      if (method === "feedDismiss") { entries = []; return { status: "dismissed" }; }
      throw new Error(method);
    });
    createRoot(document.getElementById("root")).render(
      <FeedSubscriptionReader subscription={{ title: "Publisher", feedURL: "https://publisher.example/rss" }}
        subscriptionId="source-file" canRead canKeep onOpenEntry={id => window.opened = id} onChanged={() => {}} />
    );
  `);
  await buildLocalVault({ entry: path.join(dir, "entry.tsx"), output: dir });
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route("https://feeds.test/", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://feeds.test/");
  await page.addScriptTag({ content: await readFile(path.join(dir, "app.js"), "utf8") });
  const reader = page.getByRole("region", { name: "Publisher feed" });
  await reader.getByRole("button", { name: "Publisher article" }).click();
  assert.equal(await page.evaluate(() => window.opened), "stable-article");
  await reader.getByRole("button", { name: "Keep", exact: true }).click();
  await reader.getByRole("button", { name: "Kept", exact: true }).waitFor();
  await reader.getByRole("button", { name: "Refresh list" }).click();
  await page.waitForFunction(() => window.calls.filter(([method]) => method === "feedChildren").length === 2);
  assert.equal(await reader.getByRole("button", { name: "Kept", exact: true }).isDisabled(), true);
  await reader.getByRole("button", { name: "Dismiss" }).click();
  await reader.getByText("New articles will appear here", { exact: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls),
    [["feedChildren", { subscriptionId: "source-file" }],
      ["feedKeep", { subscriptionId: "source-file", itemId: "stable-article" }],
      ["feedChildren", { subscriptionId: "source-file" }],
      ["feedDismiss", { subscriptionId: "source-file", itemId: "stable-article" }]]);
  console.log("Native-layout headless browser opened, kept, refreshed and dismissed the same ordinary feed article ID.");
} finally {
  await browser?.close();
  await rm(dir, { recursive: true, force: true });
}
