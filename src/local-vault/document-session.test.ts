import { afterEach, describe, expect, it, vi } from "vitest";
import { VaultDocumentSession } from "./document-session";
import type { VaultFile } from "./bridge";

const itemId = "item-1";
const before: VaultFile = {
  path: "Notes/Shared.textpack", hash: "before",
  markdown: `---\ntextTextId: "${itemId}"\ntitle: "Shared"\n---\n\nOriginal`,
};

describe("web editor detach", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  function detachedSession(online: boolean) {
    vi.stubGlobal("navigator", { onLine: online });
    vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true });
    const session = new VaultDocumentSession({ namespace: "https://texttext.test", workspaceId: "workspace", itemId }, before,
      async () => { throw new Error("Unexpected transport request."); });
    const client = {
      hasBaseline: true, hasPendingChanges: true,
      flushLocal: vi.fn(async () => true), flush: vi.fn(async () => true), setActive: vi.fn(),
    };
    Reflect.set(session, "shared", client);
    session.setAttached(false);
    return { session, client };
  }

  it("keeps collaborators attached while a human save is pending", () => {
    const { session, client } = detachedSession(true);
    const presence = { setActive: vi.fn() };
    Reflect.set(session, "presence", presence);
    session.status = "saving";
    session.setAttached(true);
    expect(presence.setActive).toHaveBeenLastCalledWith(true);
    client.hasBaseline = false;
    session.setAttached(true);
    expect(presence.setActive).toHaveBeenLastCalledWith(false);
    client.hasBaseline = true;
    session.status = "offline";
    session.setAttached(true);
    expect(presence.setActive).toHaveBeenLastCalledWith(false);
  });

  it("keeps the transport active through local commit and final online acknowledgement", async () => {
    const { session, client } = detachedSession(true);
    let acknowledge!: (saved: boolean) => void;
    client.flush.mockImplementation(() => new Promise(resolve => { acknowledge = resolve; }));
    expect(client.setActive).toHaveBeenCalledWith(true, "paused");
    const saved = session.save();
    await vi.waitFor(() => expect(client.flush).toHaveBeenCalledOnce());
    expect(client.flushLocal).toHaveBeenCalledBefore(client.flush);
    acknowledge(true);
    expect(await saved).toBe(true);
  });

  it("closes offline after the local commit without trying a remote upload", async () => {
    const { session, client } = detachedSession(false);
    expect(client.setActive).toHaveBeenCalledWith(false, "offline");
    expect(await session.save()).toBe(true);
    expect(client.flushLocal).toHaveBeenCalledOnce();
    expect(client.flush).not.toHaveBeenCalled();
  });

  it("bounds the background wait so a stalled upload leaves the durable journal recoverable", async () => {
    vi.useFakeTimers();
    const { session, client } = detachedSession(true);
    client.flush.mockImplementation(() => new Promise(() => {}));
    const saved = session.save();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await saved).toBe(true);
    expect(client.flush).toHaveBeenCalledOnce();
  });
});

describe("external file observation during shared editing", () => {
  it("joins a changed file through the live document merge before a checkpoint conflict", async () => {
    const session = new VaultDocumentSession({ namespace: "https://texttext.test", workspaceId: "workspace", itemId, localFiles: true }, before);
    const fresh: VaultFile = { ...before, hash: "after", markdown: before.markdown.replace("Original", "Agent edit") };
    const reconcileExternalDocument = vi.fn(() => true), notifyExternalFileChange = vi.fn();
    Reflect.set(session, "shared", { hasBaseline: true, status: "ready", reconcileExternalDocument, notifyExternalFileChange });
    Reflect.set(session, "request", vi.fn(async () => fresh));
    Reflect.set(session, "attached", true);
    Reflect.set(session, "queued", true);
    await Reflect.get(session, "checkFile").call(session);
    expect(reconcileExternalDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.objectContaining({ body: "Original" }) }),
      expect.objectContaining({ content: expect.objectContaining({ body: "Agent edit" }) }),
    );
    expect(session.file.hash).toBe("after");
    Reflect.set(session, "queued", true);
    await Reflect.get(session, "checkFile").call(session);
    expect(reconcileExternalDocument).toHaveBeenCalledOnce();
    expect(notifyExternalFileChange).not.toHaveBeenCalled();
  });
  it("rereads instead of replaying an external observation after a later checkpoint", async () => {
    const session = new VaultDocumentSession({ namespace: "https://texttext.test", workspaceId: "workspace", itemId, localFiles: true }, before);
    const external = { ...before, hash: "external", markdown: before.markdown.replace("Original", "Direct edit") };
    const checkpoint = { ...before, hash: "checkpoint", markdown: before.markdown.replace("Original", "Direct edit, then live edits") };
    let resolveObservation!: (file: VaultFile) => void;
    const observed = new Promise<VaultFile>(resolve => { resolveObservation = resolve; });
    const request = vi.fn().mockReturnValueOnce(observed).mockResolvedValueOnce(checkpoint);
    const reconcileExternalDocument = vi.fn(() => true);
    Reflect.set(session, "shared", { hasBaseline: true, status: "ready", reconcileExternalDocument });
    Reflect.set(session, "request", request);
    Reflect.set(session, "attached", true);
    Reflect.set(session, "queued", true);

    const checking = Reflect.get(session, "checkFile").call(session);
    expect(request).toHaveBeenCalledOnce();
    session.replaceFile(checkpoint);
    resolveObservation(external);
    await checking;

    expect(request).toHaveBeenCalledTimes(2);
    expect(reconcileExternalDocument).not.toHaveBeenCalled();
    expect(session.file).toBe(checkpoint);
  });
  it("assigns a fresh identity to a later intentional save of identical bytes", async () => {
    const session = new VaultDocumentSession({ namespace: "https://texttext.test", workspaceId: "workspace", itemId, localFiles: true }, before);
    const other = { ...before, hash: "after", markdown: before.markdown.replace("Original", "Intentional edit") };
    const replaceObservedBody = vi.fn(async (_id: string, _body: string, _path: string, _hash: string, accept: () => void) => { accept(); return true; });
    Reflect.set(session, "native", { capabilities: ["external-body-replacement"] });
    Reflect.set(session, "shared", { replaceObservedBody });
    const observe = Reflect.get(session, "reconcileObservedFile").bind(session);
    expect(await observe(before, other)).toBe(true);
    expect(await observe(other, before)).toBe(true);
    expect(await observe(before, other)).toBe(true);
    expect(replaceObservedBody.mock.calls[0][0]).not.toBe(replaceObservedBody.mock.calls[2][0]);
  });
  it("keeps the recovery path when the changed file cannot be joined", async () => {
    const session = new VaultDocumentSession({ namespace: "https://texttext.test", workspaceId: "workspace", itemId, localFiles: true }, before);
    const fresh: VaultFile = { ...before, hash: "after", markdown: before.markdown.replace("Original", "Agent edit") };
    const notifyExternalFileChange = vi.fn();
    Reflect.set(session, "shared", { hasBaseline: true, status: "ready", reconcileExternalDocument: vi.fn(() => false), notifyExternalFileChange });
    Reflect.set(session, "request", vi.fn(async () => fresh));
    Reflect.set(session, "attached", true);
    Reflect.set(session, "queued", true);
    await Reflect.get(session, "checkFile").call(session);
    expect(session.file.hash).toBe("before");
    expect(notifyExternalFileChange).toHaveBeenCalledOnce();
  });
});
