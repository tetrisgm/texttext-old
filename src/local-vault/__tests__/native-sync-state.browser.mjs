import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "texttext-native-sync-state-"));
let browser;
try {
  await symlink(path.join(process.cwd(), "node_modules"), path.join(directory, "node_modules"));
  const entry = path.join(directory, "entry.tsx");
  await writeFile(entry, `
    import { createRoot } from "react-dom/client";
    import { NativeConnection } from "${process.cwd()}/src/local-vault/NativeConnection";
    import { setVaultTransport } from "${process.cwd()}/src/local-vault/bridge";
    const state = { connected: true, available: true, onlineReady: true, mirrorPending: true };
    const root = createRoot(document.getElementById("root"));
    window.reviewed = [];
    window.sync = next => window.dispatchEvent(new CustomEvent("texttext:vault-sync-status", { detail: { ...state, ...next } }));
    setVaultTransport(async method => {
      if (method === "connection") return state;
      if (method === "accountRead") return { name: "Fixture owner", identities: [] };
      if (method === "workspacesList") return { currentId: "fixture", workspaces: [] };
      throw Error(method);
    });
    window.renderEditor = editorState => root.render(<NativeConnection root="/isolated-workspace" editorState={editorState} editorPath="Notes/Editor.textpack" onReview={path => window.reviewed.push(path)} />);
    window.renderEditor(undefined);
  `);
  await buildLocalVault({ entry, output: directory });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", error => console.error(error.message));
  await page.route("https://sync.test/**", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://sync.test/");
  await page.addScriptTag({ content: await readFile(path.join(directory, "app.js"), "utf8") });
  const account = page.getByRole("region", { name: "TextText account" });
  await account.getByText("Saving").waitFor();
  await page.evaluate(() => window.sync({ mirrorPending: false }));
  await account.getByText("Saved").waitFor();
  await page.evaluate(() => window.renderEditor("Saving"));
  await account.getByText("Saving", { exact: true }).waitFor();
  await page.evaluate(() => window.renderEditor("Sync needs attention"));
  await account.getByText("Sync needs attention", { exact: true }).click();
  await account.getByRole("button", { name: "Review Notes/Editor.textpack", exact: true }).waitFor();
  await account.getByRole("button", { name: /Fixture owner/ }).click();
  await page.evaluate(() => window.renderEditor("Saved"));
  await account.getByText("Saved", { exact: true }).waitFor();
  await page.evaluate(() => window.sync({ hasConflicts: true, attentionPaths: ["Notes/Project.textpack"] }));
  await account.getByText("Sync needs attention").click();
  await account.getByRole("button", { name: "Review Notes/Project.textpack", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.reviewed), ["Notes/Project.textpack"]);
  await page.evaluate(() => {
    window.renderEditor("Sync needs attention");
    window.sync({ hasConflicts: true, attentionPaths: ["Notes/Editor.textpack", ...Array.from({ length: 50 }, (_, index) => "Notes/Conflict " + index + ".textpack")] });
  });
  const preview = account.getByRole("list", { name: "Files needing attention" });
  await preview.getByRole("button", { name: "Review Notes/Editor.textpack", exact: true }).waitFor();
  assert.equal(await preview.getByRole("button").count(), 3, "The account menu previews a bounded list instead of the entire recovery queue");
  await account.getByText("More files need review. Open Review saved work to see them.", { exact: true }).waitFor();
  await account.getByRole("button", { name: "Review saved work", exact: true }).click();
  assert.equal(await page.evaluate(() => window.reviewed.at(-1)), undefined, "The complete review remains available without filtering to a preview path");
  await preview.getByRole("button", { name: "Review Notes/Editor.textpack", exact: true }).click();
  assert.equal(await page.evaluate(() => window.reviewed.at(-1)), "Notes/Editor.textpack", "The active editor keeps first priority");
  await page.evaluate(() => window.sync({ authenticationRequired: true, attentionPaths: ["Notes/Project.textpack"] }));
  await account.getByRole("button", { name: "Sign in again" }).waitFor();
  assert.equal(await account.getByRole("button", { name: "Review Notes/Project.textpack" }).count(), 0);
  assert.equal(await preview.count(), 0, "Authentication takes priority over conflict previews");
  console.log("PASS native mirror status, bounded item-specific review, full recovery access and authentication priority");
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
