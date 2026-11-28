/** Loopback-only. Run against a disposable Next dev server and database.
 * The shared AI dev override must point at this script's local provider. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { createServer, type ServerResponse } from "node:http";
import { eq, inArray } from "drizzle-orm";
import { chromium, type Page } from "playwright";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { actionAudit, blogs, collaborators, users } from "@/lib/db/schema";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { readVaultTextpack, writeVaultTextpack } from "@/lib/store";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";
import { createApiToken } from "@/lib/api-tokens";
import { itemAgentScope } from "@/lib/item-agent-access";

const emails = ["ada.live-collab@example.test", "grace.live-collab@example.test"];
const origin = new URL(process.env.TEXTTEXT_VERIFY_ORIGIN ?? "");
const provider = new URL(process.env.TEXTTEXT_AI_BASE_URL ?? "");
const socket = new URL(process.env.DATABASE_URL ?? "").searchParams.get("host");
const root = process.env.TEXTTEXT_VAULT_ROOT;
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(provider.hostname, "127.0.0.1");
assert.equal(provider.pathname, "/v1");
assert.ok(socket?.startsWith("/private/tmp/tt-app-browser."));
assert.equal(root, `${socket}/vault`);
assert.ok(db && root);

const workspaceId = randomUUID(), itemId = randomUUID();
const title = "Selected passage fixture";
const source = "Opening. Replace this passage. Ending.";
const selection = "Replace this passage.";
const first = "The assistant saved this first passage fragment before Stop.";
const second = " A second fragment also arrived and was acknowledged before Stop.";
const late = " UNACCEPTED PROVIDER TEXT MUST NOT APPEAR IN THE NOTE.";
const itemPath = `${title}.textpack`;
const body = (page: Page) => page.getByRole("textbox", { name: "Document body", exact: true });
const external = process.env.TEXTTEXT_VERIFY_EXTERNAL_PASSAGE === "1";

function streamEvent(response: ServerResponse, type: string, value: object = {}) {
  response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
}
function delta(response: ServerResponse, text: string) {
  streamEvent(response, "content_block_delta", { index: 0, delta: { type: "text_delta", text } });
}
let upstream: ServerResponse | undefined;
let providerClosed = false;
let calls = 0;
const model = createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/messages") { response.writeHead(404).end(); return; }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString());
  assert.equal(input.stream, true);
  assert.ok(JSON.stringify(input.system).includes(selection));
  assert.ok(!input.tools?.length);
  calls += 1;
  upstream = response;
  response.on("close", () => { providerClosed = true; });
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  streamEvent(response, "message_start", { message: {
    id: "scripted-passage", type: "message", role: "assistant", model: "local-scripted-provider", content: [],
    stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 },
  } });
  streamEvent(response, "content_block_start", { index: 0, content_block: { type: "text", text: "" } });
});

async function until(check: () => boolean | Promise<boolean>, message: string) {
  const deadline = Date.now() + 25_000;
  do {
    if (await check()) { console.log(`PASS ${message}`); return; }
    await new Promise(resolve => setTimeout(resolve, 120));
  } while (Date.now() < deadline);
  throw new Error(message);
}
async function openNote(page: Page) {
  await page.goto(new URL(`/vault/${workspaceId}`, origin).href, { waitUntil: "domcontentloaded" });
  const card = page.locator("main .vault-document-grid > button").filter({ hasText: title });
  const edit = page.getByRole("button", { name: /^(Edit card|Edit story)$/ }).first();
  await card.or(edit).or(body(page)).first().waitFor({ timeout: 25_000 });
  if (await card.isVisible()) await card.click({ timeout: 25_000 });
  if (!await body(page).isVisible()) await edit.click({ timeout: 25_000 });
  await body(page).waitFor({ timeout: 25_000 });
}
async function login(page: Page, email: string) {
  const csrf = await (await page.request.get(new URL("/api/auth/csrf", origin).href)).json();
  const result = await page.request.post(new URL("/api/auth/callback/dev-login", origin).href, {
    form: { csrfToken: csrf.csrfToken, email, callbackUrl: new URL(`/vault/${workspaceId}`, origin).href },
  });
  assert.ok(result.ok());
  await openNote(page);
}
async function insertAtEdge(page: Page, text: string, beginning: boolean) {
  await body(page).focus();
  const edge = process.platform === "darwin"
    ? (beginning ? "Meta+ArrowUp" : "Meta+ArrowDown")
    : (beginning ? "Control+Home" : "Control+End");
  await page.keyboard.press(edge);
  await page.keyboard.insertText(text);
}

const assistantCaret = (page: Page) => body(page).locator('.tt-md-remote-caret[data-name="TextText assistant"]');
async function attributedPrefix(page: Page) {
  const caret = assistantCaret(page);
  if (await caret.count() !== 1) return null;
  return caret.evaluate(mark => {
    const editor = mark.closest('[aria-label="Document body"]');
    if (!editor) return null;
    const style = getComputedStyle(mark);
    const label = getComputedStyle(mark, "::after");
    const [ink, background] = [label.color, label.backgroundColor].map(color => color.match(/[\d.]+/g)?.slice(0, 3).reduce((sum, raw, channel) => {
      const level = Number(raw) / 255;
      return sum + (level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][channel];
    }, 0) ?? 0);
    const contrast = (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
    if (mark.getBoundingClientRect().height === 0 || style.pointerEvents !== "none" ||
        Number.parseFloat(style.borderInlineStartWidth) === 0 || !label.content.includes("TextText assistant") ||
        contrast < 4.5) return null;
    const previous = document.createRange();
    previous.setStart(editor, 0);
    previous.setEndBefore(mark);
    return previous.toString();
  });
}

async function verifyExternalPassage(page: Page, ownerId: string) {
  assert.ok(db && socket);
  const connection = await createApiToken(ownerId, "Claude Code", { kind: "mcp", scopes: itemAgentScope(itemId, "edit"), expiresAt: new Date(Date.now() + 5 * 60_000) });
  const config = path.join(socket, "claude-mcp.json");
  await writeFile(config, JSON.stringify({ mcpServers: { texttext_fixture: { type: "http",
    url: new URL("/api/mcp", origin).href, headers: { Authorization: `Bearer ${connection.raw}` },
  } } }), { mode: 0o600 });
  const marker = body(page).locator('.tt-md-remote-caret[data-name$=" · recent edit"]');
  const edit = async (old: string, next: string) => {
    const child = spawn("claude", [
      "--print", "--strict-mcp-config", "--mcp-config", config, "--permission-mode", "dontAsk",
      "--tools", "", "--allowedTools", "mcp__texttext_fixture__read_item", "mcp__texttext_fixture__update_item", "--max-turns", "5",
    ], { cwd: socket, stdio: ["pipe", "pipe", "pipe"] });
    child.stdout.resume(); child.stderr.resume();
    child.stdin.end(`This is a disposable TextText fixture. Use read_item for ${itemId}, then update_item once to replace the single literal body passage "${old}" with "${next}". Use the current hash and a body text_edit with UTF-16 start/end offsets, exact expected_text, replacement_text, and a distinct stable idempotency_key. Do not replace the whole body or touch other content. Verify the update receipt, then stop.`);
    const closed = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    const expires = setTimeout(() => child.kill(), 90_000);
    let lastCaret: { prefix: string; name: string | undefined } | null = null;
    try {
      await until(async () => {
        if (await body(page).textContent() !== `Opening. ${next} Ending.`) return false;
        if (await marker.count() !== 1) return false;
        if (await page.locator('.vault-document-presence [aria-label*="recent edit"]').count()) return false;
        const caret = await marker.evaluate(node => {
          const editor = node.closest('[aria-label="Document body"]');
          if (!editor) return null;
          const range = document.createRange();
          range.setStart(editor, 0); range.setEndBefore(node);
          return { prefix: range.toString(), name: (node as HTMLElement).dataset.name };
        });
        if (caret) lastCaret = caret;
        return caret?.prefix === `Opening. ${next}` && /Claude/i.test(caret.name ?? "");
      }, "the browser showed the accepted Claude Code change and its recent-edit caret");
      assert.equal(await closed, 0);
    } catch (error) {
      console.error("External passage fixture", { body: await body(page).textContent(), lastCaret, clientExit: child.exitCode });
      throw error;
    } finally {
      clearTimeout(expires);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed.catch(() => {});
    }
  };
  try {
    await edit(selection, "Claude changed exactly this passage.");
    await edit("Claude changed exactly this passage.", "Claude saved a second targeted change.");
    await until(async () => (await marker.count()) === 0, "the recent-edit marker expired without a live session");
    await openNote(page);
    assert.equal(await body(page).textContent(), "Opening. Claude saved a second targeted change. Ending.");
    const writes = await db.select().from(actionAudit).where(eq(actionAudit.targetId, itemId));
    assert.equal(writes.filter(write => write.actorType === "external_agent").length, 2);
    console.log("PASS two targeted edits survived reopening and were audited as external-agent writes");
  } finally { await unlink(config); }
}

async function main() {
  assert.ok(db && root);
  const accounts = await db.select().from(users).where(inArray(users.email, emails));
  const owner = accounts.find(account => account.email === emails[0]);
  const member = accounts.find(account => account.email === emails[1]);
  assert.ok(owner && member);
  await db.insert(blogs).values({ id: workspaceId, ownerId: owner.id, handle: "selected-passage-fixture", name: title });
  await db.insert(collaborators).values([
    { scopeType: "workspace", scopeId: workspaceId, userId: owner.id, invitedById: owner.id, role: "admin" },
    { scopeType: "workspace", scopeId: workspaceId, userId: member.id, invitedById: owner.id, role: "member" },
  ]);
  const snapshot = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
  snapshot.content.title = title; snapshot.content.body = source;
  await writeVaultTextpack({ root, workspaceId, itemId, operationId: randomUUID(), relativePath: itemPath, baseRevision: null,
    actorType: "human", actorUserId: owner.id, bytes: buildTextpack("Note", { document: snapshot, markdown: `---\ntextTextId: ${itemId}\n---\n\n${source}` }) });

  if (!external) await new Promise<void>((resolve, reject) => { model.once("error", reject); model.listen(Number(provider.port), provider.hostname, resolve); });
  const browser = await chromium.launch({ headless: true });
  try {
    const [ownerContext, memberContext] = await Promise.all([
      browser.newContext({ colorScheme: "light" }),
      browser.newContext({ colorScheme: "dark" }),
    ]);
    const [alice, grace] = await Promise.all([ownerContext.newPage(), memberContext.newPage()]);
    const failures: string[] = [];
    for (const page of [alice, grace]) page.on("pageerror", error => failures.push(error.message));
    await login(alice, emails[0]); await login(grace, emails[1]);
    const bothHave = async (value: string) => (await body(alice).textContent())?.includes(value) === true && (await body(grace).textContent())?.includes(value) === true;
    await until(() => bothHave(source), "two signed-in Chromium contexts opened one note");
    if (external) { await verifyExternalPassage(grace, owner.id); return; }
    await body(alice).focus();
    await alice.keyboard.press("Home");
    for (let index = 0; index < source.indexOf(selection); index += 1) await alice.keyboard.press("ArrowRight");
    for (let index = 0; index < selection.length; index += 1) await alice.keyboard.press("Shift+ArrowRight");
    await alice.getByRole("button", { name: "Edit selection with assistant", exact: true }).click();
    await alice.getByRole("textbox", { name: "Message assistant" }).fill("Rephrase the selected passage only.");
    await alice.getByRole("button", { name: "Edit passage", exact: true }).click({ timeout: 25_000 });
    await until(() => Boolean(upstream), "the scripted provider started generation");
    await until(async () => (await grace.getByLabel(/TextText assistant/).count()) > 0,
      "the second person saw the named assistant in the note");
    for (const page of [alice, grace]) assert.equal(await assistantCaret(page).count(), 0);
    console.log("PASS generation showed no caret before the first accepted edit");
    assert.ok(upstream);
    delta(upstream, first);
    await until(() => bothHave(first), "both open editors saw the first saved partial replacement");
    await until(async () => (await attributedPrefix(alice)) === `Opening. ${first}` &&
      (await attributedPrefix(grace)) === `Opening. ${first}`,
      "both themes rendered the attributed caret at the end of the first accepted text");
    await Promise.all([insertAtEdge(alice, "Ada added. ", true), insertAtEdge(grace, " Grace added.", false)]);
    await until(async () => await bothHave("Ada added.") && await bothHave("Grace added."), "both humans edited disjoint text during the live turn");
    assert.ok(upstream);
    delta(upstream, second);
    await until(() => bothHave(second), "both people saw the next acknowledged assistant fragment");
    await until(async () => (await attributedPrefix(alice)) === `Ada added. Opening. ${first}${second}` &&
      (await attributedPrefix(grace)) === `Ada added. Opening. ${first}${second}`,
      "the caret moved to the new accepted range despite the concurrent human edits");
    for (const page of [alice, grace]) {
      assert.ok(await body(page).evaluate(editor => document.activeElement === editor));
    }
    console.log("PASS caret updates preserved both editors’ focus");
    await alice.getByRole("button", { name: "Stop", exact: true }).click();
    await alice.getByText("Stopped. Saved changes are kept.", { exact: true }).waitFor();
    if (!upstream.destroyed) delta(upstream, late);
    await until(() => providerClosed, "Stop closed the scripted provider stream");
    await until(async () => (await assistantCaret(alice).count()) === 0 && (await assistantCaret(grace).count()) === 0,
      "Stop removed the attributed caret from both open notes");
    assert.equal(calls, 1, "Stop must not start another provider call");
    const accepted = `Ada added. Opening. ${first}${second} Ending. Grace added.`;
    for (const page of [alice, grace]) await openNote(page);
    await until(async () => (await body(alice).textContent()) === accepted && (await body(grace).textContent()) === accepted,
      "both browsers reopened the exact accepted text with no late fragment");
    const saved = await readVaultTextpack({ root, workspaceId, itemId });
    assert.ok(saved);
    assert.equal(readDocument(openPack(saved.bytes, saved.relativePath, saved.revision, itemId).file).content.body, accepted);
    const writes = await db.select().from(actionAudit).where(eq(actionAudit.targetId, itemId));
    assert.equal(writes.filter(write => write.actorType === "ai").length, 2);
    assert.deepEqual(failures, []);
    console.log("PASS canonical TextPack and audit match the two accepted writes from a scripted provider");
  } finally { await browser.close(); }
}

void main().finally(async () => {
  model.closeAllConnections();
  await new Promise<void>(resolve => model.close(() => resolve()));
  await closeDatabaseConnections();
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
