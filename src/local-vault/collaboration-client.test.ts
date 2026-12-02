import type { FileCollaborationOptions } from "./collaboration-client";
import { prepareHandoffUpdate } from "./handoff-update";
import unavailableProjection from "../../sync/fixtures/checkpoint-unavailable.json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { openPack, encodePack } from "./pack";
import { readDocument, readTemplate, writePayload } from "./model";
import { DetachedFileSaveProof } from "./detached-file-save";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import * as Y from "yjs";
import { applyDocumentSnapshot, documentSnapshotFromYDoc, documentText } from "@/lib/collab/document";
import { applyVaultCollaboration, replaceVaultCollaborationBody, seedVaultCollaboration } from "@/lib/vault/collaboration";
import { FileCollaborationClient, type FileCollaborationJournalStore, type FileCollaborationRequest, type FileCollaborationCheckpoint, selectFileCollaborationJournal, createFileCollaborationOwnership, hasPendingFileCollaborationJournal } from "./collaboration-client";
import { outboxIndexedDB } from "@/lib/__tests__/helpers/outbox-indexeddb";

class Journal implements FileCollaborationJournalStore {
  values = new Map<string, string>(); fail = false;
  async listCommitted() { return [...this.values.keys()]; }
  load(key: string) { return this.values.get(key) ?? null; }
  save(key: string, value: string) { if (this.fail) throw new Error("disk full"); this.values.set(key, value); }
  remove(key: string) { this.values.delete(key); }
}
function pack(body = "Hello") {
  const document = emptyDocumentSnapshot({ id: "texttext.note", version: 1 }); document.content.body = body;
  return buildTextpack("Shared", { document, markdown: `---\ntextTextId: item-1\n---\n\n${body}` });
}
class Server {
  bytes: Uint8Array = pack(); state = seedVaultCollaboration(this.bytes, "item-1", 1);
  canEdit = true; pushes: string[] = []; reads = 0; aborted = 0; loseAck = false;
  receipts = new Set<string>(); waiters = new Set<() => void>();
  response() { return { ...this.state, relativePath: "Shared.textpack", canEditContent: this.canEdit, canComment: true }; }
  wake() { for (const resolve of [...this.waiters]) resolve(); }
  request: FileCollaborationRequest = async (method, params, signal) => {
    if (method === "read") {
      this.reads++;
      if (params.waitMs && params.epoch === this.state.epoch && params.seq === this.state.seq) {
        await new Promise<void>((resolve, reject) => {
          const done = () => { this.waiters.delete(done); signal.removeEventListener("abort", abort); resolve(); };
          const abort = () => { this.aborted++; this.waiters.delete(done); reject(new DOMException("Aborted", "AbortError")); };
          this.waiters.add(done); signal.addEventListener("abort", abort, { once: true });
        });
      }
      return this.response();
    }
    const id = params.operationId as string; this.pushes.push(id);
    if (!this.canEdit) throw Object.assign(new Error("Forbidden"), { status: 403 });
    // This fixture retains no epoch history; automatic recovery is refused like a legacy server.
    if (params.recoveryUpdate !== undefined) throw Object.assign(new Error("No retained history"), { status: 409, code: "recovery_unavailable" });
    if (params.epoch !== this.state.epoch) throw Object.assign(new Error("Epoch"), { status: 409, code: "epoch_changed" });
    if (!this.receipts.has(id)) {
      const next = typeof params.externalBody === "string"
        ? replaceVaultCollaborationBody(this.state, this.bytes, params.externalBody, "Shared.textpack")
        : applyVaultCollaboration(this.state, this.bytes, params.updates as string[]);
      this.bytes = next.bytes; this.state = next.state; this.receipts.add(id); this.wake();
    }
    if (this.loseAck) { this.loseAck = false; throw new Error("Network disconnected"); }
    return { status: "written", revision: this.state.revision };
  };
}
const clients: FileCollaborationClient[] = [];
describe("intentional native file body replacement", () => {
  it("confirms only the exact hosted file and preserves the pending local update", async () => {
    const server = new Server(), journal = new Journal();
    let unavailable = false;
    const editor = client(server, journal, (method, params, signal) =>
      unavailable && method === "read" ? Promise.reject(new Error("Offline")) : server.request(method, params, signal));
    await editor.start();
    editor.mutate(doc => documentText(doc, "body").insert(0, "Native "));
    const peer = new Y.Doc();
    try {
      Y.applyUpdate(peer, Buffer.from(server.state.update, "base64"));
      const vector = Y.encodeStateVector(peer), body = documentText(peer, "body");
      body.insert(body.length, " CLI");
      const next = applyVaultCollaboration(server.state, server.bytes,
        [Buffer.from(Y.encodeStateAsUpdate(peer, vector)).toString("base64")]);
      server.state = next.state; server.bytes = next.bytes;
    } finally { peer.destroy(); }
    const accept = vi.fn(() => true);
    unavailable = true;
    expect(await editor.confirmHostedProjection("Shared.textpack", server.state.revision, accept)).toBe(false);
    unavailable = false;
    expect(await editor.confirmHostedProjection("Shared.textpack", "f".repeat(64), accept)).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    expect(documentText(editor.doc, "body").toString()).toBe("Native Hello");
    const retained = journal.load(editor.journalKey);
    expect(await editor.confirmHostedProjection("Shared.textpack", server.state.revision, () => false)).toBe(false);
    expect(documentText(editor.doc, "body").toString()).toBe("Native Hello");
    expect(journal.load(editor.journalKey)).toBe(retained);
    expect(await editor.confirmHostedProjection("Shared.textpack", server.state.revision, accept)).toBe(true);
    expect(accept).toHaveBeenCalledOnce();
    expect(documentText(editor.doc, "body").toString()).toBe("Native Hello CLI");
    expect(editor.hasPendingChanges).toBe(true);
    expect(JSON.parse(journal.load(editor.journalKey)!).revision).toBe(server.state.revision);
    expect(server.pushes).toEqual([]);
    expect(await editor.flush()).toBe(true);
    expect(server.pushes).toHaveLength(1);
    expect(documentText(editor.doc, "body").toString()).toBe("Native Hello CLI");
  });

  it("retries one lost acknowledgement, then retains later local editing", async () => {
    const server = new Server(), editor = client(server);
    await editor.start();
    const projection = vi.fn();
    server.loseAck = true;
    expect(await editor.replaceObservedBody("observed-file", "Exact replacement.", "Shared.textpack", "a".repeat(64), projection)).toBe(true);
    expect(server.pushes).toEqual(["observed-file", "observed-file"]);
    expect(projection).toHaveBeenCalledOnce();
    expect(documentText(editor.doc, "body").toString()).toBe("Exact replacement.");
    editor.mutate(doc => documentText(doc, "body").insert(18, " Later."));
    expect(await editor.flush()).toBe(true);
    expect(documentText(editor.doc, "body").toString()).toBe("Exact replacement. Later.");
  });

  it("preserves an interrupted intent without replaying it over subsequent shared changes", async () => {
    const server = new Server(), journal = new Journal();
    const interrupted = client(server, journal, async (method, params, signal) => {
      if (method === "push") {
        await server.request(method, params, signal);
        const later = new Y.Doc();
        try {
          Y.applyUpdate(later, Uint8Array.from(atob(server.state.update), char => char.charCodeAt(0)));
          const vector = Y.encodeStateVector(later);
          documentText(later, "body").insert(12, " Later.");
          const update = Buffer.from(Y.encodeStateAsUpdate(later, vector)).toString("base64");
          const next = applyVaultCollaboration(server.state, server.bytes, [update], "Shared.textpack");
          server.bytes = next.bytes; server.state = next.state;
        } finally { later.destroy(); }
        interrupted.destroy(); // Simulate stopping before the original acknowledgement.
      }
      return server.request(method, params, signal);
    });
    await interrupted.start();
    expect(await interrupted.replaceObservedBody("uncertain", "Replacement.", "Shared.textpack", "a".repeat(64), vi.fn())).toBe(false);
    const attempts = server.pushes.length;
    const reopened = client(server, journal);
    await reopened.start();
    expect(reopened.status).toBe("recovery");
    expect(reopened.recoveryJournal?.externalReplacement?.operationId).toBe("uncertain");
    expect(server.pushes.length).toBe(attempts);
    expect(readDocument(openPack(server.bytes, "Shared.textpack", server.state.revision).file).content.body).toBe("Replacement. Later.");
  });

  it("leaves a pending local edit and declines a replacement", async () => {
    const server = new Server(), editor = client(server);
    await editor.start();
    editor.mutate(doc => documentText(doc, "body").insert(5, " pending"));
    expect(await editor.replaceObservedBody("observed-file", "Replacement.", "Shared.textpack", "a".repeat(64), vi.fn())).toBe(false);
    expect(server.pushes).toEqual([]);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello pending");
  });
});
describe("persisted exact handoff intent replay", () => {
  it("reopens after acknowledged transfer and peer append without duplicate text, operation or generation", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start();
    const base = documentSnapshotFromYDoc(first.doc), local = structuredClone(base); local.content.body = "Hello L";
    const update = prepareHandoffUpdate(first.doc, base, local)!;
    // This exact byte array represents the durable draft retained across crash.
    expect(first.applyLocalHandoffUpdate(update, first.epoch!)).not.toBeNull();
    expect(await first.flush()).toBe(true); first.destroy();
    const peer = client(server); await peer.start(); peer.mutate(doc => documentText(doc, "body").insert(documentText(doc, "body").length, " R"));
    expect(await peer.flush()).toBe(true); peer.destroy();
    const reopened = client(server, journal); await reopened.start();
    const target = reopened.localDurabilityTarget.generation, operations = server.pushes.length;
    expect(reopened.applyLocalHandoffUpdate(update, reopened.epoch!)).toBe(target);
    expect(reopened.applyLocalHandoffUpdate(update, reopened.epoch!)).toBe(target);
    expect(documentSnapshotFromYDoc(reopened.doc).content.body).toBe("Hello L R");
    expect(await reopened.flush()).toBe(true); expect(server.pushes.length).toBe(operations);
    expect(reopened.localDurabilityTarget.generation).toBe(target);
  });
  it("restores the native checkpoint journal and deduplicates an acknowledged intent after a peer append", async () => {
    const server = new Server(); let native: string | null = null;
    const open = () => {
      const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
        journal: new Journal(), request: server.request, retainedJournal: native,
        checkpoint: async value => { native = JSON.stringify(value.journal); } });
      clients.push(editor); return editor;
    };
    const first = open(); await first.start(); const base = documentSnapshotFromYDoc(first.doc), local = structuredClone(base); local.content.body += " L";
    const exact = prepareHandoffUpdate(first.doc, base, local)!;
    expect(first.applyLocalHandoffUpdate(exact, first.epoch!)).not.toBeNull(); expect(await first.flush()).toBe(true);
    expect(native).not.toBeNull(); first.destroy();
    const peer = client(server); await peer.start(); peer.mutate(doc => documentText(doc, "body").insert(documentText(doc, "body").length, " R")); expect(await peer.flush()).toBe(true); peer.destroy();
    const restored = open(); await restored.start(); const before = restored.localDurabilityTarget.generation;
    expect(restored.applyLocalHandoffUpdate(exact, restored.epoch!)).toBe(before);
    expect(documentSnapshotFromYDoc(restored.doc).content.body).toBe("Hello L R");
    expect((await restored.flushLocalResult()).outcome).toBe("durable");
  });
  it("refuses changed epochs and corrupt bytes before any mutation", async () => {
    const server = new Server(), current = client(server); await current.start();
    const before = Y.encodeStateAsUpdate(current.doc), target = current.localDurabilityTarget.generation;
    expect(current.applyLocalHandoffUpdate(new Uint8Array([255]), current.epoch!)).toBeNull();
    expect(current.applyLocalHandoffUpdate(new Uint8Array([0, 0]), current.epoch! + 1)).toBeNull();
    expect(Y.encodeStateAsUpdate(current.doc)).toEqual(before); expect(current.localDurabilityTarget.generation).toBe(target);
  });
  it("keeps exact handoff recovery when the native checkpoint commits but its reply fails", async () => {
    const server = new Server(); let native: string | null = null, loseReply = false;
    const open = () => {
      const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
        journal: new Journal(), retainedJournal: native, request: server.request,
        checkpoint: async value => { native = JSON.stringify(value.journal); if (loseReply) throw Error("controlled uncertain checkpoint reply"); } });
      clients.push(editor); return editor;
    };
    const first = open(); await first.start();
    const base = documentSnapshotFromYDoc(first.doc), local = structuredClone(base); local.content.body += " L";
    const exact = prepareHandoffUpdate(first.doc, base, local)!; loseReply = true;
    expect(first.applyLocalHandoffUpdate(exact, first.epoch!)).not.toBeNull();
    expect((await first.flushLocalResult()).outcome).not.toBe("durable"); expect(native).not.toBeNull(); first.destroy();
    const peer = client(server); await peer.start(); peer.mutate(doc => documentText(doc, "body").insert(documentText(doc, "body").length, " R")); expect(await peer.flush()).toBe(true); peer.destroy();
    // The failed native acknowledgement may prevent L from reaching the server;
    // its insertion is then concurrent with R. Preserve actual Yjs ordering.
    const expected = new Y.Doc();
    Y.applyUpdate(expected, Uint8Array.from(atob(JSON.parse(native!).update), value => value.charCodeAt(0)));
    Y.applyUpdate(expected, Uint8Array.from(atob(server.state.update), value => value.charCodeAt(0)));
    const expectedBody = documentSnapshotFromYDoc(expected).content.body; expected.destroy();
    expect(expectedBody.replace(" L", "").replace(" R", "")).toBe("Hello");
    loseReply = false; const restored = open(); await restored.start(); const before = restored.localDurabilityTarget.generation;
    expect(restored.applyLocalHandoffUpdate(exact, restored.epoch!)).toBe(before);
    expect(documentSnapshotFromYDoc(restored.doc).content.body).toBe(expectedBody);
    expect((await restored.flushLocalResult()).outcome).toBe("durable");
  });
  it("refuses durability after local storage fails while retaining the updated in-memory journal", async () => {
    const server = new Server(), journal = new Journal(), current = client(server, journal); await current.start();
    const base = documentSnapshotFromYDoc(current.doc), local = structuredClone(base); local.content.body += " L";
    const exact = prepareHandoffUpdate(current.doc, base, local)!; journal.fail = true;
    expect(current.applyLocalHandoffUpdate(exact, current.epoch!)).toBeNull();
    expect(documentSnapshotFromYDoc(current.doc).content.body).toBe("Hello L");
    const retained = current.recoveryJournal; expect(retained).not.toBeNull();
    const recovery = new Y.Doc(); Y.applyUpdate(recovery, Uint8Array.from(atob(retained!.update), value => value.charCodeAt(0)));
    expect(documentSnapshotFromYDoc(recovery).content.body).toBe("Hello L"); recovery.destroy();
    expect((await current.flushLocalResult()).outcome).not.toBe("durable"); expect(server.pushes).toEqual([]);
  });
});

function client(server: Server, journal = new Journal(), request = server.request) {
  const result = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request });
  clients.push(result); return result;
}
describe("account-bound journals", () => {
  it("never replays A's offline edit under B and lets A resume its own exact journal", async () => {
    const server = new Server(), journal = new Journal();
    const open = (accountId: string, pushes: string[]) => {
      const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", accountId, journal,
        request: async (method, params, signal) => { if (method === "push") pushes.push(String(params.operationId)); return server.request(method, params, signal); } });
      clients.push(editor); return editor;
    };
    const aPushes: string[] = [], bPushes: string[] = [];
    const a = open("account-a", aPushes); await a.start(); a.setActive(false);
    a.mutate(doc => documentText(doc, "body").insert(5, " private A edit"));
    expect(await a.flushLocal()).toBe(true);
    const aKey = a.journalKey, retained = journal.load(aKey); a.destroy();
    const b = open("account-b", bPushes); await b.start();
    expect(documentSnapshotFromYDoc(b.doc).content.body).toBe("Hello");
    expect(b.journalKey).not.toBe(aKey); expect(bPushes).toEqual([]);
    expect(journal.load(aKey)).toBe(retained); b.destroy();
    const resumed = open("account-a", aPushes); await resumed.start();
    expect(await resumed.flush()).toBe(true);
    expect(documentSnapshotFromYDoc(resumed.doc).content.body).toBe("Hello private A edit");
    expect(aPushes).toHaveLength(1); expect(bPushes).toEqual([]);
  });

  it("starts from a fresh authorized baseline while preserving a clean legacy record", async () => {
    const server = new Server(), journal = new Journal(), legacy = client(server, journal);
    await legacy.start(); expect(await legacy.flushLocal()).toBe(true);
    const key = legacy.journalKey, retained = journal.load(key); legacy.destroy();
    server.bytes = pack("New authorized baseline"); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const next = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", accountId: "account-b", journal, request: server.request });
    clients.push(next); await next.start();
    expect(documentSnapshotFromYDoc(next.doc).content.body).toBe("New authorized baseline");
    expect(journal.load(key)).toBe(retained); expect(server.pushes).toEqual([]);
  });

  it("rejects a mislabelled scoped journal without rewriting it", async () => {
    const server = new Server(), journal = new Journal();
    const options = { server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", accountId: "account-a", journal, request: server.request };
    const first = new FileCollaborationClient(options); clients.push(first); await first.start();
    const key = first.journalKey; first.destroy();
    const wrong = JSON.stringify({ ...JSON.parse(journal.load(key)!), accountId: "account-b" }); journal.save(key, wrong);
    const next = new FileCollaborationClient(options); clients.push(next); await next.start();
    expect(next.canEdit).toBe(false); expect(next.hasUnreadableJournal).toBe(true);
    expect(journal.load(key)).toBe(wrong); expect(server.pushes).toEqual([]);
  });

  it("does not open or write after release during account-history discovery", async () => {
    const server = new Server(), journal = new Journal();
    let finish!: (keys: string[]) => void;
    journal.listCommitted = () => new Promise<string[]>(resolve => { finish = resolve; });
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", accountId: "account-a", journal, request: server.request });
    clients.push(editor); const starting = editor.start(); editor.destroy(); finish([]); await starting;
    expect(server.reads).toBe(0); expect(journal.values.size).toBe(0);
  });

  it("preserves an ambiguous legacy pending journal without assigning it to the new account", async () => {
    const server = new Server(), journal = new Journal(), legacy = client(server, journal);
    await legacy.start(); legacy.setActive(false);
    legacy.mutate(doc => documentText(doc, "body").insert(5, " unbound edit"));
    expect(await legacy.flushLocal()).toBe(true);
    const key = legacy.journalKey, retained = journal.load(key); legacy.destroy();
    // Browser orphan records have this owner suffix; the unbound base may be absent.
    journal.remove(key); journal.save(key + ":owner:orphan", retained!);
    const next = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", accountId: "account-b", journal,
      ownership: { acquire: async namespace => ({ key: namespace, release() {} }) }, request: server.request });
    clients.push(next); await next.start();
    expect(next.canEdit).toBe(false); expect(next.hasUnreadableJournal).toBe(true);
    expect(next.hasPendingChanges).toBe(true); expect(next.recoveryRawJournal).not.toBeNull();
    expect(journal.load(key + ":owner:orphan")).toBe(retained); expect(server.pushes).toEqual([]);
  });
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => { for (const entry of clients.splice(0)) entry.destroy(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("durable file collaboration client", () => {
  it("allows a verified clean native note to close before the server read", async () => {
    const server = new Server(), journal = new Journal();
    const options = { server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal, request: server.request, checkpoint: vi.fn(async () => {}) };
    const clean = new FileCollaborationClient({ ...options, active: false });
    clients.push(clean);
    expect((await clean.flushLocalResult(true)).outcome).toBe("pending");
    await clean.start();
    expect(clean.hasBaseline).toBe(false);
    expect((await clean.flushLocalResult()).outcome).toBe("pending");
    expect((await clean.flushLocalResult(true)).outcome).toBe("durable");
    expect(server.reads).toBe(0);
    expect(options.checkpoint).not.toHaveBeenCalled();

    const dirty = client(server, journal);
    await dirty.start();
    dirty.mutate(doc => documentText(doc, "body").insert(5, " unsent"));
    dirty.destroy();
    const reopened = new FileCollaborationClient({ ...options, active: false });
    clients.push(reopened);
    await reopened.start();
    expect(reopened.canCloseCleanNativeOpen).toBe(false);
  });
  it("reports a remote binary-only sequence without resetting the Yjs editor", async () => {
    const server = new Server(), changed = vi.fn();
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace",
      itemId: "item-1", journal: new Journal(), request: server.request,
      onRemoteNonTextRevision: changed });
    clients.push(editor);
    await editor.start();
    const doc = editor.doc, before = documentText(doc, "body").toString();
    server.state = { ...server.state, seq: server.state.seq + 1, revision: "a".repeat(64) };
    server.wake();
    await vi.advanceTimersByTimeAsync(300);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(editor.doc).toBe(doc);
    expect(documentText(doc, "body").toString()).toBe(before);
  });
  it("reconciles a closed-file edit against the native projection and a newer browser journal", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start();
    first.mutate(doc => documentText(doc, "body").insert(5, " saved"));
    const nativeJournal = journal.load(first.journalKey)!;
    const external = documentSnapshotFromYDoc(first.doc); external.content.body += " CLI";
    first.mutate(doc => documentText(doc, "body").insert(documentText(doc, "body").length, " newer"));
    first.destroy();
    const writes: FileCollaborationCheckpoint[] = [];
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal, retainedJournal: nativeJournal, request: server.request,
      initialFileChange: { journal: nativeJournal, document: external }, checkpoint: async value => { writes.push(value); } });
    clients.push(reopened); await reopened.start();
    expect(documentSnapshotFromYDoc(reopened.doc).content.body).toBe("Hello saved CLI newer");
    expect(await reopened.flush()).toBe(true);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every(value => value.document.content.body === "Hello saved CLI newer")).toBe(true);
    expect(readDocument(openPack(server.bytes, "Shared.textpack", server.state.revision).file).content.body).toBe("Hello saved CLI newer");
  });
  it("never checkpoints over a conflicting file on restart", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); const nativeJournal = journal.load(first.journalKey)!;
    const external = documentSnapshotFromYDoc(first.doc); external.content.body = "CLI replacement";
    first.mutate(doc => { const body = documentText(doc, "body"); body.delete(0, body.length); body.insert(0, "Human replacement"); });
    first.destroy(); const checkpoint = vi.fn(async () => {});
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal, retainedJournal: nativeJournal, request: server.request,
      initialFileChange: { journal: nativeJournal, document: external }, checkpoint });
    clients.push(reopened); await reopened.start(); await vi.advanceTimersByTimeAsync(500);
    expect(reopened.status).toBe("recovery"); expect(checkpoint).not.toHaveBeenCalled();
    expect(server.pushes).toHaveLength(0); expect(documentSnapshotFromYDoc(reopened.doc).content.body).toBe("Human replacement");
  });
  it("keeps human undo history separate from an in-place external insertion", async () => {
    const server = new Server(), editor = client(server);
    await editor.start();
    const base = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
    base.content.title = "Shared"; base.content.body = "Hello";
    const body = documentText(editor.doc, "body");
    const undo = new Y.UndoManager(body, { captureTimeout: 0 });
    try {
      editor.mutate(() => body.insert(body.length, " human"));
      const external = structuredClone(base); external.content.body += " CLI";
      expect(editor.reconcileExternalDocument(base, external)).toBe(true);
      expect(body.toString()).toBe("Hello CLI human");
      undo.undo();
      expect(body.toString()).toBe("Hello CLI");
      undo.redo();
      expect(body.toString()).toBe("Hello CLI human");
    } finally { undo.destroy(); }
  });
  it("preserves human undo and caret when an external file prepends and appends", async () => {
    const server = new Server(), editor = client(server);
    await editor.start();
    const base = documentSnapshotFromYDoc(editor.doc);
    const body = documentText(editor.doc, "body"), doc = editor.doc;
    const undo = new Y.UndoManager(body, { captureTimeout: 0 });
    try {
      editor.mutate(() => body.insert(body.length, " human"));
      const caret = Y.createRelativePositionFromTypeIndex(body, body.length);
      const external = structuredClone(base);
      external.content.body = "before " + base.content.body + " CLI";
      expect(editor.reconcileExternalDocument(base, external)).toBe(true);
      expect(editor.doc).toBe(doc);
      expect(body.toString()).toBe("before Hello CLI human");
      expect(Y.createAbsolutePositionFromRelativePosition(caret, doc)?.index).toBe(body.length);
      undo.undo();
      expect(body.toString()).toBe("before Hello CLI");
      undo.redo();
      expect(body.toString()).toBe("before Hello CLI human");
      expect(await editor.flush()).toBe(true);
    } finally { undo.destroy(); }
  });
  it("retries typed native checkpoint contention and saves the edit", async () => {
    const server = new Server(), journal = new Journal();
    let attempts = 0;
    const checkpoint = async ({ document }: FileCollaborationCheckpoint) => {
      if (document.content.body === "Hello human" && ++attempts <= 2) {
        throw Object.assign(new Error("Busy"), { code: "503", checkpointFailureKind: "sync-busy" });
      }
    };
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace",
      itemId: "item-1", journal, request: server.request, checkpoint });
    clients.push(editor); await editor.start(); expect(await editor.flushLocal()).toBe(true);
    editor.mutate(doc => { const body = documentText(doc, "body"); body.insert(body.length, " human"); });
    const saved = editor.flushLocal();
    await vi.advanceTimersByTimeAsync(75);
    expect(await saved).toBe(true);
    expect(attempts).toBe(3);
    expect(editor.recoveryCheckpointFailure).toBeNull();
  });
  it("does not overwrite an overlapping external replacement during checkpoint reconciliation", async () => {
    const server = new Server(), journal = new Journal();
    const base = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
    base.content.title = "Shared"; base.content.body = "Hello";
    let collision = false;
    const editor: FileCollaborationClient = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async () => { if (collision) throw Object.assign(new Error("File changed"), { code: "local_changed" }); },
      reconcileCheckpoint: async () => {
        const external = structuredClone(base); external.content.body = "Agent replacement";
        return editor.reconcileExternalDocument(base, external);
      },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    editor.mutate(doc => { const body = documentText(doc, "body"); body.delete(0, body.length); body.insert(0, "Human replacement"); });
    collision = true;
    expect(await editor.flushLocal()).toBe(false);
    expect(editor.status).toBe("error");
    expect(documentText(editor.doc, "body").toString()).toBe("Human replacement");
    expect(journal.load(editor.journalKey)).toBeTruthy();
    expect(server.pushes).toHaveLength(0);
  });
  it("keeps editing after a same-span CLI replacement interrupts a native checkpoint retry", async () => {
    const server = new Server(), journal = new Journal();
    server.bytes = pack("Existing fixture text."); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    let failOnce = false;
    const checkpoints: string[] = [];
    const editor: FileCollaborationClient = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request,
      checkpoint: async ({ document }) => {
        if (failOnce) { failOnce = false; throw Object.assign(new Error("File changed"), { code: "local_changed" }); }
        checkpoints.push(document.content.body);
      },
      reconcileCheckpoint: async () => {
        const base = documentSnapshotFromYDoc(editor.doc);
        base.content.body = "Existing fixture text.";
        const external = structuredClone(base); external.content.body = "[pc-cli r1 alpha17]";
        return editor.reconcileExternalDocument(base, external);
      },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    failOnce = true;
    editor.mutate(doc => { const body = documentText(doc, "body"); body.delete(0, body.length); body.insert(0, "[pc-app r1 alpha4]"); });
    expect(await editor.flushLocal()).toBe(true);
    expect(editor.status).not.toBe("error");
    expect(documentText(editor.doc, "body").toString()).toBe("[pc-cli r1 alpha17][pc-app r1 alpha4]");
    expect(checkpoints.at(-1)).toBe("[pc-cli r1 alpha17][pc-app r1 alpha4]");
  });
  it("keeps a durable local checkpoint when an attachment changes during typing", async () => {
    const server = new Server(), journal = new Journal();
    let diskRevision = 0, expectedRevision = 0;
    const saved: FileCollaborationCheckpoint[] = [];
    const editor: FileCollaborationClient = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request,
      checkpoint: async value => {
        if (diskRevision !== expectedRevision) throw Object.assign(new Error("Attachment changed"), { code: "local_changed" });
        saved.push(value);
      },
      reconcileCheckpoint: async () => {
        // The archive bytes changed, while its document representation did not.
        const document = documentSnapshotFromYDoc(editor.doc);
        if (!editor.reconcileExternalDocument(document, structuredClone(document))) return false;
        expectedRevision = diskRevision;
        return true;
      },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    const doc = editor.doc;
    editor.mutate(value => documentText(value, "body").insert(5, " kept"));
    diskRevision++;
    editor.notifyExternalFileChange();
    expect(await editor.flushLocal()).toBe(true);
    expect(editor.doc).toBe(doc);
    expect(documentText(doc, "body").toString()).toBe("Hello kept");
    expect(saved.at(-1)?.document.content.body).toBe("Hello kept");
    expect(editor.canEdit).toBe(true);
  });
  it("retries a changed file read that briefly precedes the atomic replacement", async () => {
    const server = new Server();
    let changed = false, reads = 0;
    const editor: FileCollaborationClient = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal: new Journal(),
      request: server.request,
      checkpoint: async () => { if (changed) throw Object.assign(new Error("File changed"), { code: "local_changed" }); },
      reconcileCheckpoint: async () => {
        reads++;
        if (reads === 1) return false;
        const document = documentSnapshotFromYDoc(editor.doc);
        changed = false;
        return editor.reconcileExternalDocument(document, structuredClone(document));
      },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    changed = true;
    editor.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    expect(await editor.flushLocal()).toBe(true);
    expect(reads).toBe(2);
    expect(editor.canEdit).toBe(true);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello retained");
  });
  it("bounds changed-file reconciliation that cannot make progress", async () => {
    const server = new Server();
    let changed = false, reads = 0;
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal: new Journal(),
      request: server.request,
      checkpoint: async () => { if (changed) throw Object.assign(new Error("File changed"), { code: "local_changed" }); },
      reconcileCheckpoint: async () => { reads++; return true; },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    changed = true;
    editor.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    expect(await editor.flushLocal()).toBe(false);
    expect(reads).toBe(6);
    expect(editor.status).toBe("error");
    expect(editor.recoveryJournal).toBeTruthy();
  });
  it("keeps an active replacement while a CLI appends to the same file", async () => {
    const server = new Server(), journal = new Journal();
    server.bytes = pack("Existing fixture text."); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const editor = client(server, journal);
    await editor.start();
    const base = documentSnapshotFromYDoc(editor.doc);
    editor.mutate(doc => { const body = documentText(doc, "body"); body.delete(0, body.length); body.insert(0, "[mac-app r1 delta81]"); });
    const external = structuredClone(base); external.content.body += "[mac-cli r1 echo843]";
    expect(editor.reconcileExternalDocument(base, external)).toBe(true);
    expect(documentText(editor.doc, "body").toString()).toBe("[mac-app r1 delta81][mac-cli r1 echo843]");
  });
  it("keeps the editor mounted and both texts when a CLI replaces its selected span", async () => {
    const server = new Server(), journal = new Journal();
    server.bytes = pack("Existing fixture text."); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const editor = client(server, journal);
    await editor.start();
    const body = documentText(editor.doc, "body");
    const undo = new Y.UndoManager(body, { captureTimeout: 0 });
    const base = documentSnapshotFromYDoc(editor.doc);
    try {
      editor.mutate(doc => { const text = documentText(doc, "body"); text.delete(0, text.length); text.insert(0, "[human]"); });
      const external = structuredClone(base); external.content.body = "[agent]";
      expect(editor.reconcileExternalDocument(base, external)).toBe(true);
      expect(documentText(editor.doc, "body")).toBe(body);
      expect(body.toString()).toBe("[agent][human]");
      expect(editor.status).not.toBe("error");
      undo.undo();
      expect(body.toString()).toBe("[agent]");
      undo.redo();
      expect(body.toString()).toBe("[agent][human]");
    } finally { undo.destroy(); }
  });
  it("keeps native editor undo when the CLI retains the file's trailing newline", async () => {
    const server = new Server(), journal = new Journal();
    server.bytes = pack("Existing fixture text.\n"); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const editor = client(server, journal); await editor.start();
    const base = documentSnapshotFromYDoc(editor.doc), body = documentText(editor.doc, "body");
    const undo = new Y.UndoManager(body, { captureTimeout: 0 });
    try {
      editor.mutate(doc => { const text = documentText(doc, "body"); text.delete(0, text.length); text.insert(0, "[human]"); });
      const external = structuredClone(base); external.content.body = "[agent]\n";
      expect(editor.reconcileExternalDocument(base, external)).toBe(true);
      expect(documentText(editor.doc, "body")).toBe(body);
      expect(body.toString()).toBe("[agent][human]\n");
      undo.undo();
      expect(body.toString()).toBe("[agent]\n");
      undo.redo();
      expect(body.toString()).toBe("[agent][human]\n");
    } finally { undo.destroy(); }
  });
  it.each([false, true])("converges after six overlapping edits and an acknowledged upload loses its reply (reverse=%s)", async reverse => {
    const server = new Server();
    server.bytes = pack("left|0123456789|right");
    server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const journals = Array.from({ length: 6 }, () => new Journal());
    const editors = journals.map(journal => client(server, journal));
    await Promise.all(editors.map(editor => editor.start()));
    const edits = [[5, 6], [9, 6], [5, 0], [15, 0], [5, 3], [12, 3]];
    for (const [index, [start, length]] of edits.entries()) {
      editors[index]!.mutate(doc => {
        const body = documentText(doc, "body");
        if (length) body.delete(start!, length);
        body.insert(start!, `[actor ${index}]`);
      });
    }
    const order = reverse ? [...editors].reverse() : editors;
    server.loseAck = true;
    expect(await order[0]!.flush()).toBe(false);
    expect(server.receipts.size).toBe(1);
    expect(order[0]!.hasPendingChanges).toBe(true);
    server.loseAck = false;
    for (const editor of order.slice(1)) await editor.flush();
    await order[0]!.retry();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(server.receipts.size).toBe(editors.length);
    expect(server.pushes.filter(id => id === server.pushes[0])).toHaveLength(2);
    const bodies = editors.map(editor => documentText(editor.doc, "body").toString());
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]!.replace(/\[actor [0-5]\]/g, "")).toBe("left||right");
    for (let index = 0; index < editors.length; index++) {
      expect(bodies[0]!.split(`[actor ${index}]`)).toHaveLength(2);
      expect(editors[index]!.hasPendingChanges).toBe(false);
      editors[index]!.destroy();
    }
    for (const journal of journals) {
      const reopened = client(server, journal);
      await reopened.start();
      expect(documentText(reopened.doc, "body").toString()).toBe(bodies[0]);
    }
  });
  it("keeps the live editor and its undo when a CLI replacement partially overlaps it", async () => {
    const server = new Server(), journal = new Journal();
    server.bytes = pack("abcdefgh"); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const editor = client(server, journal); await editor.start();
    const base = documentSnapshotFromYDoc(editor.doc), body = documentText(editor.doc, "body");
    const undo = new Y.UndoManager(body, { captureTimeout: 0 });
    try {
      editor.mutate(doc => { const text = documentText(doc, "body"); text.delete(2, 3); text.insert(2, "L"); });
      const external = structuredClone(base); external.content.body = "abcdRh";
      expect(editor.reconcileExternalDocument(base, external)).toBe(true);
      expect(documentText(editor.doc, "body")).toBe(body);
      expect(body.toString()).toBe("abRLh");
      expect(editor.status).not.toBe("error");
      undo.undo();
      expect(body.toString()).toBe("abRh");
      undo.redo();
      expect(body.toString()).toBe("abRLh");
    } finally { undo.destroy(); }
  });
  it("keeps the live editor and terminal newline through a partial CLI replacement", async () => {
    const server = new Server(), journal = new Journal();
    server.bytes = pack("Existing fixture text.\n"); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const editor = client(server, journal); await editor.start();
    const base = documentSnapshotFromYDoc(editor.doc), body = documentText(editor.doc, "body");
    const undo = new Y.UndoManager(body, { captureTimeout: 0 });
    try {
      editor.mutate(doc => { const text = documentText(doc, "body"); text.delete(0, text.length); text.insert(0, "[human]"); });
      const external = structuredClone(base); external.content.body = "Existing [agent]\n";
      expect(editor.reconcileExternalDocument(base, external)).toBe(true);
      expect(documentText(editor.doc, "body")).toBe(body);
      expect(body.toString()).toBe("[agent][human]\n");
      undo.undo();
      expect(body.toString()).toBe("[agent]\n");
      undo.redo();
      expect(body.toString()).toBe("[agent][human]\n");
    } finally { undo.destroy(); }
  });
  it("keeps an actual Windows marker replacement and CLI partial replacement in one Yjs editor", async () => {
    const server = new Server(), journal = new Journal();
    server.bytes = pack("Existing fixture text.\n"); server.state = seedVaultCollaboration(server.bytes, "item-1", 1);
    const editor = client(server, journal); await editor.start();
    const base = documentSnapshotFromYDoc(editor.doc), body = documentText(editor.doc, "body");
    const undo = new Y.UndoManager(body, { captureTimeout: 0 });
    try {
      editor.mutate(doc => { const text = documentText(doc, "body"); text.delete(0, text.length); text.insert(0, "[pc-app r1 yankee912]"); });
      const external = structuredClone(base); external.content.body = "Existing [pc-cli r1 lima215]\n";
      expect(editor.reconcileExternalDocument(base, external)).toBe(true);
      expect(documentText(editor.doc, "body")).toBe(body);
      expect(body.toString()).toBe("[pc-cli r1 lima215][pc-app r1 yankee912]\n");
      undo.undo();
      expect(body.toString()).toBe("[pc-cli r1 lima215]\n");
    } finally { undo.destroy(); }
  });
  it("merges a CLI append with pending typing through the same document and native lease", async () => {
    const server = new Server(), journal = new Journal();
    const base = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
    base.content.title = "Shared"; base.content.body = "Hello";
    let external = false, expectedRevision = 0, diskRevision = 0;
    const saved: FileCollaborationCheckpoint[] = [];
    const editor: FileCollaborationClient = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async value => {
        if (diskRevision !== expectedRevision) throw Object.assign(new Error("File changed"), { code: "local_changed" });
        saved.push(value);
      },
      reconcileCheckpoint: async () => {
        const fresh = structuredClone(base); fresh.content.body += " CLI";
        const merged = editor.reconcileExternalDocument(base, fresh);
        if (merged) { expectedRevision = diskRevision; external = true; }
        return merged;
      },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    const doc = editor.doc, body = documentText(doc, "body");
    editor.mutate(() => body.insert(body.length, " human"));
    const caret = Y.createRelativePositionFromTypeIndex(body, body.length);
    diskRevision++;
    editor.notifyExternalFileChange();
    expect(await editor.flushLocal()).toBe(true);
    expect(external).toBe(true); expect(editor.doc).toBe(doc);
    expect(editor.canEdit).toBe(true);
    expect(body.toString()).toBe("Hello CLI human");
    expect(Y.createAbsolutePositionFromRelativePosition(caret, doc)?.index).toBe(body.length);
    expect(saved.at(-1)?.document.content.body).toBe(body.toString());
    expect(saved.at(-1)?.journal.retired).toBeUndefined();
    expect(await editor.flush()).toBe(true);
    expect(editor.hasPendingChanges).toBe(false);
    expect(readDocument(openPack(server.bytes, "Shared.textpack", server.state.revision).file).content.body).toBe("Hello CLI human");
  });
  it("hands the native refusal to reconciliation so a file renamed and edited outside TextText merges at its new path", async () => {
    // The Mac actor follows a Finder rename; its `local_changed` refusal names the
    // new path. Reconciliation must receive that error, read the moved file,
    // merge it into the same document, and the retried checkpoint lands there.
    const server = new Server(), journal = new Journal();
    const base = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
    base.content.title = "Shared"; base.content.body = "Hello";
    const disk = { path: "Notes/Note.textpack", revision: 0, body: "Hello" };
    let expected = { path: disk.path, revision: 0 };
    const saved: { path: string; body: string }[] = [], seen: unknown[] = [];
    const editor: FileCollaborationClient = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async value => {
        if (disk.revision !== expected.revision) {
          throw Object.assign(new Error("The file changed outside shared editing."), { code: "local_changed", path: disk.path });
        }
        saved.push({ path: expected.path, body: value.document.content.body });
      },
      reconcileCheckpoint: async error => {
        seen.push(error);
        const refusal = error as { code?: string; path?: string };
        const fresh = structuredClone(base); fresh.content.body = disk.body;
        const merged = editor.reconcileExternalDocument(base, fresh);
        if (merged) expected = { path: refusal.path ?? expected.path, revision: disk.revision };
        return merged;
      },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    const doc = editor.doc, body = documentText(doc, "body");
    editor.mutate(() => body.insert(body.length, " human"));
    const caret = Y.createRelativePositionFromTypeIndex(body, body.length);
    // Finder rename, then a CLI edit at the new path, while typing is pending.
    disk.path = "Notes/Renamed.textpack"; disk.revision = 1; disk.body = "Hello CLI";
    editor.notifyExternalFileChange();
    expect(await editor.flushLocal()).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ code: "local_changed", path: "Notes/Renamed.textpack" });
    expect(editor.doc).toBe(doc); expect(editor.canEdit).toBe(true); expect(editor.status).not.toBe("error");
    expect(body.toString()).toBe("Hello CLI human");
    expect(Y.createAbsolutePositionFromRelativePosition(caret, doc)?.index).toBe(body.length);
    expect(saved.at(-1)).toEqual({ path: "Notes/Renamed.textpack", body: "Hello CLI human" });
    expect(saved.at(-1)?.body).toBe(body.toString());
    expect(await editor.flush()).toBe(true);
    expect(editor.hasPendingChanges).toBe(false);
  });
  it("delivers custom presentation before checkpoint and retains it through offline reopen", async () => {
    const server = new Server(), journal = new Journal();
    const original = openPack(server.bytes, "Shared.textpack", server.state.revision);
    const template = { ...requireBuiltinTemplate("texttext.note"), id: "custom.live" };
    const snapshot = emptyDocumentSnapshot({ id: template.id, version: template.version }); snapshot.content.body = "Remote custom body";
    const metadata = { templateJSON: JSON.stringify(template), templateAuthoringSourceJSON: null };
    const responseMetadata: { current?: typeof metadata } = {};
    let saved: Uint8Array = server.bytes;
    const seen: string[] = [];
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: async () => ({ ...server.response(), ...(responseMetadata.current ? { presentation: responseMetadata.current } : {}) }),
      checkpoint: async ({ journal: entry, document }) => {
        const current = openPack(saved, "Shared.textpack", "a".repeat(64));
        saved = encodePack(current, writePayload({ ...current.file, ...entry.presentation }, document));
      },
      onChange: (document, presentation) => { seen.push(readTemplate({ ...original.file, ...presentation }, document).id); },
    });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    server.bytes = encodePack(original, { ...original.file, ...metadata });
    const remoteDoc = new Y.Doc(); Y.applyUpdate(remoteDoc, Buffer.from(server.state.update, "base64"));
    const vector = Y.encodeStateVector(remoteDoc); applyDocumentSnapshot(remoteDoc, snapshot, "remote-template");
    const applied = applyVaultCollaboration({ ...server.state, revision: (await import("node:crypto")).createHash("sha256").update(server.bytes).digest("hex") }, server.bytes, [Buffer.from(Y.encodeStateAsUpdate(remoteDoc, vector)).toString("base64")]);
    server.state = applied.state; server.bytes = applied.bytes; remoteDoc.destroy(); responseMetadata.current = metadata;
    await vi.advanceTimersByTimeAsync(250); await editor.flushLocal();
    expect(seen.at(-1)).toBe(template.id);
    const reopenedPack = openPack(saved, "Shared.textpack", "a".repeat(64));
    expect(readTemplate(reopenedPack.file, readDocument(reopenedPack.file)).id).toBe(template.id);
    editor.mutate(doc => documentText(doc, "body").insert(0, "Pending "));
    await editor.flushLocal(); editor.destroy();
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, active: false,
      request: async (method, params, signal) => method === "read" ? ({ ...server.response(), presentation: { templateJSON: JSON.stringify(requireBuiltinTemplate("texttext.note")), templateAuthoringSourceJSON: null } }) : server.request(method, params, signal),
      onChange: (document, presentation) => { expect(readTemplate({ ...original.file, ...presentation }, document).id).toBe(template.id); },
    });
    clients.push(reopened); await reopened.start();
    expect(reopened.recoveryJournal?.presentation).toEqual(metadata);
    expect(reopened.hasPendingChanges).toBe(true);
    reopened.setActive(true); await vi.advanceTimersByTimeAsync(1);
    expect(reopened.recoveryJournal?.presentation).toEqual(metadata);
    expect(reopened.status).not.toBe("error");
  });
  it("rejects invalid remote template metadata without replacing the retained definition", async () => {
    const server = new Server(), metadata = { templateJSON: JSON.stringify(requireBuiltinTemplate("texttext.note")), templateAuthoringSourceJSON: null };
    let invalid = false;
    const editor = client(server, new Journal(), async () => ({ ...server.response(), presentation: invalid ? { ...metadata, templateJSON: "{}" } : metadata }));
    await editor.start(); const retained = editor.recoveryJournal;
    invalid = true; await vi.advanceTimersByTimeAsync(1);
    expect(editor.recoveryJournal?.presentation).toEqual(metadata);
    expect(editor.recoveryJournal?.update).toBe(retained?.update);
  });
  it("backs off failed uploads even while reads succeed", async () => {
    const server = new Server(); const attempts: number[] = []; let unavailable = true;
    const request: FileCollaborationRequest = async (method, params, signal) => {
      if (method === "push" && unavailable) { attempts.push(Date.now()); throw Object.assign(new Error("Unavailable"), { status: 503 }); }
      if (method === "read") return server.response();
      return server.request(method, params, signal);
    };
    const editor = client(server, new Journal(), request); await editor.start();
    editor.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    await editor.flush(); await vi.advanceTimersByTimeAsync(7500);
    expect(attempts.slice(1).map((time, i) => time - attempts[i])).toEqual([1000, 2000, 4000]);
    expect(editor.hasPendingChanges).toBe(true);
    unavailable = false; await vi.advanceTimersByTimeAsync(8000);
    expect(editor.hasPendingChanges).toBe(false);
  });

  it.each([429, 500, 503])("retries temporary HTTP %s storage failures without retiring pending edits", async status => {
    const server = new Server(); let unavailable = true;
    const request: FileCollaborationRequest = async (method, params, signal) => {
      if (method === "push" && unavailable) throw Object.assign(new Error("Storage temporarily unavailable"), { status });
      return server.request(method, params, signal);
    };
    const editor = client(server, new Journal(), request); await editor.start();
    editor.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    expect(await editor.flush()).toBe(false);
    expect(editor.status).toBe("offline"); expect(editor.hasPendingChanges).toBe(true);
    unavailable = false; await vi.advanceTimersByTimeAsync(1100);
    expect(editor.hasPendingChanges).toBe(false);
    expect(editor.status).toBe("ready");
    expect(documentText(editor.doc, "body").toString()).toBe("Hello retained");
    expect(server.pushes).toHaveLength(1);
  });

  it("keeps a clean web journal hidden until a fresh read confirms downgraded access", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); const retained = journal.load(first.journalKey)!; first.destroy();
    let release!: (value: unknown) => void;
    const observed: string[] = [];
    const request: FileCollaborationRequest = async (method, params, signal) => method === "read"
      ? new Promise(resolve => { release = resolve; }) : server.request(method, params, signal);
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request,
      onChange: snapshot => { observed.push(snapshot.content.body); } });
    clients.push(reopened);
    const opening = reopened.start();
    expect(reopened.hasBaseline).toBe(false); expect(reopened.canEdit).toBe(false);
    expect(observed).toEqual([]); expect(journal.load(first.journalKey)).toBe(retained);
    server.canEdit = false; release(server.response()); await opening;
    expect(reopened.status).toBe("ready"); expect(reopened.canEdit).toBe(false);
    expect(observed).toEqual(["Hello"]); expect(server.pushes).toEqual([]);
    expect(JSON.parse(journal.load(reopened.journalKey)!).canEditContent).toBe(false);
  });

  it("never projects a clean web journal after read access is revoked", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); const retained = journal.load(first.journalKey)!; first.destroy();
    const observed = vi.fn();
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: async () => { throw Object.assign(new Error("Forbidden"), { status: 403 }); }, onChange: observed });
    clients.push(reopened); await reopened.start();
    expect(reopened.hasBaseline).toBe(false); expect(reopened.canEdit).toBe(false);
    expect(reopened.status).toBe("error"); expect(observed).not.toHaveBeenCalled();
    expect(journal.load(reopened.journalKey)).toBe(retained); expect(server.pushes).toEqual([]);
  });

  it("adopts a newer server epoch and external text instead of the clean retained baseline", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); first.destroy();
    server.bytes = pack("External edit"); server.state = seedVaultCollaboration(server.bytes, "item-1", 2);
    const observed: string[] = [];
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, onChange: snapshot => { observed.push(snapshot.content.body); } });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("ready"); expect(reopened.epoch).toBe(2);
    expect(observed).toEqual(["External edit"]); expect(server.pushes).toEqual([]);
  });

  it("preserves a pending web journal for recovery when its epoch changes during restart", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); first.mutate(doc => documentText(doc, "body").insert(5, " pending")); first.destroy();
    server.state = seedVaultCollaboration(server.bytes, "item-1", 2);
    const reopened = client(server, journal); await reopened.start();
    expect(reopened.status).toBe("recovery"); expect(reopened.canEdit).toBe(false);
    expect(reopened.recoveryJournal?.pending).toHaveLength(1);
    expect(documentText(reopened.doc, "body").toString()).toBe("Hello pending");
    expect(server.pushes).toHaveLength(1); // One refused automatic recovery attempt, then the journal is kept.
  });

  it("does not expose or overwrite a clean journal after the initial read is canceled", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); const retained = journal.load(first.journalKey)!; first.destroy();
    const signals: AbortSignal[] = [];
    const observed = vi.fn();
    const request: FileCollaborationRequest = async (_method, _params, signal) => {
      signals.push(signal);
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Canceled", "AbortError")), { once: true }));
    };
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request, onChange: observed });
    clients.push(reopened); const opening = reopened.start(); reopened.destroy(); await opening;
    expect(signals[0]?.aborted).toBe(true); expect(observed).not.toHaveBeenCalled();
    expect(journal.load(reopened.journalKey)).toBe(retained); expect(server.pushes).toEqual([]);
  });

  it("converges two real Yjs clients through the pack engine without idle uploads", async () => {
    const server = new Server(), alice = client(server), bob = client(server);
    await Promise.all([alice.start(), bob.start()]);
    expect(alice.hasBaseline).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.waiters.size).toBe(2); expect(server.pushes).toHaveLength(0);
    alice.mutate(doc => documentText(doc, "body").insert(5, " Alice"));
    bob.mutate(doc => documentText(doc, "body").insert(0, "Bob "));
    expect(await alice.flush()).toBe(true); expect(await bob.flush()).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(documentText(alice.doc, "body").toString()).toBe("Bob Hello Alice");
    expect(documentText(bob.doc, "body").toString()).toBe("Bob Hello Alice");
    const count = server.pushes.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(server.pushes).toHaveLength(count);
    alice.destroy(); bob.destroy();
    expect(server.waiters.size).toBe(0); expect(server.aborted).toBeGreaterThan(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resumes a lost acknowledgement with the exact operation identifier after restart", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); first.mutate(doc => documentText(doc, "body").insert(5, " once"));
    expect(journal.load(first.journalKey)).toContain('"pending":["');
    server.loseAck = true;
    expect(await first.flush()).toBe(false);
    const operation = server.pushes[0]; first.destroy();
    const resumed = client(server, journal); await resumed.start();
    expect(await resumed.flush()).toBe(true);
    expect(server.pushes).toEqual([operation, operation]);
    expect(documentText(resumed.doc, "body").toString()).toBe("Hello once");
    expect(resumed.recoveryJournal?.batch).toBeNull();
  });

  it("keeps later local edits separate from the immutable in-flight batch", async () => {
    const server = new Server(), journal = new Journal();
    let release!: () => void; let hold = true;
    const request: FileCollaborationRequest = async (method, params, signal) => {
      const response = await server.request(method, params, signal);
      if (method === "push" && hold) { hold = false; await new Promise<void>(resolve => { release = resolve; }); }
      return response;
    };
    const editor = client(server, journal, request); await editor.start();
    editor.mutate(doc => documentText(doc, "body").insert(5, " first"));
    const flushing = editor.flush(); await Promise.resolve(); await Promise.resolve();
    editor.mutate(doc => documentText(doc, "body").insert(11, " later"));
    expect(editor.recoveryJournal?.pending.length).toBe(1);
    release(); expect(await flushing).toBe(true);
    expect(new Set(server.pushes).size).toBe(2);
    expect(editor.recoveryJournal?.pending).toEqual([]);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello first later");
  });

  it("retires pending changes on epoch replacement or permission loss and never uploads them", async () => {
    for (const epochChanged of [true, false]) {
      const server = new Server(), journal = new Journal(), editor = client(server, journal);
      await editor.start(); await vi.advanceTimersByTimeAsync(1);
      editor.mutate(doc => documentText(doc, "body").insert(5, " pending"));
      if (epochChanged) server.state = seedVaultCollaboration(server.bytes, "item-1", 2);
      else server.canEdit = false;
      server.wake(); await vi.advanceTimersByTimeAsync(0);
      expect(editor.status).toBe("recovery"); expect(editor.canEdit).toBe(false);
      expect(editor.recoveryJournal?.retired).toBeTruthy();
      expect(editor.recoveryJournal?.pending).toHaveLength(1);
      expect(await editor.flush()).toBe(false);
      expect(() => editor.mutate(() => {})).toThrow();
      editor.destroy();
      const reopened = client(server, journal); await reopened.start();
      expect(reopened.status).toBe("recovery"); expect(server.pushes).toHaveLength(epochChanged ? 1 : 0);
      reopened.destroy();
    }
  });

  it("offers a clean server epoch replacement for reopening without retiring its journal", async () => {
    const server = new Server(), journal = new Journal(), editor = client(server, journal);
    await editor.start(); await vi.advanceTimersByTimeAsync(1);
    server.state = seedVaultCollaboration(server.bytes, "item-1", 2);
    server.wake(); await vi.advanceTimersByTimeAsync(250);
    expect(editor.status).toBe("stale-file"); expect(editor.canEdit).toBe(false);
    expect(editor.hasPendingChanges).toBe(false); expect(editor.recoveryJournal?.retired).toBeUndefined();
    expect(() => editor.discardCleanJournal()).not.toThrow();
    expect(journal.load(editor.journalKey)).toBeNull();
    editor.destroy();
    const reopened = client(server, journal); await reopened.start();
    expect(reopened.status).toBe("ready"); expect(reopened.epoch).toBe(2);
    expect(server.pushes).toHaveLength(0);
  });

  it("stops requests while inactive, resumes pending work and surfaces storage failure", async () => {
    const server = new Server(), journal = new Journal(), editor = client(server, journal);
    await editor.start(); await vi.advanceTimersByTimeAsync(1);
    editor.setActive(false);
    editor.mutate(doc => documentText(doc, "body").insert(5, " offline"));
    const reads = server.reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.reads).toBe(reads); expect(server.pushes).toHaveLength(0);
    editor.setActive(true); await vi.advanceTimersByTimeAsync(1);
    expect(server.pushes).toHaveLength(1);
    journal.fail = true;
    editor.mutate(doc => documentText(doc, "body").insert(0, "Unsaved "));
    expect(editor.status).toBe("error"); expect(editor.canEdit).toBe(false);
    expect(editor.recoveryJournal?.pending).toHaveLength(1);
    expect((await editor.flushLocalResult()).outcome).toBe("storage-unavailable");
    expect(await editor.flushLocal()).toBe(false);
    expect(documentText(editor.doc, "body").toString()).toContain("Unsaved");
    journal.fail = false;
    expect(await editor.flushLocal()).toBe(true);
    expect(JSON.parse(journal.load(editor.journalKey)!).pending).toHaveLength(1);
  });

  it("accepts a failed browser save only after the native checkpoint covers that generation", async () => {
    const server = new Server(), journal = new Journal(), saved: FileCollaborationCheckpoint[] = [];
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, checkpoint: async value => { saved.push(value); } });
    clients.push(editor); await editor.start(); expect(await editor.flushLocal()).toBe(true);
    journal.fail = true;
    editor.mutate(doc => documentText(doc, "body").insert(5, " durable natively"));
    expect(editor.status).toBe("error");
    expect((await editor.flushLocalResult()).outcome).toBe("durable");
    expect(saved.at(-1)?.document.content.body).toBe("Hello durable natively");
  });

  it("fences durability results to one client lifecycle even when the item and epoch match", async () => {
    const server = new Server(), first = client(server, new Journal()), second = client(server, new Journal());
    await Promise.all([first.start(), second.start()]);
    const firstResult = await first.flushLocalResult(), secondResult = await second.flushLocalResult();
    expect(firstResult).toMatchObject({ workspaceId: "workspace", itemId: "item-1", outcome: "durable" });
    expect(secondResult).toMatchObject({ workspaceId: "workspace", itemId: "item-1", outcome: "durable" });
    expect(firstResult.lifecycle).not.toBe(secondResult.lifecycle);
  });

  it("keeps an uninitialized flush pending and reports a rejected native checkpoint", async () => {
    const server = new Server(), checkpoint = vi.fn(async () => { throw new Error("Disk is unavailable"); });
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal: new Journal(), request: server.request, checkpoint });
    clients.push(editor);
    expect(await editor.flushLocalResult()).toMatchObject({ workspaceId: "workspace", itemId: "item-1", generation: 0, outcome: "pending" });
    await editor.start();
    const result = await editor.flushLocalResult();
    expect(checkpoint).toHaveBeenCalled();
    expect(result).toMatchObject({ workspaceId: "workspace", itemId: "item-1", outcome: "storage-unavailable" });
    expect(result.lifecycle).toContain('"workspace"');
    expect(result.generation).toBeGreaterThan(0);
    expect(await editor.flushLocal()).toBe(false);
  });

  it("keeps the sanitized original clean checkpoint failure before generic retirement", async () => {
    const server = new Server(), writes: FileCollaborationCheckpoint[] = [];
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal: new Journal(), request: server.request,
      checkpoint: async value => { writes.push(value); throw Object.assign(new Error("A newer shared editing checkpoint is already saved."), { code: "503", checkpointFailureKind: "shared-generation", stack: "not-exportable", request: { authorization: "not-exportable" } }); } });
    clients.push(editor); expect(editor.recoveryCheckpointFailure).toBeNull();
    await editor.start(); expect(await editor.flushLocal()).toBe(false);
    expect(writes).toHaveLength(1);
    const original = writes[0].journal, exported = editor.recoveryCheckpointFailure;
    expect(exported).toEqual({ version: 1, code: "503", checkpointFailureKind: "shared-generation", message: "A newer shared editing checkpoint is already saved.", journalGeneration: original.journalGeneration, epoch: original.epoch, seq: original.seq,
      pendingCount: 0, hasBatch: false, unqueuedDirty: false, clean: true });
    expect(editor.recoveryJournal?.retired).toBe("This note needs to be reopened. Your edits are saved for recovery.");
    expect(editor.recoveryJournal?.journalGeneration).toBe(original.journalGeneration! + 1);
    expect(editor.hasPendingChanges).toBe(false); expect(editor.canEdit).toBe(false);
    expect(JSON.stringify(exported)).not.toContain("not-exportable");
    expect(editor.recoveryCheckpointFailure).not.toBe(exported);
    expect(() => Object.assign(exported!, { code: "changed" })).toThrow();
    expect(editor.recoveryCheckpointFailure?.code).toBe("503");
    expect(server.pushes).toEqual([]);
  });

  it("preserves the legacy journal when opening transactional browser storage is blocked", async () => {
    const server = new Server(), legacy = client(server, new Journal());
    await legacy.start(); legacy.mutate(doc => documentText(doc, "body").insert(5, " blocked"));
    const raw = JSON.stringify(legacy.recoveryJournal);
    legacy.destroy();
    const request = {} as IDBOpenDBRequest;
    vi.stubGlobal("indexedDB", { open: () => { queueMicrotask(() => request.onblocked?.(new Event("blocked") as IDBVersionChangeEvent)); return request; } });
    vi.stubGlobal("localStorage", { getItem: () => raw, setItem() {}, removeItem() {} });
    const ownership = { acquire: async () => ({ key: "blocked-open", release() {} }) };
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      active: false, request: async () => { throw new Error("offline"); }, ownership });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("error");
    expect(reopened.hasUnreadableJournal).toBe(true);
    expect(JSON.parse(reopened.recoveryRawJournal!).fallback).toBe(raw);
    expect((await reopened.flushLocalResult()).outcome).toBe("storage-unavailable");
    expect((await reopened.flushLocalResult()).generation).toBe(0);
  });

  it("preserves an unsupported IndexedDB journal schema on startup", async () => {
    const idb = outboxIndexedDB(); vi.stubGlobal("indexedDB", idb.indexedDB);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
    const key = `texttext:file-collaboration:v1:${JSON.stringify(["https://texttext.test", "workspace", "item-1"])}`;
    const row = { key, postId: key, schemaVersion: 99, generation: 7, raw: "unsupported bytes" };
    idb.records.set(key, row);
    const ownership = { acquire: async (namespace: string) => ({ key: namespace, release() {} }) };
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      active: false, request: async () => { throw new Error("offline"); }, ownership });
    clients.push(editor); await editor.start();
    expect(editor.status).toBe("error"); expect(editor.hasUnreadableJournal).toBe(true);
    expect((await editor.flushLocalResult()).outcome).toBe("storage-unavailable");
    expect(idb.records.get(key)).toEqual(row);
    idb.triggerVersionChange();
  });

  it("acknowledges browser durability only after the journal transaction commits and restores the fallback", async () => {
    const idb = outboxIndexedDB(), fallback = new Map<string, string>();
    let quotaExceeded = false;
    vi.stubGlobal("indexedDB", idb.indexedDB);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => fallback.get(key) ?? null,
      setItem: (key: string, value: string) => { if (quotaExceeded) throw new Error("quota exceeded"); fallback.set(key, value); },
      removeItem: (key: string) => { fallback.delete(key); },
    });
    const server = new Server(), ownership = { acquire: async () => ({ key: "browser-test", release() {} }) };
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      request: server.request, ownership });
    clients.push(editor); await editor.start(); expect(await editor.flushLocal()).toBe(true);
    const key = editor.journalKey;
    expect(idb.records.get(key)).toMatchObject({ key, postId: key, schemaVersion: 1, raw: expect.any(String) });
    idb.holdNextWrite();
    editor.mutate(doc => documentText(doc, "body").insert(5, " gate"));
    vi.advanceTimersByTime(250);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(server.pushes).toHaveLength(0);
    editor.mutate(doc => documentText(doc, "body").insert(documentText(doc, "body").length, " late"));
    idb.release();
    for (let i = 0; i < 40 && server.pushes.length === 0; i++) await Promise.resolve();
    expect(server.pushes).toHaveLength(1);
    await vi.runAllTicks();
    await editor.flush();
    expect(documentText(editor.doc, "body").toString()).toBe("Hello gate late");
    editor.setActive(false, "offline");
    idb.failNextWrite();
    editor.mutate(doc => documentText(doc, "body").insert(5, " transaction"));
    expect((await editor.flushLocalResult()).outcome).toBe("storage-unavailable");
    const committedBeforeRestart = idb.records.get(key) as { raw: string; generation: number };
    expect(JSON.parse(committedBeforeRestart.raw).update).toBeTruthy();
    expect(JSON.parse(committedBeforeRestart.raw).pending).toHaveLength(0);
    expect(JSON.parse(fallback.get(key)!).pending).toHaveLength(1);
    expect(await hasPendingFileCollaborationJournal(key)).toBe(true);
    editor.destroy();
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      active: false, request: async () => { throw new Error("offline"); }, ownership });
    clients.push(reopened); await reopened.start();
    expect(documentText(reopened.doc, "body").toString()).toBe("Hello transaction gate late");
    expect(reopened.hasPendingChanges).toBe(true);
    const migrated = idb.records.get(key) as { raw: string; generation: number };
    expect(JSON.parse(migrated.raw).pending).toHaveLength(1);
    expect(await reopened.flushLocal()).toBe(true);
    quotaExceeded = true;
    reopened.mutate(doc => documentText(doc, "body").insert(documentText(doc, "body").length, " quota"));
    expect(await reopened.flushLocal()).toBe(true);
    const afterQuota = idb.records.get(key) as { raw: string; generation: number };
    expect(afterQuota.generation).toBeGreaterThan(JSON.parse(fallback.get(key)!).journalGeneration);
    reopened.destroy();
    const afterRestart = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      active: false, request: async () => { throw new Error("offline"); }, ownership });
    clients.push(afterRestart); await afterRestart.start();
    expect(documentText(afterRestart.doc, "body").toString()).toBe("Hello transaction gate late quota");
    quotaExceeded = false;
    idb.failNextWrite();
    afterRestart.mutate(doc => documentText(doc, "body").insert(documentText(doc, "body").length, " migration"));
    expect((await afterRestart.flushLocalResult()).outcome).toBe("storage-unavailable");
    afterRestart.destroy();
    const legacyRaw = fallback.get(key)!;
    idb.failNextWrite();
    const failedMigration = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      active: false, request: async () => { throw new Error("offline"); }, ownership });
    clients.push(failedMigration); await failedMigration.start();
    expect(failedMigration.hasUnreadableJournal).toBe(true);
    expect(fallback.get(key)).toBe(legacyRaw);
    failedMigration.destroy();
    const recoveredMigration = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      active: false, request: async () => { throw new Error("offline"); }, ownership });
    clients.push(recoveredMigration); await recoveredMigration.start();
    expect(documentText(recoveredMigration.doc, "body").toString()).toBe("Hello transaction gate late quota migration");
    const migratedAfterRestart = JSON.parse((idb.records.get(key) as { raw: string }).raw);
    expect(migratedAfterRestart.update).toBe(JSON.parse(legacyRaw).update);
    expect(migratedAfterRestart.pending).toEqual(JSON.parse(legacyRaw).pending);
    idb.triggerVersionChange();
  });

  it("rejects a synchronous transactional write failure without hanging the close barrier", async () => {
    const idb = outboxIndexedDB(), fallback = new Map<string, string>();
    vi.stubGlobal("indexedDB", idb.indexedDB);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => fallback.get(key) ?? null,
      setItem: (key: string, value: string) => { fallback.set(key, value); },
      removeItem: (key: string) => { fallback.delete(key); },
    });
    const server = new Server(), ownership = { acquire: async () => ({ key: "browser-test", release() {} }) };
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      request: server.request, ownership });
    clients.push(editor); await editor.start();
    expect(await editor.flushLocal()).toBe(true);
    editor.setActive(false, "offline");
    const before = idb.records.get(editor.journalKey);
    idb.throwPuts();
    editor.mutate(doc => documentText(doc, "body").insert(5, " unsaved"));
    expect((await editor.flushLocalResult()).outcome).toBe("storage-unavailable");
    expect(idb.records.get(editor.journalKey)).toEqual(before);
    expect(JSON.parse(fallback.get(editor.journalKey)!).pending).toHaveLength(1);
    expect(server.pushes).toHaveLength(0);
    idb.allowPuts();
    expect(await editor.flushLocal()).toBe(true);
    expect(JSON.parse((idb.records.get(editor.journalKey) as { raw: string }).raw).pending).toHaveLength(1);
    idb.triggerVersionChange();
  });

  it("distinguishes a quiet pause from offline and revalidates before sending pending edits", async () => {
    const server = new Server(), journal = new Journal(), editor = client(server, journal);
    await editor.start(); await vi.advanceTimersByTimeAsync(1);
    editor.setActive(false);
    expect(editor.status).toBe("paused");
    editor.mutate(doc => documentText(doc, "body").insert(5, " kept"));
    expect(editor.status).toBe("paused"); expect(editor.hasPendingChanges).toBe(true);
    const reads = server.reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.reads).toBe(reads); expect(server.pushes).toHaveLength(0);
    editor.setActive(false, "offline"); expect(editor.status).toBe("offline");
    editor.setActive(false, "paused"); expect(editor.status).toBe("paused");
    editor.setActive(true); expect(editor.status).toBe("reconnecting");
    expect(server.pushes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(editor.status).toBe("ready"); expect(editor.hasPendingChanges).toBe(false);
    expect(server.pushes).toHaveLength(1);
  });

  it("Retry connects an unopened inactive editor without waiting for a visibility event", async () => {
    const server = new Server(), journal = new Journal();
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      active: false, request: server.request });
    clients.push(editor);
    await editor.start();
    expect(editor.status).toBe("paused"); expect(editor.hasBaseline).toBe(false); expect(server.reads).toBe(0);
    const retry = editor.retry();
    expect(editor.status).toBe("reconnecting");
    await retry;
    expect(editor.hasBaseline).toBe(true); expect(editor.status).toBe("ready"); expect(server.reads).toBe(1);
    editor.setActive(false);
    const before = server.reads;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(server.reads).toBe(before);
    await editor.retry(); await vi.advanceTimersByTimeAsync(1);
    expect(server.reads).toBeGreaterThan(before);
  });

  it("automatically retries a hung initial read even when fetch ignores abort", async () => {
    const server = new Server(); let attempts = 0;
    const editor = client(server, new Journal(), (method, params, signal) => {
      if (++attempts === 1) return new Promise(() => {});
      return server.request(method, params, signal);
    });
    const starting = editor.start();
    await vi.advanceTimersByTimeAsync(15_000); await starting;
    expect(editor.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(1001);
    expect(editor.status).toBe("ready"); expect(editor.hasBaseline).toBe(true);
  });

  it("automatically replaces a stalled long poll after its bounded grace period", async () => {
    const server = new Server(); let stall = true, polls = 0;
    const editor = client(server, new Journal(), (method, params, signal) => {
      if (method === "read" && params.waitMs) {
        polls++;
        if (stall) { stall = false; return new Promise(() => {}); }
        return Promise.resolve(server.response());
      }
      return server.request(method, params, signal);
    });
    await editor.start(); await vi.advanceTimersByTimeAsync(1);
    expect(polls).toBe(1);
    await vi.advanceTimersByTimeAsync(34_998); expect(polls).toBe(1);
    await vi.advanceTimersByTimeAsync(2); expect(editor.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(1000);
    expect(editor.status).toBe("ready"); expect(polls).toBe(1);
    await vi.advanceTimersByTimeAsync(250); expect(polls).toBe(2);
    expect(server.pushes).toHaveLength(0);
  });

  it("confirms automatic reconnection without waiting for another document edit", async () => {
    const server = new Server(); const waits: unknown[] = []; let disconnect = true;
    const editor = client(server, new Journal(), (method, params, signal) => {
      if (method === "read") {
        waits.push(params.waitMs);
        if (params.waitMs && disconnect) {
          disconnect = false;
          return Promise.reject(Object.assign(new Error("Service restarting"), { status: 503 }));
        }
      }
      return server.request(method, params, signal);
    });
    await editor.start(); await vi.advanceTimersByTimeAsync(1);
    expect(editor.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(1000);
    expect(editor.status).toBe("ready");
    expect(waits).toEqual([undefined, 25_000, 0]);
    await vi.advanceTimersByTimeAsync(250);
    expect(waits).toEqual([undefined, 25_000, 0, 25_000]);
    expect(server.waiters.size).toBe(1);
    expect(server.pushes).toHaveLength(0);
  });

  it("Retry cancels a hung start immediately without waiting for its deadline", async () => {
    const server = new Server(); let attempts = 0;
    const editor = client(server, new Journal(), (method, params, signal) => {
      if (++attempts === 1) return new Promise(() => {});
      return server.request(method, params, signal);
    });
    const starting = editor.start(); await vi.advanceTimersByTimeAsync(1);
    await editor.retry(); await starting;
    expect(editor.status).toBe("ready"); expect(attempts).toBe(2);
  });

  it("unsolicited transport cancellation automatically reconnects a pending retained journal", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); first.setActive(false);
    first.mutate(doc => documentText(doc, "body").insert(5, " kept")); first.destroy();
    let interrupted = true;
    const editor = client(server, journal, (method, params, signal) => {
      if (interrupted) { interrupted = false; return Promise.reject(new DOMException("Server interrupted", "AbortError")); }
      return server.request(method, params, signal);
    });
    await editor.start(); expect(editor.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(1500);
    expect(editor.status).toBe("ready"); expect(editor.hasPendingChanges).toBe(false);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello kept");
  });

  it("rapid resume retries a canceled retained initial read without losing pending edits", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); first.setActive(false);
    first.mutate(doc => documentText(doc, "body").insert(5, " resumed")); first.destroy();
    let attempts = 0;
    const editor = client(server, journal, (method, params, signal) => {
      if (++attempts === 1) return new Promise(() => {});
      return server.request(method, params, signal);
    });
    const starting = editor.start(); await vi.advanceTimersByTimeAsync(1);
    editor.setActive(false); editor.setActive(true);
    await starting; await vi.advanceTimersByTimeAsync(1500);
    expect(editor.status).toBe("ready"); expect(editor.hasPendingChanges).toBe(false);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello resumed");
  });

  it("a timed out committed upload retries the same durable operation exactly once", async () => {
    const server = new Server(); let lost = true;
    const editor = client(server, new Journal(), async (method, params, signal) => {
      const response = await server.request(method, params, signal);
      if (method === "push" && lost) { lost = false; return new Promise(() => {}); }
      return response;
    });
    await editor.start(); editor.mutate(doc => documentText(doc, "body").insert(5, " once"));
    const pushing = editor.flush(); await vi.advanceTimersByTimeAsync(30_000);
    expect(await pushing).toBe(false); expect(editor.hasPendingChanges).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(editor.status).toBe("ready"); expect(editor.hasPendingChanges).toBe(false);
    expect(server.pushes).toHaveLength(2); expect(server.pushes[1]).toBe(server.pushes[0]);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello once");
  });

  it("opens a retained canonical baseline offline and fences its pending edits when the epoch changes", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); first.destroy();
    const offline = client(server, journal, async () => { throw new Error("Network unavailable"); });
    await offline.start();
    expect(offline.hasBaseline).toBe(true); expect(offline.canEdit).toBe(true); expect(offline.status).toBe("offline");
    offline.mutate(doc => documentText(doc, "body").insert(5, " offline restart"));
    expect(offline.hasPendingChanges).toBe(true); offline.destroy();
    server.state = seedVaultCollaboration(server.bytes, "item-1", 2);
    const resumed = client(server, journal); await resumed.start();
    expect(resumed.status).toBe("recovery"); expect(server.pushes).toHaveLength(1);
    expect(documentText(resumed.doc, "body").toString()).toBe("Hello offline restart");
    resumed.clearRetiredAfterRecovery(); expect(journal.load(resumed.journalKey)).toBeNull();
  });

  it("resumes one cancelled poll after a rapid visibility toggle and backs off failed starts", async () => {
    const server = new Server(), editor = client(server);
    await editor.start(); await vi.advanceTimersByTimeAsync(1);
    editor.setActive(false); editor.setActive(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(server.waiters.size).toBe(1);
    editor.destroy();
    let attempts = 0;
    const failing = client(server, new Journal(), async () => { attempts++; throw new Error("Network down"); });
    await failing.start(); await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts).toBeLessThanOrEqual(8); expect(attempts).toBeGreaterThan(2);
    failing.destroy(); expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps oversized unqueued local edits dirty across retirement and restart", async () => {
    const server = new Server(), journal = new Journal();
    let observed = "";
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, onChange: snapshot => { observed = snapshot.content.body; } });
    clients.push(editor); await editor.start();
    const large = "x".repeat(400_000);
    editor.mutate(doc => documentText(doc, "body").insert(5, large));
    expect(editor.status).toBe("recovery"); expect(editor.hasPendingChanges).toBe(true);
    expect(editor.recoveryJournal?.pending).toEqual([]); expect(editor.recoveryJournal?.unqueuedDirty).toBe(true);
    expect(observed).toBe("Hello" + large); expect(server.pushes).toHaveLength(0);
    editor.destroy();
    const reopened = client(server, journal); await reopened.start();
    expect(reopened.status).toBe("recovery"); expect(reopened.hasPendingChanges).toBe(true);
    expect(documentText(reopened.doc, "body").toString()).toBe("Hello" + large);
    reopened.clearRetiredAfterRecovery(); expect(reopened.hasPendingChanges).toBe(false);
  });

  it("preserves a corrupt encoded Yjs state before adopting or overwriting its journal", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start(); const value = JSON.parse(journal.load(first.journalKey)!); first.destroy();
    value.update = "AA==";
    const damaged = JSON.stringify(value); journal.values.set(first.journalKey, damaged);
    const reopened = client(server, journal); await reopened.start();
    expect(reopened.status).toBe("error"); expect(reopened.hasPendingChanges).toBe(true);
    expect(reopened.hasUnreadableJournal).toBe(true); expect(reopened.recoveryRawJournal).toBe(damaged);
    expect(journal.load(reopened.journalKey)).toBe(damaged);
  });

  it("treats inaccessible durable storage as potentially dirty instead of offering a destructive reopen", async () => {
    const server = new Server();
    const journal: FileCollaborationJournalStore = { load: () => { throw new Error("Storage disabled"); }, save: () => {}, remove: vi.fn() };
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request });
    clients.push(editor); await editor.start();
    expect(editor.status).toBe("error"); expect(editor.hasUnreadableJournal).toBe(true); expect(editor.hasPendingChanges).toBe(true);
    expect(editor.recoveryRawJournal).toBeNull(); expect(server.reads).toBe(0);
    expect(() => editor.clearRetiredAfterRecovery()).toThrow(); expect(journal.remove).not.toHaveBeenCalled();
  });

  it("serializes immutable offline checkpoints, coalesces queued changes and finishes them after destroy", async () => {
    const server = new Server(), journal = new Journal(), saved: FileCollaborationCheckpoint[] = [];
    let block = false, release!: () => void;
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async value => { saved.push(value); if (block) { block = false; await new Promise<void>(resolve => { release = resolve; }); } } });
    clients.push(editor); await editor.start(); expect(await editor.flushLocal()).toBe(true);
    editor.setActive(false); block = true;
    editor.mutate(doc => documentText(doc, "body").insert(5, " A"));
    const draining = editor.flushLocal();
    editor.mutate(doc => documentText(doc, "body").insert(7, " B"));
    editor.mutate(doc => documentText(doc, "body").insert(9, " C"));
    expect(saved.at(-1)?.document.content.body).toBe("Hello A");
    expect(Object.isFrozen(saved.at(-1)!.journal.pending)).toBe(true);
    editor.destroy(); release(); expect(await draining).toBe(true); expect(await editor.flushLocal()).toBe(true);
    expect(saved.map(value => value.document.content.body)).toEqual(["Hello", "Hello A", "Hello A B C"]);
    expect(saved.at(-1)!.journal.journalGeneration).toBeGreaterThan(saved.at(-2)!.journal.journalGeneration!);
    expect(server.pushes).toHaveLength(0);
  });

  it("debounces a typing burst into one latest native projection while journaling every edit immediately", async () => {
    const server = new Server(), journal = new Journal(), saved: FileCollaborationCheckpoint[] = [];
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async value => { saved.push(value); } });
    clients.push(editor); await editor.start(); await editor.flushLocal(); editor.setActive(false);
    for (let i = 0; i < 10; i++) editor.mutate(doc => documentText(doc, "body").insert(5 + i, "x"));
    expect(saved).toHaveLength(1); expect(JSON.parse(journal.load(editor.journalKey)!).journalGeneration).toBe(11);
    await vi.advanceTimersByTimeAsync(199); expect(saved).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); expect(saved).toHaveLength(2);
    expect(saved.at(-1)?.document.content.body).toBe("Helloxxxxxxxxxx");
    await vi.advanceTimersByTimeAsync(10_000); expect(saved).toHaveLength(2);
  });

  it("waits for immutable batch disk checkpoint before remote upload and learns authoritative revision before clean checkpoint", async () => {
    const server = new Server(), journal = new Journal(), saved: FileCollaborationCheckpoint[] = [];
    let release!: () => void, blocked = false;
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async value => { saved.push(value); if (value.journal.batch && !blocked) { blocked = true; await new Promise<void>(resolve => { release = resolve; }); } } });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    editor.mutate(doc => documentText(doc, "body").insert(5, " disk first"));
    const flushing = editor.flush();
    for (let i = 0; i < 10 && !release; i++) await Promise.resolve();
    expect(release).toBeTypeOf("function"); expect(server.pushes).toHaveLength(0);
    release(); expect(await flushing).toBe(true);
    const clean = saved.at(-1)!;
    expect(clean.journal.batch).toBeNull(); expect(clean.journal.pending).toEqual([]);
    expect(clean.journal.revision).toBe(server.state.revision); expect(clean.journal.seq).toBe(server.state.seq);
    expect(clean.document.content.body).toBe("Hello disk first");
  });

  it("retains the shared unavailable-projection scenario and replays it after repair", async () => {
    const server = new Server(), journal = new Journal();
    let unavailable = false, nativeGeneration = -1, nativeBody = "";
    const checkpoint = async (value: FileCollaborationCheckpoint) => {
      if (unavailable) throw new Error("Projection unavailable");
      nativeGeneration = value.journal.journalGeneration ?? 0;
      nativeBody = value.document.content.body;
    };
    const open = () => {
      const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request, checkpoint });
      clients.push(editor); return editor;
    };
    const editor = open(); await editor.start(); editor.setActive(false);
    editor.mutate(doc => { const body = documentText(doc, "body"); body.delete(0, body.length); body.insert(0, unavailableProjection.firstBody); });
    expect(await editor.flushLocal()).toBe(true);
    const acknowledged = nativeGeneration;
    unavailable = true;
    editor.mutate(doc => { const body = documentText(doc, "body"); body.delete(0, body.length); body.insert(0, unavailableProjection.pendingBody); });
    const refused = await editor.flushLocalResult();
    expect(refused.outcome).not.toBe("durable");
    expect(nativeGeneration).toBe(acknowledged); expect(nativeBody).toBe(unavailableProjection.firstBody);
    expect(editor.hasPendingChanges).toBe(true); expect(server.pushes).toHaveLength(0);
    const retained = journal.load(editor.journalKey);
    expect(retained).not.toBeNull();
    editor.destroy(); unavailable = false;
    const restarted = open(); await restarted.start();
    expect(await restarted.flushLocal()).toBe(true);
    expect(documentSnapshotFromYDoc(restarted.doc).content.body).toBe(unavailableProjection.pendingBody);
    expect(nativeBody).toBe(unavailableProjection.pendingBody); expect(nativeGeneration).toBeGreaterThan(acknowledged);
    expect(await restarted.flush()).toBe(true);
    expect(server.pushes.length).toBeGreaterThan(0);
    const observer = client(server); await observer.start();
    expect(documentSnapshotFromYDoc(observer.doc).content.body).toBe(unavailableProjection.pendingBody);
  });

  it("freezes before remote upload if the native checkpoint fails", async () => {
    const server = new Server(), editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal: new Journal(), request: server.request,
      checkpoint: async value => { if (value.journal.batch) throw new Error("Disk unavailable"); } });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    editor.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    expect(await editor.flush()).toBe(false); expect(await editor.flushLocal()).toBe(false);
    expect(editor.status).toBe("error"); expect(editor.hasPendingChanges).toBe(true); expect(editor.canEdit).toBe(false);
    expect(server.pushes).toHaveLength(0);
  });

  it("offers a clean external file change for reopening without retiring its journal", async () => {
    const server = new Server(), journal = new Journal();
    let changed = false;
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async () => { if (changed) throw Object.assign(new Error("Changed outside TextText"), { code: "local_changed" }); } });
    clients.push(editor); await editor.start();
    expect(await editor.flushLocal()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    changed = true;
    server.state = { ...server.state, seq: 1, revision: "a".repeat(64) }; server.wake();
    await vi.advanceTimersByTimeAsync(250);
    expect(editor.status).toBe("stale-file"); expect(editor.canEdit).toBe(false);
    expect(editor.hasPendingChanges).toBe(false); expect(editor.recoveryJournal?.retired).toBeUndefined();
    expect(() => editor.discardCleanJournal()).not.toThrow();
    expect(journal.load(editor.journalKey)).toBeNull();
    expect(server.pushes).toHaveLength(0);
  });

  it("releases a clean native checkpoint after watched replacement reconciliation is exhausted", async () => {
    const server = new Server(), journal = new Journal();
    let replaced = false;
    const reconcileCheckpoint = vi.fn(async () => false);
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace",
      itemId: "item-1", journal, request: server.request, reconcileCheckpoint,
      checkpoint: async () => {
        if (replaced) throw Object.assign(new Error("Finder replaced the file."), { code: "local_changed" });
      },
    });
    clients.push(editor);
    await editor.start();
    expect(await editor.flushLocal()).toBe(true);
    replaced = true;
    editor.notifyExternalFileChange();
    expect(await editor.flushLocal()).toBe(false);
    expect(reconcileCheckpoint).toHaveBeenCalledTimes(3);
    expect(editor.status).toBe("stale-file");
    expect(editor.hasPendingChanges).toBe(false);
    expect(editor.recoveryJournal?.retired).toBeUndefined();
    await editor.discardCleanJournalDurably();
    expect(journal.load(editor.journalKey)).toBeNull();
    expect(server.pushes).toHaveLength(0);
  });

  it("reopens a clean note when its native editing session closes", async () => {
    const server = new Server(), journal = new Journal();
    let closed = false;
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async () => { if (closed) throw Object.assign(new Error("Session closed"), { code: "session_closed" }); } });
    clients.push(editor); await editor.start(); expect(await editor.flushLocal()).toBe(true);
    closed = true;
    server.state = { ...server.state, seq: 1, revision: "a".repeat(64) }; server.wake();
    await vi.advanceTimersByTimeAsync(250);
    expect(editor.status).toBe("stale-session"); expect(editor.hasPendingChanges).toBe(false);
    expect(() => editor.discardCleanJournal()).not.toThrow();
  });

  it("does not show recovery for an old clean retired session", async () => {
    const server = new Server(), journal = new Journal();
    const original = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async () => {} });
    clients.push(original); await original.start(); expect(await original.flushLocal()).toBe(true);
    const retained = JSON.parse(journal.load(original.journalKey)!);
    retained.retired = "The local document checkpoint could not be saved. Pending edits are kept for recovery. Error: This shared editing session has closed. Your recovery journal is kept.";
    journal.save(original.journalKey, JSON.stringify(retained)); original.destroy();
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      localRevision: server.state.revision, checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("stale-session"); expect(reopened.hasPendingChanges).toBe(false);
    expect(() => reopened.discardCleanJournal()).not.toThrow();
  });

  it("reopens a clean note whose browser journal an older native session retired after a rename", async () => {
    // Installed 0.204 (1237): a Finder rename failed the native checkpoint, the
    // web client retired its own clean journal with this message, and the native
    // checkpoint was archived clean. The next launch must not demand recovery.
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start(); expect(await original.flushLocal()).toBe(true);
    const retained = JSON.parse(journal.load(original.journalKey)!);
    retained.retired = "This note needs to be reopened. Your edits are saved for recovery.";
    journal.save(original.journalKey, JSON.stringify(retained)); original.destroy();
    let permit = false;
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      localRevision: server.state.revision,
      request: async (...args) => { if (!permit) throw new Error("temporarily offline"); return server.request(...args); }, checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("offline"); expect(reopened.hasBaseline).toBe(false);
    expect(JSON.parse(journal.load(original.journalKey)!)).toEqual(retained);
    permit = true; await reopened.retry();
    expect(reopened.status).toBe("ready"); expect(reopened.canEdit).toBe(true);
    expect(reopened.hasPendingChanges).toBe(false); expect(reopened.recoveryJournal?.retired).toBeUndefined();
    expect(server.pushes).toEqual([]);
  });

  it("keeps recovery for that retirement when edits are still pending", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start();
    const retained = JSON.parse(journal.load(original.journalKey)!);
    retained.retired = "This note needs to be reopened. Your edits are saved for recovery."; retained.unqueuedDirty = true;
    journal.save(original.journalKey, JSON.stringify(retained)); original.destroy();
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      localRevision: server.state.revision, request: server.request, checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("recovery"); expect(reopened.recoveryJournal?.retired).toBe(retained.retired);
    expect(server.pushes).toEqual([]);
  });

  it("does not discard a clean journal retired for a different reason", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start();
    const retained = JSON.parse(journal.load(original.journalKey)!);
    retained.retired = "This file or its access changed.";
    journal.save(original.journalKey, JSON.stringify(retained)); original.destroy();
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("recovery"); expect(reopened.recoveryJournal?.retired).toBe(retained.retired);
  });

  it("refreshes an acknowledged native epoch on cold reopen without inventing pending edits", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start(); original.destroy();
    server.bytes = pack("New file epoch"); server.state = seedVaultCollaboration(server.bytes, "item-1", 2);
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("ready"); expect(reopened.hasPendingChanges).toBe(false);
    expect(documentText(reopened.doc, "body").toString()).toBe("New file epoch");
    expect(reopened.epoch).toBe(2);
    expect(reopened.recoveryJournal?.retired).toBeUndefined(); expect(server.pushes).toEqual([]);
  });

  it("rechecks live access before refreshing the old clean Windows retirement", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start();
    const retained = JSON.parse(journal.load(original.journalKey)!);
    retained.retired = "This file or its access changed. Recover your saved edits before reopening.";
    journal.save(original.journalKey, JSON.stringify(retained)); original.destroy();
    let permit = false;
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: async (...args) => { if (!permit) throw new Error("temporarily offline"); return server.request(...args); }, checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("offline"); expect(reopened.hasBaseline).toBe(false);
    expect(JSON.parse(journal.load(original.journalKey)!)).toEqual(retained);
    permit = true; await reopened.retry();
    expect(reopened.status).toBe("ready"); expect(reopened.hasPendingChanges).toBe(false);
    expect(reopened.recoveryJournal?.retired).toBeUndefined();
    expect(server.pushes).toEqual([]);
  });

  it("rebases a clean native checkpoint when the epoch changes without changing file bytes", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start(); original.destroy();
    const oldRevision = server.state.revision;
    server.state = seedVaultCollaboration(server.bytes, "item-1", 2);
    expect(server.state.revision).toBe(oldRevision);
    const checkpoints: FileCollaborationCheckpoint[] = [];
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, localRevision: oldRevision, checkpoint: async value => { checkpoints.push(value); } });
    clients.push(reopened); await reopened.start(); await reopened.flushLocal();
    expect(reopened.status).toBe("ready"); expect(reopened.epoch).toBe(2);
    expect(reopened.recoveryJournal?.update).toBe(server.state.update);
    expect(checkpoints.at(-1)?.journal.epoch).toBe(2);
    reopened.mutate(doc => documentText(doc, "body").insert(5, " after fresh epoch"));
    expect(await reopened.flush()).toBe(true);
    const converged = new Y.Doc();
    try {
      Y.applyUpdate(converged, Uint8Array.from(atob(server.state.update), c => c.charCodeAt(0)));
      expect(documentText(converged, "body").toString()).toBe("Hello after fresh epoch");
    } finally { converged.destroy(); }
  });

  it("keeps pending updates in an old Windows retirement protected until a fresh read grants editing", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start(); original.setActive(false);
    original.mutate(doc => documentText(doc, "body").insert(5, " unsaved"));
    const retained = JSON.parse(journal.load(original.journalKey)!);
    retained.retired = "This file or its access changed. Recover your saved edits before reopening.";
    journal.save(original.journalKey, JSON.stringify(retained)); original.destroy();
    server.canEdit = false;
    const denied = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, checkpoint: async () => {} });
    clients.push(denied); await denied.start();
    expect(denied.status).toBe("recovery"); expect(denied.hasPendingChanges).toBe(true);
    expect(denied.recoveryJournal?.retired).toBe(retained.retired); expect(server.pushes).toEqual([]);
    expect(documentText(denied.doc, "body").toString()).toBe("Hello unsaved");
    expect(() => denied.discardCleanJournal()).toThrow();
    expect(JSON.parse(journal.load(original.journalKey)!).pending).toEqual(retained.pending);
    denied.destroy();
    server.canEdit = true;
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).not.toBe("recovery");
    expect(await reopened.flush()).toBe(true);
    expect(reopened.status).toBe("ready"); expect(reopened.hasPendingChanges).toBe(false);
    expect(reopened.recoveryJournal?.retired).toBeUndefined(); expect(server.pushes).toHaveLength(1);
  });

  it("retains an uncertain write across Trash and replays it once after restoration", async () => {
    const server = new Server(), journal = new Journal();
    let trashed = false;
    const request: FileCollaborationRequest = (method, params, signal) => trashed
      ? Promise.reject(Object.assign(new Error("The note is in Trash"), { status: 404 }))
      : server.request(method, params, signal);
    const editor = client(server, journal, request);
    await editor.start();
    editor.mutate(doc => documentText(doc, "body").insert(5, " [before Trash]"));
    server.loseAck = true;
    expect(await editor.flush()).toBe(false);
    expect(server.receipts.size).toBe(1);
    const operation = server.pushes[0];
    trashed = true;
    server.loseAck = false;
    await editor.retry();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(editor.status).toBe("recovery");
    expect(editor.canEdit).toBe(false);
    expect(editor.recoveryJournal?.batch?.operationId).toBe(operation);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello [before Trash]");
    editor.destroy();

    const stillTrashed = client(server, journal, request);
    await stillTrashed.start();
    expect(stillTrashed.status).toBe("recovery");
    expect(stillTrashed.canEdit).toBe(false);
    expect(stillTrashed.recoveryJournal?.batch?.operationId).toBe(operation);
    expect(server.pushes).toEqual([operation]);
    stillTrashed.destroy();

    trashed = false;
    const restored = client(server, journal, request);
    await restored.start();
    expect(await restored.flush()).toBe(true);
    expect(restored.hasPendingChanges).toBe(false);
    expect(documentText(restored.doc, "body").toString()).toBe("Hello [before Trash]");
    expect(server.receipts.size).toBe(1);
    expect(server.pushes).toEqual([operation, operation]);
  });

  it("does not resume a clean Windows retirement when live read access was revoked", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start();
    const retained = JSON.parse(journal.load(original.journalKey)!);
    retained.retired = "This file or its access changed. Recover your saved edits before reopening.";
    const bytes = JSON.stringify(retained); journal.save(original.journalKey, bytes); original.destroy();
    const observed = vi.fn();
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: async () => { throw Object.assign(new Error("Forbidden"), { status: 403 }); }, checkpoint: async () => {}, onChange: observed });
    clients.push(reopened); await reopened.start();
    expect(reopened.hasBaseline).toBe(false); expect(reopened.canEdit).toBe(false);
    expect(observed).not.toHaveBeenCalled(); expect(journal.load(original.journalKey)).toBe(bytes);
  });

  it("adopts read-only permissions without recovery controls when no edits are pending", async () => {
    const server = new Server(), journal = new Journal();
    const original = client(server, journal); await original.start(); original.destroy();
    server.canEdit = false;
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal,
      request: server.request, checkpoint: async () => {} });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("ready"); expect(reopened.canEdit).toBe(false);
    expect(reopened.hasPendingChanges).toBe(false); expect(server.pushes).toEqual([]);
  });

  it("keeps pending edits if an unexpected native session loss still occurs", async () => {
    const server = new Server(), journal = new Journal();
    let closed = false;
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async () => { if (closed) throw Object.assign(new Error("Session closed"), { code: "session_closed" }); } });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    closed = true;
    editor.mutate(doc => documentText(doc, "body").insert(5, " still here"));
    expect(await editor.flush()).toBe(false);
    expect(editor.status).toBe("error"); expect(editor.hasPendingChanges).toBe(true);
    expect(documentText(editor.doc, "body").toString()).toBe("Hello still here");
    expect(server.pushes).toHaveLength(0);
    expect(() => editor.discardCleanJournal()).toThrow();
    expect(journal.load(editor.journalKey)).toBeTruthy();
  });

  it("refreshes a clean externally changed file before a checkpoint, while retaining newer human edits", async () => {
    const server = new Server(), cleanJournal = new Journal(), clean = client(server, cleanJournal);
    await clean.start();
    clean.notifyExternalFileChange();
    expect(clean.status).toBe("stale-file");
    expect(clean.canEdit).toBe(false);
    expect(clean.hasPendingChanges).toBe(false);
    expect(() => clean.discardCleanJournal()).not.toThrow();
    expect(cleanJournal.load(clean.journalKey)).toBeNull();

    const pendingJournal = new Journal(), pending = client(server, pendingJournal);
    await pending.start();
    pending.mutate(doc => documentText(doc, "body").insert(5, " human edit"));
    pending.notifyExternalFileChange();
    expect(pending.status).toBe("recovery");
    expect(pending.canEdit).toBe(false);
    expect(pending.hasPendingChanges).toBe(true);
    expect(pending.recoveryJournal?.pending).toHaveLength(1);
    expect(pendingJournal.load(pending.journalKey)).not.toBeNull();
    expect(documentText(pending.doc, "body").toString()).toBe("Hello human edit");
    expect(server.pushes).toHaveLength(0);
  });

  it("preserves pending edits when the native file changes during a checkpoint", async () => {
    const server = new Server(), journal = new Journal();
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async value => { if (value.journal.batch) throw Object.assign(new Error("Changed outside TextText"), { code: "local_changed" }); } });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    editor.mutate(doc => documentText(doc, "body").insert(5, " human edit"));
    expect(await editor.flush()).toBe(false);
    expect(editor.status).toBe("error"); expect(editor.hasPendingChanges).toBe(true);
    expect(() => editor.discardCleanJournal()).toThrow();
    expect(journal.load(editor.journalKey)).not.toBeNull();
    expect(documentText(editor.doc, "body").toString()).toContain("human edit");
    expect(server.pushes).toHaveLength(0);
  });

  it("does not treat an old clean checkpoint as disposable after a newer local edit", async () => {
    const server = new Server(), journal = new Journal();
    let rejectCheckpoint: ((error: Error) => void) | null = null;
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, request: server.request,
      checkpoint: async value => {
        if (value.journal.seq === 1 && !value.journal.pending.length) {
          await new Promise<void>((_resolve, reject) => { rejectCheckpoint = reject; });
        }
      } });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    await vi.advanceTimersByTimeAsync(1);
    server.state = { ...server.state, seq: 1, revision: "b".repeat(64) }; server.wake();
    await vi.advanceTimersByTimeAsync(250);
    expect(rejectCheckpoint).not.toBeNull();
    editor.mutate(doc => documentText(doc, "body").insert(5, " newer local edit"));
    rejectCheckpoint!(Object.assign(new Error("Changed outside TextText"), { code: "local_changed" }));
    await vi.advanceTimersByTimeAsync(1);
    expect(editor.status).toBe("error"); expect(editor.hasPendingChanges).toBe(true);
    expect(editor.recoveryJournal?.pending).toHaveLength(1);
    expect(journal.load(editor.journalKey)).not.toBeNull();
    expect(() => editor.discardCleanJournal()).toThrow();
    expect(server.pushes).toHaveLength(0);
  });

  it("keeps an acknowledged batch pending until authoritative read and retains later edits", async () => {
    const server = new Server(), saved: FileCollaborationCheckpoint[] = [];
    let failRead = false, acknowledged = false;
    const request: FileCollaborationRequest = async (method, params, signal) => {
      if (method === "read" && failRead && acknowledged) throw new Error("Network down after acknowledgement");
      const result = await server.request(method, params, signal);
      if (method === "push") acknowledged = true;
      return result;
    };
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal: new Journal(), request, checkpoint: async value => { saved.push(value); } });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    editor.mutate(doc => documentText(doc, "body").insert(5, " first")); failRead = true;
    expect(await editor.flush()).toBe(false); await editor.flushLocal();
    expect(editor.recoveryJournal?.batch?.acknowledged).toBe(true); expect(editor.hasPendingChanges).toBe(true);
    expect(saved.at(-1)?.journal.batch?.acknowledged).toBe(true);
    editor.mutate(doc => documentText(doc, "body").insert(11, " later"));
    failRead = false; expect(await editor.flush()).toBe(true);
    expect(server.pushes).toHaveLength(2); // The already acknowledged batch was not uploaded again.
    expect(saved.at(-1)?.document.content.body).toBe("Hello first later");
    expect(saved.at(-1)?.journal.revision).toBe(server.state.revision);
    expect(editor.hasPendingChanges).toBe(false);
  });

  it("reopens a native-attested relocation without treating path-only changes as divergent edits", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start();
    original.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    const browser = journal.load(original.journalKey)!;
    original.destroy();
    const relocated = JSON.stringify({ ...JSON.parse(browser), relativePath: "Moved/Note.textpack" });
    let observedBody = "";
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", active: false, journal, retainedJournal: relocated, retainedJournalPath: "Moved/Note.textpack", request: server.request, onChange: snapshot => { observedBody = snapshot.content.body; } });
    clients.push(reopened); await reopened.start();
    expect(reopened.hasUnreadableJournal).toBe(false);
    expect(reopened.hasBaseline).toBe(true);
    expect(observedBody).toBe("Hello retained");
    expect(reopened.recoveryJournal?.relativePath).toBe("Moved/Note.textpack");
    expect(reopened.hasPendingChanges).toBe(true);
  });

  it("cold-opens the newer native journal offline and rejects equal-generation divergence without overwriting either", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start(); const older = journal.load(original.journalKey)!;
    original.mutate(doc => documentText(doc, "body").insert(5, " native"));
    const newer = journal.load(original.journalKey)!; original.destroy(); journal.values.set(original.journalKey, older);
    expect(selectFileCollaborationJournal(older, newer)).toBe(newer);
    const readCount = server.reads, saved: FileCollaborationCheckpoint[] = [];
    const offline = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", active: false, journal, retainedJournal: newer,
      request: server.request, checkpoint: async value => { saved.push(value); } });
    clients.push(offline); await offline.start(); await offline.flushLocal();
    expect(offline.hasBaseline).toBe(true); expect(offline.canEdit).toBe(true); expect(server.reads).toBe(readCount);
    expect(saved.at(-1)?.document.content.body).toBe("Hello native");
    expect(saved.at(-1)?.journal.journalGeneration).toBeGreaterThan(JSON.parse(newer).journalGeneration);
    offline.destroy();
    const changed = JSON.stringify({ ...JSON.parse(newer), relativePath: "Other.textpack" });
    expect(() => selectFileCollaborationJournal(newer, changed)).toThrow(/diverged/);
    expect(selectFileCollaborationJournal(newer, changed, "Other.textpack")).toBe(changed);
    expect(() => selectFileCollaborationJournal(newer, changed, "Unattested.textpack")).toThrow(/diverged/);
    const changedState = JSON.stringify({ ...JSON.parse(changed), seq: JSON.parse(changed).seq + 1 });
    expect(() => selectFileCollaborationJournal(newer, changedState, "Other.textpack")).toThrow(/diverged/);
    expect(() => selectFileCollaborationJournal("broken", newer)).toThrow();
    journal.values.set(original.journalKey, newer);
    const conflict = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, retainedJournal: changed, request: server.request });
    clients.push(conflict); await conflict.start();
    expect(conflict.status).toBe("error"); expect(conflict.hasUnreadableJournal).toBe(true);
    expect(JSON.parse(conflict.recoveryRawJournal!)).toEqual({ browser: newer, native: changed });
    expect(journal.load(conflict.journalKey)).toBe(newer);
  });

  it("exposes native retirement without rewriting or projecting the retained journal", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start(); const retained = journal.load(original.journalKey)!; original.destroy();
    const checkpoint = vi.fn(async () => {}), reads = server.reads;
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, retainedJournal: retained,
      initialRetirement: "Disk file changed externally", request: server.request, checkpoint });
    clients.push(reopened); await reopened.start();
    expect(reopened.status).toBe("recovery"); expect(reopened.canEdit).toBe(false); expect(reopened.hasPendingChanges).toBe(false);
    expect(journal.load(reopened.journalKey)).toBe(retained); expect(checkpoint).not.toHaveBeenCalled(); expect(server.reads).toBe(reads);
  });

  it("preserves malformed stored journals and refuses unknown server envelopes", async () => {
    const server = new Server(), journal = new Journal(), editor = client(server, journal);
    journal.values.set(editor.journalKey, '{"bad":true}');
    await editor.start(); expect(editor.status).toBe("error");
    expect(editor.hasPendingChanges).toBe(true); expect(editor.hasUnreadableJournal).toBe(true);
    expect(editor.recoveryRawJournal).toBe('{"bad":true}');
    expect(() => editor.clearRetiredAfterRecovery()).toThrow();
    expect(journal.load(editor.journalKey)).toBe('{"bad":true}'); expect(server.reads).toBe(0);
    const malformed = client(server, new Journal(), async () => ({ surprise: true }));
    await malformed.start(); expect(malformed.status).toBe("error"); expect(malformed.canEdit).toBe(false);
  });
  it("reports local journal failures during an offline cold open", async () => {
    const server = new Server(), journal = new Journal();
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", active: false, journal, request: server.request });
    clients.push(editor); journal.values.set(editor.journalKey, "broken");
    await editor.start();
    expect(editor.status).toBe("error"); expect(editor.hasUnreadableJournal).toBe(true);
    expect(editor.recoveryRawJournal).toBe("broken"); expect(journal.load(editor.journalKey)).toBe("broken");
    const original = client(server, new Journal()); await original.start();
    original.mutate(doc => documentText(doc, "body").insert(5, " pending"));
    const retained = JSON.stringify(original.recoveryJournal); original.destroy();
    journal.values.set(editor.journalKey, retained); journal.fail = true;
    const failing = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", active: false, journal, request: server.request });
    clients.push(failing); const reads = server.reads; await failing.start();
    expect(failing.status).toBe("error"); expect(failing.canEdit).toBe(false); expect(server.reads).toBe(reads);
    expect(journal.load(editor.journalKey)).toBe(retained);
  });

  it("accepts an unchanged response for its requested cursor after an acknowledgement advances the document", async () => {
    const server = new Server(); let release!: (value: unknown) => void;
    const request: FileCollaborationRequest = (method, params, signal) => {
      if (method === "read" && params.waitMs) return new Promise(resolve => { release = resolve; });
      return server.request(method, params, signal);
    };
    const editor = client(server, new Journal(), request); await editor.start();
    await vi.advanceTimersByTimeAsync(1);
    editor.mutate(doc => documentText(doc, "body").insert(5, " newer"));
    expect(await editor.flush()).toBe(true); expect(editor.recoveryJournal?.seq).toBe(1);
    release({ unchanged: true, epoch: 1, seq: 0, canEditContent: true, canComment: true });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(editor.status).toBe("ready"); expect(editor.canEdit).toBe(true);
    expect(editor.recoveryJournal?.seq).toBe(1); expect(editor.revision).toBe(server.state.revision);
    await vi.advanceTimersByTimeAsync(251);
    release({ unchanged: true, epoch: 1, seq: 99, canEditContent: true, canComment: true });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(editor.status).toBe("error");
  });

  it("does not project stale clean or pending journals over a newer local file", async () => {
    const server = new Server(), journal = new Journal(), original = client(server, journal);
    await original.start(); const clean = journal.load(original.journalKey)!;
    original.mutate(doc => documentText(doc, "body").insert(5, " pending"));
    const pending = journal.load(original.journalKey)!; original.destroy();
    for (const raw of [clean, pending]) {
      journal.values.set(original.journalKey, raw); const checkpoint = vi.fn(async () => {});
      const readsBeforeOpen = server.reads;
      const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", active: false,
        journal, request: server.request, localRevision: "f".repeat(64), checkpoint });
      clients.push(editor); await editor.start(); await editor.flushLocal();
      expect(editor.status).toBe("paused"); expect(editor.canEdit).toBe(false);
      expect(editor.hasBaseline).toBe(false);
      expect(journal.load(editor.journalKey)).toBe(raw); expect(checkpoint).not.toHaveBeenCalled();
      expect(server.reads).toBe(readsBeforeOpen);
      editor.setActive(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(server.reads).toBeGreaterThan(readsBeforeOpen);
      if (raw === pending) {
        expect(editor.status).toBe("recovery");
        expect(documentText(editor.doc, "body").toString()).toBe("Hello pending");
      } else expect(editor.status).toBe("ready");
      editor.destroy();
    }
  });

  it("resumes a pending journal after the native file catches up to the same server epoch during restart", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start();
    const oldRevision = server.state.revision;
    first.mutate(doc => documentText(doc, "body").insert(5, " Mac offline"));
    const pending = journal.load(first.journalKey)!;
    first.destroy();

    const other = client(server);
    await other.start();
    other.mutate(doc => documentText(doc, "body").insert(0, "PC "));
    expect(await other.flush()).toBe(true);
    expect(server.state.revision).not.toBe(oldRevision);
    journal.values.set(first.journalKey, pending);
    const checkpoint = vi.fn(async () => {});
    const resumed = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal, request: server.request, localRevision: server.state.revision, checkpoint, active: false });
    clients.push(resumed);
    await resumed.start();
    expect(resumed.status).toBe("paused");
    expect(resumed.hasBaseline).toBe(false);
    expect(journal.load(first.journalKey)).toBe(pending);
    resumed.setActive(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(["saving", "ready"]).toContain(resumed.status);
    expect(resumed.canEdit).toBe(true);
    expect(documentText(resumed.doc, "body").toString()).toContain("Mac offline");
    expect(documentText(resumed.doc, "body").toString()).toContain("PC ");
    expect(await resumed.flush()).toBe(true);
    expect(readDocument(openPack(server.bytes, "Shared.textpack", server.state.revision).file).content.body).toContain("Mac offline");
    expect(checkpoint).toHaveBeenCalled();
  });

  it.each([true, false])("reconciles an advanced browser journal only if hosted already contains its CRDT state (%s)", async accepted => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start();
    const nativeRevision = server.state.revision;
    first.mutate(doc => {
      const body = documentText(doc, "body");
      body.delete(0, 1);
      body.insert(0, "P");
    });
    const native = journal.load(first.journalKey)!;
    if (accepted) expect(await first.flush()).toBe(true);
    first.destroy();
    const browser = JSON.parse(native);
    browser.revision = "e".repeat(64);
    browser.journalGeneration++;
    journal.values.set(first.journalKey, JSON.stringify(browser));
    const checkpoint = vi.fn(async () => {});
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal, request: server.request, localRevision: nativeRevision, retainedJournal: native, checkpoint,
      localProjectionMatchesCheckpoint: true });
    clients.push(reopened);
    if (!accepted) {
      // Advance the hosted revision with a different edit. Matching epoch and
      // an unchanged native projection alone must not admit the local journal.
      const peer = client(server);
      await peer.start();
      peer.mutate(doc => documentText(doc, "body").insert(5, " peer"));
      expect(await peer.flush()).toBe(true);
    }
    await reopened.start();
    expect(reopened.canEdit).toBe(accepted);
    if (accepted) {
      expect(await reopened.flush()).toBe(true);
      expect(documentText(reopened.doc, "body").toString()).toBe("Pello");
    } else {
      expect(reopened.status).toBe("recovery");
      expect(checkpoint).not.toHaveBeenCalled();
    }
  });

  it("keeps pending edits in recovery when the active native file differs from the server revision", async () => {
    const server = new Server(), journal = new Journal(), first = client(server, journal);
    await first.start();
    first.mutate(doc => documentText(doc, "body").insert(5, " pending"));
    first.destroy();
    const checkpoint = vi.fn(async () => {});
    const reopened = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal, request: server.request, localRevision: "f".repeat(64), checkpoint });
    clients.push(reopened);
    await reopened.start();
    expect(reopened.status).toBe("recovery");
    expect(reopened.hasPendingChanges).toBe(true);
    expect(server.pushes).toHaveLength(0);
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it("isolates concurrent tab journals, resumes reloads and discovers closed-tab pending journals", async () => {
    const server = new Server(), journal = new Journal(), locks = new Set<string>();
    const sessionA = new Map<string, string>(), sessionB = new Map<string, string>();
    const owned = (session: Map<string, string>) => createFileCollaborationOwnership({
      storage: { get length() { return journal.values.size; }, key: index => [...journal.values.keys()][index] ?? null, getItem: key => journal.load(key) },
      session: { getItem: key => session.get(key) ?? null, setItem: (key, value) => { session.set(key, value); } },
      tryLock: async key => { if (locks.has(key)) return null; locks.add(key); return () => { locks.delete(key); }; },
    });
    const make = (session: Map<string, string>) => {
      const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, ownership: owned(session), request: server.request });
      clients.push(editor); return editor;
    };
    const alice = make(sessionA); await alice.start();
    for (const [key, value] of sessionA) sessionB.set(key, value); // Duplicate-tab sessionStorage clone.
    const bob = make(sessionB); await bob.start();
    expect(bob.journalKey).not.toBe(alice.journalKey);
    alice.setActive(false); bob.setActive(false);
    alice.mutate(doc => documentText(doc, "body").insert(5, " Alice"));
    const aliceRaw = journal.load(alice.journalKey);
    bob.mutate(doc => documentText(doc, "body").insert(0, "Bob "));
    expect(journal.load(alice.journalKey)).toBe(aliceRaw);
    const bobRaw = journal.load(bob.journalKey), aliceKey = alice.journalKey;
    expect(() => alice.discardCleanJournal()).toThrow();
    alice.destroy();
    const reloaded = make(sessionA); await reloaded.start();
    expect(reloaded.journalKey).toBe(aliceKey); expect(await reloaded.flush()).toBe(true);
    expect(journal.load(bob.journalKey)).toBe(bobRaw);
    reloaded.destroy(); bob.destroy(); sessionB.clear();
    const orphan = make(new Map()); await orphan.start();
    expect(orphan.journalKey).toBe(bob.journalKey); expect(await orphan.flush()).toBe(true);
    expect(documentText(orphan.doc, "body").toString()).toBe("Bob Hello Alice");
    orphan.discardCleanJournal(); expect(journal.load(orphan.journalKey)).toBeNull();
    orphan.destroy(); expect(locks.size).toBe(0);
    expect(() => orphan.discardCleanJournal()).toThrow();
  });

  it("waits for the previous page's pending journal lock during reload", async () => {
    vi.useRealTimers();
    const key = "texttext:file-collaboration:v1:fixture:owner:pending";
    const namespace = "texttext:file-collaboration:v1:fixture";
    const session = new Map([[`${namespace}:owner`, key]]);
    const records = new Map([[key, JSON.stringify({ version: 1, pending: ["saved-update"] })]]);
    let occupied = true;
    const releaseOldPage = setTimeout(() => { occupied = false; }, 60);
    try {
      const ownership = createFileCollaborationOwnership({
        storage: { get length() { return records.size; }, key: index => [...records.keys()][index] ?? null, getItem: name => records.get(name) ?? null },
        session: { getItem: name => session.get(name) ?? null, setItem: (name, value) => { session.set(name, value); } },
        tryLock: async name => name === key && occupied ? null : () => {},
        waitForPreferredMs: 500,
      });
      const lease = await ownership.acquire(namespace);
      expect(lease.key).toBe(key);
      lease.release();
      expect(records.size).toBe(1);
    } finally { clearTimeout(releaseOldPage); }
  });

  it("does not hide pending edits behind a fresh journal when reload ownership times out", async () => {
    vi.useRealTimers();
    const namespace = "texttext:file-collaboration:v1:fixture";
    const key = `${namespace}:owner:pending`;
    const session = new Map([[`${namespace}:owner`, key]]);
    const records = new Map([[key, JSON.stringify({ version: 1, pending: ["saved-update"] })]]);
    const ownership = createFileCollaborationOwnership({
      storage: { get length() { return records.size; }, key: index => [...records.keys()][index] ?? null, getItem: name => records.get(name) ?? null },
      session: { getItem: name => session.get(name) ?? null, setItem: (name, value) => { session.set(name, value); } },
      tryLock: async () => null,
      waitForPreferredMs: 10,
    });
    await expect(ownership.acquire(namespace)).rejects.toThrow("saved edits are safe");
    expect(session.get(`${namespace}:owner`)).toBe(key);
    expect(records.size).toBe(1);
  });

  it("preserves a malformed orphan journal under exclusive ownership for recovery", async () => {
    const server = new Server(), journal = new Journal(), seed = client(server, journal);
    const legacyKey = seed.journalKey; seed.destroy(); journal.values.set(legacyKey, "damaged bytes");
    let held = false;
    const ownership = createFileCollaborationOwnership({
      storage: { get length() { return journal.values.size; }, key: index => [...journal.values.keys()][index] ?? null, getItem: key => journal.load(key) },
      session: { getItem: () => null, setItem: () => {} },
      tryLock: async () => { held = true; return () => { held = false; }; },
    });
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal, ownership, request: server.request });
    clients.push(editor); await editor.start();
    expect(editor.status).toBe("error"); expect(editor.recoveryRawJournal).toBe("damaged bytes");
    expect(editor.journalKey).toBe(legacyKey); expect(held).toBe(true);
    expect(() => editor.discardCleanJournal()).toThrow(); expect(journal.load(legacyKey)).toBe("damaged bytes");
    editor.destroy(); expect(held).toBe(false); expect(server.reads).toBe(0);
  });

});


describe("durable detached external-file navigation", () => {
  it("allows a clean externally replaced file to close without waiting for its cloud upload", async () => {
    const server = new Server(), journal = new Journal();
    const editor = client(server, journal); await editor.start();
    editor.notifyExternalFileChange(); expect(editor.status).toBe("stale-file");
    const savedFile = { path: "Shared.textpack", hash: "saved-external-file" };
    const proof = new DetachedFileSaveProof();
    proof.retire(editor, savedFile); editor.destroy();
    expect(proof.matches(savedFile)).toBe(true);
    expect(journal.values.size).toBe(0);
    expect(proof.matches({ ...savedFile, path: "Other.textpack" })).toBe(false);
    expect(proof.matches({ ...savedFile, hash: "later-file" })).toBe(false);
    proof.clear(); expect(proof.matches(savedFile)).toBe(false);
  });

  it("never allows pending edits, unreadable journals or failed journal removal to become detached save proof", async () => {
    const savedFile = { path: "Shared.textpack", hash: "disk-file" };
    const pending = client(new Server()); await pending.start();
    pending.mutate(doc => documentText(doc, "body").insert(5, " unsaved"));
    pending.notifyExternalFileChange();
    const proof = new DetachedFileSaveProof();
    expect(() => proof.retire(pending, savedFile)).toThrow(); expect(proof.matches(savedFile)).toBe(false);
    const brokenJournal = new Journal(); const clean = client(new Server(), brokenJournal); await clean.start();
    vi.spyOn(brokenJournal, "remove").mockImplementation(() => { throw new Error("disk denied"); });
    expect(() => proof.retire(clean, savedFile)).toThrow("disk denied"); expect(proof.matches(savedFile)).toBe(false);
    const unreadableJournal = new Journal(), unreadable = client(new Server(), unreadableJournal);
    unreadableJournal.values.set(unreadable.journalKey, "damaged journal"); await unreadable.start();
    expect(unreadable.hasUnreadableJournal).toBe(true);
    expect(() => proof.retire(unreadable, savedFile)).toThrow("Pending collaboration");
    expect(unreadableJournal.load(unreadable.journalKey)).toBe("damaged journal");
    expect(proof.matches(savedFile)).toBe(false);
  });

});

describe("local durability barriers", () => {
  function heldCheckpoints() {
    const values: FileCollaborationCheckpoint[] = [], releases: (() => void)[] = [];
    let held = false;
    return { values, hold() { held = true; },
      checkpoint: async (value: FileCollaborationCheckpoint) => {
        values.push(value);
        if (held) await new Promise<void>(resolve => releases.push(resolve));
      },
      releaseNext() { releases.shift()?.(); },
      releaseAll() { held = false; while (releases.length) releases.shift()!(); },
      get waiting() { return releases.length; },
    };
  }

  it("finishes the captured native close barrier while a later remote checkpoint is still blocked", async () => {
    const server = new Server(), held = heldCheckpoints();
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal: new Journal(), request: server.request, checkpoint: held.checkpoint });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    const other = client(server); await other.start();
    held.hold(); editor.mutate(doc => documentText(doc, "body").insert(5, " local"));
    let settled = false;
    const closing = editor.flushLocalResult().then(result => { settled = true; return result; });
    try {
      other.mutate(doc => documentText(doc, "body").insert(0, "remote "));
      expect(await other.flush()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      held.releaseNext();
      await vi.advanceTimersByTimeAsync(0);
      expect(held.waiting).toBe(1); // A later remote projection is still saving.
      expect(settled).toBe(true);
      expect((await closing).outcome).toBe("durable");
      expect(documentText(editor.doc, "body").toString()).toContain("local");
      expect(documentText(editor.doc, "body").toString()).toContain("remote");
    } finally { held.releaseAll(); await closing; }
  });

  it("extends an in-flight local barrier for additional accepted local input", async () => {
    const server = new Server(), held = heldCheckpoints();
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal: new Journal(), request: server.request, checkpoint: held.checkpoint });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    held.hold(); editor.mutate(doc => documentText(doc, "body").insert(5, " first"));
    let settled = false;
    const closing = editor.flushLocalResult().then(result => { settled = true; return result; });
    try {
      editor.mutate(doc => documentText(doc, "body").insert(11, " later"));
      held.releaseNext(); await vi.advanceTimersByTimeAsync(0);
      expect(held.waiting).toBe(1);
      expect(settled).toBe(false);
      held.releaseNext(); await vi.advanceTimersByTimeAsync(0);
      expect((await closing).outcome).toBe("durable");
      expect(held.values.at(-1)?.document.content.body).toBe("Hello first later");
    } finally { held.releaseAll(); await closing; }
  });

  it("rejects a retired client lifecycle even if its final checkpoint later succeeds", async () => {
    const server = new Server(), held = heldCheckpoints();
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1",
      journal: new Journal(), request: server.request, checkpoint: held.checkpoint });
    clients.push(editor); await editor.start(); await editor.flushLocal();
    held.hold(); editor.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    const closing = editor.flushLocalResult();
    editor.destroy(); held.releaseAll();
    expect((await closing).outcome).toBe("stale-lifecycle");
  });

});

describe("durable journal retirement", () => {
  it("does not finish a clean reset before its tombstone commits", async () => {
    const server = new Server(), journal = new Journal();
    let finish!: () => void;
    const committed = new Promise<void>(resolve => { finish = resolve; });
    Object.assign(journal, { commitRemoval: vi.fn(() => committed) });
    const editor = client(server, journal); await editor.start();
    let settled = false; const clearing = editor.discardCleanJournalDurably().then(() => { settled = true; });
    await Promise.resolve(); expect(settled).toBe(false); expect(editor.hasBaseline).toBe(true);
    finish(); await clearing; expect(settled).toBe(true);
  });
  it("keeps pending retired edits in memory when transactional removal fails", async () => {
    const server = new Server(), journal = new Journal(), editor = client(server, journal);
    await editor.start(); editor.setActive(false); editor.mutate(doc => documentText(doc, "body").insert(5, " retained"));
    server.canEdit = false; await editor.retry(); await vi.advanceTimersByTimeAsync(0);
    expect(editor.status).toBe("recovery");
    const before = documentSnapshotFromYDoc(editor.doc);
    Object.assign(journal, { commitRemoval: vi.fn(async () => { throw Error("tombstone failed"); }) });
    await expect(editor.clearRetiredAfterRecoveryDurably()).rejects.toThrow("tombstone failed");
    expect(editor.hasPendingChanges).toBe(true); expect(documentSnapshotFromYDoc(editor.doc)).toEqual(before);
  });
});

describe("opt-in logical request diagnostics", () => {
  type Boundary = { request(method: "read" | "push", params: Record<string, unknown>, poll?: boolean): Promise<unknown> };
  function diagnosticClient(request: FileCollaborationOptions["request"], diagnostics = true) {
    const editor = new FileCollaborationClient({ server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal: new Journal(), request, diagnostics });
    clients.push(editor); return editor;
  }
  it("preserves exact results and detached zero-retention gauges for 25 cycles", async () => {
    for (const enabled of [false, true]) {
      for (let n = 0; n < 25; n++) {
        const result = { exact: n }, editor = diagnosticClient(async () => result, enabled);
        expect(await (editor as unknown as Boundary).request("read", {})).toBe(result);
        const snapshot = editor.diagnostics;
        expect(snapshot.controllers).toBe(0); expect(snapshot.requests.physicalInFlight).toBeNull();
        expect(snapshot.requests.durableCommits).toBeNull(); expect(snapshot.requests.enabled).toBe(enabled);
        if (snapshot.requests.enabled) expect(snapshot.requests.classes?.read).toEqual({ started: 1, succeeded: 1, failed: 0, canceled: 0, logicalInFlight: 0 });
        editor.destroy(); expect(editor.diagnostics.currentDocumentSlot).toBe(0);
        expect(snapshot.currentDocumentSlot).toBe(1);
      }
    }
  });
  it("settles cancellation exactly once when transport ignores abort and resolves late", async () => {
    let resolve!: (value: unknown) => void;
    const editor = diagnosticClient(() => new Promise(done => { resolve = done; }));
    const pending = (editor as unknown as Boundary).request("read", {});
    const rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000); await rejected;
    expect(editor.diagnostics.requests.classes?.read).toEqual({ started: 1, succeeded: 0, failed: 0, canceled: 1, logicalInFlight: 0 });
    resolve({ late: true }); await Promise.resolve();
    expect(editor.diagnostics.requests.classes?.read.canceled).toBe(1);
    expect(editor.diagnostics.requests.physicalInFlight).toBeNull();
  });
  it("does not invoke a diagnostics accessor", () => {
    const options = { server: "https://texttext.test", workspaceId: "workspace", itemId: "item-1", journal: new Journal(), request: async () => null };
    Object.defineProperty(options, "diagnostics", { get() { throw Error("getter invoked"); } });
    const editor = new FileCollaborationClient(options); clients.push(editor);
    expect(editor.diagnostics.requests.enabled).toBe(false);
  });
});

it("logical accounting overflows to incomplete without throwing or exposing mutable counts", async () => {
  const { LogicalRequestLedger } = await import("@/sync/engine/diagnostics");
  const ledger = new LogicalRequestLedger("test-epoch");
  const token = ledger.begin("push"); ledger.finish(token, "failed"); ledger.finish(token, "failed");
  expect(ledger.snapshot().classes?.push.failed).toBe(1);
  const snapshot = ledger.snapshot(); expect(Object.isFrozen(snapshot.classes?.push)).toBe(true);
  const internal = ledger as unknown as { counts: { read: { started: number } } };
  internal.counts.read.started = Number.MAX_SAFE_INTEGER;
  expect(() => ledger.begin("read")).not.toThrow();
  expect(ledger.snapshot()).toMatchObject({ complete: false, classes: null, physicalInFlight: null, durableCommits: null });
  expect(snapshot.classes?.push.failed).toBe(1);
});
