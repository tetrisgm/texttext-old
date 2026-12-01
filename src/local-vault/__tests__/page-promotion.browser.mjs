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
    import { setVaultTransport, VaultError } from '${root}/src/local-vault/bridge';
    import { emptyDocumentSnapshot } from '${root}/src/lib/documents/model';
    import { newItemPack } from '${root}/src/local-vault/new-item-pack';
    import { openPack, replacePackIdentity } from '${root}/src/local-vault/pack';
    import { createFolderViewPack } from '${root}/src/local-vault/folder-view';
    import { requireBuiltinTemplate } from '${root}/src/lib/presentation/templates';
    import '${root}/src/local-vault/style.css';
    const template = requireBuiltinTemplate("texttext.note");
    const planning = createFolderViewPack("Research/Planning", template);
    const planningDesign = openPack(planning.bytes, planning.path, "e".repeat(64)).file;
    const sameTitle = new URL(window.location.href).searchParams.has("same-title");
    const documentSnapshot = emptyDocumentSnapshot({ id:template.id, version:template.version });
    documentSnapshot.content.title = sameTitle ? 'Research' : 'Original page';
    documentSnapshot.content.body = 'Durable introduction';
    let file = openPack(newItemPack(documentSnapshot, { template }), "Original.textpack", "d".repeat(64)).file;
    file.markdown = replacePackIdentity(file.markdown, "item-page");
    let child, introduction, unprojectedReads = 0;
    window.submissions = [];
    window.childCreations = [];
    window.introductionCreations = [];
    window.introductionWrites = [];
    window.missingIntroductionReads = 0;
    const params = new URL(window.location.href).searchParams;
    const shared = params.has('shared');
    const linked = shared || params.has('item') || params.has('folder');
    if (shared || params.has("preset") || sameTitle) file = { ...file, path: "Research/Folder page item-page.textpack" };
    setVaultTransport(async (method, params) => {
      const promoted = file.path.includes("/");
      if (method === "list") return { root: linked ? "vault:fixture" : "/fixture", name: "Fixture", localOnly: !linked, fullAccess: !shared, canCreateContent: !shared, items: [
        { path:file.path, itemId:"item-page", title:documentSnapshot.content.title, metadataRevision:file.hash },
        ...(promoted ? [
          { path:"Research/Meeting.textpack", itemId:"item-meeting", title:"Meeting" },
          { path:planningDesign.path, itemId:"item-design", title:"Folder view", metadataRevision:planningDesign.hash }
        ] : []), ...(child ? [{ path:child.path, itemId:"item-child", title:"New subpage", metadataRevision:child.hash }] : []),
        ...(introduction ? [{path:introduction.path,itemId:introduction.itemId,title:"Empty",metadataRevision:introduction.hash,canEditContent:!shared}] : [])
      ], folders: promoted ? ["Research/Archive", "Research/Archive/Empty", "Research/Planning", "Research/Planning/Drafts"] : linked ? [] : ["Archive"],
        folderIdentities: promoted ? [{ itemId: "folder-stable-empty", relativePath:"Research/Archive/Empty" },
          ...(sameTitle ? [{ itemId:"item-page", relativePath:"Research" }] : [])] : [] };
      if (method === "workspaceAccess") return {
        isOwner:!shared,fullAccess:!shared,canEditContent:!shared,canComment:!shared,canManageShares:!shared,
        grants:shared ? [
          ...["item-page", "item-meeting"].map(scopeKey => ({ scopeType:"item", scopeKey, role:"viewer" })),
          ...["Research/Archive", "Research/Planning"].map(scopeKey => ({ scopeType:"folder", scopeKey, role:"viewer" }))
        ] : []
      };
      if (method === "connection") return { available:false, connected:false };
      if (method === "recoveryList") return { entries:[], truncated:false };
      if (method === "localFolderIntroductionIdentity" && !linked && params.relativePath === "Archive") return { folderId:"local-archive-id" };
      if (method === "folderViews") return { files:params.folder === "Research/Planning" ? [planningDesign] : [] };
      if (method === "preview") return params.path === file.path ? { title:"Original page", document:documentSnapshot, path:file.path, hash:file.hash }
        : params.path === introduction?.path ? { title:"Empty", document:JSON.parse(introduction.documentJSON), path:introduction.path, hash:introduction.hash }
        : { title:"Meeting", excerpt:"Meeting notes", path:params.path };
      if (method === "read") {
        if (params.path === child?.path) return child;
        if (params.path === introduction?.path) {
          if (unprojectedReads > 0) {
            unprojectedReads--;
            window.missingIntroductionReads++;
            throw new VaultError("Waiting for the Mac mirror.", "file-error");
          }
          return introduction;
        }
        if (params.path !== file.path) throw Error("File moved");
        return file;
      }
      if (method === "collaborationConfig") return null;
      if (method === "promotePage") {
        window.submissions.push(params);
        if (window.submissions.length === 1) throw Error("Reply lost. Try again.");
        file = { ...file, path: params.folder + "/Folder page item-page.textpack" };
        return { status:"moved", revision:file.hash, relativePath:file.path, itemId:"item-page" };
      }
      if (method === "importPack") {
        window.childCreations.push(params.folder);
        const created = emptyDocumentSnapshot({ id:template.id, version:template.version });
        created.content.title = "New subpage";
        child = openPack(newItemPack(created, { template }), params.folder + "/New subpage.textpack", "f".repeat(64)).file;
        child.markdown = replacePackIdentity(child.markdown, "item-child");
        return child;
      }
      if (method === "createFolderIntroduction") {
        window.introductionCreations.push(params);
        if (!introduction) {
          const created = emptyDocumentSnapshot({ id:template.id, version:template.version });
          created.content.title = params.relativePath.split("/").at(-1);
          const itemId = params.operationId;
          const path = params.relativePath + "/Folder page " + itemId + ".textpack";
          const opened = openPack(newItemPack(created, { template }), path, "a".repeat(64)).file;
          introduction = { ...opened, markdown:replacePackIdentity(opened.markdown, itemId), itemId };
          if (linked) throw Error("Introduction reply lost.");
          unprojectedReads = 2;
        }
        return { status:"written", itemId:introduction.itemId, relativePath:introduction.path };
      }
      if (method === "write" && params.path === introduction?.path) {
        window.introductionWrites.push(params);
        introduction = { ...introduction, ...params, hash:"b".repeat(64) };
        if (!linked) unprojectedReads = 1;
        return introduction;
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
  await page.getByRole("region", { name: "Folder page" }).getByRole("heading", { name: "Original page", exact: true }).waitFor();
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
  await nativeGrid.getByRole("button", { name: "Open folder Archive" }).click();
  await native.getByRole("button", { name: /Search and actions/ }).click();
  const nativeCommands = native.getByRole("dialog", { name: "Search and actions" });
  await nativeCommands.getByRole("option", { name: "Local recovery", exact: true }).waitFor();
  assert.equal(await nativeCommands.getByRole("option", { name: "Trash and recovery", exact: true }).count(), 0);
  await native.keyboard.press("Escape");
  await native.getByText("More", { exact: true }).click();
  await native.getByRole("button", { name: "New folder", exact: true }).waitFor();
  assert.equal(await native.getByRole("button", { name: "Rename or move folder", exact: true }).count(), 0);
  assert.equal(await native.getByRole("button", { name: "Move folder to Trash", exact: true }).count(), 0);
  await native.getByRole("button", { name: "Local recovery", exact: true }).click();
  const localRecovery = native.getByRole("dialog", { name: "Local recovery" });
  await localRecovery.getByText("Recover a retained version as a separate file.").waitFor();
  assert.equal(await localRecovery.getByText("Trash is unavailable", { exact: false }).count(), 0);
  await localRecovery.getByRole("button", { name: "Close recovery", exact: true }).click();
  await native.getByLabel("More actions").click();
  await native.getByRole("button", { name: "Add folder introduction", exact: true }).click();
  const nativeIntroduction = native.getByLabel("Document body");
  await nativeIntroduction.waitFor();
  const localCommands = await native.evaluate(() => window.introductionCreations);
  assert.equal(localCommands.length, 1);
  assert.equal(localCommands[0].folderId, "local-archive-id");
  assert.equal(localCommands[0].relativePath, "Archive");
  await nativeIntroduction.fill("A native introduction");
  await native.getByRole("button", { name: "Back to Archive" }).click();
  await native.getByRole("region", { name: "Folder page" }).getByText("A native introduction", { exact: true }).waitFor();
  assert.equal(await native.evaluate(() => window.missingIntroductionReads), 3);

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

  const nested = await browser.newPage();
  await nested.goto("file://" + path.join(directory, "index.html") + "?item=item-page");
  await nested.getByRole("heading", { name: "Original page", exact: true, level: 1 }).waitFor();
  await nested.locator('summary[aria-label="File actions"]').click();
  await nested.getByRole("button", { name: "Add subpage", exact: true }).click();
  const nesting = nested.getByRole("form", { name: "Add subpage" });
  await nesting.getByLabel("Folder name").fill("Research");
  await nesting.getByRole("button", { name: "Continue", exact: true }).click();
  await nested.getByRole("alert").filter({ hasText: "Reply lost" }).waitFor();
  await nesting.getByRole("button", { name: "Continue", exact: true }).click();
  await nested.getByRole("dialog", { name: "New from template" }).getByRole("button", { name: "Note", exact: true }).click();
  await nested.getByRole("heading", { name: "New subpage", exact: true, level: 2 }).waitFor();
  assert.deepEqual(await nested.evaluate(() => window.childCreations), ["Research"]);
  const nestedCommands = await nested.evaluate(() => window.submissions);
  assert.deepEqual(nestedCommands[0], nestedCommands[1]);
  const introduce = await browser.newPage();
  await introduce.goto("file://" + path.join(directory, "index.html") + "?preset&folder=folder-stable-empty");
  await introduce.getByRole("heading", { name: "Research/Archive/Empty", exact: true }).waitFor();
  const addIntroduction = async () => {
    await introduce.getByLabel("More actions").click();
    await introduce.getByRole("button", { name: "Add folder introduction", exact: true }).click();
  };
  await addIntroduction();
  await introduce.getByRole("alert").filter({ hasText:"Introduction reply lost." }).waitFor();
  await addIntroduction();
  const body = introduce.getByLabel("Document body");
  await body.waitFor();
  await body.pressSequentially("A short introduction");
  await introduce.getByRole("button", { name: "Back to Research/Archive/Empty" }).click();
  await introduce.getByRole("region", { name: "Folder page" }).getByText("A short introduction", { exact: true }).waitFor();
  assert.equal(await introduce.getByText("A short introduction", { exact: true }).count(), 1);
  const introductionCommands = await introduce.evaluate(() => window.introductionCreations);
  assert.deepEqual(introductionCommands[0], introductionCommands[1]);
  assert.equal(introductionCommands[0].folderId, "folder-stable-empty");

  const duplicateTitle = await browser.newPage();
  for (const colorScheme of ["light", "dark"]) {
    await duplicateTitle.emulateMedia({ colorScheme });
    await duplicateTitle.goto("file://" + path.join(directory, "index.html") + "?folder=item-page&same-title");
    const folderPage = duplicateTitle.getByRole("region", { name: "Folder page" });
    await folderPage.getByText("Durable introduction", { exact: true }).waitFor();
    assert.equal(await duplicateTitle.getByRole("heading", { name: "Research", exact: true }).count(), 1);
    assert.equal(await folderPage.getByRole("heading", { name: "Research", exact: true }).count(), 0);
    await folderPage.getByRole("button", { name: "Open folder page" }).click();
    await duplicateTitle.getByRole("button", { name: "Back to Research" }).waitFor();
    await duplicateTitle.getByRole("heading", { name: "Research", exact: true, level: 1 }).waitFor();
  }
  console.log("Page nesting replays promotion and starts creation inside that folder. A bare local or hosted folder can add one introduction.");
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
