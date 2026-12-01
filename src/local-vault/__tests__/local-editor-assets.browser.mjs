import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { buildLocalVault } from "../../../scripts/build-local-vault.mjs";

const output = await mkdtemp(path.join(tmpdir(), "texttext-local-editor-assets-"));
const galleryPath = "Gallery/Single.textpack";
const storyPath = "Blog/Attachment.textpack";
const sourceUrl = "https://example.com/single-edited";
const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
let browser;
try {
  await buildLocalVault({ entry: "src/local-vault/__tests__/local-editor-assets-entry.tsx", output });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const failures = [];
  page.on("pageerror", error => failures.push(error.message));
  await page.route(/^https?:/, route => route.abort());
  await page.goto(pathToFileURL(path.join(output, "index.html")).href);
  const opener = name => page.getByRole("button", { name, exact: true });
  const pack = path => page.evaluate(path => window.readEditorAssetFixture(path), path);
  const saveAndClose = async () => {
    await opener("Save and close fixture").click();
    await opener("Open gallery fixture").waitFor();
  };
  const visibleImage = async (scope, name) => {
    const image = scope.getByRole("img", { name, exact: true });
    await image.waitFor();
    await page.waitForFunction(node => node.complete && node.naturalWidth > 0, await image.elementHandle());
    assert.match(await image.getAttribute("src"), /^blob:/);
  };
  await opener("Open gallery fixture").click();
  const viewer = page.getByRole("region", { name: "One photograph", exact: true });
  await visibleImage(viewer, "Third photograph");
  const initial = await pack(galleryPath);
  assert.equal(initial.source, "assets/third.png");
  assert.deepEqual(Buffer.from(initial.bytes), original);

  await viewer.getByRole("button", { name: "Edit item" }).click();
  const detail = page.getByRole("complementary", { name: "Image details" });
  const tag = detail.getByRole("textbox", { name: "Add image tag", exact: true });
  await tag.fill("editor tag");
  await tag.press("Enter");
  await detail.getByRole("button", { name: "Remove editor tag", exact: true }).waitFor();
  await detail.getByRole("textbox", { name: "Image source", exact: true }).fill(sourceUrl);
  await saveAndClose();

  const gallery = await pack(galleryPath);
  assert.deepEqual(gallery.tags, ["fieldwork", "editor tag"]);
  assert.equal(gallery.sourceUrl, sourceUrl);
  assert.deepEqual(Buffer.from(gallery.bytes), original);
  assert.equal(gallery.source, "assets/third.png", "Gallery metadata save must retain the embedded path");
  await opener("Open gallery fixture").click();
  await visibleImage(viewer, "Third photograph");
  await viewer.getByRole("button", { name: "Remove editor tag tag", exact: true }).waitFor();
  assert.equal(await viewer.getByRole("link", { name: "example.com", exact: true }).getAttribute("href"), sourceUrl);
  await viewer.getByRole("button", { name: "Close image", exact: true }).click();

  await opener("Edit story fixture").click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("A renamed story");
  await saveAndClose();
  const story = await pack(storyPath);
  assert.equal(story.title, "A renamed story");
  assert.equal(story.source, "assets/story.png");
  assert.equal(story.body, "A story with an attachment.\n\n![Attached scene](assets/story.png)");
  assert.deepEqual(Buffer.from(story.bytes), original);
  await opener("Read story fixture").click();
  await visibleImage(page, "Attached scene");
  assert.deepEqual(failures, []);
  console.log("PASS local gallery metadata and story title saves preserve embedded paths, original bytes, and images on reopen.");
} finally {
  try { await browser?.close(); } finally { await rm(output, { recursive: true, force: true }); }
}
