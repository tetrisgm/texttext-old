import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";
import { parseFeed } from "@/lib/reading/feed-parse";
import { createFeedSubscriptionPack } from "./rss";

const enabled = process.env.TEXTTEXT_READING_DB_TEST === "1" && !!process.env.DATABASE_URL;
const feedURL = "https://publisher.example/rss";
const feedFixture = (...entries: [string, string][]) => parseFeed(
  `<rss version="2.0"><channel><title>Publisher</title><link>https://publisher.example</link><description>Updates</description>${entries.map(([id, description]) =>
    `<item><title>Article ${id}</title><guid isPermaLink="false">${id}</guid><link>https://publisher.example/${id}</link><description>${description}</description></item>`).join("")}</channel></rss>`,
  "application/rss+xml",
);

it.skipIf(!enabled)("imports unattended, retains ordinary archives and tombstones, and fences stale sources", async () => {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Local PostgreSQL only");
  const { db } = await import("@/lib/db/client");
  if (!db) throw new Error("Missing local PostgreSQL");
  const { users, blogs, actionAudit } = await import("@/lib/db/schema");
  const { ensureVaultFolders } = await import("./server-store");
  const { listVaultTextpacks, readVaultTextpack, writeVaultTextpack, moveVaultTextpack, mutateVaultDocument,
    restoreVaultTextpack } = await import("@/lib/store");
  const { ingestVaultFeed, listVaultFeedChildren, changeVaultFeedChild } = await import("./rss-poll.server");
  const root = await mkdtemp(join(tmpdir(), "texttext-rss-poll-"));
  const workspaceId = randomUUID(), actorUserId = randomUUID();
  const location = { root, workspaceId };
  const auth = { ...location, actorUserId, actorType: "human" } as const;
  const marked = createFeedSubscriptionPack({ feedURL, title: "Publisher", description: null, format: "rss", siteUrl: null });
  const subscriptionId = openPack(marked.bytes, "Reader/Publisher.textpack", "new").itemId;
  const source = { ...location, actorUserId, subscriptionId };
  const change = { ...auth, subscriptionId, beforeCommit: async () => {} };
  let feed = feedFixture(["1", "First words"], ["1", "Duplicate in one response"], ["2", "Second words"]);
  const load = vi.fn(async () => ({ feedURL, feedTitle: feed.title, entries: feed.entries }));
  try {
    await db.insert(users).values({ id: actorUserId, appleSub: `rss-${actorUserId}` });
    await db.insert(blogs).values({ id: workspaceId, ownerId: actorUserId, handle: `rss-${workspaceId}`, name: "RSS fixture" });
    await ensureVaultFolders(location, ["Reader", "Other"]);
    const originalSource = await writeVaultTextpack({ ...auth, itemId: subscriptionId, operationId: randomUUID(),
      relativePath: "Reader/Publisher.textpack", baseRevision: null, bytes: marked.bytes });
    const initial = await Promise.all([ingestVaultFeed(source, load), ingestVaultFeed(source, load)]);
    expect(initial[0] + initial[1]).toBe(2);
    const children = await listVaultFeedChildren(location, subscriptionId);
    expect(children.map(item => item.title).sort()).toEqual(["Article 1", "Article 2"]);
    expect(children.every(item => item.relativePath.startsWith("Reader/") && !item.kept)).toBe(true);
    const one = children.find(item => item.title === "Article 1")!, two = children.find(item => item.title === "Article 2")!;
    const snapshot = (await readVaultTextpack({ ...location, itemId: one.itemId }))!;
    expect(readDocument(openPack(snapshot.bytes, snapshot.relativePath, snapshot.revision, one.itemId).file).content.body).toBe("First words");

    const edited = await mutateVaultDocument({ ...auth, itemId: one.itemId, operationId: randomUUID(), expectedRevision: snapshot.revision,
      mutation: { appendBody: "\n\nMy edit." } });
    expect(edited.status).toBe("written");
    const moved = await moveVaultTextpack({ ...auth, itemId: one.itemId, operationId: randomUUID(), basePath: edited.relativePath,
      baseRevision: edited.revision!, relativePath: "Other/My article.textpack" });
    expect(moved.status).toBe("moved");
    expect(await changeVaultFeedChild({ ...change, action: "keep", itemId: one.itemId })).toBe("kept");
    expect(await changeVaultFeedChild({ ...change, action: "keep", itemId: one.itemId, subscriptionId: randomUUID() })).toBe("missing");
    expect(await changeVaultFeedChild({ ...change, action: "dismiss", itemId: two.itemId })).toBe("dismissed");
    const kept = (await readVaultTextpack({ ...location, itemId: one.itemId }))!;

    feed = feedFixture(["1", "Publisher correction"], ["2", "Reappearing dismissed article"], ["3", "New article"]);
    expect(await ingestVaultFeed(source, load)).toBe(1);
    expect((await readVaultTextpack({ ...location, itemId: one.itemId }))?.bytes).toEqual(kept.bytes);
    const keptDocument = readDocument(openPack(kept.bytes, kept.relativePath, kept.revision, one.itemId).file);
    expect(keptDocument.content.body).toContain("My edit.");
    expect(keptDocument.content.fields.keptAt).toEqual(expect.any(String));
    expect(kept.relativePath).toBe("Other/My article.textpack");

    const manifest = await listVaultTextpacks(location);
    const dismissed = manifest.tombstones.find(item => item.itemId === two.itemId)!;
    expect(dismissed).toBeTruthy();
    const restored = await restoreVaultTextpack({ ...auth, itemId: dismissed.itemId, operationId: randomUUID(), basePath: dismissed.relativePath,
      baseRevision: dismissed.revision, relativePath: dismissed.relativePath });
    expect(restored.status).toBe("restored");
    expect(await ingestVaultFeed(source, load)).toBe(0);
    feed = feedFixture(["4", "Source moved during fetch"]);
    expect(await ingestVaultFeed(source, async () => {
      await moveVaultTextpack({ ...auth, itemId: subscriptionId, operationId: randomUUID(), basePath: originalSource.relativePath,
        baseRevision: originalSource.revision!, relativePath: "Other/Publisher.textpack" });
      return load();
    })).toBe(0);
    expect(await ingestVaultFeed(source, load)).toBe(1);
    const after = await listVaultFeedChildren(location, subscriptionId);
    expect(after.find(item => item.title === "Article 4")?.relativePath).toMatch(/^Other\//);
    expect(after.find(item => item.title === "Article 3")?.relativePath).toMatch(/^Reader\//);
    expect(after.find(item => item.itemId === one.itemId)?.kept).toBe(true);
    expect(await ingestVaultFeed({ ...source, actorUserId: randomUUID() }, load)).toBe(0);
    // Two publishers can reuse an entry key in the same ordinary folder.
    // A failed refresh must leave the other feed and hand-authored files intact.
    const { mutateVaultTool } = await import("@/lib/mcp/vault-mutations");
    const manual = { ...auth, authorize: async () => {} };
    await mutateVaultTool("create_item", { folder_path: "Reader", kind: "note", title: "Field notes", body: "Keep these words." }, manual);
    await mutateVaultTool("create_item", { folder_path: "Reader", kind: "bookmark", title: "Reference", fields: { sourceUrl: "https://manual.example/ref" } }, manual);
    const otherURL = "https://another.example/rss";
    const other = createFeedSubscriptionPack({ feedURL: otherURL, title: "Another publisher", description: null, format: "rss", siteUrl: null });
    const otherId = openPack(other.bytes, "Reader/Second.textpack", "new").itemId;
    await writeVaultTextpack({ ...auth, itemId: otherId, operationId: randomUUID(), relativePath: "Reader/Second.textpack", baseRevision: null, bytes: other.bytes });
    const before = await listVaultTextpacks(location);
    const second = { ...source, subscriptionId: otherId };
    await expect(ingestVaultFeed(second, async () => { throw new Error("Publisher temporarily unavailable"); })).rejects.toThrow("temporarily unavailable");
    expect((await listVaultTextpacks(location)).revision).toBe(before.revision);
    const otherFeed = feedFixture(["1", "Independent source using the same key"]);
    const loadOther = async () => ({ feedURL: otherURL, feedTitle: "Another publisher", entries: otherFeed.entries });
    expect(await ingestVaultFeed(second, loadOther)).toBe(1);
    expect(await ingestVaultFeed(second, loadOther)).toBe(0);
    const final = await listVaultTextpacks(location);
    expect(final.items).toHaveLength(before.items.length + 1);
    expect(final.items).toEqual(expect.arrayContaining(before.items));
    const [newStory] = await listVaultFeedChildren(location, otherId);
    expect(newStory.itemId).not.toBe(one.itemId);
    expect(newStory.relativePath).toMatch(/^Reader\//);
    const events = await db.select().from(actionAudit).where(eq(actionAudit.actorUserId, actorUserId));
    expect(events.filter(event => event.actionName === "vault.write" && event.actorType === "external_agent")).toHaveLength(5);
  } finally {
    await db.delete(actionAudit).where(eq(actionAudit.actorUserId, actorUserId));
    await db.delete(blogs).where(eq(blogs.id, workspaceId));
    await db.delete(users).where(eq(users.id, actorUserId));
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
