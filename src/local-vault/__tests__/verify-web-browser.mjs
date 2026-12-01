import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { chromium } from "playwright";
import { build } from "esbuild";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const output = await mkdtemp(path.join(tmpdir(), "texttext-web-vault-"));
let browser;
try {
  await buildLocalVault({ entry: "src/local-vault/__tests__/web-entry.tsx", output });
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `import {createRoot} from 'react-dom/client';
import {ConnectPanel} from './src/components/ConnectPanel';
import './src/styles/apple.css';
import './src/styles/connect.css';
createRoot(document.getElementById('root')).render(<div className="applecms connect-shell">
 <main className="connect-main connect-onboarding">
  <ConnectPanel initialTokens={[]} origin="https://texttext.app">{null}</ConnectPanel>
 </main></div>);`,
    },
    outfile: path.join(output, "notebook-connect.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    plugins: [{
      name: "connect-server-actions-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^@\/app\/editor\/token-actions$/ }, () => ({ path: "token-actions", namespace: "fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const createApiTokenAction = () => null, listApiTokensAction = () => [], revokeApiTokenAction = () => null;" }));
      },
    }],
  });
  await build({ entryPoints: ["src/lib/vault/collaboration.ts"], outfile: path.join(output, "collaboration.mjs"), bundle: true, platform: "node", format: "esm" });
  const { seedVaultCollaboration, applyVaultCollaboration, reconcileVaultCollaborationEpoch } = await import(path.join(output, "collaboration.mjs"));
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const waitFor = async (predicate) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Timed out waiting for web vault file save.");
  };
  await build({ entryPoints: ["src/lib/presentation/templates.ts"], outfile: path.join(output, "templates.mjs"), bundle: true, platform: "node", format: "esm" });
  const { BUILTIN_TEMPLATES } = await import(path.join(output, "templates.mjs"));
  await build({ entryPoints: ["src/local-vault/folder-presets.ts"], outfile: path.join(output, "folder-presets.mjs"), bundle: true, platform: "node", format: "esm" });
  const { FOLDER_PRESETS } = await import(path.join(output, "folder-presets.mjs"));
  const bookmarkLayout = FOLDER_PRESETS.find(preset => preset.id === "texttext.folder-bookmark-library");
  assert.ok(bookmarkLayout);
  const id = "4c417b9d-f935-40c4-a537-7cb70658f898";
  const document = { schemaVersion: 1, content: { title: "Web note", body: "Original body", fields: {}, tags: [], assets: [] }, presentation: { template: { id: "texttext.note", version: 1 }, theme: {} } };
  const prefix = "Document.textbundle/";
  const initial = zipSync({ [prefix + "text.md"]: strToU8(`---\ntextTextId: "${id}"\ntitle: "Web note"\n---\n\nOriginal body`), [prefix + "document.json"]: strToU8(JSON.stringify(document)), [prefix + "assets/preserved.bin"]: new Uint8Array([7, 8, 9]) });
  const files = new Map([[id, { path: "Notes/Web.textpack", bytes: initial }]]);
  const collaboration = new Map();
  const retainedEpochs = new Map(), recoveryReceipts = new Map();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const failures = [], unexpected = [];
  let signedOut = false, assistantEnabled = false;
  const assistantRequests = [], decisions = [];
  let releasePassage;
  const proposals = new Map();
  let proposalSequence=0, writesApplied=0, dropApprovalResponse=true;
  page.on("pageerror", (error) => failures.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== "https://vault.test") { unexpected.push(request.url()); await route.abort(); return; }
    if (url.pathname === "/api/ai") {
      if (request.method() === "GET") await route.fulfill({json:{enabled:assistantEnabled,provider:"Test provider"}});
      else { const payload=request.postDataJSON(); assistantRequests.push(payload); assert.equal(payload.context.postId,id);
        if (payload.editSelectedPassage) {
          assert.equal(payload.context.mode, "suggestion");
          assert.equal(payload.context.includeItem, false);
          await new Promise(resolve => { releasePassage = resolve; });
          await route.fulfill({ contentType: "application/x-ndjson", body: '{"type":"complete","text":"Late fixture response"}\n' }).catch(() => {});
          return;
        }
        assert.equal(payload.context.mode,"workspace_review");
        const prompt=payload.messages.at(-1).content;
        const writes=[];
        if(prompt.startsWith("Propose")){const proposal={id:`00000000-0000-4000-8000-${String(++proposalSequence).padStart(12,"0")}`,kind:"workspace",tool:"update_item",title:"Update Web note",summary:"Replace the body of Web note",arguments:{id,body:"Approved through assistant",if_match:digest(files.get(id).bytes)},expiresAt:new Date(Date.now()+60000).toISOString(),status:"pending",stale:prompt.includes("stale")};proposals.set(proposal.id,proposal);writes.push(proposal);}
        await route.fulfill({contentType:"application/x-ndjson",body:JSON.stringify({type:"text",text:"Canonical answer"})+"\n"+JSON.stringify({type:"complete",text:"Canonical answer",writeProposals:writes})+"\n"}); }
      return;
    }
    if(url.pathname.startsWith("/api/ai/proposals/")){
      const proposal=proposals.get(url.pathname.split("/").at(-1));assert.ok(proposal);
      if(request.method()==="GET"){await route.fulfill({json:{proposal}});return;}
      const decision=request.postDataJSON().decision;decisions.push({id:proposal.id,decision});
      if(decision==="deny"){proposal.status="denied";await route.fulfill({json:{status:"denied",proposalId:proposal.id}});return;}
      if(proposal.status==="completed"){await route.fulfill({json:{receipt:{text:"Change saved.",proposalId:proposal.id}}});return;}
      if(proposal.stale){await route.fulfill({status:422,json:{error:"This item changed. Ask for a new proposal."}});return;}
      const entries=unzipSync(files.get(id).bytes);const doc=JSON.parse(strFromU8(entries[prefix+"document.json"]));doc.content.body="Approved through assistant";entries[prefix+"document.json"]=strToU8(JSON.stringify(doc));entries[prefix+"text.md"]=strToU8(strFromU8(entries[prefix+"text.md"]).replace("Original body","Approved through assistant"));files.set(id,{path:"Notes/Web.textpack",bytes:zipSync(entries)});
      proposal.status="completed";writesApplied++;if(dropApprovalResponse){dropApprovalResponse=false;await route.abort("failed");return;}await route.fulfill({json:{receipt:{text:"Change saved.",proposalId:proposal.id}}});return;
    }
    if (url.pathname === "/api/auth/csrf") { await route.fulfill({ json: { csrfToken: "test-csrf" } }); return; }
    if (url.pathname === "/api/auth/signout") {
      assert.equal(request.method(), "POST");
      assert.equal(new URLSearchParams(request.postData()).get("csrfToken"), "test-csrf");
      signedOut = true;
      await route.fulfill({ json: { url: "https://vault.test/signin" } }); return;
    }
    if (url.pathname === "/signin") { await route.fulfill({ body: "Signed out", contentType: "text/html" }); return; }
    if (url.pathname === "/api/agent/notebook-instructions") {
      assert.equal(request.method(), "GET");
      assert.deepEqual(Object.fromEntries(url.searchParams), { workspaceId: "workspace", list: "1" });
      await route.fulfill({ json: { paths: [] } });
      return;
    }
    if (url.pathname === "/api/vault/workspaces") {
      assert.equal(request.method(), "GET");
      await route.fulfill({ json: { defaultWorkspaceId: "workspace", workspaces: [{ id: "workspace", name: "Web test workspace", access: "owner" }] } });
      return;
    }
    if (url.pathname === "/api/vault/workspace/account") { await route.fulfill({json:{email:"test@example.com",name:"Test account",identities:[],workspaceName:"Web test workspace"}}); return; }
    if (url.pathname === "/api/vault/workspace/access") {
      await route.fulfill({ json: { fullAccess: true, isOwner: true, canEditContent: true, canComment: true, canManageShares: true, grants: [] } }); return;
    }
    if (url.pathname === "/api/vault/workspace/sidebar-titles") {
      const titles = request.postDataJSON().items.flatMap(item => {
        const file = files.get(item.id);
        if (file?.path !== item.path) return [];
        const snapshot = JSON.parse(strFromU8(unzipSync(file.bytes)[prefix + "document.json"]));
        return [{ path: item.path, title: snapshot.content.title }];
      });
      await route.fulfill({ json: { titles } }); return;
    }
    if (url.pathname === "/api/vault/workspace/personal-reading") {
      assert.equal(request.postDataJSON().action, "list");
      await route.fulfill({ json: { readIds: [] } }); return;
    }
    if (url.pathname === "/api/vault/workspace/items") {
      if (url.searchParams.has("folderViews")) {
        const files = url.searchParams.get("folderViews") === "Bookmarks" ? [{
          path: "Bookmarks/Folder view.textpack", hash: "bookmark-layout",
          documentJSON: JSON.stringify({ ...document, content: { ...document.content, fields: { texttextFolderView: "v1" } },
            presentation: { ...document.presentation, template: { id: bookmarkLayout.id, version: bookmarkLayout.version } } }),
          templateJSON: JSON.stringify(bookmarkLayout),
        }] : [];
        await route.fulfill({ json: { files } }); return;
      }
      if (url.searchParams.has("templateSources")) {
        await route.fulfill({ json: { paths: [...files.values()].filter(file => file.path === "Templates/Research.textpack").map(file => file.path) } }); return;
      }
      if (url.searchParams.has("wait")) await new Promise((resolve) => setTimeout(resolve, 250));
      const items = [...files].map(([itemId, file]) => ({ itemId, relativePath: file.path, revision: digest(file.bytes) }));
      const revision = digest(JSON.stringify(items));
      if (request.headers()["if-none-match"] === `"${revision}"`) await route.fulfill({ status: 304 });
      else await route.fulfill({ json: { items, revision, folders: ["Projects", "Projects/Editorial"] } });
      return;
    }
    if (url.pathname.startsWith("/api/vault/workspace/items/")) {
      if (url.pathname.endsWith("/collaboration")) {
        const itemId = url.pathname.split("/").at(-2), file = files.get(itemId);
        if (!file) { await route.fulfill({ status: 404 }); return; }
        let state = collaboration.get(itemId);
        if (!state || state.revision !== digest(file.bytes)) {
          if (state) retainedEpochs.set(`${itemId}:${state.epoch}`, { version: 1, state, deleted: false });
          state = seedVaultCollaboration(file.bytes, itemId, (state?.epoch ?? 0) + 1);
          collaboration.set(itemId, state);
        }
        if (request.method() === "POST") {
          const payload = request.postDataJSON();
          if (payload.recoveryUpdate !== undefined) {
            const key = `${itemId}:${payload.operationId}`;
            const requestHash = digest(JSON.stringify([payload.epoch, payload.recoveryUpdate]));
            const previous = recoveryReceipts.get(key);
            if (previous) { assert.equal(previous.requestHash, requestHash); await route.fulfill({ json: previous.result }); return; }
            const retained = retainedEpochs.get(`${itemId}:${payload.epoch}`);
            assert.ok(retained, "Fixture must retain the replaced epoch before recovery");
            const recovered = reconcileVaultCollaborationEpoch(retained, payload.recoveryUpdate, state, file.bytes, file.path);
            assert.equal(recovered.status, "merged");
            files.set(itemId, { ...file, bytes: recovered.bytes }); collaboration.set(itemId, recovered.state);
            const result = { status: "written", revision: recovered.state.revision };
            recoveryReceipts.set(key, { requestHash, result }); await route.fulfill({ json: result }); return;
          }
          if (payload.epoch !== state.epoch) { await route.fulfill({ status: 409, json: { code: "epoch_changed" } }); return; }
          const applied = applyVaultCollaboration(state, file.bytes, payload.updates);
          files.set(itemId, { ...file, bytes: applied.bytes });
          collaboration.set(itemId, applied.state);
          await route.fulfill({ json: { status: "written", revision: applied.state.revision } }); return;
        }
        if (url.searchParams.has("waitMs") && Number(url.searchParams.get("epoch")) === state.epoch && Number(url.searchParams.get("seq")) === state.seq) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          await route.fulfill({ json: { epoch: state.epoch, seq: state.seq, unchanged: true, canEditContent: true, canComment: true } }); return;
        }
        await route.fulfill({ json: { ...state, relativePath: file.path, canEditContent: true, canComment: true } }); return;
      }
      const itemId = url.pathname.split("/").at(-1), stored = files.get(itemId);
      if (url.searchParams.get("metadata") === "template" && stored) {
        const entries=unzipSync(stored.bytes);
        await route.fulfill({json:{path:stored.path,hash:digest(stored.bytes),templateJSON:entries[prefix+"template.json"]?strFromU8(entries[prefix+"template.json"]):null}});return;
      }
      if (url.searchParams.get("metadata") === "preview" && stored) {
        const snapshot = JSON.parse(strFromU8(unzipSync(stored.bytes)[prefix + "document.json"]));
        await route.fulfill({ json: { title: snapshot.content.title, excerpt: snapshot.content.body.slice(0, 400), document: snapshot, incompleteFields: [] } }); return;
      }
      if (request.method() === "PUT") {
        const headers = request.headers();
        if (stored && headers["if-match"] !== `"${digest(stored.bytes)}"`) { await route.fulfill({ status: 409, json: { status: "conflict" } }); return; }
        const bytes = request.postDataBuffer();
        const relativePath = decodeURIComponent(headers["x-texttext-path"]);
        files.set(itemId, { path: relativePath, bytes });
        await route.fulfill({ json: { status: "written", itemId, relativePath, revision: digest(bytes) } });
      } else if (!stored) await route.fulfill({ status: 404 });
      else await route.fulfill({ body: Buffer.from(stored.bytes), contentType: "application/zip", headers: { ETag: `"${digest(stored.bytes)}"`, "X-TextText-Path": encodeURIComponent(stored.path) } });
      return;
    }
    if (/^\/vault\/cover-[a-zA-Z0-9-]+\.jpg$/.test(url.pathname)) {
      await route.fulfill({body:await readFile(path.join(output,path.basename(url.pathname))),contentType:"image/jpeg"});return;
    }
    if (url.pathname.endsWith("/app.js") || url.pathname.endsWith("/mirror-policy.js") || url.pathname.endsWith("/app.css")) {
      const leaf = url.pathname.split("/").at(-1);
      await route.fulfill({ body: await readFile(path.join(output, leaf)), contentType: leaf.endsWith(".js") ? "application/javascript" : "text/css" }); return;
    }
    if (url.pathname === "/connect") {
      await route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/notebook-connect.css"><div id="root"></div><script src="/notebook-connect.js"></script>' });
      return;
    }
    if (["/notebook-connect.js", "/notebook-connect.css"].includes(url.pathname)) {
      await route.fulfill({ body: await readFile(path.join(output, path.basename(url.pathname))), contentType: url.pathname.endsWith(".js") ? "application/javascript" : "text/css" });
      return;
    }
    if (url.pathname === "/vault/workspace") {
      const html = (await readFile(path.join(output, "index.html"), "utf8")).replace("connect-src 'none'", "connect-src 'self'");
      await route.fulfill({ body: html, contentType: "text/html" }); return;
    }
    unexpected.push(url.pathname); await route.abort();
  });
  await page.goto("https://vault.test/vault/workspace");
  await page.getByRole("navigation", { name: "Folders" }).waitFor();
  const sidebar = page.getByRole("navigation", { name: "Folders" });
  const folder = name => sidebar.locator(`summary[title="${name}"]`);
  await sidebar.getByRole("button", { name: "Expand Projects", exact: true }).click();
  await folder("Projects/Editorial").click();
  const connectAgent = page.getByRole("link", { name: "Connect your agent", exact: true });
  assert.equal(await connectAgent.getAttribute("href"), "/connect#connect-native-cli");
  await connectAgent.click();
  await page.waitForURL("https://vault.test/connect#connect-native-cli");
  const chooser = page.getByRole("region", { name: "Choose your agent" });
  await chooser.getByText("Claude Code", { exact: true }).click();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://vault.test" });
  await chooser.getByRole("button", { name: "Copy Claude setup command" }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "claude mcp add --transport http --scope user --client-id texttext-native-cli --callback-port 42675 texttext https://texttext.app/api/mcp");
  await chooser.getByRole("button", { name: "Copy Claude sign-in command" }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "claude mcp login texttext");
  const connectViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await chooser.getByText("Codex CLI", { exact: true }).click();
  assert.equal(await chooser.getByRole("button", { name: "Copy Claude setup command" }).count(), 0);
  const codexCopy = chooser.getByRole("button", { name: "Copy Codex setup command" });
  const codexBounds = await codexCopy.boundingBox();
  assert.ok(codexBounds && codexBounds.x >= 0 && codexBounds.x + codexBounds.width <= 390);
  await codexCopy.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "codex mcp add texttext --url https://texttext.app/api/mcp");
  assert.ok(await page.getByText(/In a fresh session, ask it to find the decision/).isVisible());
  await page.setViewportSize(connectViewport);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("https://vault.test/vault/workspace");
  await page.getByRole("navigation", { name: "Folders" }).waitFor();
  await page.getByRole("button", { name: /test@example.com Signed in/ }).click();
  await page.getByRole("button", { name: "Log out" }).waitFor();
  await page.getByRole("button", { name: /test@example.com Signed in/ }).click();
  await folder("Notes").click();
  await sidebar.getByRole("button", { name: "Web note", exact: true }).click();
  const openAssistant = async () => {
    await page.getByRole("button", {name:"Search and actions"}).click();
    await page.getByRole("option", {name:"Ask assistant about this item",exact:true}).click();
  };
  await page.getByRole("button",{name:"Ask assistant",exact:true}).click();
  await page.getByRole("group",{name:"Agent task target"}).getByText("Web note",{exact:true}).waitFor();
  assert.equal(assistantRequests.length,0);
  await page.getByRole("button",{name:"Set up AI in Settings"}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Connect Codex"}).isVisible(),false);
  assert.equal(await page.getByRole("button",{name:"Start task"}).isDisabled(),true);
  await page.getByRole("button",{name:"Close assistant"}).click(); assistantEnabled=true;
  await openAssistant();
  assert.equal(assistantRequests.length,0);
  await page.getByRole("textbox",{name:"Message assistant"}).fill("Read this note");
  await page.getByRole("button",{name:"Start task"}).click();
  await page.getByText("Canonical answer",{exact:true}).waitFor();
  assert.equal(assistantRequests.length,1);
  const propose=async text=>{await page.getByRole("textbox",{name:"Message assistant"}).fill(text);await page.getByRole("button",{name:"Send",exact:true}).click();await page.getByRole("button",{name:"Approve change",exact:true}).last().waitFor();};
  await propose("Propose a body change");assert.equal(decisions.length,0);assert.ok(strFromU8(unzipSync(files.get(id).bytes)[prefix+"text.md"]).includes("Original body"));
  await page.getByRole("button",{name:"Approve change",exact:true}).click();await page.getByRole("button",{name:"Check result",exact:true}).click();await page.getByText("Change saved.",{exact:true}).waitFor();assert.equal(writesApplied,1);
  try { await page.locator("main").getByText("Approved through assistant",{exact:true}).waitFor(); }
  catch (error) {
    console.error("Assistant refresh fixture diagnostic", JSON.stringify({ failures, unexpected,
      main: (await page.locator("main").innerText()).slice(0, 6000),
      serverBody: JSON.parse(strFromU8(unzipSync(files.get(id).bytes)[prefix+"document.json"])).content.body,
      state: collaboration.has(id) ? { epoch: collaboration.get(id).epoch, seq: collaboration.get(id).seq, revision: collaboration.get(id).revision } : null,
    }));
    throw error;
  }
  assert.ok(recoveryReceipts.size > 0, "External assistant write must cross the retained epoch recovery protocol");
  await propose("Propose another change");await page.getByRole("button",{name:"Reject change",exact:true}).click();await page.getByText("Change rejected.",{exact:true}).waitFor();
  await propose("Propose stale change");await page.getByRole("button",{name:"Approve change",exact:true}).click();await page.getByText("This item changed. Ask for a new proposal.",{exact:true}).waitFor();
  assert.deepEqual(decisions.map(value=>value.decision),["approve","approve","deny","approve"]);

  await page.getByRole("button",{name:"Close assistant"}).click();

  const beforeCustomizeRequests = assistantRequests.length;
  await page.getByRole("button", {name:"Search and actions"}).click();
  await page.getByRole("option", {name:"Customize this item",exact:true}).click();
  await page.getByText("New reusable templates are saved first",{exact:false}).waitFor();
  assert.equal(assistantRequests.length,beforeCustomizeRequests);
  await page.getByRole("textbox",{name:"Message assistant"}).fill("Make this easier to read");
  await page.getByRole("button",{name:"Send",exact:true}).click();
  await waitFor(()=>assistantRequests.length===beforeCustomizeRequests+1);
  assert.ok(assistantRequests.at(-1).messages.at(-1).content.includes("separate approval"));
  await page.locator("button.vault-home-button").click();
  await page.getByText("Open Customize on this item to start a new design request.",{exact:true}).waitFor();
  assert.equal(await page.getByRole("textbox",{name:"Message assistant"}).count(),0);
  await page.getByRole("button",{name:"Close assistant"}).click();
  await folder("Notes").click();
  await sidebar.getByRole("button", { name: "Web note", exact: true }).click();

  await page.getByRole("button", { name: "Edit card" }).click();
  await page.getByRole("textbox", { name: "Document body", exact: true }).waitFor();
  const body = page.getByRole("textbox", { name: "Document body", exact: true });
  for (const action of ["File actions", "Editor actions"]) {
    assert.equal(await page.getByLabel(action, { exact: true }).count(), 1);
    assert.ok(await page.getByLabel(action, { exact: true }).isVisible());
  }
  const passageEditor = page.getByRole("button", { name: "Edit selection with assistant", exact: true });
  const passageHint = page.getByText("Select text in the document body to edit just that passage.", { exact: true });
  assert.ok(await passageHint.isVisible());
  await passageEditor.click();
  await page.getByText("Select text in the document body first.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Message assistant" }).count(), 0);
  const editorViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  for (const control of [passageEditor, passageHint]) {
    const bounds = await control.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  }
  assert.ok(await page.getByRole("button", { name: "Share", exact: true }).isVisible());
  await body.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.getByRole("button", { name: "Edit selection with assistant", exact: true }).click();
  const passagePrompt = page.getByRole("textbox", { name: "Message assistant" });
  await passagePrompt.fill("Rewrite only the selected passage");
  await page.getByRole("button", { name: "Edit passage", exact: true }).click();
  await waitFor(() => Boolean(releasePassage));
  assert.equal(assistantRequests.at(-1).context.selectionEnvelope.text, "Approved through assistant");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  try {
    await page.getByText("Stopped. Saved changes are kept.", { exact: true }).waitFor({ timeout: 3000 });
  } catch (error) {
    console.error("Passage Stop fixture", await page.locator(".vault-assistant").innerText(), failures);
    throw error;
  }
  releasePassage();
  assert.equal(assistantRequests.filter(request => request.editSelectedPassage).length, 1);
  await page.getByRole("button", { name: "Close assistant" }).click();
  await page.setViewportSize(editorViewport);
  await page.emulateMedia({ colorScheme: "light" });
  const showFolders = page.getByRole("button", { name: "Show folders", exact: true });
  if (await showFolders.isVisible()) await showFolders.click();
  await body.fill("Edited through the web");
  await page.waitForFunction(() => !localStorage.getItem("texttext:vault-draft:vault:workspace:Notes/Web.textpack"));
  await waitFor(() => strFromU8(unzipSync(files.get(id).bytes)[prefix + "text.md"]).includes("Edited through the web"));
  assert.match(strFromU8(unzipSync(files.get(id).bytes)[prefix + "text.md"]), /Edited through the web/);
  assert.deepEqual(unzipSync(files.get(id).bytes)[prefix + "assets/preserved.bin"], new Uint8Array([7, 8, 9]));
  // A raw file change on another replica is read when the browser regains focus.
  const external = unzipSync(files.get(id).bytes);
  external[prefix + "text.md"] = strToU8(strFromU8(external[prefix + "text.md"]).replace("Edited through the web", "Agent edited the file"));
  files.set(id, { path: "Notes/Web.textpack", bytes: zipSync(external) });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForFunction(() => document.querySelector('[aria-label="Document body"]')?.textContent === "Agent edited the file");
  await page.getByRole("button", { name: "New note", exact: true }).click();
  await waitFor(() => files.size === 2);
  const [createdId, createdFile] = [...files.entries()].find(([itemId]) => itemId !== id);
  assert.equal(createdFile.path, `Notes/Untitled ${createdId}.textpack`);
  assert.equal(JSON.parse(strFromU8(unzipSync(createdFile.bytes)[prefix + "document.json"])).content.title, "");
  await page.waitForFunction((createdPath) => document.querySelector(".vault-context-header h2")?.getAttribute("title") === createdPath, createdFile.path);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("New web item");
  await page.getByRole("textbox", { name: "Document body", exact: true }).fill("New file bytes");
  await page.waitForFunction(() => Object.keys(localStorage).filter((key) => key.startsWith("texttext:vault-draft:")).length === 0);
  await waitFor(() => [...files.values()].some((file) => strFromU8(unzipSync(file.bytes)[prefix + "text.md"]).includes("New file bytes")));
  assert.equal(files.size, 2);
  assert.ok([...files.values()].some((file) => strFromU8(unzipSync(file.bytes)[prefix + "text.md"]).includes("New file bytes")));
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); document.querySelector(".vault-app>main").scrollTo(0, 0); });
  await page.screenshot({ path: "/tmp/texttext-vault-light.png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "/tmp/texttext-vault-dark.png" });
  let acceptedBody = "New file bytes";
  for (const leave of [
    page.getByRole("button", { name: "Workspace home", exact: true }),
    page.locator("button.vault-home-button"),
    folder("Notes"),
  ]) {
    const edit = page.getByRole("textbox", { name: "Document body", exact: true });
    await edit.press("End");
    await page.keyboard.insertText(" Tail");
    acceptedBody += " Tail";
    assert.equal(await edit.textContent(), acceptedBody);
    await leave.click();
    await edit.waitFor({ state: "hidden" });
    await waitFor(() => JSON.parse(strFromU8(unzipSync(files.get(createdId).bytes)[prefix + "document.json"])).content.body === acceptedBody);
    await folder("Notes").click();
    await sidebar.getByRole("button", { name: "New web item", exact: true }).click();
    await page.getByRole("button", { name: "Edit card", exact: true }).click();
    assert.equal(await edit.textContent(), acceptedBody);
  }
  const bookmarkId="99999999-1111-4111-8111-111111111111";
  const bookmarkDoc={...document,content:{...document.content,title:"Saved research link",body:"Saved article content",fields:{sourceUrl:"https://example.test/article"}},presentation:{...document.presentation,template:{id:"texttext.bookmark",version:1}}};
  files.set(bookmarkId,{path:"Bookmarks/Research.textpack",bytes:zipSync({[prefix+"text.md"]:strToU8(`---\ntextTextId: "${bookmarkId}"\n---\nSaved article content`),[prefix+"document.json"]:strToU8(JSON.stringify(bookmarkDoc))})});
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await folder("Bookmarks").click();
  await page.getByRole("option").filter({hasText:"Saved research link"}).click();
  const sendsBeforeBookmark=assistantRequests.length;
  await page.getByRole("textbox",{name:"Question about this link"}).fill("What does this saved article say?");
  await page.getByRole("button",{name:"Review question with agent"}).click();
  await page.getByRole("group",{name:"Agent task target"}).getByText("Research",{exact:true}).waitFor();
  assert.equal(await page.getByRole("textbox",{name:"Message assistant"}).inputValue(),"What does this saved article say?");
  assert.equal(assistantRequests.length,sendsBeforeBookmark);
  await page.getByRole("button",{name:"Close assistant"}).click();
  const starterId = "88888888-1111-4111-8111-111111111111";
  const starterTemplate = { ...BUILTIN_TEMPLATES.find(value => value.id === "texttext.note"), id: "local.research", experience: "note", name: "Research starter", starter: { body: "## Findings\n\n## Questions\n\n## Sources" } };
  const starterDoc = { ...document, content: { ...document.content, title: "Research preview", body: "Preview is not starter" }, presentation: { ...document.presentation, template: { id: starterTemplate.id, version: 1 } } };
  files.set(starterId, { path: "Templates/Research.textpack", bytes: zipSync({ [prefix+"text.md"]:strToU8(`---\ntextTextId: "${starterId}"\n---\nPreview is not starter`), [prefix+"document.json"]:strToU8(JSON.stringify(starterDoc)), [prefix+"template.json"]:strToU8(JSON.stringify(starterTemplate)) }) });
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await page.locator("button.vault-home-button").click();
  await folder("Notes").click();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog",{name:"Search and actions",exact:true}).getByRole("option",{name:"New from template",exact:true}).click();
  await page.getByRole("dialog",{name:"New from template",exact:true}).getByRole("button",{name:"Research starter",exact:true}).click();
  const starterBody=page.getByRole("textbox",{name:"Document body",exact:true});
  await starterBody.waitFor();for(const heading of ["Findings","Questions","Sources"])assert.ok((await starterBody.innerText()).includes(heading));
  await starterBody.fill("User changes the starter");
  await waitFor(()=>[...files.values()].some(file=>file.path.startsWith("Notes/")&&strFromU8(unzipSync(file.bytes)[prefix+"text.md"]).includes("User changes the starter")));
  await page.reload();
  await page.getByText("User changes the starter",{exact:true}).waitFor();
  await page.getByRole("button", { name: /test@example.com Signed in/ }).click();
  await page.getByRole("button", { name: "Log out" }).click();
  await page.waitForURL("https://vault.test/signin");
  assert.equal(signedOut, true);
  assert.deepEqual(failures, []);
  assert.deepEqual(unexpected, []);
  console.log("Web vault UI passed: signed-in account and logout, shared editor, file GET/PUT, assets, raw file refresh, creation, selected passage and Stop with a scripted assistant response.");
} finally {
  await browser?.close();
  await rm(output, { recursive: true, force: true });
}
