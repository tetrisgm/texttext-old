import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const root = process.cwd();
const fixture = await mkdtemp(path.join(tmpdir(), "texttext-linked-page-"));
let browser;
try {
  await symlink(path.join(root, "node_modules"), path.join(fixture, "node_modules"));
  const entry = path.join(fixture, "entry.tsx");
  await writeFile(entry, `
import React,{useState,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {ArticleCapture} from '${root}/src/local-vault/ArticleCapture';
import {setVaultTransport} from '${root}/src/local-vault/bridge';
import {emptyDocumentSnapshot} from '${root}/src/lib/documents/model';
window.requests=[];
setVaultTransport(async (method,params)=>{
  if(method!=='extractArticle') throw Error(method);
  window.requests.push(params.sourceURL);
  return new Promise(resolve=>{window.respond=()=>resolve({sourceURL:params.sourceURL,markdown:'Captured page body',capturedAt:'2026-11-29T12:00:00Z'});});
});
function Fixture(){
  const original=emptyDocumentSnapshot();
  original.content.body='Read [first](https://one.example/page) and [second](https://two.example/page).';
  const latest=useRef(original);
  const [document,setDocument]=useState(original);
  function update(transform){ latest.current=transform(latest.current);setDocument(latest.current);window.saved=latest.current; }
  return <><textarea aria-label="Note body" value={document.content.body} onChange={event=>update(current=>({...current,content:{...current.content,body:event.target.value}}))} />
    <ArticleCapture allowLinkedPage document={document} readCurrent={()=>latest.current} update={update} beforeCapture={async()=>true} saveCapture={()=>window.saveCapture(latest.current)} /></>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`);
  await buildLocalVault({ entry, output: fixture });
  browser = await chromium.launch();
  const page = await browser.newPage();
  let authoritative, acknowledge;
  let writes = 0;
  await page.exposeFunction("saveCapture", document => {
    writes++;
    if (writes === 1) return null; // The local/canonical writer could not confirm this attempt.
    return new Promise(resolve => { acknowledge = () => { authoritative = document; resolve(document); }; });
  });
  await page.route('https://linked-page.test/', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('https://linked-page.test/');
  await page.addScriptTag({ content: await readFile(path.join(fixture, "app.js"), "utf8") });
  const save = page.getByRole("button", { name: "Save linked page" });
  await save.waitFor();
  assert.equal(await save.isEnabled(), false);
  assert.deepEqual(await page.evaluate(() => window.requests), []);
  await page.getByRole("combobox", { name: "Linked page", exact: true }).selectOption("https://two.example/page");
  await save.click();
  await page.waitForFunction(() => window.requests.length === 1, null, { timeout: 5000 }).catch(async error => {
    console.error(await page.locator("body").innerText());
    throw error;
  });
  const updated = "An edit in flight. [Second link](https://two.example/page)";
  await page.getByRole("textbox", { name: "Note body" }).fill(updated);
  await page.evaluate(() => window.respond());
  const success = page.getByText("Source captured separately. Your writing is unchanged.");
  await page.getByText("The page was captured, but its save could not be confirmed.", { exact: false }).waitFor();
  assert.equal(await success.count(), 0);
  assert.equal(authoritative, undefined);
  await page.getByRole("button", { name: "Retry saving page" }).click();
  await page.getByRole("button", { name: "Saving article…" }).waitFor();
  assert.equal(await success.count(), 0);
  assert.equal(authoritative, undefined);
  assert.equal(writes, 2);
  acknowledge();
  await success.waitFor();
  await page.getByText("Captured source", { exact: true }).click();
  await page.getByText("Captured page body", { exact: true }).waitFor();
  const result = await page.evaluate(() => ({ requests: window.requests, saved: window.saved }));
  assert.deepEqual(result.requests, ["https://two.example/page"]);
  assert.equal(result.saved.content.body, updated);
  assert.equal(result.saved.content.fields.sourceUrl, "https://two.example/page");
  await page.close();
  assert.equal(authoritative.content.body, updated);
  assert.equal(authoritative.content.fields.capturedSourceBody, "Captured page body");
  assert.equal(authoritative.content.fields.sourceUrl, "https://two.example/page");
  console.log("PASS linked page choice, failed save retry without refetch, and durable readback after immediate close.");
} finally {
  await browser?.close();
  await rm(fixture, { recursive: true, force: true });
}
