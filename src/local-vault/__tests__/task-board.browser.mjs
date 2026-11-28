import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  stdin: { contents: `
    import { createRoot } from "react-dom/client";
    import { VaultDocumentGrid } from "./src/local-vault/VaultDocumentGrid";
    import { setVaultTransport } from "./src/local-vault/bridge";
    import { compileItemTypeBlueprint, ITEM_TYPE_STARTERS } from "./src/lib/presentation/item-type-blueprint";
    import { emptyDocumentSnapshot } from "./src/lib/documents/model";

    const taskTemplate = compileItemTypeBlueprint({
      name: "Project tasks",
      fields: [{ id: "status", label: "Status", type: "enum", options: [
        { value: "todo", label: "To do" }, { value: "done", label: "Done" }
      ] }],
      collection: { layout: "board", groupBy: "status" }
    }, { id: "tasks" });
    const decisionTemplate = compileItemTypeBlueprint(ITEM_TYPE_STARTERS.find(starter => starter.id === "decision-review").blueprint, { id: "decision-review" });
    let template = taskTemplate;
    const editable = { path: "Project/Task.textpack", itemId: "task", canEditContent: true };
    const readOnly = { path: "Project/Other.textpack", itemId: "other", canEditContent: false };
    const root = createRoot(document.getElementById("root"));
    let status = "todo";
    window.moves = [];
    setVaultTransport(async (method, params) => {
      if (method !== "preview") throw new Error("Unexpected request: " + method);
      const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
      const title = params.path === editable.path ? template === taskTemplate ? "Release notes" : "Use a portable format" : "Read-only task";
      document.content = { ...document.content, title, fields: { status: params.path === editable.path ? status : template === taskTemplate ? "todo" : "open" } };
      return { title, document, excerpt: "" };
    });
    function render() {
      root.render(<VaultDocumentGrid key={template.id} listing={{ root: "workspace", items: [editable, readOnly] }}
        folder="Project" busy={false} folderTemplate={template} onOpen={() => {}}
        onMoveBoardCard={async move => { window.moves.push(move); status = move.to; render(); }} />);
    }
    window.openDecisionReview = () => { template = decisionTemplate; status = "open"; render(); };
    render();
  `, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true, write: false, outdir: "/tmp/texttext-task-board-fixture", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.setDefaultTimeout(7000);
  await page.route("https://board.test/**", route => route.fulfill({ contentType: "text/html", body: '<main class="vault-app" id="root"></main>' }));
  await page.goto("https://board.test/");
  await page.addStyleTag({ content: await readFile("src/local-vault/style.css", "utf8") });
  await page.addStyleTag({ content: ".vault-app { display: block; min-height: 100vh; height: auto; padding: 1rem; }" });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const todo = page.getByRole("region", { name: "To do", exact: true });
  const done = page.getByRole("region", { name: "Done", exact: true });
  const task = todo.getByRole("listitem").filter({ hasText: "Release notes" });
  await task.getByRole("combobox").waitFor();
  const readOnly = todo.getByRole("listitem").filter({ hasText: "Read-only task" });
  await readOnly.waitFor();
  assert.equal(await readOnly.getByRole("combobox").count(), 0);
  await task.dragTo(done);
  await done.getByRole("button", { name: "Release notes" }).waitFor();
  const picker = done.getByRole("combobox", { name: "Status for Release notes" });
  await picker.focus();
  assert(await picker.evaluate(element => document.activeElement === element));
  await picker.selectOption("todo");
  const movedPicker = todo.getByRole("combobox", { name: "Status for Release notes" });
  await movedPicker.waitFor();
  assert(await movedPicker.evaluate(element => document.activeElement === element));
  assert.deepEqual(await page.evaluate(() => window.moves.map(({ itemId, field, from, to }) => ({ itemId, field, from, to }))), [
    { itemId: "task", field: "status", from: "todo", to: "done" },
    { itemId: "task", field: "status", from: "done", to: "todo" },
  ]);
  await page.evaluate(() => window.openDecisionReview());
  const openDecision = page.getByRole("region", { name: "Open", exact: true });
  const decision = openDecision.getByRole("combobox", { name: "Decision status for Use a portable format" });
  await decision.selectOption("adopted");
  const adopted = page.getByRole("region", { name: "Adopted", exact: true });
  const adoptedDecision = adopted.getByRole("combobox", { name: "Decision status for Use a portable format" });
  await adoptedDecision.waitFor();
  assert.deepEqual(await adoptedDecision.getByRole("option").allTextContents(), ["Adopted", "Open"]);
  assert.deepEqual(await page.evaluate(() => window.moves.at(-1)), {
    itemId: "task", path: "Project/Task.textpack", template: { id: "decision-review", version: 1 }, field: "status", from: "open", to: "adopted",
  });
  await page.setViewportSize({ width: 390, height: 700 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  console.log("PASS task drag, focusable status select, decision resolution, workflow restrictions, read-only cards and narrow light/dark layout.");
} finally {
  await browser.close();
}
