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
    import { createFolderViewPack } from '${root}/src/local-vault/folder-view';
    import { requireBuiltinTemplate } from '${root}/src/lib/presentation/templates';
    import '${root}/src/local-vault/style.css';
    const template = requireBuiltinTemplate("texttext.note");
    const planning = createFolderViewPack("Research/Planning", template);
    const planningDesign = openPack(planning.bytes, planning.path, "e".repeat(64)).file;
    const documentSnapshot = emptyDocumentSnapshot({ id:template.id, version:template.version });
    documentSnapshot.content.title = 'Original page';
    documentSnapshot.content.body = 'Durable introduction';
    let file = openPack(newItemPack(documentSnapshot, { template }), "Original.textpack", "d".repeat(64)).file;
    file.markdown = replacePackIdentity(file.markdown, "item-page");
    window.submissions = [];
    const params = new URL(window.location.href).searchParams;
    const shared = params.has('shared');
    const linked = shared || params.has('item') || params.has('folder');
    if (shared) file = { ...file, path: "Research/Folder page item-page.textpack" };
    setVaultTransport(async (method, params) => {
      const promoted = file.path.includes("/");
      if (method === "list") return { root: linked ? "vault:fixture" : "/fixture", name: "Fixture", localOnly: !linked, fullAccess: !shared, canCreateContent: !shared, items: [
        { path:file.path, itemId:"item-page", title:"Original page", metadataRevision:file.hash },
        ...(promoted ? [
          { path:"Research/Meeting.textpack", itemId:"item-meeting", title:"Meeting" },
          { path:planningDesign.path, itemId:"item-design", title:"Folder view", metadataRevision:planningDesign.hash }
        ] : [])
      ], folders: promoted ? ["Research/Archive", "Research/Archive/Empty", "Research/Planning", "Research/Planning/Drafts"] : linked ? [] : ["Archive"],
        folderIdentities: promoted ? [{ itemId: "folder-stable-empty", relativePath:"Research/Archive/Empty" }] : [] };
      if (method === "workspaceAccess") return {
        isOwner:!shared,fullAccess:!shared,canEditContent:!shared,canComment:!shared,canManageShares:!shared,
        grants:shared ? [
          ...["item-page", "item-meeting"].map(scopeKey => ({ scopeType:"item", scopeKey, role:"viewer" })),
          ...["Research/Archive", "Research/Planning"].map(scopeKey => ({ scopeType:"folder", scopeKey, role:"viewer" }))
        ] : []
      };
      if (method === "connection") return { available:false, connected:false };
      if (method === "folderViews") return { files:params.folder === "Research/Planning" ? [planningDesign] : [] };
      if (method === "preview") return params.path === file.path ? { title:"Original page", document:documentSnapshot, path:file.path, hash:file.hash }
        : { title:"Meeting", excerpt:"Meeting notes", path:params.path };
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
  const grid = page.getByRole("region", { name: "Documents" });
  const expected = ["Open folder Archive", "Meeting Research Open →", "Open folder Planning"];
  for (const view of ["List", "Cards"]) {
    await grid.getByRole("button", { name: view, exact: true }).click();
    assert.deepEqual(await grid.locator("[data-layout] > button").evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label"))), expected);
  }
  assert.equal(await page.getByRole("region", { name: "Child folders" }).count(), 0);
  assert.equal(await grid.getByRole("button", { name: "Open folder Empty" }).count(), 0);
  await grid.getByRole("button", { name: "Open folder Archive" }).click();
  await grid.getByRole("button", { name: "Open folder Empty" }).waitFor();
  assert.equal(await grid.getByText("This folder has no documents yet.").count(), 0);
  await grid.getByRole("button", { name: "Open folder Empty" }).click();
  await grid.getByText("This folder has no documents yet.").waitFor();
  await tree.locator("summary").filter({ hasText: "Research" }).click();
  await grid.getByRole("button", { name: "Open folder Planning" }).click();
  const specialist = page.getByRole("region", { name: "Child folders" });
  await specialist.getByRole("button", { name: "Drafts" }).waitFor();
  assert.equal(await grid.getByText("Folder view", { exact: true }).count(), 0);
  assert.equal(await grid.getByRole("button", { name: "Open folder Drafts" }).count(), 0);
  await tree.locator("summary").filter({ hasText: "Research" }).click();
  await page.getByRole("button", { name: "Open folder page" }).click();
  await page.getByText("Durable introduction", { exact: true }).waitFor();
  assert.equal(await tree.locator('summary[aria-current="page"]').innerText(), "Research");

  const native = await browser.newPage();
  await native.goto("file://" + path.join(directory, "index.html"));
  const nativeGrid = native.getByRole("region", { name: "Documents" });
  await nativeGrid.getByRole("button", { name: "Open folder Archive" }).waitFor();
  await nativeGrid.getByRole("button", { name: "Original page Workspace Open →" }).waitFor();

  const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await narrow.goto("file://" + path.join(directory, "index.html") + "?shared#folder=Research");
  const narrowGrid = narrow.getByRole("region", { name: "Documents" });
  await narrowGrid.getByRole("button", { name: "Open folder Archive" }).waitFor();
  await narrowGrid.getByRole("button", { name: "Meeting Research Open →" }).waitFor();
  for (const colorScheme of ["light", "dark"]) {
    await narrow.emulateMedia({ colorScheme });
    await narrowGrid.getByRole("button", { name: "Cards", exact: true }).click();
    assert.equal(await narrowGrid.evaluate(grid => grid.scrollWidth <= grid.clientWidth), true);
    await narrowGrid.getByRole("button", { name: "List", exact: true }).click();
    assert.equal(await narrowGrid.evaluate(grid => grid.scrollWidth <= grid.clientWidth), true);
  }
  await narrowGrid.getByRole("button", { name: "Open folder Archive" }).click();
  await narrowGrid.getByRole("button", { name: "Open folder Empty" }).waitFor();
  await narrow.goto("file://" + path.join(directory, "index.html") + "?shared&folder=folder-stable-empty#folder=Research");
  await narrow.getByRole("heading", { name: "Research/Archive/Empty", exact: true }).waitFor();
  assert.equal(await narrowGrid.getByRole("button", { name: /^Open folder/ }).count(), 0);
  await narrow.goto("file://" + path.join(directory, "index.html") + "?shared&folder=folder-revoked#folder=Research");
  await narrow.getByRole("alert").filter({ hasText: "This folder is unavailable" }).waitFor();
  console.log("Page promotion keeps one introduction. List and Cards share folder and document ordering. Stable folder links open authorized empty folders.");
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
