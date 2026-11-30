import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";
import { readDrainSignal } from "@/sync/engine/read-drain";
import {
  deleteVaultTextpack, isVaultFeedPollOwner, listVaultFeedPollWorkspaces, listVaultTextpacks,
  keepVaultFeedTextpack, readVaultTextpack, writeVaultFeedSnapshot,
} from "@/lib/store";
import { VaultFeedSnapshotSkipped } from "./server-store";
import { createPolledFeedEntryPack, POLLED_FEED_ENTRY_FIELD, readFeedSubscription } from "./rss";
import { readVaultFeedForPoll } from "./rss-feed.server";

type Location = { root: string; workspaceId: string };
type Snapshot = NonNullable<Awaited<ReturnType<typeof readVaultTextpack>>>;
type Entry = { itemId: string; title: string; relativePath: string; kept: boolean };
const maxPackBytes = 8 * 1024 * 1024;
const pollInterval = 60_000;
const publisherInterval = 15 * 60_000;
const maxSourcesPerTick = 8;

function feedItemId(subscriptionId: string, feedURL: string, externalKey: string) {
  const value = createHash("sha256").update(JSON.stringify([subscriptionId, feedURL, externalKey])).digest("hex");
  // UUID v8 custom digest, with the RFC variant.
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-8${value.slice(13, 16)}-${((parseInt(value[16], 16) & 3) | 8).toString(16)}${value.slice(17, 20)}-${value.slice(20, 32)}`;
}

function packFile(item: Snapshot) {
  return openPack(item.bytes, item.relativePath, item.revision, item.itemId).file;
}
function isSourceEntry(fields: ReturnType<typeof readDocument>["content"]["fields"], subscriptionId: string) {
  return fields[POLLED_FEED_ENTRY_FIELD] === "v1" && fields.feedSubscriptionId === subscriptionId;
}

export async function ingestVaultFeed(source: Location & {
  actorUserId: string; subscriptionId: string; signal?: AbortSignal;
}, load = readVaultFeedForPoll) {
  const { root, workspaceId, actorUserId, subscriptionId, signal } = source;
  const location = { root, workspaceId };
  signal?.throwIfAborted();
  if (!await isVaultFeedPollOwner(workspaceId, actorUserId)) return 0;
  const subscriptionPack = await readVaultTextpack({ ...location, itemId: subscriptionId });
  if (!subscriptionPack || subscriptionPack.bytes.length > maxPackBytes) return 0;
  const subscription = readFeedSubscription(packFile(subscriptionPack));
  if (!subscription) return 0;
  const feed = await load(subscription.feedURL, signal);
  signal?.throwIfAborted();
  const listing = await listVaultTextpacks(location);
  const alreadyKnown = new Set([...listing.items, ...listing.tombstones].map(item => item.itemId));
  let written = 0;
  for (const entry of feed.entries) {
    signal?.throwIfAborted();
    const itemId = feedItemId(subscriptionId, subscription.feedURL, entry.externalKey);
    if (alreadyKnown.has(itemId)) continue;
    alreadyKnown.add(itemId);
    const pack = await createPolledFeedEntryPack({ ...feed, entry, itemId, subscriptionId, topic: subscription.topic ?? undefined });
    const stem = pack.title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").replace(/^\.+/, "").slice(0, 100).trim() || "Article";
    const parent = posix.dirname(subscriptionPack.relativePath);
    const prefix = parent === "." ? "" : parent + "/";
    const relativePath = `${prefix}${stem.slice(0, Math.max(0, 1000 - prefix.length - 46))} ${itemId}.textpack`;
    try {
      await writeVaultFeedSnapshot({ ...location, itemId, actorUserId, operationId: randomUUID(), relativePath,
        baseRevision: null, bytes: pack.bytes, signal,
        feedSnapshot: { sourceId: subscriptionId, sourcePath: subscriptionPack.relativePath, sourceRevision: subscriptionPack.revision },
        beforeCommit: async () => {
          if (!await isVaultFeedPollOwner(workspaceId, actorUserId)) throw new VaultFeedSnapshotSkipped();
        },
      });
      written++;
    } catch (error) {
      if (!(error instanceof VaultFeedSnapshotSkipped)) throw error;
    }
  }
  return written;
}

type CachedPack = { revision: string; source: boolean; subscription?: NonNullable<ReturnType<typeof readFeedSubscription>>; subscriptionId?: string; title?: string; kept?: boolean };
const metadata = new Map<string, CachedPack>();
async function workspaceFeedFiles(location: Location, signal?: AbortSignal) {
  const inventory = await listVaultTextpacks(location);
  const results: (CachedPack & { itemId: string; relativePath: string })[] = [];
  for (const item of inventory.items) {
    signal?.throwIfAborted();
    if (inventory.byteSizes[item.itemId] > maxPackBytes) continue;
    const key = JSON.stringify([location.root, location.workspaceId, item.itemId]);
    let value = metadata.get(key);
    if (value?.revision !== item.revision) {
      const pack = await readVaultTextpack({ ...location, itemId: item.itemId });
      if (!pack || pack.revision !== item.revision || pack.bytes.length > maxPackBytes) continue;
      value = { revision: item.revision, source: false };
      try {
        const file = packFile(pack);
        value.subscription = readFeedSubscription(file) ?? undefined;
        value.source = Boolean(value.subscription);
        const document = readDocument(file);
        const fields = document.content.fields;
        if (fields[POLLED_FEED_ENTRY_FIELD] === "v1" && typeof fields.feedSubscriptionId === "string") {
          value.subscriptionId = fields.feedSubscriptionId;
          value.title = document.content.title;
          value.kept = Boolean(fields.keptAt);
        }
      } catch { /* Invalid or unsupported files cannot schedule publisher requests. */ }
      if (metadata.size >= 10_000) metadata.delete(metadata.keys().next().value!);
      metadata.set(key, value);
    }
    if (value.source || value.subscriptionId) results.push({ ...value, itemId: item.itemId, relativePath: item.relativePath });
  }
  return results;
}

export async function listVaultOpmlSources(location: Location) {
  const files = await workspaceFeedFiles(location);
  return files.flatMap(({ subscription, relativePath }) => subscription ? [{
    title: subscription.title, xmlUrl: subscription.feedURL, htmlUrl: subscription.siteUrl,
    folder: relativePath.split("/").slice(0, -1).join("/"),
  }] : []);
}

export async function listVaultFeedChildren(location: Location, subscriptionId: string, signal?: AbortSignal): Promise<Entry[]> {
  const files = await workspaceFeedFiles(location, signal);
  return files.filter(file => file.subscriptionId === subscriptionId)
    .map(({ itemId, relativePath, title, kept }) => ({ itemId, relativePath, title: title ?? "Article", kept: kept ?? false }));
}

export async function changeVaultFeedChild(input: Location & {
  action: "keep" | "dismiss";
  itemId: string; subscriptionId: string; actorUserId: string; actorType: "human" | "external_agent";
  beforeCommit: () => Promise<void>; signal?: AbortSignal;
}) {
  const item = await readVaultTextpack(input);
  if (!item) return "missing";
  const fields = readDocument(packFile(item)).content.fields;
  if (!isSourceEntry(fields, input.subscriptionId)) return "missing";
  if (input.action === "dismiss") {
    const result = await deleteVaultTextpack({ ...input, operationId: randomUUID(), basePath: item.relativePath, baseRevision: item.revision });
    return result.status === "deleted" ? "dismissed" : "conflict";
  }
  if (fields.keptAt) { await input.beforeCommit(); return "kept"; }
  const result = await keepVaultFeedTextpack({ ...input, operationId: randomUUID(), expectedRevision: item.revision,
    feedKeep: { subscriptionId: input.subscriptionId, keptAt: new Date().toISOString() },
  });
  return result.status === "written" ? "kept" : "conflict";
}

const schedulerKey = Symbol.for("texttext.vault-feed-poller");
export function installVaultFeedPoller(root: string) {
  const globalState = globalThis as typeof globalThis & { [schedulerKey]?: boolean };
  if (globalState[schedulerKey]) return;
  globalState[schedulerKey] = true;
  let after: string | undefined;
  const due = new Map<string, number>();
  const signal = readDrainSignal();
  let timer: ReturnType<typeof setTimeout>;
  const schedule = (delay: number) => {
    if (!signal.aborted) timer = setTimeout(tick, delay).unref();
  };
  async function tick() {
    try {
      const workspaces = await listVaultFeedPollWorkspaces(after);
      after = workspaces.length < 8 ? undefined : workspaces.at(-1)?.workspaceId;
      const pending: (Location & { actorUserId: string; subscriptionId: string; last: number; key: string })[] = [];
      for (const workspace of workspaces) {
        const location = { root, workspaceId: workspace.workspaceId };
        const sources = await workspaceFeedFiles(location, signal).catch(() => {
          if (!signal.aborted) console.warn("A file vault feed inventory could not be read.");
          return [];
        });
        for (const item of sources) {
          if (!item.source) continue;
          const key = `${workspace.workspaceId}:${item.itemId}`;
          const last = due.get(key) ?? 0;
          if (Date.now() - last >= publisherInterval) pending.push({ ...workspace, root, subscriptionId: item.itemId, last, key });
        }
      }
      pending.sort((a, b) => a.last - b.last);
      for (const source of pending.slice(0, maxSourcesPerTick)) {
        signal.throwIfAborted();
        if (due.size >= 10_000) due.delete(due.keys().next().value!);
        due.set(source.key, Date.now());
        try { await ingestVaultFeed({ ...source, signal }); }
        catch {
          if (!signal.aborted) console.warn("A file vault feed poll did not finish.");
        }
      }
    } catch {
      if (!signal.aborted) console.warn("The file vault feed inventory could not be read.");
    } finally { schedule(pollInterval); }
  }
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  schedule(5_000);
}
