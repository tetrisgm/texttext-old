import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const root = process.cwd();
const passageMode = process.argv.includes("--passage");
const directory = await mkdtemp(path.join(tmpdir(), "texttext-finder-replacement-"));
let browser;
try {
  await symlink(path.join(root, "node_modules"), path.join(directory, "node_modules"));
  await writeFile(path.join(directory, "entry.tsx"), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import * as Y from 'yjs';
import { VaultApp } from '${root}/src/local-vault/VaultApp';
import { setVaultTransport, VaultError } from '${root}/src/local-vault/bridge';
import { readDocument, writePayload } from '${root}/src/local-vault/model';
import { applyDocumentSnapshot } from '${root}/src/lib/collab/document';
import { emptyDocumentSnapshot } from '${root}/src/lib/documents/model';
import '${root}/src/local-vault/style.css';

const itemId = '00000000-0000-4000-8000-000000000001';
const workspaceId = '00000000-0000-4000-8000-000000000002';
const workspace = '/fixture/Workspace';
const originalHash = 'a'.repeat(64);
const replacementHash = 'b'.repeat(64);
const snapshot = emptyDocumentSnapshot({ id: 'texttext.note', version: 1 });
snapshot.content.title = 'Replacement fixture';
snapshot.content.body = 'The previous version includes accepted human words.';
const path = 'Replacement fixture.textpack';
let file = { ...writePayload({ path, hash: originalHash, markdown: '---\\ntextTextId: '+itemId+'\\n---\\n' }, snapshot), hash: originalHash };
const seed = new Y.Doc();
applyDocumentSnapshot(seed, snapshot, 'server');
const update = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(seed)));
seed.destroy();
const config = { namespace: 'https://fixture.test', workspaceId, accountId: 'account-a', itemId, localFiles: true };
const calls = { checkpoints: 0, refused: 0, closes: 0, pushes: 0, readsAfterReplacement: 0 };
let journal = null;
let replaced = false;
let open = false;
window.counters = calls;
window.agentRequests = [];
window.retained = () => ({ acceptedBody: snapshot.content.body, externalBody: readDocument(file).content.body });
window.replaceThroughFinder = () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
  window.dispatchEvent(new Event('offline'));
  const next = { ...snapshot, content: { ...snapshot.content, body: snapshot.content.body + '\\n\\nFinder replacement.' } };
  file = { ...file, ...writePayload(file, next), hash: replacementHash };
  replaced = true;
  window.dispatchEvent(new Event('texttext:vault-changed'));
};
setVaultTransport(async (method, params, signal) => {
  switch (method) {
    case 'list': return { root: workspace, name: 'Workspace', folders: [], items: [{ path, itemId, title: snapshot.content.title, metadataRevision: file.hash, canEditContent: true }], fullAccess: true };
    case 'connection': return { connected: true, available: true, root: workspace, workspaceId };
    case 'workspaceAccess': return { fullAccess: true, isOwner: true, canEditContent: true, canComment: true, canManageShares: true, grants: [] };
    case 'folderViews': case 'templates': return { files: [] };
    case 'sidebarTitles': return { titles: [{ path, title: snapshot.content.title }] };
    case 'collaborationConfig': return params.readyOnly && replaced ? null : config;
    case 'read':
      if (replaced) calls.readsAfterReplacement++;
      return file;
    case 'collaborationOpen': {
      open = true;
      return { sessionToken: 'lease', path, hash: file.hash, projectedHash: file.hash,
        acknowledgedRevision: originalHash, journal, capabilities: ['external-body-replacement'] };
    }
    case 'collaborationCheckpoint':
      if (!open) throw new VaultError('No lease', 'session_closed');
      if (params.hash !== file.hash) {
        calls.refused++;
        throw new VaultError('Finder replaced the file.', 'local_changed', file, path);
      }
      calls.checkpoints++;
      journal = params.journal;
      file = { ...file, markdown: params.markdown, documentJSON: params.documentJSON };
      return { path, hash: file.hash };
    case 'collaborationRead':
      if (params.waitMs) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted','AbortError')), { once: true }));
      return { epoch: 1, seq: 0, revision: originalHash, relativePath: path, update, canEditContent: true, canComment: true };
    case 'collaborationClose':
      if (!open) throw new VaultError('No lease', 'session_closed');
      open = false; calls.closes++; return {};
    case 'collaborationPush':
      calls.pushes++;
      throw Error('The detached file must not be uploaded by its live editor');
    case 'agentStatus': return { state: 'ready' };
    case 'agentSend':
      window.agentRequests.push(params);
      return { state: 'working' };
    case 'agentCancel':
      window.cancelled = params;
      window.dispatchEvent(new CustomEvent('texttext:vault-agent', { detail: {
        type: 'turn-cancelled', taskId: params.taskId, message: 'Stopped. Accepted text is kept.',
      } }));
      return { state: 'ready' };
    default: return {};
  }
});
createRoot(document.getElementById('root')).render(<VaultApp />);
`);
  await buildLocalVault({ entry: path.join(directory, "entry.tsx"), output: directory });
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://fixture.test/**", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://fixture.test");
  await page.addStyleTag({ content: await readFile(path.join(directory, "app.css"), "utf8") });
  await page.addScriptTag({ content: await readFile(path.join(directory, "app.js"), "utf8") });
  await page.getByRole("navigation", { name: "Folders" }).getByRole("button", { name: "Replacement fixture", exact: true }).click();
  await page.getByText("The previous version includes accepted human words.", { exact: true }).waitFor();
  await page.waitForFunction(() => window.counters.checkpoints > 0);
  if (passageMode) {
    await page.getByRole("button", { name: "Edit card", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Document body" });
    await body.waitFor();
    await body.click();
    const selection = "accepted human words";
    await body.evaluate((element, selection) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const start = node.textContent.indexOf(selection);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + selection.length);
        const selected = document.getSelection();
        selected.removeAllRanges();
        selected.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return;
      }
      throw Error("No passive body selection");
    }, selection);
    await page.getByRole("button", { name: "Edit selection with assistant" }).click();
    const prompt = page.getByRole("textbox", { name: "Message assistant" });
    await prompt.fill("Replace the selected phrase with clearer wording.");
    await page.getByRole("button", { name: "Edit passage", exact: true }).click();
    await page.waitForFunction(() => window.agentRequests.length === 1);
    const sent = await page.evaluate(() => window.agentRequests[0]);
    assert.equal(sent.path, "Replacement fixture.textpack");
    assert.equal(sent.scope, "item");
    const offset = "The previous version includes ".length;
    assert.deepEqual(sent.passage, { field: "body", start: offset, end: offset + selection.length,
      text: selection, baseRevision: "a".repeat(64) });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.waitForFunction(() => Boolean(window.cancelled));
    assert.equal(await page.evaluate(() => window.cancelled.taskId), sent.taskId);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("texttext:agent-task:"))), false,
      "A frozen selection must not leave a prompt that later opens as a whole-file task.");
    console.log("PASS native editor selection and exact revision reach the scoped assistant task; panel Stop targets that task.");
  } else {
    await page.evaluate(() => window.replaceThroughFinder());
    await page.locator(".vault-notice").filter({ hasText: "Waiting for the updated file to sync…" }).waitFor({ timeout: 5000 }).catch(async error => {
      console.error(await page.evaluate(() => ({ counters: window.counters, text: document.body.innerText })));
      throw error;
    });
    await page.getByRole("button", { name: "Edit local file", exact: true }).waitFor({ timeout: 5000 });
    const retained = await page.evaluate(() => window.retained());
    assert.equal(retained.acceptedBody, "The previous version includes accepted human words.");
    assert.equal(retained.externalBody, retained.acceptedBody + "\n\nFinder replacement.");
    const counts = await page.evaluate(() => window.counters);
    assert.equal(counts.refused, 1);
    assert.equal(counts.closes, 1);
    assert.equal(counts.pushes, 0);
    assert.ok(counts.readsAfterReplacement >= 5, "The watcher, three reconciliation reads and detached read all ran");
    const beforeBack = await page.evaluate(() => window.texttextFlushForNativeClose());
    assert.equal(beforeBack.ok, true);
    assert.equal(beforeBack.durability.outcome, "local-file-durable");
    assert.equal(beforeBack.durability.fileHash, "b".repeat(64));
    await page.getByRole("button", { name: "Back to Workspace", exact: true }).click();
    await page.getByRole("button", { name: "Back to Workspace", exact: true }).waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.texttextFlushForNativeClose()), { ok: true, idle: true, durability: { outcome: "durable" } });
    assert.deepEqual(errors, []);
    console.log("PASS Finder replacement leaves a reviewable local file, closes the editor lease, and preserves Back and native quit without a live upload.");
  }
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
