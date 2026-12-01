import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const output = await mkdtemp(path.join(tmpdir(), "texttext-conflict-review-"));
let browser;
try {
  await symlink(path.join(process.cwd(), "node_modules"), path.join(output, "node_modules"));
  const entry = path.join(output, "entry.tsx");
  await writeFile(entry, `
    import { createRoot } from "react-dom/client";
    import { RecoveryDialog } from "${process.cwd()}/src/local-vault/RecoveryDialog";
    import { setVaultTransport } from "${process.cwd()}/src/local-vault/bridge";
    const revision = "a".repeat(64), name = "Notes/Removed.textpack";
    const copy = { id: "verified-copy", path: name, kind: "conflict", savedAt: "2026-12-01T00:00:00Z", hash: "b".repeat(64) };
    const replacement = { id: "replacement", kind: "replacement", identityMode: "document", path: name,
      itemId: "removed-item", currentPresent: false, currentHash: null, captured: true,
      preparedHash: "c".repeat(64), displacedHash: "d".repeat(64), savedAt: copy.savedAt,
      resolutionBlocked: "No current file with this identity was found." };
    window.calls = [];
    setVaultTransport(async (method, params) => {
      window.calls.push({ method, params });
      if (method === "trashList") return { items: [], truncated: false };
      if (method === "recoveryRead") return { ...copy, markdown: "---\\ntitle: Retained edit\\n---\\n\\nUnique text", data: "fixture" };
      if (method === "recoveryList") return { entries: [copy], truncated: false, replacements: params.path ? [replacement] : [] };
      if (method === "replacementRead") {
        if (params.version === "current") return { absent: true, path: name, hash: null, data: null };
        const prepared = params.version === "prepared";
        return { path: name, hash: prepared ? replacement.preparedHash : replacement.displacedHash, data: "fixture",
          markdown: "---\\ntextTextId: removed-item\\ntitle: Earlier edit\\n---\\n\\n" + (prepared ? "Attempted save" : "Captured edit") };
      }
      if (method === "reviewConflictArchive" || method === "acknowledgeConflictArchive") return {
        revision, paths: [name], ineligible: 1, individualPaths: [], reDeletedPaths: params.copyId ? [name] : [],
      };
      throw Error(method);
    });
    const root = createRoot(document.getElementById("root"));
    window.show = scoped => root.render(<RecoveryDialog key={String(scoped)} path={scoped ? name : undefined}
      workspaceRoot="/isolated-fixture" canArchiveConflicts onClose={() => {}} onRestore={async () => {}}
      onRestoreDeleted={async () => {}} onRestoreFolder={async () => {}} />);
    window.show(false);
  `);
  await buildLocalVault({ entry, output });
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.route("https://recovery.test/**", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("https://recovery.test/");
  await page.addScriptTag({ content: await readFile(path.join(output, "app.js"), "utf8") });
  await page.getByRole("button", { name: "Review removed items" }).click();
  await page.getByText("1 conflict still needs individual review.").waitFor();
  await page.getByText("Review 1 item path").click();
  await page.getByRole("listitem").getByText("Notes/Removed.textpack").waitFor();
  assert.equal(await page.evaluate(() => window.calls.some(call => call.method === "acknowledgeConflictArchive")), false);
  await page.getByRole("button", { name: "Keep 1 item in recovery" }).click();
  await page.getByText("Kept 1 item in recovery.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.method === "acknowledgeConflictArchive").params),
    { workspaceRoot: "/isolated-fixture", revision: "a".repeat(64), consent: true });
  await page.evaluate(() => window.show(true));
  await page.getByRole("navigation", { name: "Recovery files" }).getByText("Notes/Removed.textpack").waitFor();
  assert.equal(await page.getByRole("button", { name: "Review removed items" }).count(), 0);
  assert((await page.evaluate(() => window.calls)).some(call => call.method === "recoveryList" && call.params.path === "Notes/Removed.textpack"));
  const scoped = page.getByRole("navigation", { name: "Recovery files" });
  await page.getByRole("navigation", { name: "Interrupted files" }).getByText("Notes/Removed.textpack").click();
  await page.getByText("No current file with this identity was found.", { exact: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Keep current file" }).isDisabled(), true);
  await page.getByRole("button", { name: "Save attempt" }).click();
  await page.getByText("Attempted save", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Other retained version" }).click();
  await page.getByText("Captured edit", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Review this retained conflict" }).count(), 0);
  await scoped.getByRole("button", { name: /Notes\/Removed.textpack/ }).click();
  await page.getByText("Unique text").waitFor();
  await page.getByRole("button", { name: "Review this retained conflict" }).click();
  await page.getByText("This item was restored and then removed again.", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Keep 1 item in recovery" }).click();
  await page.getByText("Kept 1 item in recovery.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.method === "acknowledgeConflictArchive").at(-1).params),
    { workspaceRoot: "/isolated-fixture", revision: "a".repeat(64), consent: true, path: "Notes/Removed.textpack", copyId: "verified-copy" });
  console.log("PASS counted bulk review, exact per-copy review and explicit consent");
} finally {
  await browser?.close();
  await rm(output, { recursive: true, force: true });
}
