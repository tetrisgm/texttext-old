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
    let ownerEnabled = false, mode = "off", connectionMode = "off", undo = true;
    window.memoryCalls = [];
    window.fetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      window.memoryCalls.push({ url: String(url), body });
      if (body?.kind === "owner") ownerEnabled = body.enabled;
      if (body?.kind === "preference") mode = body.mode;
      if (body?.kind === "connection") connectionMode = body.mode;
      if (body?.kind === "undo") undo = false;
      return Response.json({ ownerEnabled, canSave: true, is_owner: !query.has("settings"), mode, connectionMode,
        folder_path: "Research", private_records: query.has("review") ? { source: 2, session_note: 1, incomplete: false } : undefined,
        undo: undo ? { path: "Research/Decision.textpack", activityId: "audit-id", expectedHash: hash, created: false, blocked: false } : null });
    };
    setVaultTransport(async () => ({ grants: [] }));
    const target = query.has("settings")
      ? <SharedProjectMemoryControls folderId={folderId} workspaceId={workspaceId} accountId="account-a" activityId="audit-id"
          connections={[{ id: "connection-a", name: "Codex", canWrite: true }]} />
      : <VaultShareDialog scope={{ workspaceId, folderId, label: "Research", scopeType: "folder", scopeKey: "Research" }}
          workspaceURL="https://texttext.test/vault/workspace-a" sharedMemory={!query.has("disabled")} onClose={() => {}} />;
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
  assert.ok(await page.getByRole("button", { name: "Allow shared memory" }).isDisabled());

  await page.goto(url);
  await page.getByRole("button", { name: "Allow shared memory" }).click();
  await page.getByRole("button", { name: "Pause shared memory" }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.memoryCalls)).find(call => call.body)?.body, { kind: "owner", enabled: true });

  await page.goto(url + "?settings");
  await page.getByLabel("My preference").selectOption("recall_save");
  await page.getByText("Settings saved.", { exact: true }).waitFor();
  await page.getByLabel("Agent connection").selectOption("connection-a");
  await page.getByLabel("Connection permission").selectOption("recall");
  await page.getByRole("button", { name: "Undo agent edit" }).click();
  await page.getByText("Save undone.", { exact: true }).waitFor();
  const operations = (await page.evaluate(() => window.memoryCalls)).filter(call => call.body).map(call => call.body);
  assert.deepEqual(operations, [
    { kind: "preference", mode: "recall_save" },
    { kind: "connection", connectionId: "connection-a", mode: "recall" },
    { kind: "undo", activityId: "audit-id", expectedHash: "f".repeat(64) },
  ]);
  console.log("Shared memory stays absent when disabled and submits scoped controls and Undo when enabled");
} finally {
  await browser?.close();
  await rm(scratch, { recursive: true, force: true });
}
