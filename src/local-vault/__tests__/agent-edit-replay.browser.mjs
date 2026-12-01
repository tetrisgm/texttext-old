import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = process.cwd();
const mocks = {
  "collaboration-client": `
    import * as Y from "yjs";
    import { applyDocumentSnapshot, documentSnapshotFromYDoc } from "@/lib/collab/document";
    export class FileCollaborationClient {
      doc = new Y.Doc(); hasBaseline = true; canEdit = true; status = "ready"; hasPendingChanges = false;
      constructor(options) { this.options = options; window.fixtureClient = this; }
      async start() { applyDocumentSnapshot(this.doc, window.snapshot); this.options.onStatus("ready"); }
      mutate(change) {
        change(this.doc); this.hasPendingChanges = true;
        this.options.onChange(documentSnapshotFromYDoc(this.doc));
      }
      async flush() {
        if (this.hasPendingChanges && window.persistCapture) {
          await window.persistCapture(documentSnapshotFromYDoc(this.doc));
          this.hasPendingChanges = false;
        }
        return true;
      }
      setActive() {} async flushLocal() { return true; } destroy() { this.doc.destroy(); }
    }`,
  "presence-client": `export class FilePresenceClient {
    constructor(options) { window.fixturePresence = options; }
    setActive() {} destroy() {}
  }`,
};
const code = await build({
  stdin: { resolveDir: root, loader: "tsx", contents: `
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import { toBase64 } from "lib0/buffer";
import { CollaborativeVaultEditor } from "@/local-vault/CollaborativeVaultEditor";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { setVaultTransport } from "@/local-vault/bridge";
import { writePayload } from "@/local-vault/model";
import { documentText } from "@/lib/collab/document";
import { replayBaseline } from "@/lib/collab/agent-edit-replay";
import { encodePresenceAwareness } from "@/lib/collab/presence-awareness";
const itemId = "11111111-1111-4111-8111-111111111111";
const snapshot = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
snapshot.content.title = "Live replay fixture";
snapshot.content.body = "Before. Original passage. After.";
window.snapshot = snapshot;
const file = writePayload({ path: "Notes/Replay.textpack", hash: "fixture", markdown: "---\\ntextTextId: " + itemId + "\\n---\\n" }, snapshot);
setVaultTransport(async (method, params) => {
  if (method === "stopAgentPassage") {
    window.stoppedPassage = params;
    window.fixturePresence.onPresence([]);
    return { state: "stopped", appliedChars: 35 };
  }
  if (method === "extractArticle") return { sourceURL: params.sourceURL, markdown: "Hosted captured page.", capturedAt: "2026-11-29T12:00:00Z" };
  if (method === "read" && window.readCapturedReplica) {
    const durable = await window.readCapturedReplica();
    return durable ? writePayload(file, durable) : file;
  }
  return null;
});
window.replaceCaptureBody = body => window.fixtureClient.mutate(doc => {
  const target = documentText(doc, "body");
  doc.transact(() => { target.delete(0, target.length); target.insert(0, body); });
});
window.commit = ({start, removed, replacement, omitBase = false, receiptFirst = false, pointer = false}) => {
  const live = window.fixtureClient.doc;
  const server = new Y.Doc();
  Y.applyUpdate(server, Y.encodeStateAsUpdate(live));
  const baseline = replayBaseline(server);
  const vector = Y.encodeStateVector(server);
  const target = documentText(server, "body");
  server.transact(() => { if (removed) target.delete(start, removed); if (replacement) target.insert(start, replacement); });
  const position = (index, association) => toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(target, index, association)));
  const focus = position(start + replacement.length, -1);
  const id = "abcd".repeat(16);
  const clientId = "p-00000000-0000-4000-8000-000000000003";
  const receipt = { id, baseline: omitBase ? "3".repeat(64) : baseline, field: "body",
    start: position(start, 0), end: focus, removed, inserted: replacement.length };
  const agentPointer = pointer ? { actorId: "codex-main", eventId: "edit-accepted", issuedAt: 500, action: "edit",
    field: "body", anchor: receipt.start, head: receipt.end } : undefined;
  const awareness = encodePresenceAwareness(55, 1, { user: { clientId, participantType: "agent" }, selection: { field: "body", anchor: focus, head: focus },
    agentEditReplay: receipt, agentPointer });
  window.repeatReceipt = () => window.fixturePresence.onPresence([...(window.fixtureAgentPeers ?? []), { clientId, awareness, userName: "Codex · recent edit", color: "#3970c5", role: "editor", recentEdit: true }]);
  if (receiptFirst) window.repeatReceipt();
  Y.applyUpdate(live, Y.encodeStateAsUpdate(server, vector));
  if (!receiptFirst) window.repeatReceipt();
  server.destroy();
};
window.point = (events) => {
  const target = documentText(window.fixtureClient.doc, "body");
  const position = (index, association) => toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(target, index, association)));
  const peers = events.map(({ actorId, name, workerName, from, to, eventId, issuedAt, missing }, index) => {
    const clientId = "p-00000000-0000-4000-8000-00000000000" + (index + 4);
    const action = from === undefined ? "read" : "select";
    const location = action === "read" ? {} : { field: "body", anchor: missing ? "AAAA" : position(from, 0), head: missing ? "AAAA" : position(to, -1) };
    const agentPointer = { actorId, workerName, eventId, issuedAt, action, ...location };
    const awareness = encodePresenceAwareness(101 + index, 1, { user: { clientId, participantType: "agent" }, agentPointer });
    return { clientId, awareness, userName: name, color: index ? "#9d4bb1" : "#3970c5", role: "viewer" };
  });
  window.fixtureAgentPeers = peers;
  window.fixturePresence.onPresence(peers);
};
createRoot(document.getElementById("root")).render(<CollaborativeVaultEditor startEditing initial={file}
  root="fixture" config={{ namespace: "fixture", workspaceId: "fixture", itemId }}
  registerFlush={() => {}} onChanged={() => {}} onRemoved={() => {}} />);
` },
  bundle: true, write: false, outdir: "/tmp/texttext-replay-fixture", jsx: "automatic", minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".css": "empty", ".jpg": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "fixture", setup(bundle) {
    bundle.onResolve({ filter: /^\.\/(collaboration-client|presence-client)$/ }, args => ({ path: args.path.slice(2), namespace: "fixture" }));
    bundle.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: mocks[args.path], resolveDir: root, loader: "ts" }));
    for (const [name, file] of [["ParticipantsRow", "LocalParticipants.tsx"], ["WorkspaceTypeLibrary", "LocalTemplateLibrary.tsx"], ["CommandLayer", "LocalKeyboard.ts"]]) {
      bundle.onResolve({ filter: new RegExp("(?:^|/)" + name + "$") }, () => ({ path: path.resolve("src/local-vault", file) }));
    }
  } }],
});

const browser = await chromium.launch();
try {
  async function open(reducedMotion) {
    const page = await browser.newPage({ reducedMotion });
    page.setDefaultTimeout(4_000);
    page.on("pageerror", error => console.error(error));
    await page.route("https://replay.test/**", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
    await page.goto("https://replay.test/");
    await page.addScriptTag({ content: code.outputFiles[0].text });
    const body = page.getByRole("textbox", { name: "Document body" });
    await body.waitFor();
    assert.equal(await body.textContent(), "Before. Original passage. After.");
    return { page, body, replay: page.locator('[data-agent-edit-replay="body"]') };
  }

  const stream = await open("reduce");
  const streamId = "a".repeat(64);
  await stream.page.evaluate(passageStreamId => window.fixturePresence.onPresence([{
    clientId: "p-00000000-0000-4000-8000-000000000009", userName: "Codex", color: "#3970c5",
    role: "editor", awareness: null, passageStreamId,
  }]), streamId);
  await stream.page.getByText("Codex is writing", { exact: true }).waitFor();
  await stream.page.getByRole("button", { name: "Stop passage edit by Codex" }).focus();
  await stream.page.keyboard.press("Enter");
  await stream.page.getByText("Stopped. Kept 35 characters.", { exact: true }).waitFor();
  assert.deepEqual(await stream.page.evaluate(() => window.stoppedPassage),
    { itemId: "11111111-1111-4111-8111-111111111111", streamId });
  assert.equal(await stream.page.getByRole("button", { name: "Stop passage edit by Codex" }).count(), 0);

  const replace = await open("no-preference");
  await replace.body.focus();
  await replace.page.evaluate(() => {
    const surface = document.querySelector(".tt-field-body [role=textbox]");
    getSelection().collapse(surface, 0);
  });
  await replace.page.evaluate(() => window.point([
    { actorId: "following", name: "Codex · Following", eventId: "following-1", issuedAt: 200, from: 26, to: 32 },
  ]));
  await replace.page.locator('[data-agent-pointer][data-actor-id="following"][data-phase="settled"]').waitFor();
  const replacement = "New e\u0301👩‍💻 prose";
  await replace.page.evaluate(replacement => window.commit({ start: 8, removed: 16, replacement, pointer: true }), replacement);
  const editingPointer = replace.page.locator('[data-agent-pointer][data-action="edit"]');
  await replace.page.locator('[data-agent-pointer][data-action="edit"][data-phase="travel"]').waitFor();
  assert.equal(await replace.replay.count(), 0);
  await replace.page.locator('[data-agent-pointer][data-action="edit"][data-phase="settled"]').waitFor();
  assert.match(await editingPointer.innerText(), /^Codex/);
  await replace.replay.locator(".tt-md-peer").waitFor({ timeout: 4_000 });
  assert.equal(await replace.replay.locator(".tt-md-peer").textContent(), "Original passage");
  assert.equal(await replace.replay.getAttribute("data-phase"), "selection");
  assert.equal(await replace.replay.locator('[data-agent-pointer-anchor="following"]').count(), 1);
  await replace.page.locator('[data-agent-pointer-selection="following"]').first().waitFor();
  assert.equal(await replace.body.textContent(), "Before. New e\u0301👩‍💻 prose. After.");
  assert.equal(await replace.body.evaluate(node => getComputedStyle(node).opacity), "0");
  const marker = replace.replay.locator('[data-name="Codex · edit replay"]');
  assert.match(await marker.evaluate(node => getComputedStyle(node, "::after").content), /Codex/);
  const typed = replace.page.locator('[data-agent-edit-replay="body"][data-phase="typing"]');
  await typed.waitFor();
  assert.match(await typed.textContent(), /^Before\. .+\. After\.$/);
  assert.notEqual(await typed.textContent(), await replace.body.textContent());
  await replace.page.keyboard.type("X");
  await replace.replay.waitFor({ state: "hidden" });
  assert.equal(await replace.body.evaluate(node => getComputedStyle(node).opacity), "1");
  assert.match(await replace.body.textContent(), /X/);
  await replace.page.evaluate(() => window.repeatReceipt());
  assert.equal(await replace.replay.count(), 0);
  await replace.page.close();

  const multi = await open("no-preference");
  const parent = "Notebook Presence Fixture With a Shared and Deliberately Long Parent Name";
  const worker = "Reviewing source references and evidence";
  const agents = [
    { actorId: "research", name: parent + " · Research", workerName: "Research", eventId: "research-1", issuedAt: 200, from: 0, to: 7 },
    { actorId: "copy", name: parent + " · " + worker, workerName: worker, eventId: "copy-1", issuedAt: 201, from: 26, to: 32 },
  ];
  await multi.page.evaluate(events => window.point([...events, {
    actorId: "missing", name: "Missing target", eventId: "missing-1", issuedAt: 200, from: 4, to: 7, missing: true,
  }]), agents);
  const research = multi.page.locator('[data-agent-pointer][data-actor-id="research"]');
  const copy = multi.page.locator('[data-agent-pointer][data-actor-id="copy"]');
  await multi.page.waitForFunction(() => document.querySelectorAll('[data-agent-pointer][data-phase="travel"]').length === 2);
  assert.equal(await multi.page.locator("[data-agent-pointer-selection]").count(), 0);
  const departure = await research.boundingBox();
  await multi.page.waitForFunction(() => document.querySelectorAll('[data-agent-pointer][data-phase="settled"]').length === 2);
  assert.equal(await research.innerText(), "Research");
  assert.equal(await copy.innerText(), worker);
  assert.equal(await multi.page.getByRole("img", { name: parent + " · " + worker, exact: true }).count(), 1);
  assert.ok(await copy.locator("span").evaluate(label => label.scrollHeight <= label.clientHeight && label.scrollWidth <= label.clientWidth));
  assert.equal(await multi.page.locator('[data-actor-id="missing"]').count(), 0);
  const arrived = await research.boundingBox();
  assert.ok(Math.abs(arrived.x - departure.x) > 5 || Math.abs(arrived.y - departure.y) > 5);
  assert.ok(Math.abs(arrived.x - (await copy.boundingBox()).x) > 60);
  assert.equal(await multi.page.locator('[data-agent-pointer-selection="research"]').count(), 1);
  assert.equal(await multi.page.locator('[data-agent-pointer-selection="copy"]').count(), 1);
  await multi.page.evaluate(events => window.point([...events, {
    actorId: "research", name: "Codex / Research", eventId: "readback", issuedAt: 203,
  }]), agents);
  assert.equal(await research.getAttribute("data-event-id"), "research-1");
  await multi.page.evaluate(events => window.point([events[0], { ...events[1], from: 10, to: 16, eventId: "copy-2", issuedAt: 202 }]), agents);
  await multi.page.locator('[data-agent-pointer][data-actor-id="copy"][data-phase="travel"]').waitFor();
  assert.equal(await research.getAttribute("data-phase"), "settled");
  await multi.body.focus();
  await multi.page.keyboard.press("Home");
  await multi.page.keyboard.type("Human ");
  assert.match(await multi.body.textContent(), /Human /);
  await multi.page.evaluate(() => window.fixtureClient.options.onStatus("saving"));
  await research.waitFor();
  await copy.waitFor();
  await multi.page.evaluate(() => window.point([]));
  await research.waitFor({ state: "detached" });
  await copy.waitFor({ state: "detached" });
  await multi.page.close();

  const motionless = await open("reduce");
  await motionless.page.evaluate(events => window.point(events), agents);
  await motionless.page.waitForFunction(() => document.querySelectorAll('[data-agent-pointer][data-phase="settled"]').length === 2);
  assert.equal(await motionless.page.locator("[data-agent-pointer]").evaluateAll(nodes => nodes.flatMap(node => node.getAnimations()).length), 0);
  await motionless.page.close();

  for (const [kind, removed, inserted] of [["insert", 0, "Added "], ["delete", 16, ""]]) {
    const fixture = await open("no-preference");
    await fixture.page.evaluate(({ removed, inserted }) => window.commit({ start: 8, removed, replacement: inserted, receiptFirst: true }), { removed, inserted });
    await fixture.replay.waitFor();
    assert.equal(await fixture.replay.getAttribute("data-phase"), "selection");
    assert.equal(await fixture.replay.locator(".tt-md-peer").count(), kind === "insert" ? 0 : 1);
    await fixture.page.locator('[data-agent-edit-replay="body"][data-phase="typing"]').waitFor();
    await fixture.replay.waitFor({ state: "hidden" });
    assert.equal(await fixture.body.textContent(), kind === "insert" ? "Before. Added Original passage. After." : "Before. . After.");
    await fixture.page.close();
  }

  for (const [motion, omitBase] of [["reduce", false], ["no-preference", true]]) {
    const fixture = await open(motion);
    await fixture.page.evaluate(omitBase => window.commit({ start: 8, removed: 16, replacement: "Saved", omitBase }), omitBase);
    await fixture.page.waitForFunction(() => document.querySelector('.tt-field-body [role=textbox]')?.textContent === "Before. Saved. After.");
    assert.equal(await fixture.replay.count(), 0);
    await fixture.page.close();
  }
  const capture = await open("reduce");
  let acknowledge, confirmRead, authoritative;
  await capture.page.exposeFunction("persistCapture", async document => {
    if (document.content.fields.capturedSourceBody) {
      await new Promise(resolve => { acknowledge = resolve; });
    }
    authoritative = document;
  });
  await capture.page.exposeFunction("readCapturedReplica", async () => {
    if (authoritative?.content.fields.capturedSourceBody) {
      await new Promise(resolve => { confirmRead = resolve; });
    }
    return authoritative;
  });
  const body = "Authored prose with [the linked page](https://capture.example.test/hosted).";
  await capture.page.evaluate(value => window.replaceCaptureBody(value), body);
  await capture.page.getByRole("button", { name: "Save linked page" }).click();
  await capture.page.getByRole("button", { name: "Saving article…" }).waitFor();
  const started = Date.now();
  while (!acknowledge && Date.now() - started < 5000) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(acknowledge);
  const success = capture.page.getByText("Source captured separately. Your writing is unchanged.");
  assert.equal(await success.count(), 0);
  assert.equal(authoritative.content.fields.capturedSourceBody, undefined);
  acknowledge();
  const requested = Date.now();
  while (!confirmRead && Date.now() - requested < 5000) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(confirmRead);
  assert.equal(await success.count(), 0);
  confirmRead();
  await success.waitFor();
  await capture.page.close();
  assert.equal(authoritative.content.body, body);
  assert.equal(authoritative.content.fields.capturedSourceBody, "Hosted captured page.");
  console.log("PASS hosted editor requires remote save and file readback before reporting capture success.");
} finally { await browser.close(); }
