import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";
import { webkit } from "playwright";

// Mount the real workspace with a controlled native transport. Replay
// discovery starts empty, then the mirror reports a pending note move.
const directory = await mkdtemp(path.join(tmpdir(), "texttext-pending-replay-"));
const entry = path.join(directory, "entry.tsx");
let browser;
try {
  await writeFile(entry, `
      import React from '${process.cwd()}/node_modules/react';
      import { createRoot } from '${process.cwd()}/node_modules/react-dom/client';
      import { VaultApp } from '${process.cwd()}/src/local-vault/VaultApp';
      import { setVaultTransport } from '${process.cwd()}/src/local-vault/bridge';
      const workspaceId = '00000000-0000-4000-8000-000000000001';
      const accountId = 'fixture-account';
      const root = '/fixture';
      window.replayScans = 0;
      setVaultTransport(async method => {
        if (method === 'list') return { root, items: [], folders: [] };
        if (method === 'connection') {
          return { connected: true, workspaceId, accountId };
        }
        if (method === 'collaborationPendingReplay') {
          window.replayScans++;
          return { paths: [], workspaceId, accountId, namespace: 'https://fixture.test' };
        }
        throw new Error('Unhandled fixture transport: ' + method);
      });
      createRoot(document.getElementById('root')).render(React.createElement(VaultApp));
  `);
  await buildLocalVault({ entry, output: directory });
  browser = await webkit.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://fixture.test/**", route => route.fulfill({
    contentType: "text/html", body: '<div id="root"></div>',
  }));
  await page.goto("https://fixture.test");
  await page.addScriptTag({ content: await readFile(path.join(directory, "app.js"), "utf8") });
  await page.waitForFunction(() => window.replayScans === 1);
  const sendStatus = detail => page.evaluate(async detail => {
    window.dispatchEvent(new CustomEvent("texttext:vault-sync-status", { detail }));
    await new Promise(resolve => requestAnimationFrame(resolve));
    return window.replayScans;
  }, detail);
  // A regular healthy notification can wake replay on the online edge.
  assert.equal(await sendStatus({ onlineReady: true }), 2);
  assert.equal(await sendStatus({ onlineReady: true, filesChanged: true }), 2);
  assert.equal(await sendStatus({ onlineReady: true, movedPendingReplay: true }), 3);
  assert.equal(await sendStatus({ onlineReady: true }), 3);
  assert.deepEqual(errors, []);
  console.log("PASS WebKit: only the pending move wakes replay on an already healthy connection");
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
