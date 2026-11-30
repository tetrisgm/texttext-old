import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "texttext-promotion-browser-"));
let browser;
try {
  const root = process.cwd();
  await symlink(path.join(root, "node_modules"), path.join(directory, "node_modules"));
  const entry = path.join(directory, "entry.tsx");
  await writeFile(entry, `
    import React from '${root}/node_modules/react/index.js';
    import { createRoot } from '${root}/node_modules/react-dom/client.js';
    import { VaultApp } from '${root}/src/local-vault/VaultApp';
    import { setVaultTransport } from '${root}/src/local-vault/bridge';
    import { emptyDocumentSnapshot } from '${root}/src/lib/documents/model';
    import { newItemPack } from '${root}/src/local-vault/new-item-pack';
    import { openPack, replacePackIdentity } from '${root}/src/local-vault/pack';
    import { requireBuiltinTemplate } from '${root}/src/lib/presentation/templates';
    import '${root}/src/local-vault/style.css';
    const template = requireBuiltinTemplate("texttext.note");
    const documentSnapshot = emptyDocumentSnapshot({ id:template.id, version:template.version });
    documentSnapshot.content.title = 'Original page';
    documentSnapshot.content.body = 'Durable introduction';
    let file = openPack(newItemPack(documentSnapshot, { template }), "Original.textpack", "d".repeat(64)).file;
    file.markdown = replacePackIdentity(file.markdown, "item-page");
    window.submissions = [];
    const linked = new URL(window.location.href).searchParams.has('item');
    setVaultTransport(async (method, params) => {
      if (method === "list") return { root: linked ? "vault:fixture" : "/fixture", name: "Fixture", localOnly: !linked, fullAccess: true, canCreateContent: true, items: [
        { path:file.path, itemId:"item-page", title:"Original page", metadataRevision:file.hash }
      ], folders: file.path.includes("/") ? ["Research"] : [] };
      if (method === "workspaceAccess") return {isOwner:true,fullAccess:true,canEditContent:true,canComment:true,canManageShares:true,grants:[]};
      if (method === "connection") return { available:false, connected:false };
      if (method === "folderViews") return { files:[] };
      if (method === "preview") return { title:"Original page", document:documentSnapshot, path:file.path, hash:file.hash };
      if (method === "read") { if (params.path !== file.path) throw Error("File moved"); return file; }
      if (method === "collaborationConfig") return null;
      if (method === "promotePage") {
        window.submissions.push(params);
        if (window.submissions.length === 1) throw Error("Reply lost. Try again.");
        file = { ...file, path: params.folder + "/Folder page item-page.textpack" };
        return { status:"moved", revision:file.hash, relativePath:file.path, itemId:"item-page" };
      }
      throw Error(method);
    });
    createRoot(document.getElementById("root")).render(<VaultApp allowFolderPicker={!linked} />);
  `);
  await buildLocalVault({ entry, output: directory });
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto("file://" + path.join(directory, "index.html") + "?item=item-page");
  const tree = page.getByRole("navigation", { name: "Folders" });
  await page.getByText("Durable introduction", { exact: true }).waitFor();
  await page.locator('summary[aria-label="File actions"]').click();
  await page.getByRole("button", { name: "Turn into folder" }).click();
  const form = page.getByRole("form", { name: "Turn into folder" });
  await form.getByLabel("Folder name").fill("Research");
  const submit = form.getByRole("button", { name: "Create folder from page" });
  await submit.click();
  await page.getByRole("alert").filter({ hasText: "Reply lost" }).waitFor();
  await submit.click();
  await page.getByRole("heading", { name: "Research", exact: true }).waitFor();
  const commands = await page.evaluate(() => window.submissions);
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], commands[1]);
  assert.equal(commands[0].basePath, "Original.textpack");
  assert.equal(commands[0].baseRevision, "d".repeat(64));
  assert.equal(await tree.getByRole("button", { name: "Original page", exact: true }).count(), 0);
  await tree.locator("summary").filter({ hasText: "Research" }).waitFor();
  await page.getByRole("region", { name: "Folder page" }).getByText("Durable introduction", { exact: true }).waitFor();
  assert.equal(await page.getByText("Durable introduction", { exact: true }).count(), 1);
  await page.getByRole("button", { name: "Open folder page" }).click();
  await page.getByText("Durable introduction", { exact: true }).waitFor();
  assert.equal(await tree.locator('summary[aria-current="page"]').innerText(), "Research");
  console.log("Page promotion reuses the command after a lost reply and lists the original content once as a folder page.");
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
