import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  stdin: { contents: `
    import { createRoot } from "react-dom/client";
    import { VaultDocumentGrid } from "./src/local-vault/VaultDocumentGrid";
    import { FolderPresentation } from "./src/local-vault/FolderPresentation";
    import { WorkspaceOverview } from "./src/local-vault/WorkspaceOverview";
    import { canViewVaultFolder } from "./src/local-vault/shared-vaults";
    import { FOLDER_PRESETS } from "./src/local-vault/folder-presets";
    import { createFolderViewPack, exportFolderDesign, parsePortableFolderDesign } from "./src/local-vault/folder-view";
    import { openPack } from "./src/local-vault/pack";
    import { folderStarter } from "./src/local-vault/folder-item-default";
    import { setVaultTransport } from "./src/local-vault/bridge";
    import { compileItemTypeBlueprint, ITEM_TYPE_STARTERS } from "./src/lib/presentation/item-type-blueprint";
    import { emptyDocumentSnapshot } from "./src/lib/documents/model";
    import { FOLDER_RECORD_QUERY_FIELD, encodeFolderRecordQuery } from "./src/lib/documents/folder-record-query";
    import { ADOPTED_BOARD_NOTE_ID, defaultAgentFolderView } from "./src/lib/presentation/agent-folder-view";
    import { parseFolderCollectionDesign } from "./src/local-vault/folder-view";

    const taskTemplate = compileItemTypeBlueprint({
      name: "Project tasks",
      fields: [{ id: "status", label: "Status", type: "enum", options: [
        { value: "todo", label: "To do" }, { value: "done", label: "Done" }
      ] }],
      collection: { layout: "board", groupBy: "status" }
    }, { id: "tasks" });
    const privateTask = { ...taskTemplate, id: "local.2b5924ef-0f74-4da4-a7fe-5b7f41d5376a" };
    const originalTask = { ...taskTemplate, id: "local.d72c3af4-5bcd-4d09-8a6e-91fcc2206266" };
    const portableTask = parsePortableFolderDesign(exportFolderDesign(privateTask));
    const decisionTemplate = compileItemTypeBlueprint(ITEM_TYPE_STARTERS.find(starter => starter.id === "decision-review").blueprint, { id: "decision-review" });
    let template = taskTemplate;
    const media = FOLDER_PRESETS.find(preset => preset.name === "Media production decision review");
    const folder = "Project";
    const view = createFolderViewPack(folder, media);
    const design = openPack(view.bytes, view.path, "design-revision").file;
    const sharedView = createFolderViewPack(folder, taskTemplate);
    const sharedDesign = openPack(sharedView.bytes, sharedView.path, "shared-design-revision").file;
    const old = { id: "original", path: "Project/Original.textpack", title: "Original policy", hash: "old-before-conflict" };
    const replacement = { id: "replacement", path: "Project/Replacement.textpack", title: "Replacement policy", hash: "new" };
    let mediaOpen = false;
    let sharedOpen = false;
    let replacementStatus = "";
    let superseded = false;
    const changes = [];
    window.decisionChanges = changes;
    window.openedDecisions = [];
    const editable = { path: "Project/Task.textpack", itemId: "task", canEditContent: true };
    const readOnly = { path: "Project/Other.textpack", itemId: "other", canEditContent: false };
    const root = createRoot(document.getElementById("root"));
    let status = "todo";
    let queryFixture = null;
    let noteAdoption = null;
    const adoptionViewHash = "a".repeat(64);
    const adoptionBoard = createFolderViewPack(folder,
      parseFolderCollectionDesign(JSON.stringify(defaultAgentFolderView("board"))));
    const adoptionDesign = openPack(adoptionBoard.bytes, adoptionBoard.path, adoptionViewHash).file;
    const originalNote = { path: "Project/Old note.textpack", itemId: "ordinary-old-note", title: "Old note", canEditContent: true };
    const queryItem = { path: "Source/Original task.textpack", itemId: "query-item", title: "Across folders", canEditContent: true };
    const unselected = { path: "Project/Immediate child.textpack", itemId: "unselected", title: "Immediate child", canEditContent: true };
    window.moves = [];
    window.sharedDesignReads = [];
    window.sharedOpens = [];
    setVaultTransport(async (method, params) => {
      if (noteAdoption && method === "folderViews") {
        if (!noteAdoption.query) return { files: [adoptionDesign] };
        const snapshot = JSON.parse(adoptionDesign.documentJSON);
        snapshot.content.fields[FOLDER_RECORD_QUERY_FIELD] = encodeFolderRecordQuery({ record_type: "note", source_folder_id: "folder_source" });
        return { files: [{ ...adoptionDesign, documentJSON: JSON.stringify(snapshot) }],
          query: { viewHash: adoptionViewHash, itemIds: [originalNote.itemId], incomplete: false } };
      }
      if (noteAdoption && method === "preview") {
        const document = emptyDocumentSnapshot({ id: noteAdoption.status ? ADOPTED_BOARD_NOTE_ID : "texttext.note", version: 1 });
        document.content.title = originalNote.title;
        document.content.body = "Original prose.";
        if (noteAdoption.status) document.content.fields.status = noteAdoption.status;
        return { title: document.content.title, document, excerpt: "" };
      }
      if (queryFixture && method === "folderViews") {
        const snapshot = JSON.parse(sharedDesign.documentJSON);
        snapshot.content.fields[FOLDER_RECORD_QUERY_FIELD] = encodeFolderRecordQuery({ record_type: "task", workflow_status: "todo" });
        const files = [{ ...sharedDesign, documentJSON: JSON.stringify(snapshot) }];
        const itemIds = status === "todo" ? [queryItem.itemId] : [];
        return queryFixture.connected === true ? { files, query: { itemIds, incomplete: false } } : { files };
      }
      if (queryFixture && method === "folderQuery") {
        if (!queryFixture.connected) throw new Error("The workspace is offline.");
        return { query: { viewHash: queryFixture.connected === "relay" ? sharedDesign.hash : "stale",
          itemIds: [queryItem.itemId], incomplete: false } };
      }
      if (queryFixture && method === "preview") {
        const document = emptyDocumentSnapshot(taskTemplate);
        document.content.title = params.path === queryItem.path ? queryItem.title : unselected.title;
        document.content.fields.status = status;
        return { title: document.content.title, document, excerpt: "" };
      }
      if (sharedOpen && method === "folderViews") {
        window.sharedDesignReads.push(params.folder);
        return { files: [sharedDesign] };
      }
      if (mediaOpen) {
        if (method === "folderViews") return { files: [design] };
        if (method === "decisionHistory") {
          return { previous: params.itemId === replacement.id && superseded ? [old] : [],
            next: params.itemId === old.id && superseded ? replacement : null,
            current: superseded ? replacement : null,
            candidates: params.itemId === replacement.id && replacementStatus === "adopted" && !superseded ? [old] : [],
            canSupersede: params.itemId === replacement.id && !superseded, hash: "current" };
        }
        if (method === "supersedeDecision") {
          changes.push(params);
          if (params.hash === "old-before-conflict") {
            old.hash = "older-refreshed";
            throw Error("The earlier decision changed. Review it before trying again.");
          }
          if (params.itemId !== old.id || params.replacementId !== replacement.id || params.hash !== old.hash) throw Error("Invalid replacement");
          superseded = true;
          return { changed: true };
        }
        if (method === "preview") {
          const record = params.path === old.path ? old : replacement;
          const document = emptyDocumentSnapshot({ id: media.id, version: media.version });
          document.content = { ...document.content, title: record.title, fields: {
            status: record === old ? "adopted" : replacementStatus,
            ...(record === old && superseded && { supersededBy: replacement.id }),
          } };
          return { title: record.title, document, excerpt: "" };
        }
      }
      if (method === "template" && template === portableTask) return { templateJSON: JSON.stringify(originalTask) };
      if (method !== "preview") throw new Error("Unexpected request: " + method);
      const itemTemplate = template === portableTask ? originalTask : template;
      const document = emptyDocumentSnapshot({ id: itemTemplate.id, version: itemTemplate.version });
      const title = params.path === editable.path ? template === taskTemplate || template === portableTask ? "Release notes" : "Use a portable format" : "Read-only task";
      document.content = { ...document.content, title, fields: { status: params.path === editable.path ? status : template === taskTemplate || template === portableTask ? "todo" : "open" } };
      return { title, document, excerpt: "" };
    });
    function render() {
      root.render(<VaultDocumentGrid key={template.id} listing={{ root: "workspace", items: [editable, readOnly] }}
        folder="Project" busy={false} folderTemplate={template} onOpen={() => {}}
        onMoveBoardCard={async move => { window.moves.push(move); status = move.to; render(); }} />);
    }
    window.openPortableBoard = () => { template = portableTask; status = "todo"; render(); };
    window.openDecisionReview = () => { template = decisionTemplate; status = "open"; render(); };
    function renderMedia() {
      const entries = replacementStatus ? [old, replacement] : [old];
      root.render(<FolderPresentation key="media-board" listing={{ root: "workspace", items: entries.map(entry =>
        ({ path: entry.path, itemId: entry.id, canEditContent: true })) }}
        folder={folder} busy={false} onOpen={() => {}}
        onCreateDecision={look => { replacementStatus = folderStarter(look, {}).fields.status; renderMedia(); }}
        onMoveBoardCard={async move => { replacementStatus = move.to; renderMedia(); return "server"; }}
        decisionActions={{ open: id => window.openedDecisions.push(id), saved: renderMedia }} />);
    }
    window.openMediaReview = () => { mediaOpen = true; renderMedia(); };
    window.openSharedFolder = (scopeType) => {
      mediaOpen = false; sharedOpen = true; template = taskTemplate; status = "todo";
      const access = { fullAccess: false, grants: [{ scopeType, scopeKey: scopeType === "folder" ? folder : "task", role: "viewer" }] };
      const items = [{ ...editable, canEditContent: false }, ...(scopeType === "folder" ? [{ path: sharedDesign.path, title: "Folder view" }] : [])];
      root.render(<WorkspaceOverview listing={{ root: "shared", fullAccess: false, items }} folder={folder}
        sharedView canReadFolderDesign={canViewVaultFolder(access, folder)} canCreate={false}
        busy={false} onOpen={path => window.sharedOpens.push(path)}
        onMoveBoardCard={async move => { window.moves.push(move); return "server"; }} />);
    };
    function renderQuery() {
      root.render(<FolderPresentation key={String(queryFixture.connected) + "-query"} listing={{
        root: "workspace", items: [queryItem, unselected],
      }} folder={folder} busy={false} onOpen={() => {}}
      onMoveBoardCard={async move => { window.moves.push(move); status = move.to; renderQuery(); return "server"; }} />);
    }
    window.openQueriedFolder = connected => { status = "todo"; queryFixture = { connected }; renderQuery(); };
    function renderAdoption() {
      root.render(<FolderPresentation key="adoption" listing={{ root: "workspace", items: [noteAdoption.query ? { ...originalNote, path: "Source/Old note.textpack" } : originalNote], folderIdentities: [{ itemId: "folder_board", relativePath: folder }] }}
        folder={folder} busy={false} onOpen={() => {}}
        onMoveBoardCard={async move => { window.moves.push(move); noteAdoption.status = move.to; renderAdoption(); return "server"; }} />);
    }
    window.openAdoption = (query = false) => { queryFixture = null; noteAdoption = { status: null, query }; renderAdoption(); };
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
  await page.evaluate(() => window.openPortableBoard());
  await todo.getByRole("combobox", { name: "Status for Release notes" }).selectOption("done");
  await done.getByRole("button", { name: "Release notes" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.moves.at(-1)), {
    itemId: "task", path: "Project/Task.textpack", template: { id: "local.d72c3af4-5bcd-4d09-8a6e-91fcc2206266", version: 1 }, field: "status", from: "todo", to: "done",
  });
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
  await page.evaluate(() => window.openMediaReview());
  await page.getByRole("button", { name: "New decision", exact: true }).click();
  const mediaBoard = page.getByRole("group", { name: "Media production decision review" });
  const replacementCard = mediaBoard.getByRole("listitem").filter({ hasText: "Replacement policy" });
  await replacementCard.getByRole("combobox", { name: "Decision status for Replacement policy" }).selectOption("adopted");
  await adopted.getByRole("button", { name: "Replacement policy", exact: true }).waitFor();
  await replacementCard.getByText("Decision history", { exact: true }).click();
  const historyPanel = page.getByRole("region", { name: "Decision history for Replacement policy" });
  const chooses = historyPanel.getByRole("combobox", { name: "Decision to replace" });
  await chooses.selectOption("original");
  await historyPanel.getByRole("button", { name: "Confirm replacement" }).click();
  await historyPanel.getByRole("alert").filter({ hasText: "The earlier decision changed" }).waitFor();
  await historyPanel.getByRole("button", { name: "Confirm replacement" }).click();
  await historyPanel.getByText("Current decision", { exact: true }).waitFor();
  await historyPanel.getByRole("button", { name: "Original policy", exact: true }).click();
  const archive = mediaBoard.getByRole("region", { name: "Superseded", exact: true });
  const previousCard = archive.getByRole("listitem").filter({ hasText: "Original policy" });
  await previousCard.waitFor();
  assert.equal(await previousCard.getByRole("combobox").count(), 0);
  await previousCard.getByText("Decision history", { exact: true }).click();
  const previousPanel = page.getByRole("region", { name: "Decision history for Original policy" });
  await previousPanel.getByText("Superseded by the current decision", { exact: true }).waitFor();
  await previousPanel.getByRole("button", { name: "Replacement policy", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.openedDecisions), ["original", "replacement"]);
  assert.deepEqual(await page.evaluate(() => window.decisionChanges.map(({ itemId, replacementId, hash }) => ({ itemId, replacementId, hash }))), [
    { itemId: "original", replacementId: "replacement", hash: "old-before-conflict" },
    { itemId: "original", replacementId: "replacement", hash: "older-refreshed" },
  ]);
  await page.setViewportSize({ width: 390, height: 700 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.evaluate(() => window.openSharedFolder("folder"));
  const sharedBoard = page.getByRole("group", { name: "Project tasks" });
  const sharedCard = sharedBoard.getByRole("region", { name: "To do", exact: true }).getByRole("button", { name: "Release notes" });
  await sharedCard.click();
  assert.deepEqual(await page.evaluate(() => window.sharedOpens), ["Project/Task.textpack"]);
  assert.equal(await sharedBoard.getByRole("combobox").count(), 0);
  assert.equal(await sharedBoard.locator('[draggable="true"]').count(), 0);
  assert.equal(await page.getByRole("button", { name: /Folder view/ }).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.sharedDesignReads), ["Project"]);
  await page.evaluate(() => window.openSharedFolder("item"));
  await sharedBoard.waitFor({ state: "detached" });
  await page.getByRole("button", { name: /Release notes/ }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.sharedDesignReads), ["Project"]);
  await page.evaluate(() => window.openQueriedFolder(true));
  const queryCard = page.getByRole("combobox", { name: "Status for Across folders" });
  await queryCard.waitFor();
  assert.equal(await page.getByRole("button", { name: "Immediate child" }).count(), 0);
  await queryCard.selectOption("done");
  await queryCard.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.moves.at(-1).path), "Source/Original task.textpack");
  await page.evaluate(() => window.openQueriedFolder("relay"));
  await queryCard.waitFor();
  await page.evaluate(() => window.openQueriedFolder("stale"));
  await page.getByText("Connect or open this query in the web workspace").waitFor();
  assert.equal(await queryCard.count(), 0);
  await page.evaluate(() => window.openQueriedFolder(false));
  await page.getByText("Connect or open this query in the web workspace").waitFor();
  assert.equal(await page.getByRole("button", { name: "Immediate child" }).count(), 0);
  await page.evaluate(() => window.openAdoption());
  const ordinaryCard = page.getByRole("region", { name: "Unsorted", exact: true }).getByRole("combobox", { name: "Status for Old note" });
  await ordinaryCard.selectOption("done");
  const adoptedNote = page.getByRole("region", { name: "Done", exact: true }).getByRole("combobox", { name: "Status for Old note" });
  await adoptedNote.waitFor();
  assert.deepEqual(await page.evaluate(() => window.moves.at(-1).adoptViewHash), "a".repeat(64));
  assert.equal(await adoptedNote.inputValue(), "done");
  await page.evaluate(() => window.openAdoption(true));
  await ordinaryCard.selectOption("done");
  await adoptedNote.waitFor();
  const queryMove = await page.evaluate(() => window.moves.at(-1));
  assert.equal(queryMove.path, "Source/Old note.textpack");
  assert.deepEqual(queryMove.queryBoard, { folderPath: "Project", folderId: "folder_board" });
  console.log("PASS board edits, explicit note adoption, decision resolution, query writeback, scoped access, and narrow light/dark layout.");
} finally {
  await browser.close();
}
