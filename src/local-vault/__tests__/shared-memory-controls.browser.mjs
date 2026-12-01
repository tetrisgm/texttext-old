import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const scratch = await mkdtemp(path.join(tmpdir(), "texttext-shared-memory-ui-"));
let browser;
try {
  const root = process.cwd();
  await symlink(path.join(root, "node_modules"), path.join(scratch, "node_modules"));
  const entry = path.join(scratch, "entry.tsx");
  await writeFile(entry, `
    import React from '${root}/node_modules/react/index.js';
    import { createRoot } from '${root}/node_modules/react-dom/client.js';
    import { setVaultTransport } from '${root}/src/local-vault/bridge';
    import { VaultShareDialog } from '${root}/src/local-vault/VaultShareDialog';
    import { SharedProjectMemoryControls } from '${root}/src/components/SharedProjectMemoryControls';
    import '${root}/src/local-vault/style.css';
    const query = new URLSearchParams(location.search);
    const hash = "f".repeat(64);
    const folderId = "folder-a", workspaceId = "workspace-a";
    let ownerEnabled = query.has("settings"), mode = "off", undo = true;
    const connectionModes = new Map();
    window.memoryCalls = [];
    window.fetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      const connectionId = new URLSearchParams(String(url).split("?")[1]).get("connection");
      window.memoryCalls.push({ url: String(url), body, headers: init.headers });
      if (window.revoked) return Response.json({ error: "Shared project memory is unavailable." }, { status: 404 });
      if (body?.kind === "undo" && window.pauseOnUndo) {
        ownerEnabled = false;
        return Response.json({ error: "Shared project memory is unavailable." }, { status: 404 });
      }
      if (body?.kind === "owner") ownerEnabled = body.enabled;
      if (body?.kind === "preference") mode = body.mode;
      if (body?.kind === "connection") connectionModes.set(body.connectionId, body.mode);
      if (body?.kind === "undo") undo = false;
      return Response.json({ ownerEnabled, canSave: !query.has("viewer"), is_owner: !query.has("settings"), mode,
        connectionMode: connectionModes.get(connectionId) ?? "off",
        folder_path: "Research", private_records: query.has("review") || query.has("incomplete") ?
          { source: 2, session_note: 1, incomplete: query.has("incomplete") } : undefined,
        undo: undo && ownerEnabled && !query.has("viewer") && !query.has("otherAuthor")
          ? { path: "Research/Decision.textpack", activityId: "audit-id", expectedHash: hash, created: query.has("creation"), blocked: query.has("creation") } : null });
    };
    setVaultTransport(async () => ({ grants: [] }));
    const target = query.has("settings")
      ? <SharedProjectMemoryControls folderId={folderId} workspaceId={workspaceId} accountId="account-a" activityId="audit-id"
          connections={[{ id: "connection-a", name: "Codex", canWrite: true }, { id: "connection-b", name: "Reader", canWrite: false }]} />
      : <VaultShareDialog scope={{ workspaceId, folderId, label: "Research", scopeType: "folder", scopeKey: "Research" }}
          workspaceURL="https://texttext.test/vault/workspace-a" sharedMemory={!query.has("disabled")}
          native={query.has("native")} accountId="account-a" onClose={() => {}} />;
    createRoot(document.getElementById("root")).render(target);
  `);
  await buildLocalVault({ entry, output: scratch });
  browser = await chromium.launch();
  const page = await browser.newPage();
  const url = "file://" + path.join(scratch, "index.html");

  await page.goto(url + "?disabled");
  await page.getByRole("dialog", { name: "Share Research" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Shared project memory" }).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.memoryCalls), []);

  await page.goto(url + "?review");
  await page.getByText("2 sources and 1 session note are in this folder.", { exact: false }).waitFor();
  await page.getByText("People you give access to this folder can read these files.", { exact: false }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Allow shared memory" }).isDisabled());
  assert.equal(await page.getByLabel("My preference").count(), 0);

  await page.goto(url + "?incomplete");
  await page.getByText("TextText could not finish checking this folder", { exact: false }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Allow shared memory" }).isDisabled());

  await page.goto(url + "?native");
  assert.equal(await page.getByRole("link", { name: "Review shared memory settings" }).getAttribute("href"),
    "https://texttext.test/connect?sharedWorkspace=workspace-a&sharedFolder=folder-a&account=account-a#shared-project-memory");
  assert.deepEqual(await page.evaluate(() => window.memoryCalls), []);

  await page.goto(url);
  await page.getByRole("button", { name: "Allow shared memory" }).click();
  await page.getByRole("button", { name: "Pause shared memory" }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.memoryCalls)).find(call => call.body)?.body, { kind: "owner", enabled: true });

  await page.goto(url + "?settings");
  await page.getByText("Project folder Research").waitFor();
  await page.getByText("People with access to this folder can read decisions, tasks, and instructions saved here.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Pause shared memory" }).count(), 0);
  await page.getByLabel("Agent connection").selectOption("connection-b");
  await page.getByLabel("Connection permission").waitFor();
  assert.equal(await page.getByLabel("Connection permission").locator('option[value="recall_save"]').evaluate(option => option.disabled), true);
  assert.equal(await page.getByLabel("Connection permission").inputValue(), "off");
  await page.getByLabel("My preference").selectOption("recall_save");
  await page.getByText("Settings saved.", { exact: true }).waitFor();
  await page.getByLabel("Agent connection").selectOption("connection-a");
  await page.getByLabel("Connection permission").selectOption("recall");
  await page.getByRole("button", { name: "Undo agent edit" }).click();
  await page.getByText("Save undone.", { exact: true }).waitFor();
  const requests = await page.evaluate(() => window.memoryCalls);
  assert.ok(requests.every(call => call.url.startsWith("/api/vault/workspace-a/shared-memory?folder=folder-a") &&
    call.headers["X-TextText-Account"] === "account-a"));
  const operations = requests.filter(call => call.body).map(call => call.body);
  assert.deepEqual(operations, [
    { kind: "preference", mode: "recall_save" },
    { kind: "connection", connectionId: "connection-a", mode: "recall" },
    { kind: "undo", activityId: "audit-id", expectedHash: "f".repeat(64) },
  ]);

  await page.goto(url + "?settings&viewer");
  await page.getByLabel("My preference").waitFor();
  assert.equal(await page.getByLabel("My preference").locator('option[value="recall_save"]').evaluate(option => option.disabled), true);
  await page.getByLabel("Agent connection").selectOption("connection-a");
  await page.getByLabel("Connection permission").waitFor();
  assert.equal(await page.getByLabel("Connection permission").locator('option[value="recall_save"]').evaluate(option => option.disabled), true);
  assert.equal(await page.getByRole("button", { name: "Undo agent edit" }).count(), 0);

  await page.goto(url + "?settings&otherAuthor");
  await page.getByText("Project folder Research").waitFor();
  assert.equal(await page.getByRole("button", { name: "Undo agent edit" }).count(), 0);

  await page.goto(url + "?settings&creation");
  await page.getByText("This file changed after creation.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Move unchanged file to Trash" }).count(), 0);

  await page.goto(url + "?settings");
  await page.getByRole("button", { name: "Undo agent edit" }).waitFor();
  await page.evaluate(() => { window.pauseOnUndo = true; });
  await page.getByRole("button", { name: "Undo agent edit" }).click();
  await page.getByRole("alert").filter({ hasText: "Shared project memory is unavailable." }).waitFor();
  await page.getByText("Shared memory is off for this folder.", { exact: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Undo agent edit" }).count(), 0);
  assert.equal(await page.getByText("Save undone.").count(), 0);

  await page.goto(url + "?settings");
  await page.getByLabel("My preference").waitFor();
  await page.evaluate(() => { window.revoked = true; });
  await page.getByLabel("My preference").selectOption("recall");
  await page.getByRole("alert").filter({ hasText: "Shared project memory is unavailable." }).waitFor();
  assert.equal(await page.getByLabel("My preference").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Undo agent edit" }).count(), 0);
  console.log("Shared memory UI verified owner review, scoped consent, read-only choices and Undo refusal");
} finally {
  await browser?.close();
  await rm(scratch, { recursive: true, force: true });
}
