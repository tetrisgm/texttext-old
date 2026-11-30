import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { openPack } from "@/local-vault/pack";
import { parseFeed } from "@/lib/reading/feed-parse";
import { createFeedSubscriptionPack } from "./rss";

const work = vi.hoisted(() => ({
  read: vi.fn(), write: vi.fn(), list: vi.fn(), workspaces: vi.fn(), owns: vi.fn(), fetch: vi.fn(),
  drain: new AbortController(),
}));
vi.mock("@/lib/store", () => ({
  deleteVaultTextpack: vi.fn(), isVaultFeedPollOwner: work.owns, listVaultFeedPollWorkspaces: work.workspaces,
  listVaultTextpacks: work.list, keepVaultFeedTextpack: vi.fn(), readVaultTextpack: work.read, writeVaultFeedSnapshot: work.write,
}));
vi.mock("@/sync/engine/read-drain", () => ({
  installReadDrain: vi.fn(), readDrainSignal: () => work.drain.signal,
}));
vi.mock("./rss-feed.server", () => ({ readVaultFeedForPoll: work.fetch }));

it("installs one Oracle timer, discovers a marked source without an open client, and drains it", async () => {
  const feedURL = "https://publisher.example/rss", relativePath = "Field notes/Publisher.textpack";
  const { bytes } = createFeedSubscriptionPack({ feedURL, title: "Publisher", description: null, format: "rss", siteUrl: null });
  const revision = "a".repeat(64), { itemId } = openPack(bytes, relativePath, revision);
  const workspace = { workspaceId: randomUUID(), actorUserId: randomUUID() };
  const { entries } = parseFeed('<rss version="2.0"><channel><title>Publisher</title><item><title>Actual story</title><guid isPermaLink="false">1</guid><description>Actual text</description></item></channel></rss>', "application/rss+xml");
  work.read.mockResolvedValue({ bytes, revision, itemId, relativePath });
  const firstWrite = new Promise<void>(resolve => {
    work.write.mockImplementation(async () => { resolve(); return { status: "written" }; });
  });
  work.list.mockResolvedValue({ items: [{ revision, relativePath, itemId }], tombstones: [], byteSizes: { [itemId]: bytes.length } });
  work.workspaces.mockResolvedValue([workspace]);
  work.owns.mockResolvedValue(true);
  work.fetch.mockResolvedValue({ feedURL, feedTitle: "Publisher", entries });
  vi.useFakeTimers();
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", "/testing");
  vi.stubEnv("TEXTTEXT_ORACLE_FEED_POLL", "1");
  try {
    const { register } = await import("@/instrumentation");
    await register();
    await register();
    expect(work.fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    await firstWrite;
    expect(work.fetch).toHaveBeenCalledExactlyOnceWith(feedURL, work.drain.signal);
    expect(work.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ...workspace, baseRevision: null, relativePath: expect.stringMatching(/^Field notes\/Actual story /),
      feedSnapshot: { sourceId: itemId, sourcePath: relativePath, sourceRevision: revision },
    }));
    work.drain.abort();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(work.workspaces).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
