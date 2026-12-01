import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";
import { chromium } from "playwright";

const promotedFolderId = "12345678-1234-4123-8123-123456789abc";
const fixture = `
    import { createRoot } from "react-dom/client";
    import { VaultApp } from "./src/local-vault/VaultApp";
    import { setVaultTransport, VaultError } from "./src/local-vault/bridge";
    const records = new Map([["", { text: "Cite the release receipt.", revision: "default-1", scope: "workspace", folderPath: null }]]);
    const memory = new Map();
    window.calls = [];
    const localOnly = new URLSearchParams(location.search).has("local");
    const collaborator = new URLSearchParams(location.search).has("collaborator");
    if (new URLSearchParams(location.search).has("empty")) records.clear();
    function readRules(folder) {
      const local = records.get(folder) ?? null;
      const inherited = folder && records.get("")?.text ? records.get("") : null;
      return { local, inherited, effective: local?.text ? local : inherited,
        ...(folder && { memory: memory.get(folder) ?? { accountEnabled: true, paused: false, revision: null } }) };
    }
    setVaultTransport(async (method, params) => {
      window.calls.push({ method, params });
      if (method === "list") return { root: localOnly ? "/fixture/local" : "vault:workspace", folders: ["Projects/Release", "Projects/Design"], folderIdentities: [{ itemId: "folder_release", relativePath: "Projects/Release" }, { itemId: "${promotedFolderId}", relativePath: "Projects/Design" }], items: [] };
      if (method === "workspaceAccess") return { fullAccess: true, isOwner: !collaborator, canEditContent: true, canCreateContent: true, canComment: true, canManageShares: !collaborator, grants: [] };
      if (method === "agentStatus") return { state: "ready" };
      if (method === "agentSend") {
        window.dispatchEvent(new CustomEvent("texttext:vault-agent", { detail: { type: "turn-completed", taskId: params.taskId } }));
        return {};
      }
      const path = params.folderPath ?? "";
      if (method === "notebookList") return { paths: ["Projects/Release", "Projects/Design"] };
      if (method === "notebookInstructionsRead") return {
        ...readRules(path),
        ...(params.connections === true && { connections: [{ name: "Codex test connection", status: "Automatic recall observed", recallAt: "2026-12-01T10:00:00Z" }], lastNotebookRecall: "2026-12-01T09:59:00Z" }),
      };
      if (method === "notebookMemorySave") {
        if ((memory.get(path)?.revision ?? null) !== params.expectedRevision) throw new VaultError("Project memory changed.", "409");
        const preference = { accountEnabled: true, paused: params.memoryPaused, revision: crypto.randomUUID() };
        memory.set(path, preference);
        return preference;
      }
      if (method === "notebookInstructionsSave") {
        const record = { scope: path ? "notebook" : "workspace", folderPath: path || null, revision: crypto.randomUUID(), text: params.text };
        if (window.forceConflict) {
          window.forceConflict = false;
          records.set(path, { ...record, text: "An independent edit." });
        }
        if ((records.get(path)?.revision ?? null) !== params.expectedRevision) throw new VaultError("Instructions changed. Review the current revision.", "409");
        records.set(path, record);
        return readRules(path);
      }
      if (method === "saveRecordView") {
        if (!window.recordRetry) { window.recordRetry = true; throw new Error("Response was interrupted."); }
        return { status: "written" };
      }
      if (method === "connection") return { connected: false };
      if (method === "templates" || method === "folderViews") return { files: [] };
      return null;
    });
    createRoot(document.getElementById("root")).render(<VaultApp allowFolderPicker={localOnly} webAssistant={!localOnly} />);
`;
const directory = await mkdtemp(path.join(tmpdir(), "texttext-notebook-instructions-"));
let browser;
try {
  await symlink(path.join(process.cwd(), "node_modules"), path.join(directory, "node_modules"));
  const entry = path.join(directory, "entry.tsx");
  await writeFile(entry, fixture.replaceAll('"./src/', '"' + process.cwd() + '/src/'));
  await buildLocalVault({ entry, output: directory });
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://instructions.test/**", route => route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' }));
  const app = async (query = "") => {
    await page.goto("https://instructions.test/" + query);
    await page.addStyleTag({ content: await readFile(path.join(directory, "app.css"), "utf8") });
    await page.addScriptTag({ content: await readFile(path.join(directory, "app.js"), "utf8") });
    await page.getByRole("navigation", { name: "Folders" }).waitFor();
  };
  const go = async label => {
    const folders = page.getByRole("navigation", { name: "Folders" });
    const target = folders.getByText(label, { exact: true });
    if (!await target.isVisible()) await folders.getByText("Projects", { exact: true }).click();
    await target.click();
  };
  const openMenu = () => page.locator('summary[aria-label="More actions"]').click();
  const openRules = async () => {
    await openMenu();
    await page.getByRole("button", { name: "Agent instructions", exact: true }).click();
    return page.getByRole("dialog", { name: "Agent instructions" });
  };
  const edit = async (dialog, text, button = "Save for this notebook") => {
    await dialog.getByRole("textbox").fill(text);
    await dialog.getByRole("button", { name: "Review changes", exact: true }).click();
    await dialog.getByRole("region", { name: "Instruction changes" }).getByRole("button", { name: button, exact: true }).click();
    await dialog.getByText("Instruction saved.", { exact: true }).waitFor();
  };
  await app();
  await go("Release");
  const agents = page.getByRole("button", { name: "Agents", exact: true });
  await agents.click();
  const panel = page.getByRole("dialog", { name: "Notebook agents" });
  const connections = panel.getByRole("region", { name: "Account agent connections" });
  await connections.getByText("Codex test connection").waitFor();
  await connections.getByText(/Last confirmed account recall/).waitFor();
  await panel.getByRole("region", { name: "Effective instructions" }).getByText("Cite the release receipt.").waitFor();
  await panel.getByRole("region", { name: "Notebook memory" }).getByRole("button", { name: "Save only when asked" }).waitFor();
  assert.equal(await panel.getByRole("region", { name: "Notebook memory" }).locator("time").getAttribute("datetime"), "2026-12-01T09:59:00Z");
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.textContent === "Agents");
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.params?.connections === true).params),
    { folderPath: "Projects/Release", connections: true });
  await page.getByRole("button", { name: "Choose project layout", exact: true }).click();
  await page.getByRole("button", { name: "New from records", exact: true }).click();
  const recordQuery = page.getByRole("form", { name: "Record query" });
  await recordQuery.getByLabel("Layout").selectOption("board");
  await recordQuery.getByLabel("Source folder").selectOption(promotedFolderId);
  await recordQuery.getByLabel("Workflow status").fill("in-progress");
  await recordQuery.getByRole("button", { name: "Save record view" }).click();
  await recordQuery.getByText("Response was interrupted.").waitFor();
  await recordQuery.getByRole("button", { name: "Save record view" }).click();
  await recordQuery.waitFor({ state: "hidden" });
  const viewCalls = await page.evaluate(() => window.calls.filter(call => call.method === "saveRecordView"));
  assert.equal(viewCalls.length, 2);
  assert.deepEqual(viewCalls[1], viewCalls[0]);
  assert.deepEqual(viewCalls[0].params.command.query, { record_type: "task", source_folder_id: promotedFolderId, workflow_status: "in-progress" });
  assert.equal(viewCalls[0].params.folderId, "folder_release");
  let dialog = await openRules();
  await dialog.getByText("Source · Inherited from account default").waitFor();
  await dialog.getByRole("region", { name: "Effective instructions" }).getByText("Cite the release receipt.").waitFor();
  await dialog.getByRole("button", { name: "Open account default rule" }).click();
  const accountRule = dialog.getByRole("textbox", { name: "Account default instruction" });
  await accountRule.waitFor();
  assert.equal(await accountRule.inputValue(), "Cite the release receipt.");
  await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
  assert.match(await dialog.getByRole("link", { name: "Agent skills guide" }).getAttribute("href"), /\/docs\/ai#local-agent$/);
  assert.match(await dialog.getByRole("link", { name: "Set up an agent" }).getAttribute("href"), /\/connect#connect-native-cli$/);
  assert.match(await dialog.getByRole("link", { name: "Check TextText skills in Codex" }).getAttribute("href"), /\/connect#codex-skill-check$/);
  await dialog.getByRole("button", { name: "Return to notebook" }).click();
  assert.equal(await dialog.getByRole("textbox", { name: "New notebook instruction" }).inputValue(), "Cite the release receipt.");
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.method === "notebookInstructionsSave").length), 0);
  await edit(dialog, "Cite the signed receipt.");
  await dialog.getByText("Source · This notebook").waitFor();
  await dialog.getByRole("button", { name: "Open notebook rule" }).click();
  assert.equal(await dialog.getByRole("textbox", { name: "Revise notebook instruction" }).inputValue(), "Cite the signed receipt.");
  await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
  await dialog.getByText("Inherited account default", { exact: true }).click();
  await dialog.getByRole("button", { name: "Open account default rule" }).click();
  assert.equal(await accountRule.inputValue(), "Cite the release receipt.");
  await dialog.getByRole("button", { name: "Return to notebook" }).click();
  assert.equal(await dialog.getByRole("textbox", { name: "Revise notebook instruction" }).inputValue(), "Cite the signed receipt.");
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.method === "notebookInstructionsSave").length), 1);
  await dialog.getByRole("button", { name: "Save only when asked" }).click();
  await dialog.getByText("This notebook saves only when asked.", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.method === "notebookMemorySave").params),
    { folderPath: "Projects/Release", memoryPaused: true, expectedRevision: null });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await go("Design");
  dialog = await openRules();
  await dialog.getByText("This notebook follows your account's automatic memory setting.", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await go("Release");
  dialog = await openRules();
  await dialog.getByText("This notebook saves only when asked.", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Follow account setting" }).click();
  await dialog.getByText("This notebook follows your account's automatic memory setting.", { exact: true }).waitFor();
  assert.equal(await dialog.getByRole("textbox", { name: "Revise notebook instruction" }).inputValue(), "Cite the signed receipt.");
  await edit(dialog, "Cite the release manifest.");
  await dialog.getByRole("button", { name: "Undo last change" }).click();
  await dialog.getByText("Previous instruction restored.").waitFor();
  const effective = dialog.getByRole("region", { name: "Effective instructions" });
  await effective.getByText("Cite the signed receipt.").waitFor();
  await dialog.getByRole("button", { name: "Disable notebook override" }).click();
  await dialog.getByRole("region", { name: "Instruction changes" }).getByRole("button", { name: "Save for this notebook" }).click();
  await effective.getByText("Source · Inherited from account default").waitFor();
  await dialog.getByRole("button", { name: "Undo last change" }).click();
  await effective.getByText("Cite the signed receipt.").waitFor();
  await page.evaluate(() => { window.forceConflict = true; });
  await dialog.getByRole("textbox").fill("A conflicting revision.");
  await dialog.getByRole("button", { name: "Review changes", exact: true }).click();
  await dialog.getByRole("region", { name: "Instruction changes" }).getByRole("button", { name: "Save for this notebook" }).click();
  await dialog.getByRole("alert").waitFor();
  await effective.getByText("An independent edit.").waitFor();
  assert.equal(await dialog.getByRole("textbox").inputValue(), "A conflicting revision.");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  await go("Design");
  dialog = await openRules();
  await dialog.getByText("Cite the release receipt.").first().waitFor();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await openMenu();
  await page.getByRole("button", { name: "Add agent", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "Message assistant" });
  const teach = page.getByRole("button", { name: "Teach an instruction" });
  await composer.fill("For the design review, cite the sign-off.");
  await teach.click();
  await dialog.getByRole("button", { name: "Set account default", exact: true }).click();
  await dialog.getByRole("textbox").waitFor();
  assert.match(await dialog.getByRole("textbox").inputValue(), /Cite the release receipt\.\s+For the design review, cite the sign-off\./);
  await edit(dialog, "Cite the matching sign-off.", "Set account default");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await composer.fill("Use the receipt from Tuesday.");
  await teach.click();
  await dialog.getByRole("button", { name: "Send once" }).click();
  await page.waitForFunction(() => window.calls.some(call => call.method === "agentSend"));
  const last = await page.evaluate(() => window.calls.filter(call => call.method === "notebookInstructionsSave" || call.method === "agentSend").slice(-2));
  assert.equal(last[0].params.folderPath, undefined);
  assert.equal(last[1].method, "agentSend");
  assert.equal(last[1].params.prompt, "For this request only: Use the receipt from Tuesday.");
  assert.equal(last[1].params.folderPath, "Projects/Design");

  await app("?empty");
  await go("Release");
  dialog = await openRules();
  await page.emulateMedia({ colorScheme: "dark" });
  await dialog.getByRole("button", { name: "Use example" }).click();
  assert.equal(await dialog.getByRole("textbox", { name: "New notebook instruction" }).inputValue(), "When marking a release check as passed, link to the verification receipt.");
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.method === "notebookInstructionsSave").length), 0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  dialog = await openRules();
  assert.equal(await dialog.getByRole("textbox", { name: "New notebook instruction" }).inputValue(), "");
  await page.emulateMedia({ colorScheme: "light" });
  await app("?local");
  await go("Release");
  dialog = await openRules();
  await dialog.getByText("Standing instructions require a connected TextText workspace you own.").waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.method.startsWith("notebookInstructions")).length), 0);

  await app("?collaborator");
  await go("Release");
  await openMenu();
  assert.equal(await page.getByRole("button", { name: "Agent instructions", exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS notebook instruction menu, inheritance, revision review, undo, conflict, chat teaching, use once and access states");
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
