// A minimal Yjs provider over the HTTP relay (src/app/api/collab). It carries
// a Y.Doc's updates to the server (POST) and applies everyone else's by
// long-polling (GET ?since&wait), so TipTap's Collaboration extension gets a
// converging shared document without a websocket server. Presence heartbeats
// ride alongside. Browser-only (uses fetch/btoa); import from client code.

import { decodePresenceAwareness, encodePresenceAwareness } from "@/lib/collab/presence-awareness";
import * as Y from "yjs";
import { documentSnapshotFromYDoc, hasDocumentSnapshot } from "@/lib/collab/document";
import { readMaterializationRecoveries, type MaterializationRecovery, type RecoveryReason } from "@/lib/collab/materialization-recovery";
import { MAX_UPDATE_CHARS } from "@/lib/collab/limits";
import {
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
  type Awareness,
} from "y-protocols/awareness";

const REMOTE_ORIGIN = "collab-remote";
const REMOTE_AWARENESS_ORIGIN = "collab-awareness-remote";
const CLIENT_ID_STORAGE_PREFIX = "texttext:collab:client:";
/** How long a run of keystrokes is allowed to batch before it is sent. */
const PUSH_DEBOUNCE_MS = 250;
/**
 * How long the FIRST keystroke after a pause waits.
 *
 * Batching is what keeps continuous typing down to a few requests a second,
 * and it should stay. But it also means the moment a person starts typing is
 * the one moment it is applied to nothing: the other window learns a quarter
 * of a second late that anybody is writing at all, which is exactly the lag
 * people describe when they say collaboration feels dead.
 *
 * So the first push of a burst goes almost at once and the rest of the burst
 * batches as before. A burst costs one extra request, however long it runs.
 */
const PUSH_LEAD_MS = 30;
const PUSH_RETRY_MS = 1500;
const PUSH_MAX_RETRY_MS = 30_000;
const POLL_RETRY_MS = 2000;
/** How often a watcher re-reads where everyone's cursor is. */
const PRESENCE_POLL_MS = 1200;
const POLL_MAX_RETRY_MS = 30_000;
const MAX_PUSH_BATCH = 64;

/** 401/403: this session no longer has access to the post. Retrying is futile
 * and just hammers the server, so every collab loop must stop hard. */
function isAccessLoss(status: number): boolean {
  // 410 is "this item was moved to Trash": also fatal for the session, but a
  // different thing to say to the person holding it open.
  return status === 401 || status === 403 || status === 410;
}

function accessLossMessage(status: number): string {
  return status === 410
    ? "This item was moved to Trash."
    : "You no longer have access to this item.";
}

/** A payload the server will never accept (malformed / too large / not an
 * editor). Retrying the same batch cannot succeed; require local recovery. */
function isPermanentPushError(status: number): boolean {
  return status === 400 || status === 413 || status === 422;
}

/** Capped exponential backoff with equal jitter, so a flapping server or a
 * network blip is retried gently instead of in a tight flat-interval loop. The
 * first retry (attempt 1) lands within [base/2, base); each further attempt
 * doubles, capped at maxMs. */
function backoff(attempt: number, baseMs: number, maxMs: number): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.min(Math.max(attempt - 1, 0), 8));
  return exp / 2 + Math.random() * (exp / 2);
}

function u8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** One small Yjs update can represent a whole typing burst. Keep the durable
 * originals until the relay acknowledges it; large pastes retain their bounded
 * chunks instead of producing one update the relay would reject. */
function transportBatch(batch: Uint8Array[]): string[] {
  if (batch.length < 2) return batch.map(u8ToBase64);
  try {
    const merged = u8ToBase64(Y.mergeUpdates(batch));
    if (merged.length <= MAX_UPDATE_CHARS) return [merged];
  } catch { /* Let the relay reject an invalid original without losing it. */ }
  return batch.map(u8ToBase64);
}

function base64ToU8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

type PresenceSessionCredential = {
  clientId: string;
  sessionCredential: string;
  expiresAt: number;
};

export type PresencePeer = {
  role?: "editor" | "viewer";
  clientId: string;
  userName: string;
  color: string;
  awareness: string | null;
  participantType?: "person" | "agent";
  provider?: string;
  recentRead?: true;
  recentEdit?: true;
  passageStreamId?: string;
};

type CollabStartResult =
  | { authoritative: true; remoteEmpty: boolean; baselineRevision: number }
  | { authoritative: false; remoteEmpty: false; failure?: "offline" | "server" | "unconfirmed" };

type CollabProviderOptions = {
  postId: string;
  userName: string;
  color: string;
  canPush: boolean;
  /** Start joined to presence (default). The editor passes false while it is only warm. */
  presence?: boolean;
  awareness?: Awareness;
  onPresence?: (peers: PresencePeer[]) => void;
  onError?: (message: string) => void;
  /** The session's own baseline fence is LEARNED from the relay, never passed
   * in: a caller that seeds it with the canonical post revision fences the
   * session out of its own document the first time anything materializes. */
  onBaselineMismatch?: (serverRevision: number) => void;
  /** The local stream stopped and must be preserved for explicit recovery.
   * The reason distinguishes a server generation change from a rejected push. */
  onRetired?: (epoch: number, reason: RecoveryReason) => void;
  onAccessLost?: (message: string, reason: RecoveryReason) => void;
  onRecovery?: (copies: MaterializationRecovery[], durable: boolean) => void;
};

/** Transport boundary for the editor. The HTTP relay is the baseline, while a
 * future websocket or local peer fast path can implement the same contract. */
interface CollaborationTransport {
  start(): Promise<CollabStartResult>;
  enqueueCurrentState(): void;
  destroy(): void;
}

type OutboxSubscriber = {
  onError?: CollabProviderOptions["onError"];
  /** Called when the relay reports this session lost access (401/403), so the
   * subscribing provider tears its poll/heartbeat loops down too. */
  onFatal?: (status: number) => void;
  /** Called with the old epoch before the subscribing document is retired. */
  onRetired?: CollabProviderOptions["onRetired"];
};

type Outbox = {
  base: string;
  flushing: boolean;
  pending: Uint8Array[];
  subscribers: Map<symbol, OutboxSubscriber>;
  timer: ReturnType<typeof setTimeout> | null;
  /** Consecutive transient failures, for backoff. Reset on any success. */
  retries: number;
  /** When this queue last sent, so a keystroke after a pause can lead. */
  lastFlushAt: number;
  /** The log generation this client caught up under; sent on every push and
   * FENCED server-side. A push against a stale epoch is retired. */
  epoch: number;
  /** Whether `epoch` has actually been learned from a server response. Until it
   * has, a poll returning epoch >= 1 must be LEARNED, not mistaken for a
   * generation change (which would spuriously retire an un-caught-up client). */
  epochKnown: boolean;
  /** Canonical document revision used to seed queued offline operations. */
  baselineRevision: number | null;
  /** Restores edits that survived a tab or app process restart. */
  hydrated: Promise<void>;
  /** Full baseline plus dependencies received while operations are pending. */
  recoveryUpdates: Uint8Array[];
  /** Revision of the hydrated baseline, independent of this mount's expected
   * revision. Null means an older row did not record its seed generation. */
  restoredBaselineRevision?: number | null;
  persistence: Promise<void>;
  /** Exact operations acknowledged by this queue, awaiting durable removal. */
  acknowledged: Set<string>;
  retirement: RetiredOutbox | null;
  retirementWrite: Promise<void> | null;
};

// A provider is tied to a mounted editor, but unsent edits are tied to the
// post. Keeping the queue and its retry timer here lets teardown stop polling
// and presence without dropping edits that still need to reach the relay.
const outboxes = new Map<string, Outbox>();

const OUTBOX_DB = "texttext-collab";
const OUTBOX_STORE = "outboxes";

type StoredOutbox = {
  postId: string;
  updates: string[];
  epoch: number;
  epochKnown: boolean;
  baselineRevision: number | null;
  baseline?: string;
};

type RetiredOutbox = {
  // Separate key in the same IDB store, never returned by a live-outbox get.
  postId: string;
  documentPostId: string;
  copy: MaterializationRecovery;
};
const retiredOutboxes = new Map<string, { record: RetiredOutbox; durable: boolean }>();

function openOutboxDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = indexedDB.open(OUTBOX_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(OUTBOX_STORE)) {
        request.result.createObjectStore(OUTBOX_STORE, { keyPath: "postId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

async function readStoredOutbox(postId: string): Promise<StoredOutbox | null> {
  const database = await openOutboxDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    const transaction = database.transaction(OUTBOX_STORE, "readonly");
    const request = transaction.objectStore(OUTBOX_STORE).get(postId);
    request.onsuccess = () => resolve((request.result as StoredOutbox | undefined) ?? null);
    request.onerror = () => resolve(null);
    transaction.oncomplete = () => database.close();
  });
}

/** A legacy/other-tab row can only share a queue after its generation is known
 * to match. A queue may attach learned metadata to its own pre-catch-up row. */
function sameOutboxGeneration(live: StoredOutbox, outbox: Outbox): boolean {
  const covered = () => {
    const updates = new Set([...outbox.pending.map(u8ToBase64), ...outbox.acknowledged]);
    return live.updates.every((update) => updates.has(update));
  };
  if (live.baselineRevision !== outbox.baselineRevision &&
      !(live.baselineRevision == null && outbox.baselineRevision != null && covered())) return false;
  if (Boolean(live.epochKnown) === outbox.epochKnown) return live.epoch === outbox.epoch;
  return !live.epochKnown && outbox.epochKnown && covered();
}

/** Remove only operations included in an acknowledgment/recovery copy. Keep
 * the baseline intact: other operations may depend on the removed identities. */
function removeStoredOperations(store: IDBObjectStore, live: StoredOutbox, covered: Set<string>, coveredBaseline?: string): void {
  const updates = live.updates.filter((update) => !covered.has(update));
  const baselineCovered = !live.baseline || live.baseline === coveredBaseline;
  if (!updates.length && baselineCovered) {
    store.delete(live.postId);
  } else if (updates.length !== live.updates.length) {
    store.put({ ...live, updates });
  }
}

function recoveryMatchesStoredGeneration(live: StoredOutbox, copy: MaterializationRecovery): boolean {
  if (live.baselineRevision !== copy.baselineRevision) return false;
  if (live.epoch === copy.epoch) return true;
  // Pre-catch-up rows have no learned epoch. Their exact baseline and every
  // operation must be present in the exported copy before retiring them.
  return !live.epochKnown && Boolean(live.baseline) &&
    live.baseline === copy.coveredBaseline &&
    live.updates.every((update) => copy.updates?.includes(update));
}

function persistOutbox(postId: string, outbox: Outbox): Promise<void> {
  // Serialize this queue's writes with quarantine. Cross-tab serialization is
  // provided by IDB's readwrite transaction, including the read and merge.
  outbox.persistence = outbox.persistence.then(async () => {
    if (outbox.retirement) return;
    const database = await openOutboxDatabase();
    if (!database) return;
    const acknowledged = new Set(outbox.acknowledged);
    let conflict = false;
    const saved = await new Promise<boolean>((resolve) => {
      const transaction = database.transaction(OUTBOX_STORE, "readwrite");
      const store = transaction.objectStore(OUTBOX_STORE);
      const request = store.get(postId);
      request.onsuccess = () => {
        const live = request.result as StoredOutbox | undefined;
        if (live && !sameOutboxGeneration(live, outbox)) {
          // Never overwrite or relabel another generation. Preserve this
          // document separately through recovery, leaving that row untouched.
          conflict = outbox.pending.length > 0;
          return;
        }
        const updates = [...new Set([
          ...(live?.updates ?? []).filter((update) => !acknowledged.has(update)),
          ...outbox.pending.map(u8ToBase64),
        ])];
        if (!updates.length) {
          if (live) store.delete(postId);
          return;
        }
        let baseline: string | undefined;
        try {
          const dependencies = [...outbox.recoveryUpdates];
          if (live?.baseline) dependencies.push(base64ToU8(live.baseline));
          baseline = dependencies.length ? u8ToBase64(Y.mergeUpdates(dependencies)) : undefined;
        } catch {
          // A corrupt older baseline must not erase either queue. Preserve the
          // current document separately and leave the unreadable row intact.
          conflict = outbox.pending.length > 0;
          return;
        }
        store.put({
          postId, updates,
          epoch: outbox.epoch,
          epochKnown: outbox.epochKnown,
          baselineRevision: outbox.baselineRevision ?? live?.baselineRevision ?? null,
          baseline,
        } satisfies StoredOutbox);
      };
      transaction.oncomplete = () => { database.close(); resolve(true); };
      transaction.onerror = transaction.onabort = () => { database.close(); resolve(false); };
    });
    if (saved && !conflict) for (const update of acknowledged) outbox.acknowledged.delete(update);
    if (conflict) void retireOutbox(outbox, outbox.epoch, "outbox-conflict");
  }).catch(() => undefined);
  return outbox.persistence;
}

/** Raw updates remain exportable even if an old/corrupt row lacks a baseline. */
export async function readRetiredOutboxes(postId: string): Promise<{
  copies: MaterializationRecovery[]; durable: boolean;
}> {
  const database = await openOutboxDatabase();
  if (database) {
    const records = await new Promise<RetiredOutbox[]>((resolve, reject) => {
      const transaction = database.transaction(OUTBOX_STORE, "readonly");
      const request = transaction.objectStore(OUTBOX_STORE).getAll();
      transaction.oncomplete = () => { database.close(); resolve(request.result as RetiredOutbox[]); };
      transaction.onerror = transaction.onabort = () => { database.close(); reject(new Error("Local recovery could not be read")); };
    });
    for (const record of records) {
      if (record.documentPostId === postId && record.copy) {
        retiredOutboxes.set(record.postId, { record, durable: true });
      }
    }
  }
  const entries = [...retiredOutboxes.values()].filter(({ record }) => record.documentPostId === postId);
  return { copies: entries.map(({ record }) => record.copy), durable: entries.every((entry) => entry.durable) };
}

/** Reopening must offer both the typing ledger and the older retired stream. */
export async function readDocumentRecoveries(postId: string) {
  const retired = await readRetiredOutboxes(postId);
  const local = readMaterializationRecoveries(postId);
  return { copies: [...local, ...retired.copies.filter((copy) => !local.some((saved) => saved.id === copy.id))], durable: retired.durable };
}

/** Only the explicit download/open-current-version UI acknowledges quarantine. */
export async function acknowledgeRetiredOutboxes(copies: MaterializationRecovery[]): Promise<boolean> {
  const selected = copies.filter((copy) => copy.outboxKey);
  if (!selected.length) return true;
  const database = await openOutboxDatabase();
  if (!database) return false;
  const saved = await new Promise<boolean>((resolve) => {
    const transaction = database.transaction(OUTBOX_STORE, "readwrite");
    const store = transaction.objectStore(OUTBOX_STORE);
    for (const copy of selected) {
      store.delete(copy.outboxKey!);
      // If quarantine failed, its original queue is still durable. Acknowledge
      // only rows covered by the downloaded copy, never newer work from a tab.
      const request = store.get(copy.postId);
      request.onsuccess = () => {
        const live = request.result as StoredOutbox | undefined;
        if (live && recoveryMatchesStoredGeneration(live, copy)) {
          removeStoredOperations(store, live, new Set(copy.updates ?? []), copy.coveredBaseline);
        }
      };
    }
    transaction.oncomplete = () => { database.close(); resolve(true); };
    transaction.onerror = transaction.onabort = () => { database.close(); resolve(false); };
  });
  if (saved) for (const copy of selected) {
    retiredOutboxes.delete(copy.outboxKey!);
    const outbox = outboxes.get(copy.postId);
    if (outbox?.retirement?.postId === copy.outboxKey) outboxes.delete(copy.postId);
  }
  return saved;
}

async function hydrateOutbox(postId: string, outbox: Outbox): Promise<void> {
  const stored = await readStoredOutbox(postId);
  if (!stored || outboxes.get(postId) !== outbox) return;
  const restored: Uint8Array[] = [];
  for (const value of stored.updates) {
    try {
      restored.push(base64ToU8(value));
    } catch {
      // Skip corrupt local data. Valid later updates still get a chance to sync.
    }
  }
  outbox.pending.unshift(...restored);
  if (stored.baseline) {
    outbox.restoredBaselineRevision = Number.isInteger(stored.baselineRevision) ? stored.baselineRevision : null;
    try { outbox.recoveryUpdates.unshift(base64ToU8(stored.baseline)); } catch { /* Raw operations remain recoverable. */ }
  }
  if (!outbox.epochKnown && stored.epochKnown) {
    outbox.epoch = stored.epoch;
    outbox.epochKnown = true;
  }
  if (outbox.baselineRevision == null && Number.isInteger(stored.baselineRevision)) {
    outbox.baselineRevision = stored.baselineRevision;
  }
}

function outboxFor(postId: string, base: string): Outbox {
  const existing = outboxes.get(postId);
  if (existing) return existing;
  const created: Outbox = {
    base,
    flushing: false,
    pending: [],
    subscribers: new Map(),
    timer: null,
    retries: 0,
    lastFlushAt: 0,
    epoch: 0,
    epochKnown: false,
    baselineRevision: null,
    hydrated: Promise.resolve(),
    recoveryUpdates: [],
    persistence: Promise.resolve(),
    acknowledged: new Set(),
    retirement: null,
    retirementWrite: null,
  };
  outboxes.set(postId, created);
  created.hydrated = hydrateOutbox(postId, created);
  return created;
}

function releaseOutbox(postId: string, outbox: Outbox) {
  if (
    outbox.pending.length === 0 &&
    !outbox.retirement &&
    !outbox.flushing &&
    !outbox.timer &&
    outbox.subscribers.size === 0 &&
    outboxes.get(postId) === outbox
  ) {
    outboxes.delete(postId);
  }
}

function removePendingBatch(outbox: Outbox, batch: Uint8Array[]) {
  for (const update of batch) {
    const index = outbox.pending.indexOf(update);
    if (index >= 0) {
      outbox.pending.splice(index, 1);
      outbox.acknowledged.add(u8ToBase64(update));
    }
  }
}

async function retireOutbox(outbox: Outbox, epoch: number, reason: RecoveryReason): Promise<void> {
  if (outbox.retirementWrite) return outbox.retirementWrite;
  const previousEpoch = outbox.epoch;
  const postId = Array.from(outboxes.entries()).find(([, value]) => value === outbox)?.[0];
  if (!postId) return;
  if (outbox.timer) { clearTimeout(outbox.timer); outbox.timer = null; }
  // Freeze transport synchronously. Subscribers may be absent; they are not
  // responsible for retaining the outbox or its reconstruction dependencies.
  const key = `retired:${postId}:${previousEpoch}:${crypto.randomUUID()}`;
  const copy: MaterializationRecovery = {
    id: key, outboxKey: key, postId, epoch: previousEpoch, reason,
    baselineRevision: outbox.baselineRevision,
    state: "", updates: outbox.pending.map(u8ToBase64),
  };
  const state = [...outbox.recoveryUpdates, ...outbox.pending];
  if (state.length) {
    try {
      copy.state = u8ToBase64(Y.mergeUpdates(state));
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, base64ToU8(copy.state));
        if (hasDocumentSnapshot(doc)) copy.document = documentSnapshotFromYDoc(doc);
      } finally { doc.destroy(); }
    } catch { /* Preserve the raw updates even if reconstruction fails. */ }
  }
  if (copy.state && outbox.recoveryUpdates.length) {
    try { copy.coveredBaseline = u8ToBase64(Y.mergeUpdates(outbox.recoveryUpdates)); }
    catch { /* The saved recovery state still contains the raw pending updates. */ }
  }
  const record: RetiredOutbox = { postId: key, documentPostId: postId, copy };
  outbox.retirement = record;
  const hasRecovery = outbox.pending.length > 0 || outbox.recoveryUpdates.length > 0;
  if (hasRecovery) retiredOutboxes.set(key, { record, durable: false });
  for (const sub of outbox.subscribers.values()) {
    try { sub.onRetired?.(previousEpoch, reason); } catch { /* One teardown cannot block recovery. */ }
  }
  outbox.retirementWrite = (async () => {
    await outbox.persistence;
    // A hydrated baseline can still contain recoverable edits even if every
    // pending payload was unreadable. Remove covered operations only in the
    // transaction that commits the complete recovery record.
    if (hasRecovery) {
      const database = await openOutboxDatabase();
      if (!database) return;
      const saved = await new Promise<boolean>((resolve) => {
        const transaction = database.transaction(OUTBOX_STORE, "readwrite");
        const store = transaction.objectStore(OUTBOX_STORE);
        store.put(record);
        const request = store.get(postId);
        request.onsuccess = () => {
          const live = request.result as StoredOutbox | undefined;
          // Another tab may have persisted newer work at this post key. Only
          // delete operations explicitly covered by this quarantine record.
          if (live && recoveryMatchesStoredGeneration(live, copy)) {
            removeStoredOperations(store, live, new Set(copy.updates ?? []), copy.coveredBaseline);
          }
        };
        transaction.oncomplete = () => { database.close(); resolve(true); };
        transaction.onerror = transaction.onabort = () => { database.close(); resolve(false); };
      });
      if (!saved) return;
      retiredOutboxes.set(key, { record, durable: true });
    }
    outbox.pending.length = 0;
    outbox.recoveryUpdates.length = 0;
    outbox.retries = 0;
    outbox.epoch = epoch;
    outbox.epochKnown = true;
    // The quarantine is independently addressable. Do not retain an empty,
    // frozen transport that would prevent a later fresh document from syncing.
    if (!outbox.subscribers.size && outboxes.get(postId) === outbox) outboxes.delete(postId);
  })();
  await outbox.retirementWrite;
}

function scheduleOutbox(postId: string, outbox: Outbox, delay: number) {
  if (outbox.retirement || outbox.timer || outbox.flushing || outbox.pending.length === 0) return;
  outbox.timer = setTimeout(() => {
    outbox.timer = null;
    void flushOutbox(postId, outbox);
  }, delay);
}

async function flushOutbox(postId: string, outbox: Outbox) {
  if (outbox.retirement || outbox.flushing || outbox.pending.length === 0) {
    releaseOutbox(postId, outbox);
    return;
  }
  // A new provider can capture edits before its initial catch-up returns. Keep
  // them queued until the relay tells us which epoch to fence them on, or a
  // retired post would reject fresh edits sent with the default epoch 0.
  if (!outbox.epochKnown) return;

  const report = (message: string) => {
    for (const sub of outbox.subscribers.values()) {
      try {
        sub.onError?.(message);
      } catch {
        // A reporting callback must not interrupt delivery retries.
      }
    }
  };

  outbox.flushing = true;
  outbox.lastFlushAt = Date.now();
  const batch = outbox.pending.slice(0, MAX_PUSH_BATCH);
  const batchEpoch = outbox.epoch;
  let nextDelay = PUSH_DEBOUNCE_MS;
  try {
    const res = await fetch(outbox.base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: transportBatch(batch), epoch: batchEpoch }),
    });
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        retired?: boolean;
        epoch?: number;
      };
      // A poll or catch-up may have observed a retirement while this request was
      // in flight. Its response belongs to the old generation and must not
      // restore that epoch or remove newer queued edits.
      if (outbox.retirement || outbox.epoch !== batchEpoch) {
        // retirement already handled by the response that advanced the epoch
      } else if (data.retired) {
        // The log generation was retired (a stale between-sessions log reset from
        // posts.body). Quarantine stale edits so they cannot merge over the
        // reseeded body, and tell every provider on
        // this post to offer recovery before opening a fresh doc.
        await retireOutbox(outbox, typeof data.epoch === "number" ? data.epoch : batchEpoch, "document-changed");
      } else {
        // Only an acknowledged push removes edits. Remove the exact update
        // objects in this request, preserving newer edits queued in flight.
        removePendingBatch(outbox, batch);
        outbox.retries = 0;
        // A slow request already supplied the batching interval. Flush its
        // backlog without adding another quarter-second to peer delivery.
        nextDelay = Math.max(0, PUSH_DEBOUNCE_MS - (Date.now() - outbox.lastFlushAt));
        if (typeof data.epoch === "number") {
          outbox.epoch = data.epoch;
          outbox.epochKnown = true;
        }
      }
    } else if (isAccessLoss(res.status)) {
      // Freeze and quarantine pending edits instead of discarding local work.
      for (const sub of [...outbox.subscribers.values()]) {
        try { sub.onFatal?.(res.status); } catch { /* Continue other teardowns. */ }
      }
      await retireOutbox(outbox, outbox.epoch, res.status === 410 ? "trashed" : "access-lost");
    } else if (isPermanentPushError(res.status)) {
      // Later Yjs operations may depend on this batch's missing clocks. Freeze
      // the whole stream and preserve all pending work plus its dependencies,
      // including edits captured while the rejected request was in flight.
      report("These edits could not be synced. Download your local copy before reopening.");
      await retireOutbox(outbox, outbox.epoch, "sync-rejected");
    } else {
      // Transient (5xx / rate limit): keep the batch and back off.
      outbox.retries += 1;
      nextDelay = backoff(outbox.retries, PUSH_RETRY_MS, PUSH_MAX_RETRY_MS);
      report(`collab push failed (${res.status})`);
    }
  } catch (error) {
    // Network error: keep the batch and back off.
    outbox.retries += 1;
    nextDelay = backoff(outbox.retries, PUSH_RETRY_MS, PUSH_MAX_RETRY_MS);
    report(error instanceof Error ? error.message : "collab push failed");
  } finally {
    outbox.flushing = false;
    void persistOutbox(postId, outbox);
    if (outbox.pending.length > 0) {
      scheduleOutbox(postId, outbox, nextDelay);
    } else {
      releaseOutbox(postId, outbox);
    }
  }
}

function createClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `c-${crypto.randomUUID()}`;
  }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function stableSessionClientId(postId: string): string {
  const key = `${CLIENT_ID_STORAGE_PREFIX}${postId}`;
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing) return existing;
    const next = createClientId();
    window.sessionStorage.setItem(key, next);
    return next;
  } catch {
    return createClientId();
  }
}

export class CollabProvider implements CollaborationTransport {
  readonly clientId: string;
  private presenceSession: PresenceSessionCredential | null = null;
  private heartbeatPending = false;
  private remotePresenceIds = new Map<string, { sourceId: number; localId: number }>();
  private nextPresenceId = 0x100000000;
  private lastSeq = 0;
  private stopped = false;
  private started = false;
  private startPromise: Promise<CollabStartResult> | null = null;
  private capturedLocalUpdate = false;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private presencePollTimer: ReturnType<typeof setInterval> | null = null;
  private awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly base: string;
  private readonly outboxSubscriber = Symbol("collab-provider");
  private outbox: Outbox | null = null;
  // Aborts the in-flight 25s long-poll immediately on teardown so a destroyed
  // provider does not hold a connection open for up to the full wait window.
  private abort = new AbortController();
  private networkActive = false;
  /** False while the owning editor is mounted but not shown (a warm editor
   * behind the reader): the document stays live, but nobody is "editing". */
  private presenceEnabled: boolean;
  /** Bumped on every presence switch so a join or read admitted before the
   * switch cannot publish an editing session after it. */
  private presenceGeneration = 0;
  /** Presence reads and heartbeats can overlap; only the newest response may
   * apply, or an older list would restore a peer who has since left. */
  private presenceSeq = 0;
  private networkGeneration = 0;
  private pollRetries = 0;
  private baselineApplied = false;
  private retiredEpoch: number | null = null;
  private accessLost = false;
  private documentEpoch: number | null = null;

  /** The epoch this session is writing under, for recovery copies. */
  get currentEpoch(): number {
    return this.documentEpoch ?? 0;
  }

  /** Never relabel a retired Y.Doc with the replacement outbox's epoch. */
  get learnedEpoch(): number | null {
    return this.retiredEpoch ?? this.documentEpoch;
  }

  get materializationBlocked(): boolean {
    return this.accessLost || this.retiredEpoch !== null;
  }

  /**
   * Whether this session can write at all yet. False before the first
   * successful catch-up, which is the ordinary state of a session that opened
   * offline or against a failing relay. The poll loop keeps retrying and
   * learns both the baseline and the epoch, so this turns true on its own.
   * A caller must not read a null materialization as a dead writer without
   * checking this first.
   */
  get caughtUp(): boolean {
    return this.baselineApplied && this.learnedEpoch !== null;
  }

  /** All autosave and keepalive materializations use this same epoch envelope. */
  async materialize(handle: string, keepalive = false): Promise<Response | null> {
    const epoch = this.learnedEpoch;
    if (!this.opts.canPush || this.materializationBlocked ||
        !this.baselineApplied || epoch === null) return null;
    const save = () => fetch(`${this.base}/materialize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle, state: u8ToBase64(Y.encodeStateAsUpdate(this.doc)), epoch }),
      keepalive,
    });
    let response = await save();
    for (let attempt = 0; attempt < 2 && response.status === 503 && !this.materializationBlocked; attempt += 1) {
      const problem = await response.clone().json().catch(() => null);
      if (problem?.reason !== "revision_conflict") break;
      await new Promise<void>((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      if (this.materializationBlocked) return response;
      response = await save();
    }
    if (isAccessLoss(response.status)) this.loseAccess(response.status);
    if (response.status === 409 && !this.materializationBlocked && this.outbox) {
      // Stop relay pushes as well. The subscriber preserves the live Y.Doc,
      // including edits made after this request was encoded.
      if (this.outbox.epoch === epoch) await retireOutbox(this.outbox, epoch, "document-changed");
      // Unmount already removed this subscriber; still preserve its rejected state.
      if (!this.materializationBlocked) this.retireDocument(epoch, "document-changed");
    }
    return response;
  }

  private loseAccess(status: number): void {
    if (this.accessLost) return;
    this.accessLost = true;
    const message = accessLossMessage(status);
    try {
      this.opts.onAccessLost?.(message, status === 410 ? "trashed" : "access-lost");
      this.opts.onError?.(message);
    } finally {
      const outbox = this.outbox;
      this.stop();
      if (outbox) {
        for (const sub of [...outbox.subscribers.values()]) {
          try { sub.onFatal?.(status); } catch { /* Continue other teardowns. */ }
        }
        void retireOutbox(outbox, outbox.epoch, status === 410 ? "trashed" : "access-lost");
      }
    }
  }

  private retireDocument(epoch: number, reason: RecoveryReason): void {
    this.retiredEpoch = this.documentEpoch ?? epoch;
    try {
      this.opts.onRetired?.(this.retiredEpoch, reason);
    } finally {
      this.stop();
    }
  }

  constructor(
    private readonly doc: Y.Doc,
    private readonly opts: CollabProviderOptions,
  ) {
    this.clientId = stableSessionClientId(opts.postId);
    this.base = `/api/collab/${encodeURIComponent(opts.postId)}`;
    this.presenceEnabled = opts.presence ?? true;
    this.onDocUpdate = this.onDocUpdate.bind(this);
    this.onAwarenessUpdate = this.onAwarenessUpdate.bind(this);
    this.onPageHide = this.onPageHide.bind(this);
    this.onVisibilityChange = this.onVisibilityChange.bind(this);
    this.opts.awareness?.setLocalStateField("user", {
      name: opts.userName,
      color: opts.color,
      clientId: this.clientId,
    });
  }

  /** Reports whether an authoritative initial history was applied. */
  start(): Promise<CollabStartResult> {
    if (this.startPromise) return this.startPromise;
    if (this.stopped) {
      return Promise.resolve({ authoritative: false, remoteEmpty: false });
    }

    // Subscribe before the first network await. TipTap can emit edits while
    // initial history is in flight, and those edits must enter the outbox.
    this.started = true;
    this.doc.on("update", this.onDocUpdate);
    this.opts.awareness?.on("update", this.onAwarenessUpdate);
    // A tab close aborts the async outbox flush mid-flight; sendBeacon on
    // pagehide gives any queued edits one last delivery that survives unload.
    if (this.opts.canPush && typeof window !== "undefined") {
      window.addEventListener("pagehide", this.onPageHide);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }

    const outbox = outboxFor(this.opts.postId, this.base);
    this.outbox = outbox;
    // The fence is LEARNED, never assumed. It may only hold a revision this
    // outbox actually caught up under (applyBaseline below, or a restored
    // durable row). Seeding it from the canonical post revision was wrong in a
    // way that silenced writers: a materialization advances the post's
    // revision while the collaborative baseline keeps its own, so the two
    // numbers diverge by design after the first save, and a live session with
    // one queued keystroke was then read as an offline device carrying
    // foreign edits.
    outbox.subscribers.set(this.outboxSubscriber, {
      onError: this.opts.onError,
      // A push that 401/403s means this session lost access; tear down this
      // provider's poll + heartbeat loops too, not just the outbox.
      onFatal: (status) => this.loseAccess(status),
      // The generation was retired: signal the editor to remount onto a fresh
      // doc (which reseeds from posts.body), then stop this provider.
      onRetired: (epoch, reason) => this.retireDocument(epoch, reason),
    });
    this.startPromise = this.finishStart(outbox);
    return this.startPromise;
  }

  /** Enqueue one complete, idempotent Yjs state update. Call this after an
   * authoritative empty catch-up so a new document has a durable baseline
   * before incremental edits are sent. */
  enqueueCurrentState(): void {
    if (!this.opts.canPush || this.stopped) return;
    const outbox = this.outbox ?? outboxFor(this.opts.postId, this.base);
    this.outbox = outbox;
    if (outbox.retirement) return;
    const state = Y.encodeStateAsUpdate(this.doc);
    outbox.recoveryUpdates.push(state);
    outbox.pending.push(state);
    void outbox.hydrated.then(() => persistOutbox(this.opts.postId, outbox));
    scheduleOutbox(this.opts.postId, outbox, 0);
  }

  destroy(): void {
    if (this.stopped) return; // already stopped (e.g. after an access-loss)
    // NOTE: do NOT beacon-flush here. destroy() is a React unmount with the tab
    // still open, where the module-level outbox survives and keeps flushing (or
    // a remount replays it); draining it here would defeat that. The beacon is
    // for pagehide only, where the whole JS context is going away.
    if (
      this.presenceSession &&
      typeof navigator !== "undefined" &&
      typeof navigator.sendBeacon === "function"
    ) {
      navigator.sendBeacon(
        `${this.base}/presence`,
        JSON.stringify({ ...this.presenceSession, leave: true }),
      );
    }
    this.stop();
  }

  private onPageHide(): void {
    // A tab close / bfcache navigation aborts the async flush; sendBeacon is
    // the only push that survives unload.
    this.flushPendingViaBeacon();
  }

  private pageIsHidden(): boolean {
    return (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    );
  }

  private clearPresenceLoops(): void {
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    if (this.presencePollTimer) clearInterval(this.presencePollTimer);
    this.presenceTimer = null;
    this.presencePollTimer = null;
  }

  private pauseNetworkLoops(): void {
    if (!this.networkActive) return;
    this.networkActive = false;
    this.networkGeneration += 1;
    this.clearPresenceLoops();
    this.abort.abort();
  }

  private resumeNetworkLoops(): void {
    if (this.stopped || this.networkActive || this.pageIsHidden()) return;
    this.networkActive = true;
    this.networkGeneration += 1;
    const generation = this.networkGeneration;
    this.abort = new AbortController();
    void this.pollLoop(generation, this.abort.signal);
    if (this.presenceEnabled) this.startPresenceLoops();
  }
  private startPresenceLoops(): void {
    if (this.presenceTimer || this.presencePollTimer) return;
    void this.heartbeat();
    void this.pollPresence();
    this.presenceTimer = setInterval(() => void this.heartbeat(), 8000);
    this.presencePollTimer = setInterval(
      () => void this.pollPresence(),
      PRESENCE_POLL_MS,
    );
  }
  /** Join or leave presence without touching the document loops. */
  setPresenceEnabled(enabled: boolean): void {
    if (this.presenceEnabled === enabled || this.stopped) return;
    this.presenceEnabled = enabled;
    this.presenceGeneration += 1;
    if (enabled) {
      if (this.networkActive) this.startPresenceLoops();
      return;
    }
    this.clearPresenceLoops();
    if (this.presenceSession) {
      void fetch(`${this.base}/presence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...this.presenceSession, leave: true }),
        keepalive: true,
      }).catch(() => {});
      this.presenceSession = null;
    }
    this.applyPresence([]);
  }

  private onVisibilityChange(): void {
    if (this.pageIsHidden()) this.pauseNetworkLoops();
    else this.resumeNetworkLoops();
  }

  /** Last-resort delivery of queued edits over sendBeacon (survives page
   * unload, when a normal fetch would be cancelled). A keepalive fetch carries
   * any over-limit tail or retries a rejected beacon. Queueing a beacon is not
   * a server acknowledgement: retain the durable updates until a normal push
   * succeeds. Replaying a Yjs update is idempotent. */
  private flushPendingViaBeacon(): void {
    if (
      !this.opts.canPush ||
      !this.outbox ||
      !this.outbox.epochKnown ||
      this.outbox.pending.length === 0 ||
      typeof navigator === "undefined" ||
      typeof navigator.sendBeacon !== "function"
    ) {
      return;
    }
    const batch = this.outbox.pending.slice(0, MAX_PUSH_BATCH);
    // sendBeacon silently drops an over-limit body. Instead of skipping the
    // whole batch (which loses every queued edit when the tab dies), deliver
    // the largest PREFIX that fits: updates are ordered, so a prefix is always
    // a consistent partial flush and strictly better than nothing. Size the
    // prefix analytically from the base64 lengths (envelope + per-item quotes
    // and comma) instead of re-stringifying per candidate.
    const encoded = batch.map(u8ToBase64);
    const envelope = JSON.stringify({ updates: [], epoch: this.outbox.epoch }).length;
    let fit = 0;
    let size = envelope;
    for (const b64 of encoded) {
      const next = size + b64.length + 3; // quotes + comma
      if (next > 60_000) break;
      size = next;
      fit += 1;
    }
    const keepalive = (updates: string[]) => {
      if (updates.length === 0) return;
      const payload = JSON.stringify({
        updates,
        epoch: this.outbox!.epoch,
      });
      try {
        fetch(this.base, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Best-effort only. The page is already leaving.
      }
    };
    if (fit === 0) {
      keepalive(encoded);
      return;
    }
    // Fence the unload append on the same generation as the normal push, or a
    // retired post (epoch >= 1) would reject it (absent epoch is treated as 0).
    const payload = JSON.stringify({
      updates: encoded.slice(0, fit),
      epoch: this.outbox.epoch,
    });
    const blob = new Blob([payload], { type: "application/json" });
    if (navigator.sendBeacon(this.base, blob)) {
      // sendBeacon returning true only promises browser queueing. A network
      // failure or server rejection must leave these edits available to retry.
      keepalive(encoded.slice(fit));
    } else {
      keepalive(encoded);
    }
  }

  /** Tear down every loop and release shared state. Idempotent. Invoked by
   * destroy() (editor unmount) and by an access-loss (401/403) on any loop, so
   * a mid-session revoke stops the push/poll/heartbeat hammering at once. */
  private stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.abort.abort();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.onPageHide);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener(
        "visibilitychange",
        this.onVisibilityChange,
      );
    }
    this.networkActive = false;
    this.networkGeneration += 1;
    if (this.started) this.doc.off("update", this.onDocUpdate);
    this.opts.awareness?.off("update", this.onAwarenessUpdate);
    if (this.awarenessTimer) {
      clearTimeout(this.awarenessTimer);
      this.awarenessTimer = null;
    }
    this.clearPresenceLoops();
    this.remotePresenceIds.clear();
    this.opts.onPresence?.([]);
    if (this.outbox) {
      this.outbox.subscribers.delete(this.outboxSubscriber);
      releaseOutbox(this.opts.postId, this.outbox);
    }
    if (this.opts.awareness) {
      const remoteIds = Array.from(this.opts.awareness.getStates().keys());
      removeAwarenessStates(this.opts.awareness, remoteIds, "collab-stop");
    }
  }

  private onDocUpdate(update: Uint8Array, origin: unknown) {
    if (origin === REMOTE_ORIGIN) {
      if (this.outbox?.pending.length && !this.outbox.retirement) {
        this.outbox.recoveryUpdates.push(update.slice());
        void this.outbox.hydrated.then(() => persistOutbox(this.opts.postId, this.outbox!));
      }
      return; // do not echo what we just applied
    }
    if (!this.opts.canPush) return; // viewers never write
    this.capturedLocalUpdate = true;
    const outbox = this.outbox ?? outboxFor(this.opts.postId, this.base);
    this.outbox = outbox;
    if (outbox.retirement) return;
    if (!outbox.pending.length) outbox.recoveryUpdates = [Y.encodeStateAsUpdate(this.doc)];
    else outbox.recoveryUpdates.push(update.slice());
    outbox.pending.push(update.slice());
    void outbox.hydrated.then(() => persistOutbox(this.opts.postId, outbox));
    // A burst that has already sent once keeps batching; one that has been
    // quiet leads, so the other window sees this person start typing.
    const quiet = Date.now() - outbox.lastFlushAt >= PUSH_DEBOUNCE_MS;
    scheduleOutbox(this.opts.postId, outbox, quiet ? PUSH_LEAD_MS : PUSH_DEBOUNCE_MS);
  }

  private onAwarenessUpdate(
    _changes: unknown,
    origin: unknown,
  ): void {
    if (
      this.stopped ||
      !this.networkActive ||
      origin === REMOTE_AWARENESS_ORIGIN
    ) {
      return;
    }
    if (this.awarenessTimer) clearTimeout(this.awarenessTimer);
    this.awarenessTimer = setTimeout(() => {
      this.awarenessTimer = null;
      void this.heartbeat();
    }, 75);
  }

  private async finishStart(outbox: Outbox): Promise<CollabStartResult> {
    await outbox.hydrated;
    if (outbox.retirementWrite) await outbox.retirementWrite;
    const recovery = await readDocumentRecoveries(this.opts.postId);
    if (recovery.copies.length) {
      this.retiredEpoch = recovery.copies[0].epoch ?? outbox.epoch;
      this.opts.onRecovery?.(recovery.copies, recovery.durable);
      this.stop();
      return { authoritative: false, remoteEmpty: false };
    }
    const hadPendingUpdates = outbox.pending.length > 0;
    const caughtUp = await this.catchUp();
    if (outbox.retirement || this.stopped) return caughtUp;
    // A remounted editor gets every durable local operation after the canonical
    // baseline. This ordering prevents two independent seed histories from
    // duplicating the document when the device reconnects.
    for (const update of [...outbox.recoveryUpdates, ...outbox.pending]) {
      try {
        Y.applyUpdate(this.doc, update, REMOTE_ORIGIN);
      } catch {
        // Keep the row durable; a later app version may still understand it.
      }
    }
    if (outbox.epochKnown) scheduleOutbox(this.opts.postId, outbox, 0);
    const result: CollabStartResult = caughtUp.authoritative
      ? {
          authoritative: true,
          // Existing or newly captured local operations mean this is not a
          // pristine document that the unified editor may safely initialize.
          remoteEmpty:
            caughtUp.remoteEmpty &&
            !hadPendingUpdates &&
            !this.capturedLocalUpdate,
          baselineRevision: caughtUp.baselineRevision,
        }
      : caughtUp;

    if (this.stopped) return result;
    this.resumeNetworkLoops();
    return result;
  }

  // Apply a remote row, but ALWAYS advance past it even if the update fails
  // to decode. Otherwise a single bad row (which the server now rejects, but
  // defense in depth) would be re-fetched every poll forever, permanently
  // stalling convergence.
  private applyRow(row: { seq: number; update: string }): boolean {
    try {
      Y.applyUpdate(this.doc, base64ToU8(row.update), REMOTE_ORIGIN);
    } catch {
      // skip a corrupt update rather than replay it forever
      this.lastSeq = Math.max(this.lastSeq, row.seq);
      return false;
    }
    this.lastSeq = Math.max(this.lastSeq, row.seq);
    return true;
  }

  private applyBaseline(data: {
    update?: unknown;
    revision?: unknown;
  }): number | null {
    if (
      typeof data.update !== "string" ||
      !Number.isSafeInteger(data.revision) ||
      Number(data.revision) < 0
    ) {
      return null;
    }
    const revision = Number(data.revision);
    const outbox = this.outbox;
    if (outbox?.restoredBaselineRevision !== undefined &&
        outbox.restoredBaselineRevision !== revision) {
      // Never combine independently seeded histories, including legacy rows
      // with no seed revision or rows whose pending payloads failed to decode.
      void retireOutbox(outbox, outbox.epoch, "outbox-conflict");
      return null;
    }
    if (
      outbox &&
      outbox.pending.length > 0 &&
      outbox.baselineRevision != null &&
      outbox.baselineRevision !== revision
    ) {
      // Reached only when this outbox caught up under a different baseline
      // than the one now arriving, which means its pending edits really were
      // made against a retired history. Keep them before stopping: a path that
      // ends a session without preserving what it holds is how writing
      // disappears. retireOutbox notifies every subscriber's onRetired, which
      // is what writes the recovery copy.
      void retireOutbox(outbox, outbox.epoch, "document-changed");
      this.opts.onBaselineMismatch?.(revision);
      this.opts.onError?.(
        "This document changed elsewhere. Your unsaved edits were kept for recovery.",
      );
      this.stop();
      return null;
    }
    try {
      Y.applyUpdate(this.doc, base64ToU8(data.update), REMOTE_ORIGIN);
    } catch {
      return null;
    }
    this.baselineApplied = true;
    if (outbox) {
      outbox.baselineRevision = revision;
      void persistOutbox(this.opts.postId, outbox);
    }
    return revision;
  }

  private async catchUp(): Promise<CollabStartResult> {
    const generation = this.networkGeneration;
    const signal = this.abort.signal;
    const obsolete = () => this.stopped || signal.aborted || generation !== this.networkGeneration;
    let sawRemoteUpdate = false;
    let reachedServer = false;
    let baselineRevision: number | null = null;
    try {
      while (!obsolete()) {
        const previousSeq = this.lastSeq;
        const res = await fetch(
          `${this.base}?since=${previousSeq}&wait=0&clientId=${encodeURIComponent(this.presenceSession?.clientId ?? this.clientId)}`,
          {
            signal,
            headers: this.presenceSession
              ? { "X-TextText-Presence-Session": this.presenceSession.sessionCredential }
              : undefined,
          },
        );
        reachedServer = true;
        if (obsolete()) return { authoritative: false, remoteEmpty: false };
        if (isAccessLoss(res.status)) {
          this.loseAccess(res.status);
          return { authoritative: false, remoteEmpty: false };
        }
        if (!res.ok) {
          return { authoritative: false, remoteEmpty: false, failure: "server" };
        }
        const data = (await res.json()) as {
          updates?: unknown;
          seq?: unknown;
          epoch?: unknown;
          baseline?: { update?: unknown; revision?: unknown };
        };
        if (obsolete()) return { authoritative: false, remoteEmpty: false };
        if (!Array.isArray(data.updates) || !Number.isSafeInteger(data.seq)) {
          return { authoritative: false, remoteEmpty: false };
        }
        // Record the generation we are catching up under; every push is fenced
        // on it so a stale offline flush after a retirement is rejected. A
        // shared outbox that already knows a different epoch contains edits
        // from the retired document and must be quarantined, never relabeled as
        // belonging to the new generation.
        if (this.outbox) {
          const responseEpoch =
            typeof data.epoch === "number" &&
            Number.isSafeInteger(data.epoch) &&
            data.epoch >= 0
              ? data.epoch
              : 0;
          if (this.outbox.epochKnown && responseEpoch !== this.outbox.epoch) {
            await retireOutbox(this.outbox, responseEpoch, "document-changed");
            return { authoritative: false, remoteEmpty: false };
          }
          this.outbox.epoch = responseEpoch;
          this.outbox.epochKnown = true;
          if (typeof data.epoch === "number" && Number.isSafeInteger(data.epoch) && data.epoch >= 0) {
            this.documentEpoch ??= data.epoch;
          }
          scheduleOutbox(this.opts.postId, this.outbox, 0);
        }
        if (!this.baselineApplied) {
          baselineRevision = this.applyBaseline(data.baseline ?? {});
          if (baselineRevision == null) {
            return { authoritative: false, remoteEmpty: false };
          }
        }
        if (data.updates.length === 0) {
          return {
            authoritative: true,
            remoteEmpty:
              !sawRemoteUpdate && previousSeq === 0 && data.seq === 0,
            baselineRevision: baselineRevision ?? 0,
          };
        }

        let appliedEveryRow = true;
        for (const candidate of data.updates) {
          if (
            !candidate ||
            typeof candidate !== "object" ||
            !Number.isSafeInteger((candidate as { seq?: unknown }).seq) ||
            typeof (candidate as { update?: unknown }).update !== "string"
          ) {
            return { authoritative: false, remoteEmpty: false };
          }
          sawRemoteUpdate = true;
          if (!this.applyRow(candidate as { seq: number; update: string })) {
            appliedEveryRow = false;
          }
        }
        if (!appliedEveryRow || this.lastSeq <= previousSeq) {
          return { authoritative: false, remoteEmpty: false };
        }
      }
    } catch {
      // A transport failure is not evidence of offline status by itself.
      return { authoritative: false, remoteEmpty: false,
        failure: reachedServer ? "server" : typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "unconfirmed" };
    }
    return { authoritative: false, remoteEmpty: false };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private async pollLoop(generation: number, signal: AbortSignal) {
    const obsolete = () => this.stopped || signal.aborted || generation !== this.networkGeneration;
    while (
      !obsolete() &&
      this.networkActive &&
      generation === this.networkGeneration
    ) {
      try {
        const res = await fetch(
          `${this.base}?since=${this.lastSeq}&wait=25&clientId=${encodeURIComponent(this.presenceSession?.clientId ?? this.clientId)}`,
          {
            signal: signal,
            headers: this.presenceSession
              ? { "X-TextText-Presence-Session": this.presenceSession.sessionCredential }
              : undefined,
          },
        );
        if (obsolete()) return;
        if (isAccessLoss(res.status)) {
          this.loseAccess(res.status);
          return;
        }
        if (!res.ok) {
          this.pollRetries += 1;
          await this.sleep(backoff(this.pollRetries, POLL_RETRY_MS, POLL_MAX_RETRY_MS));
          continue;
        }
        this.pollRetries = 0;
        const data = (await res.json()) as {
          updates: Array<{ seq: number; update: string }>;
          seq: number;
          epoch?: number;
          baseline?: { update?: unknown; revision?: unknown };
        };
        if (obsolete()) return;
        // Epoch handling. If we never recorded an epoch (a transient catch-up
        // failure), LEARN it from the poll rather than mistake it for a change.
        // Once known, a different epoch means the generation was retired under
        // us: our Y.Doc is based on the retired epoch, so do NOT apply the new
        // epoch's rows (that would corrupt it); signal a remount and stop.
        if (this.outbox && typeof data.epoch === "number") {
          if (!this.outbox.epochKnown) {
            this.outbox.epoch = data.epoch;
            this.outbox.epochKnown = true;
            this.documentEpoch = data.epoch;
            scheduleOutbox(this.opts.postId, this.outbox, 0);
          } else if (data.epoch !== this.outbox.epoch) {
            await retireOutbox(this.outbox, data.epoch, "document-changed");
            return;
          }
          this.documentEpoch ??= data.epoch;
        }
        if (!this.baselineApplied && this.lastSeq === 0) {
          const revision = this.applyBaseline(data.baseline ?? {});
          if (revision == null) {
            if (this.stopped) return;
            this.pollRetries += 1;
            await this.sleep(
              backoff(this.pollRetries, POLL_RETRY_MS, POLL_MAX_RETRY_MS),
            );
            continue;
          }
        }
        // Same corruption-tolerant path as catchUp: applyRow advances past a
        // row even if applying it throws, so one bad update can never stall
        // the loop by making it re-fetch the same seq forever.
        for (const row of data.updates) this.applyRow(row);
      } catch (error) {
        // A torn-down provider's aborted fetch is expected, not a failure.
        if (
          obsolete() ||
          (error as { name?: string })?.name === "AbortError"
        ) {
          return;
        }
        this.pollRetries += 1;
        await this.sleep(backoff(this.pollRetries, POLL_RETRY_MS, POLL_MAX_RETRY_MS));
      }
    }
  }

  private async heartbeat() {
    if (this.stopped || !this.networkActive || !this.presenceEnabled || this.pageIsHidden() || this.heartbeatPending) return;
    this.heartbeatPending = true;
    const signal = this.abort.signal;
    const generation = this.presenceGeneration;
    const superseded = () => generation !== this.presenceGeneration || !this.presenceEnabled;
    try {
      const awareness = this.opts.awareness;
      if (!this.presenceSession || this.presenceSession.expiresAt <= Date.now()) {
        const joined = await fetch(`${this.base}/presence`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ join: true, awarenessClientId: awareness?.clientID ?? this.doc.clientID }),
          signal,
        });
        if (isAccessLoss(joined.status)) {
          this.loseAccess(joined.status);
          return;
        }
        if (!joined.ok || this.stopped || signal.aborted) return;
        const data = await joined.json() as { session?: PresenceSessionCredential };
        if (this.stopped || signal.aborted || !data.session) return;
        if (superseded()) {
          // Returned to reading while the join was in flight: give the row
          // back rather than let a later heartbeat announce an editor.
          void fetch(`${this.base}/presence`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...data.session, leave: true }),
            keepalive: true,
          }).catch(() => {});
          return;
        }
        this.presenceSession = data.session;
        awareness?.setLocalStateField("user", {
          name: this.opts.userName, color: this.opts.color, clientId: data.session.clientId,
        });
      }
      if (superseded()) return;
      const seq = ++this.presenceSeq;
      const awarenessPayload = awareness
        ? u8ToBase64(
            encodeAwarenessUpdate(awareness, [awareness.clientID]),
          )
        : null;
      const res = await fetch(`${this.base}/presence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...this.presenceSession,
          awareness: awarenessPayload,
        }),
        signal,
      });
      if (isAccessLoss(res.status)) {
        this.loseAccess(res.status);
        return;
      }
      if (res.status === 409) {
        this.presenceSession = null;
        return;
      }
      if (!res.ok || this.stopped || signal.aborted) return;
      const data = (await res.json()) as { presence: PresencePeer[] };
      if (superseded() || seq !== this.presenceSeq) return;
      this.applyPresence(data.presence);
    } catch {
      // presence is best-effort (an aborted heartbeat on teardown is expected)
    } finally {
      this.heartbeatPending = false;
    }
  }

  /**
   * Someone who is only watching never changes their own awareness, so the
   * write-plus-read heartbeat would show them a colleague's cursor only on its
   * slow interval. This read runs on its own quick timer so a caret follows the
   * writer for the people watching, not just for the people typing.
   */
  private async pollPresence() {
    if (this.stopped || !this.networkActive || !this.presenceEnabled || this.pageIsHidden()) return;
    const generation = this.presenceGeneration;
    const seq = ++this.presenceSeq;
    try {
      const res = await fetch(`${this.base}/presence`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: this.abort.signal,
      });
      if (isAccessLoss(res.status)) {
        this.loseAccess(res.status);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as { presence: PresencePeer[] };
      if (generation !== this.presenceGeneration || !this.presenceEnabled || seq !== this.presenceSeq) return;
      this.applyPresence(data.presence);
    } catch {
      // best-effort, exactly like the heartbeat
    }
  }

  private applyPresence(presence: PresencePeer[]) {
    if (this.stopped) return;
    const awareness = this.opts.awareness;
    {
      const data = { presence };
      if (awareness) {
        const activeClientIds = new Set(
          data.presence.map((peer) => peer.clientId),
        );
        for (const peer of data.presence) {
          if (peer.clientId === this.presenceSession?.clientId || !peer.awareness) continue;
          try {
            const decoded = decodePresenceAwareness(peer.awareness);
            const user = decoded.state?.user;
            if (!user || typeof user !== "object" ||
                (user as { clientId?: unknown }).clientId !== peer.clientId) continue;
            let identity = this.remotePresenceIds.get(peer.clientId);
            if (!identity || identity.sourceId !== decoded.clientId) {
              if (identity) {
                removeAwarenessStates(awareness, [identity.localId], REMOTE_AWARENESS_ORIGIN);
                awareness.meta.delete(identity.localId);
              }
              while (this.nextPresenceId === awareness.clientID || awareness.meta.has(this.nextPresenceId)) {
                this.nextPresenceId += 1;
              }
              identity = { sourceId: decoded.clientId, localId: this.nextPresenceId++ };
              this.remotePresenceIds.set(peer.clientId, identity);
            }
            // Wire IDs are untrusted even for agents. Allocate a distinct local
            // awareness ID per authenticated row, never the document's own ID.
            applyAwarenessUpdate(
              awareness,
              base64ToU8(encodePresenceAwareness(identity.localId, decoded.clock, decoded.state)),
              REMOTE_AWARENESS_ORIGIN,
            );
          } catch {
            // One invalid ephemeral update must not block other collaborators.
          }
        }
        for (const sessionId of this.remotePresenceIds.keys()) {
          if (!activeClientIds.has(sessionId)) this.remotePresenceIds.delete(sessionId);
        }
        const staleAwarenessIds: number[] = [];
        // An agent mints a fresh Yjs client id on every publish, so without
        // this the same agent accumulates one ghost collaborator per write.
        // The stable session id inside the blob is what identifies it; keep
        // the newest numeric entry per session and retire the rest.
        const newestBySession = new Map<string, { id: number; at: number }>();
        for (const [clientId, state] of awareness.getStates()) {
          if (clientId === awareness.clientID) continue;
          const sessionClientId =
            typeof state.user === "object" && state.user
              ? (state.user as { clientId?: unknown }).clientId
              : null;
          if (typeof sessionClientId !== "string") continue;
          if (!activeClientIds.has(sessionClientId)) {
            staleAwarenessIds.push(clientId);
            continue;
          }
          const at = awareness.meta.get(clientId)?.lastUpdated ?? 0;
          const held = newestBySession.get(sessionClientId);
          if (!held) {
            newestBySession.set(sessionClientId, { id: clientId, at });
            continue;
          }
          if (at > held.at) {
            staleAwarenessIds.push(held.id);
            newestBySession.set(sessionClientId, { id: clientId, at });
          } else {
            staleAwarenessIds.push(clientId);
          }
        }
        if (staleAwarenessIds.length > 0) {
          removeAwarenessStates(
            awareness,
            staleAwarenessIds,
            REMOTE_AWARENESS_ORIGIN,
          );
        }
      }
      // A presence row is "who else is here": handing the caller its own row
      // back means a person writing alone sees an avatar of themselves.
      this.opts.onPresence?.(
        data.presence.filter((peer) => peer.clientId !== this.presenceSession?.clientId),
      );
    }
  }
}
