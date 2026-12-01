import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const output = await mkdtemp(path.join(tmpdir(), "texttext-story-link-"));
const entry = path.join(output, "entry.tsx");
const link = "[Link](<https://example.com/article>)";

let browser;
try {
  await symlink(path.join(repo, "node_modules"), path.join(output, "node_modules"));
  await writeFile(entry, `
    import { createRoot } from "react-dom/client";
    import { OpenVaultEditor } from ${JSON.stringify(path.join(repo, "src/local-vault/VaultApp"))};
    import { setVaultTransport } from ${JSON.stringify(path.join(repo, "src/local-vault/bridge"))};
    import { emptyDocumentSnapshot } from ${JSON.stringify(path.join(repo, "src/lib/documents/model"))};
    const doc = emptyDocumentSnapshot({ id: "texttext.article", version: 1 });
    doc.content.title = "Editor selection fixture";
    doc.content.body = "Unformatted control";
    let file = { path: "Story.textpack", hash: "1",
      markdown: '---\\ntextTextId: "11111111-1111-4111-8111-111111111111"\\nkind: "article"\\n---\\n\\nUnformatted control',
      documentJSON: JSON.stringify(doc) };
    window.fixtureSaved = () => JSON.parse(file.documentJSON).content.body;
    setVaultTransport(async (method, params) => {
      if (method === "collaborationConfig") return null;
      if (method === "read") return file;
      if (method === "write") {
        if (params.path !== file.path || params.hash !== file.hash) throw Error("Fixture write compare-and-set failed");
        file = { ...file, ...params, hash: String(Number(file.hash) + 1) };
        return file;
      }
      return null;
    });
    createRoot(document.getElementById("root")).render(<OpenVaultEditor initial={file} root="isolated-story-fixture"
      startEditing onChanged={() => {}} onRemoved={() => {}} registerFlush={flush => { window.fixtureFlush = flush; }} />);
  `);
  await buildLocalVault({ entry, output });
  const engine = process.argv.includes("--webkit") ? webkit : chromium;
  browser = await engine.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route(/^https?:/, route => route.abort());
  await page.addInitScript(() => {
    const trace = [];
    const body = () => document.querySelector('[aria-label="Document body"]');
    const selectedSource = () => {
      const selection = window.getSelection();
      return selection?.rangeCount ? selection.getRangeAt(0).cloneContents().textContent : "";
    };
    const record = (name, detail) => trace.push({ name, selection: selectedSource(), body: body()?.textContent, ...detail });
    window.storyTrace = trace;
    window.recordStorySelection = record;
    window.addEventListener("texttext:document-set-caret", event => record("caret", { ...event.detail, ownSurface: event.target === body() }));
    document.addEventListener("beforeinput", event => {
      if (event.target === body()) record("beforeinput", { type: event.inputType });
    }, true);
    document.addEventListener("input", event => {
      if (event.target === body()) record("input", { type: event.inputType });
    }, true);
  });
  await page.goto(pathToFileURL(path.join(output, "index.html")).href);
  const body = page.getByRole("textbox", { name: "Document body", exact: true });
  await body.waitFor();
  async function replaceBody(text) {
    await body.selectText();
    await page.evaluate(() => window.recordStorySelection("select-all"));
    await page.keyboard.insertText(text);
  }
  async function assertSaved(expected) {
    assert.equal(await body.textContent(), expected);
    assert.equal(await page.evaluate(async () => {
      if (!await window.fixtureFlush()) throw Error("Fixture flush failed");
      return window.fixtureSaved();
    }), expected);
  }
  await replaceBody("Link");
  const control = await page.evaluate(() => window.storyTrace.splice(0));
  assert.deepEqual(control.filter(event => event.name === "beforeinput").map(event => event.selection), ["Unformatted control"]);
  await assertSaved("Link");

  const toolbar = page.getByRole("toolbar", { name: "Format selected story text" });
  const cases = [
    { format: "Link", source: "Link", start: 0, end: 4, rendered: link, anchor: 0, head: link.length, selected: link },
    { format: "Link", source: "Link", start: 4, end: 0, rendered: link, anchor: link.length, head: 0, selected: link },
    { format: "Bold", source: "Draft text", start: 6, end: 10, rendered: "Draft **text**", anchor: 8, head: 12, selected: "text" },
    { format: "Heading", source: "Draft heading", start: 0, end: 13, rendered: "# Draft heading", anchor: 0, head: 15, selected: "# Draft heading" },
  ];
  for (const { format, source, start, end, rendered, anchor, head, selected } of cases) {
    if (await body.textContent() !== source) {
      await replaceBody(source);
      await assertSaved(source);
    }
    await body.evaluate((element, { start, end }) => {
      element.focus();
      const text = element.querySelector("[data-tt-ln]").firstChild;
      window.getSelection().setBaseAndExtent(text, start, text, end);
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, { start, end });
    let action = toolbar.getByRole("button", { name: format, exact: true });
    if (format === "Link") {
      await action.click();
      const form = page.getByRole("form", { name: "Add story link", exact: true });
      await form.getByRole("textbox", { name: "Link address" }).fill("example.com/article");
      action = form.getByRole("button", { name: "Add link", exact: true });
    }

    // Force the animation callback between select-all and native insertion.
    // The old editor collapsed the user's selection in that exact gap.
    await page.evaluate(() => {
      window.storyTrace.length = 0;
      const callbacks = new Map();
      const request = window.requestAnimationFrame;
      const cancel = window.cancelAnimationFrame;
      let next = -1;
      window.requestAnimationFrame = callback => { const id = next--; callbacks.set(id, callback); return id; };
      window.cancelAnimationFrame = id => { if (id < 0) callbacks.delete(id); else cancel(id); };
      window.releaseStoryFrames = () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        for (const callback of callbacks.values()) callback(performance.now());
      };
    });
    await action.click();
    await page.waitForFunction(expected => document.querySelector('[aria-label="Document body"]')?.textContent === expected, rendered, { polling: 20 });
    const committed = await body.evaluate(element => {
      const selection = window.getSelection();
      const rootOffset = (node, offset) => {
        if (!node || !element.contains(node)) return null;
        const range = document.createRange();
        range.selectNodeContents(element);
        range.setEnd(node, offset);
        return range.cloneContents().textContent.length;
      };
      return { focus: document.activeElement === element,
        text: selection.rangeCount ? selection.getRangeAt(0).cloneContents().textContent : "",
        anchor: rootOffset(selection.anchorNode, selection.anchorOffset), head: rootOffset(selection.focusNode, selection.focusOffset) };
    });
    await body.selectText();
    await page.evaluate(() => {
      window.recordStorySelection("select-all");
      window.releaseStoryFrames();
      window.recordStorySelection("released");
    });
    await page.keyboard.insertText("Heading");
    const trace = await page.evaluate(() => window.storyTrace);
    const beforeInput = trace.find(event => event.name === "beforeinput");
    assert.equal(beforeInput?.selection, rendered, JSON.stringify(trace));
    assert.deepEqual(trace.map(event => event.name), ["caret", "select-all", "released", "beforeinput", "input"]);
    assert.equal(trace[0].ownSurface, true);
    assert.equal(trace[4].body, "Heading");
    assert.deepEqual(committed, { focus: true, text: selected, anchor, head });
    assert.deepEqual([trace[0].anchor, trace[0].head], [anchor, head]);
    await assertSaved("Heading");
  }
  assert.deepEqual(errors, []);
  console.log(`PASS ${engine.name()} story formatting placement precedes select-all; both selection directions and saved body are exact`);
} finally {
  try { await browser?.close(); } finally { await rm(output, { recursive: true, force: true }); }
}
