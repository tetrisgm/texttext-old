/**
 * Real publisher and local Next scheduler acceptance, using the existing
 * development fixture account and the deployed Node 22 runtime. Start the local server with
 * TEXTTEXT_ORACLE_FEED_POLL=1, then run npm run eval:file:rss.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { openPack } from "../src/local-vault/pack";
import { readDocument } from "../src/local-vault/model";
import { createFeedSubscriptionPack, POLLED_FEED_ENTRY_FIELD } from "../src/lib/vault/rss";

const origin = process.env.TEXTTEXT_VERIFY_ORIGIN ?? "http://localhost:3000";
const email = "ada.live-collab@example.test";
const feedURL = "https://www.nasa.gov/news-release/feed/";
const folder = "RSS verification " + randomUUID().slice(0, 8);
type Item = { itemId: string; relativePath: string; revision: string };
type Manifest = { items: Item[]; tombstones: Item[] };

function check(value: unknown, label: string): asserts value {
  if (!value) throw new Error(label);
  console.log("PASS " + label);
}

async function main() {
  check(["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname), "local server required");
  let browser: Browser | undefined = await chromium.launch();
  let request = await (await browser.newContext()).request;
  let storageState: Awaited<ReturnType<BrowserContext["storageState"]>> | undefined;
  let workspaceId: string | undefined;
  let sourceId: string | undefined;
  const headers = { Origin: origin };
  try {
    const { csrfToken } = await (await request.get(origin + "/api/auth/csrf")).json();
    const login = await request.post(origin + "/api/auth/callback/dev-login", {
      form: { csrfToken, email, callbackUrl: origin + "/start" },
    });
    check(login.ok(), "development sign-in returned");
    const identity = await request.get(origin + "/api/vault");
    check(identity.ok(), "existing development account signed in");
    workspaceId = (await identity.json()).workspaceId;
    const base = `${origin}/api/vault/${workspaceId}`;
    const manifest = async (): Promise<Manifest> => {
      const response = await request.get(base + "/items");
      if (!response.ok()) throw new Error("Workspace manifest failed");
      return response.json();
    };
    const created = await request.post(base + "/folders", { headers, data: { relativePath: folder, operationId: randomUUID() } });
    check(created.ok(), "created exact disposable folder");
    const { bytes } = createFeedSubscriptionPack({ feedURL, title: "NASA releases", siteUrl: "https://www.nasa.gov", format: "rss", description: null });
    const sourcePath = `${folder}/NASA releases.textpack`;
    sourceId = openPack(bytes, sourcePath, "new").itemId;
    const followed = await request.put(base + "/items/" + sourceId, {
      headers: { ...headers, "If-None-Match": "*", "X-TextText-Path": encodeURIComponent(sourcePath),
        "X-TextText-Operation-Id": randomUUID(), "Content-Type": "application/zip" }, data: Buffer.from(bytes),
    });
    check(followed.ok(), "saved ordinary subscription TextPack");
    const initial = (await manifest()).items.filter(item => item.relativePath.startsWith(folder + "/"));
    check(initial.length === 1 && initial[0].itemId === sourceId, "baseline has only the subscription");

    storageState = await request.storageState();
    await browser.close();
    browser = undefined;
    const { eq } = await import("drizzle-orm");
    const { db, closeDatabaseConnections } = await import("../src/lib/db/client");
    const { actionAudit } = await import("../src/lib/db/schema");
    check(db && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname), "local PostgreSQL required");
    // Observe server-side audit counts without making a browser or vault request.
    const sourceAudit = (await db.select().from(actionAudit).where(eq(actionAudit.targetId, sourceId))).find(event => event.actionName === "vault.write");
    check(sourceAudit?.actorUserId, "found the fixture account's file creation audit");
    let imported: boolean = false;
    try {
      for (let attempt = 0; attempt < 20 && !imported; attempt++) {
        await sleep(6_000);
        imported = (await db.select().from(actionAudit).where(eq(actionAudit.actorUserId, sourceAudit.actorUserId)))
          .some(event => event.actionName === "vault.write" && event.actorType === "external_agent" &&
            event.createdAt >= sourceAudit.createdAt);
      }
    } finally { await closeDatabaseConnections(); }

    browser = await chromium.launch();
    const context = await browser.newContext({ storageState });
    request = context.request;
    const children = (await manifest()).items.filter(item => item.itemId !== sourceId && item.relativePath.startsWith(folder + "/"));
    check(imported && children.length > 0, "normal browser was closed when server imported publisher articles");
    const page = await context.newPage();
    await page.goto(`${origin}/vault/${workspaceId}?item=${sourceId}`, { waitUntil: "domcontentloaded" });
    const reader = page.getByRole("region", { name: "NASA releases feed" });
    const firstEntry = reader.locator("ol li").first();
    await firstEntry.waitFor({ timeout: 20_000 });
    const articleTitle = await firstEntry.getByRole("button").first().innerText();
    const listed = await request.post(base + "/feeds", { headers, data: { action: "children", subscriptionId: sourceId } });
    check(listed.ok(), "source lists persisted children");
    const article = (await listed.json()).entries.find((item: Item & { title: string }) => item.title === articleTitle) as Item;
    check(article && children.some(item => item.itemId === article.itemId), "reader uses ordinary manifest identity");
    await firstEntry.getByRole("button", { name: "Keep", exact: true }).click();
    await firstEntry.getByRole("button", { name: "Kept", exact: true }).waitFor();
    const saved = await request.get(base + "/items/" + article.itemId);
    check(saved.ok(), "kept archive is readable by the same identity");
    const savedDoc = readDocument(openPack(await saved.body(), article.relativePath, "kept", article.itemId).file);
    check(savedDoc.content.fields[POLLED_FEED_ENTRY_FIELD] === "v1" && savedDoc.content.fields.keptAt, "Keep marks the original archive");
    check((await manifest()).items.filter(item => item.relativePath.startsWith(folder + "/")).length === children.length + 1,
      "Keep creates no additional TextPack");
    await firstEntry.getByRole("button", { name: "Dismiss", exact: true }).click();
    await firstEntry.getByRole("button", { name: articleTitle, exact: true }).waitFor({ state: "hidden" });
    check((await manifest()).tombstones.some(item => item.itemId === article.itemId), "Dismiss uses standard Trash");
  } finally {
    if (!browser && storageState) {
      browser = await chromium.launch();
      request = (await browser.newContext({ storageState })).request;
    }
    if (workspaceId && sourceId && browser) {
      const base = `${origin}/api/vault/${workspaceId}/items`;
      const manifest = await request.get(base);
      if (manifest.ok()) {
        const cleanup = (await manifest.json() as Manifest).items.filter(item => item.relativePath.startsWith(folder + "/"));
        // Stop the source before removing any remaining fixtures.
        cleanup.sort((a, b) => Number(b.itemId === sourceId) - Number(a.itemId === sourceId));
        for (const item of cleanup) {
          await request.delete(base + "/" + item.itemId, { headers: { ...headers, "X-TextText-Operation-Id": randomUUID(),
            "X-TextText-Base-Path": encodeURIComponent(item.relativePath), "If-Match": `"${item.revision}"` } });
        }
      }
    }
    await browser?.close();
  }
}

main().catch(error => {
  console.error("RSS acceptance failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
