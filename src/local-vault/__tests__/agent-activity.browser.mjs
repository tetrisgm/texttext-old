import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "texttext-agent-activity-"));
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
    import '${root}/src/local-vault/style.css';
    const owner = !new URLSearchParams(location.search).has("viewer");
    window.calls = [];
    let reverted = false, corrected = false;
    setVaultTransport(async (method, args) => {
      if (method === "list") return { root: "vault:fixture", name:"Fixture", folders:["Research"], items:[],
        fullAccess: owner, canCreateContent: owner };
      if (method === "workspaceAccess") return { isOwner: owner, fullAccess: owner, canEditContent: owner,
        canComment: owner, canManageShares: owner, grants:[] };
      if (method === "folderViews") return { files:[] };
      if (method === "activityList") {
        window.calls.push([method,args]);
        return { entries: [{ id:"entry", itemId:"item", path:"Research/Plan.textpack", title:"Research plan",
          action:"edited", name:"Fixture agent", source:"https://example.test/evidence", date:"2026-12-01T00:00:00Z",
          changes:[{ field:"body", before:"old passage", after:"new passage" }],
          currentHash:"a".repeat(64), reverted, canUndo:!reverted, canCorrect:!corrected }], cursor:null };
      }
      if (method === "activityChange") {
        window.calls.push([method,args]);
        if (args.action === "undo") reverted = true;
        if (args.action === "correct") corrected = true;
        return { status:"written" };
      }
      if (method === "notebookList") return { paths:[] };
      throw Error(method);
    });
    createRoot(document.getElementById("root")).render(<VaultApp allowFolderPicker={false} />);
  `);
  await buildLocalVault({ entry, output: directory });
  browser = await chromium.launch();
  const page = await browser.newPage();
  const url = "file://" + path.join(directory, "index.html");
  await page.goto(url);
  await page.locator(".vault-sidebar summary").filter({ hasText:"Research" }).click();
  await page.getByRole("heading", { name: "Research", exact: true }).waitFor();
  await page.locator('summary[aria-label="More actions"]').click();
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Activity" });
  await dialog.getByText("Fixture agent edited this document", { exact: false }).waitFor();
  assert.equal(await dialog.getByRole("link", { name: "Open source" }).getAttribute("href"), "https://example.test/evidence");
  await dialog.getByText("Changed passages").click();
  await dialog.getByText("new passage", { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "Undo edit" }).click();
  await dialog.getByText("Agent edit undone.").waitFor();
  await dialog.getByText("Undone", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Not a decision" }).click();
  await dialog.getByText("Marked as not a decision.").waitFor();
  await dialog.getByRole("combobox").selectOption("");
  await dialog.getByText("Undone", { exact: true }).waitFor();
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls[0], ["activityList", { folder:"Research" }]);
  assert.ok(calls.some(([name, args]) => name === "activityList" && Object.keys(args).length === 0));
  assert.ok(calls.some(([name, args]) => name === "activityChange" && args.action === "undo" && args.expectedHash === "a".repeat(64)));
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    assert.equal(await dialog.evaluate(element => getComputedStyle(element).color !== getComputedStyle(element).backgroundColor), true);
  }
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state:"hidden" });
  await page.goto(url + "?viewer");
  await page.locator('summary[aria-label="More actions"]').click();
  assert.equal(await page.getByRole("button", { name:"Activity", exact:true }).count(), 0);
  console.log("Activity scope, passages, guarded actions, light and dark colors, and viewer exclusion passed");
} finally {
  await browser?.close();
  await rm(directory, { recursive:true, force:true });
}
