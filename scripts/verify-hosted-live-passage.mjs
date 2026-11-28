// Live acceptance only. The caller owns the fixture, two private sessions and workspace cleanup.
import assert from "node:assert/strict";
import { lstatSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { chromium } from "playwright";

const origin = "https://texttext.app";
const title = "Disposable live assistant passage";
const opening = "The reference clock is green. ";
const selection = "Replace this passage only.";
const ending = " The reference door is blue.";
const original = opening + selection + ending;
const [workspaceId, ownerState, editorState] = process.argv.slice(2);
const withoutProvider = process.env.TEXTTEXT_VERIFY_NO_PROVIDER === "1";
const body = page => page.getByRole("textbox", { name: "Document body", exact: true });
const caret = page => body(page).locator('.tt-md-remote-caret[data-name="TextText assistant"]');
const stop = page => page.getByRole("button", { name: "Stop", exact: true });
const ownerMarker = "Owner edited here. ";
const editorMarker = " Collaborator edited here.";

async function until(check, message, milliseconds = 25_000) {
  const deadline = Date.now() + milliseconds;
  do {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 125));
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function openNote(page) {
  const response = await page.goto(`${origin}/vault/${workspaceId}`, { waitUntil: "domcontentloaded", timeout: 15_000 });
  assert.equal(response?.status(), 200);
  assert.equal(new URL(page.url()).origin, origin);
  const card = page.locator("main .vault-document-grid > button").filter({ hasText: title });
  const edit = page.getByRole("button", { name: /^(Edit card|Edit story)$/ }).first();
  await card.or(edit).or(body(page)).first().waitFor();
  if (await card.isVisible()) await card.click();
  if (!await body(page).isVisible()) await edit.click();
  await body(page).waitFor();
}

async function editEdge(page, text, start) {
  await body(page).focus();
  const key = process.platform === "darwin" ? (start ? "Meta+ArrowUp" : "Meta+ArrowDown")
    : (start ? "Control+Home" : "Control+End");
  await page.keyboard.press(key);
  await page.keyboard.insertText(text);
}

async function selectedAssistant(page) {
  await body(page).focus();
  await page.keyboard.press("Home");
  for (let index = 0; index < opening.length; index++) await page.keyboard.press("ArrowRight");
  for (let index = 0; index < selection.length; index++) await page.keyboard.press("Shift+ArrowRight");
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), selection);
  await page.getByRole("button", { name: "Edit selection with assistant", exact: true }).click();
  if (withoutProvider) return;
  await page.getByRole("textbox", { name: "Message assistant" }).fill(
    "Replace only the selection with a fictional field report of about 500 words. Start with 'The field team' and write plain paragraphs without Markdown or lists. Keep streaming the report until it is complete.",
  );
}

async function fragment(page) {
  const marker = caret(page);
  if ((await marker.count()) !== 1) return null;
  return marker.evaluate((node, edge) => {
    const editor = node.closest('[aria-label="Document body"]');
    if (!editor) return null;
    const range = document.createRange();
    range.setStart(editor, 0);
    range.setEndBefore(node);
    const prefix = range.toString();
    return prefix.startsWith(edge) ? prefix.slice(edge.length) : prefix;
  }, ownerMarker).catch(() => null);
}

function privateBrowserState(path) {
  const info = lstatSync(path);
  return info.isFile() && (info.mode & 0o077) === 0 && info.uid === process.getuid();
}

const oracleIp = process.env.TEXTTEXT_VERIFY_ORACLE_IP;
const launchArgs = oracleIp ? [`--host-resolver-rules=MAP texttext.app ${oracleIp}`] : [];

async function captureSession(path) {
  const folder = lstatSync(dirname(path));
  assert.ok(folder.isDirectory() && (folder.mode & 0o077) === 0 && folder.uid === process.getuid());
  const browser = await chromium.launch({ headless: false, timeout: 12_000, args: launchArgs });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${origin}/signin`, { waitUntil: "domcontentloaded" });
    console.log("Sign in as the disposable user in Chromium and open your sign-in link in that browser.");
    const cookies = await until(async () => {
      const sessionCookies = (await context.cookies(origin)).filter(cookie =>
        cookie.name.startsWith("__Secure-authjs.session-token") && cookie.secure && cookie.httpOnly
        && ["texttext.app", ".texttext.app"].includes(cookie.domain));
      return sessionCookies.length ? sessionCookies : false;
    }, "No canonical browser session was established.", 240_000);
    writeFileSync(path, JSON.stringify({ cookies, origins: [] }), { flag: "wx", mode: 0o600 });
    console.log("Saved only the TextText session cookies in a private storage-state file.");
  } finally {
    await browser.close();
  }
}

let browser;
let stage = "validate disposable fixture inputs";
try {
  if (workspaceId === "--capture-session" && process.argv.length === 4) {
    stage = "capture a disposable canonical browser session";
    await captureSession(ownerState);
    process.exit(0);
  }
  if (process.argv.length !== 5 || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(workspaceId) ||
      ownerState === editorState || !privateBrowserState(ownerState) || !privateBrowserState(editorState)) {
    throw new Error("Provide a disposable workspace UUID and distinct owner-only Playwright storage files.");
  }
  stage = "open exact fixture from both authenticated browser contexts";
  browser = await chromium.launch({ timeout: 12_000, args: launchArgs });
  const contexts = await Promise.all([
    browser.newContext({ colorScheme: "light", storageState: ownerState }),
    browser.newContext({ colorScheme: "dark", storageState: editorState }),
  ]);
  const [owner, collaborator] = await Promise.all(contexts.map(context => context.newPage()));
  const pages = [owner, collaborator];
  for (const page of pages) page.setDefaultTimeout(12_000);
  const read = page => body(page).textContent();
  await Promise.all(pages.map(openNote));
  assert.deepEqual(await Promise.all(pages.map(read)), [original, original]);
  const identities = await Promise.all(pages.map(page => page.evaluate(async () =>
    (await (await fetch("/api/auth/session")).json()).user?.userId,
  )));
  assert.ok(identities.every(Boolean) && identities[0] !== identities[1]);

  const acceptedResponses = [];
  let requests = 0;
  const ai = request => request.method() === "POST" && new URL(request.url()).href === `${origin}/api/ai`;
  owner.on("request", request => { if (ai(request)) requests++; });
  owner.on("response", response => {
    if (ai(response.request())) acceptedResponses.push(response.status());
  });
  stage = "start one scoped provider turn";
  await selectedAssistant(owner);
  if (withoutProvider) {
    stage = "verify the selected passage offers setup without a provider";
    const setup = owner.getByRole("button", { name: "Set up AI in Settings", exact: true });
    await setup.waitFor();
    await owner.getByRole("textbox", { name: "Message assistant" }).fill("This request must stay a draft.");
    assert.ok(await owner.getByRole("button", { name: "Edit passage", exact: true }).isDisabled());
    assert.equal(await stop(owner).count(), 0);
    assert.equal(requests, 0);
    assert.deepEqual(await Promise.all(pages.map(read)), [original, original]);
    stage = "verify setup opens the web workspace's provider settings";
    await setup.click();
    await owner.getByRole("heading", { name: "AI on the web", exact: true }).waitFor();
    await owner.getByRole("button", { name: "Connect provider", exact: true }).waitFor();
    console.log("Two authenticated peers opened the live note. Selection offered provider setup and started no turn or edit.");
    await browser.close();
    browser = undefined;
    process.exit(0);
  }
  await owner.getByRole("button", { name: "Edit passage", exact: true }).click();
  await stop(owner).waitFor();
  stage = "observe named agent presence and the first accepted fragment while generation is active";
  await until(async () => await stop(owner).isVisible() && await collaborator.getByLabel(/TextText assistant/).count(),
    "Presence did not arrive during generation.");
  const acceptedPrefix = async () => {
    if (!await stop(owner).isVisible()) return false;
    const [a, b] = await Promise.all(pages.map(fragment));
    return a && a === b && a.startsWith(opening) && a.length > opening.length && !a.includes(selection) ? a : false;
  };
  const firstFragment = await until(acceptedPrefix, "Both editors did not receive a saved fragment with a named caret.");
  console.log("Both editors observed the named assistant and a saved fragment during generation.");

  stage = "edit opposite human text edges while the assistant is still running";
  await Promise.all([editEdge(owner, ownerMarker, true), editEdge(collaborator, editorMarker, false)]);
  stage = "observe a second saved fragment and a distinct shared caret offset during generation";
  const secondFragment = await until(async () => {
    const next = await acceptedPrefix();
    return next && next.startsWith(firstFragment) && next.length > firstFragment.length ? next : false;
  }, "The shared named caret did not advance as another saved fragment arrived.");
  console.log(`Both editors observed two saved caret offsets (${firstFragment.length}, ${secondFragment.length}).`);
  stage = "stop the provider stream and remove the shared assistant caret";
  await stop(owner).click();
  await owner.getByText("Stopped. Saved changes are kept.", { exact: true }).waitFor();
  await until(async () => (await Promise.all(pages.map(page => caret(page).count()))).every(count => count === 0),
    "Both assistant carets did not disappear.");
  assert.equal(requests, 1);
  assert.deepEqual(acceptedResponses, [200]);

  stage = "compare the two synchronized editors and reopen the persisted document";
  const accepted = await until(async () => {
    const [first, second] = await Promise.all(pages.map(read));
    return first === second && first?.startsWith(ownerMarker + opening) && first.endsWith(ending + editorMarker)
      && !first.includes(selection) ? first : false;
  }, "Editors did not converge on the stopped assistant text and both human edits.");
  await Promise.all(pages.map(openNote));
  await until(async () => (await Promise.all(pages.map(read))).every(text => text === accepted),
    "Reopened editors did not match the accepted text.");
  console.log("Stop kept both human edits and the accepted assistant text. Both browsers reopened it exactly.");
} catch {
  console.error(`Hosted selected-passage verification stopped during ${stage}.`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
