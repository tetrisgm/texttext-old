import { afterEach, beforeEach, expect, it, vi } from "vitest";
const store=vi.hoisted(()=>({joinVaultPresence:vi.fn(),leaveVaultPresence:vi.fn(),readVaultCollaboration:vi.fn(),updateVaultPresence:vi.fn()}));
vi.mock("@/lib/store",()=>store);
import { recordRecentVaultAgentActivity, startVaultAgentPresence, VaultAgentPresenceAuthorizationError, withVaultAgentPresence } from "../vault-agent-presence";
import { decodePresenceAwareness } from "@/lib/collab/presence-awareness";
const context=()=>({root:"/fixture",workspaceId:"workspace",itemId:"item",actorUserId:"trusted-owner",connectionName:"Codex",connectionId:"authenticated-connection",ownerDisplayName:"Owner",authorize:vi.fn().mockResolvedValue(undefined)});
beforeEach(()=>{vi.clearAllMocks();store.readVaultCollaboration.mockResolvedValue({epoch:4,relativePath:"Notes/Item.textpack"});store.joinVaultPresence.mockResolvedValue({});store.updateVaultPresence.mockResolvedValue({});store.leaveVaultPresence.mockResolvedValue({});});
afterEach(()=>vi.useRealTimers());
it("joins attributed agent awareness before mutation and leaves on success",async()=>{
 const input=context();await expect(withVaultAgentPresence(input,async()=>{expect(store.updateVaultPresence).toHaveBeenCalledTimes(1);return "saved";})).resolves.toBe("saved");
 const join=store.joinVaultPresence.mock.calls[0][0];expect(join).toMatchObject({epoch:4,role:"editor"});expect(join.principal).toContain("trusted-owner");expect(join.sessionExpiresAt).toBeGreaterThan(Date.now());
 const awareness=decodePresenceAwareness(store.updateVaultPresence.mock.calls[0][0].awareness);expect(awareness.state?.user).toMatchObject({participantType:"agent",provider:"codex"});expect(join.userName).toContain("Owner");expect(store.leaveVaultPresence).toHaveBeenCalledWith({ ...join, beforeCommit: undefined });
});
it("cleans up failed mutations and does not mask successful writes when leave fails",async()=>{
 await expect(withVaultAgentPresence(context(),async()=>{throw Error("mutation failed");})).rejects.toThrow("mutation failed");expect(store.leaveVaultPresence).toHaveBeenCalledTimes(1);
 store.leaveVaultPresence.mockRejectedValue(Error("offline"));await expect(withVaultAgentPresence(context(),async()=>"saved")).resolves.toBe("saved");
});
it("reauthorizes bounded heartbeats, stops on revocation, and cancels timers after completion",async()=>{
 vi.useFakeTimers();const input=context();let finish!:()=>void;const run=withVaultAgentPresence(input,()=>new Promise<void>(resolve=>{finish=resolve;}));await vi.advanceTimersByTimeAsync(0);
 await vi.advanceTimersByTimeAsync(10_000);expect(store.updateVaultPresence).toHaveBeenCalledTimes(2);
 input.authorize.mockRejectedValue(new VaultAgentPresenceAuthorizationError("revoked"));await vi.advanceTimersByTimeAsync(30_000);expect(store.updateVaultPresence).toHaveBeenCalledTimes(2);finish();await run;expect(vi.getTimerCount()).toBe(0);
});
it("parallel commands cannot remove each other's sessions",async()=>{
 await Promise.all([withVaultAgentPresence(context(),async()=>1),withVaultAgentPresence(context(),async()=>2)]);
 const sessions=store.joinVaultPresence.mock.calls.map(([input])=>input.clientId);expect(new Set(sessions).size).toBe(2);expect(store.leaveVaultPresence.mock.calls.map(([input])=>input.clientId).sort()).toEqual(sessions.sort());
});
it("refuses absent authority before reading content or running action",async()=>{
 const input=context();input.authorize.mockRejectedValue(Error("denied"));const action=vi.fn();await expect(withVaultAgentPresence(input,action)).rejects.toThrow("denied");expect(action).not.toHaveBeenCalled();expect(store.readVaultCollaboration).not.toHaveBeenCalled();
});
it("exposes agent attribution through the real presence store and expires abandoned sessions",async()=>{
 const engine=await import("@/lib/vault/server-store");const {mkdtemp,rm}=await import("node:fs/promises");const os=await import("node:os");const path=await import("node:path");const {buildTextpack}=await import("@/lib/github/textpack");const {emptyDocumentSnapshot}=await import("@/lib/documents/model");
 const root=await mkdtemp(path.join(os.tmpdir(),"hosted-agent-presence-"));const input={...context(),root};
 try{
  await engine.writeVaultTextpack({...input,operationId:"seed",relativePath:"Notes/Item.textpack",baseRevision:null,bytes:buildTextpack("Item",{markdown:"---\ntextTextId: item\n---\n",document:emptyDocumentSnapshot({id:"texttext.note",version:1})})});
  store.readVaultCollaboration.mockImplementation(engine.readVaultCollaboration);store.joinVaultPresence.mockImplementation(engine.joinVaultPresence);store.updateVaultPresence.mockImplementation(engine.updateVaultPresence);store.leaveVaultPresence.mockImplementation(engine.leaveVaultPresence);
  await withVaultAgentPresence(input,async()=>{const peers=await engine.readVaultPresence(input);expect(peers?.presence).toHaveLength(1);expect(decodePresenceAwareness(peers!.presence[0].awareness!).state?.user).toMatchObject({participantType:"agent"});});
  expect((await engine.readVaultPresence(input))?.presence).toHaveLength(0);
  const identity=store.joinVaultPresence.mock.calls[0][0];await engine.joinVaultPresence(identity);
  const realNow=Date.now;const now=realNow();const spy=vi.spyOn(Date,"now").mockReturnValue(now+31_000);
  try{expect((await engine.readVaultPresence(input))?.presence).toHaveLength(0);}finally{spy.mockRestore();}
 }finally{await rm(root,{recursive:true,force:true});}
});

it("keeps a viewer agent throughout a turn and removes it immediately on abort", async () => {
 vi.useFakeTimers(); const controller = new AbortController();
 const lease = await startVaultAgentPresence({...context(),connectionName:"TextText assistant",role:"viewer",signal:controller.signal});
 expect(store.joinVaultPresence.mock.calls[0][0].role).toBe("viewer");
 expect(decodePresenceAwareness(store.updateVaultPresence.mock.calls[0][0].awareness).state?.user).toMatchObject({participantType:"agent",name:"TextText assistant · working for Owner",provider:"agent"});
 await vi.advanceTimersByTimeAsync(20_000); expect(store.updateVaultPresence).toHaveBeenCalledTimes(3);
 controller.abort(); await lease.close(); expect(store.leaveVaultPresence).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
});
it("publishes the latest editor caret through the same presence session and stops updating on abort", async () => {
 vi.useFakeTimers(); const controller = new AbortController();
 const lease = await startVaultAgentPresence({ ...context(), signal: controller.signal });
 await lease.updateCaret({ field: "body", anchor: "first", head: "first" });
 await lease.updateCaret({ field: "body", anchor: "second", head: "second" });
 await vi.advanceTimersByTimeAsync(10_000);
 const awareness = store.updateVaultPresence.mock.calls.map(([request]) => decodePresenceAwareness(request.awareness));
 expect(awareness.map(entry => (entry.state?.selection as { head?: string } | undefined)?.head)).toEqual([undefined, "first", "second", "second"]);
 expect(new Set(awareness.map(entry => entry.clientId)).size).toBe(1);
 for (const entry of awareness) expect(entry.state?.user).toMatchObject({ clientId: store.joinVaultPresence.mock.calls[0][0].clientId });
 controller.abort();
 await lease.updateCaret({ field: "body", anchor: "late", head: "late" });
 await lease.close();
 expect(store.updateVaultPresence).toHaveBeenCalledTimes(4);
 expect(store.leaveVaultPresence).toHaveBeenCalledOnce();
});
it("stops generation and removes the server-owned peer after authority is revoked", async () => {
 vi.useFakeTimers(); const input=context(), lost=vi.fn();const lease=await startVaultAgentPresence({...input,onAuthorizationLost:lost});
 input.authorize.mockRejectedValue(new VaultAgentPresenceAuthorizationError("revoked"));await vi.advanceTimersByTimeAsync(10_000);await lease.close();
 expect(lost).toHaveBeenCalledOnce();expect(store.leaveVaultPresence).toHaveBeenCalledOnce();expect(store.leaveVaultPresence.mock.calls[0][0].beforeCommit).toBeUndefined();expect(vi.getTimerCount()).toBe(0);
});

it("does not abort a turn for a transient heartbeat failure and retries boundedly", async () => {
 vi.useFakeTimers();const lost=vi.fn();const lease=await startVaultAgentPresence({...context(),onAuthorizationLost:lost});
 store.updateVaultPresence.mockRejectedValueOnce(Error("temporary disk error"));await vi.advanceTimersByTimeAsync(10_000);expect(lost).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(10_000);expect(store.updateVaultPresence).toHaveBeenCalledTimes(3);await lease.close();expect(vi.getTimerCount()).toBe(0);
});

it("shows a guarded passage before saving and keeps the saved caret after readback", async () => {
 const engine = await import("@/lib/vault/server-store");
 const { mkdtemp, rm } = await import("node:fs/promises");
 const { tmpdir } = await import("node:os");
 const { join } = await import("node:path");
 const { buildTextpack } = await import("@/lib/github/textpack");
 const { emptyDocumentSnapshot } = await import("@/lib/documents/model");
 const Y = await import("yjs");
 const root = await mkdtemp(join(tmpdir(), "hosted-agent-activity-"));
 const input = { ...context(), root };
 const path = "Notes/Item.textpack";
 const snapshot = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
 const write = (body: string, operationId: string, baseRevision: string | null) => engine.writeVaultTextpack({
  ...input, operationId, relativePath: path, baseRevision, bytes: buildTextpack("Item", {
   markdown: `---\ntextTextId: item\n---\n\n${body}`, document: { ...snapshot, content: { ...snapshot.content, body } },
  }),
 });
 try {
  await write("Read this passage.", "seed", null);
  store.readVaultCollaboration.mockImplementation(engine.readVaultCollaboration);
  store.joinVaultPresence.mockImplementation(engine.joinVaultPresence);
  store.updateVaultPresence.mockImplementation(engine.updateVaultPresence);
  store.leaveVaultPresence.mockImplementation(engine.leaveVaultPresence);
  const initial = (await engine.readVaultCollaboration(input))!;
  await recordRecentVaultAgentActivity({ ...input, revision: initial.revision });
  expect((await engine.readVaultPresence(input))?.presence).toEqual([
   expect.objectContaining({ userName: "Codex · read this note", role: "viewer", recentRead: true, recentEdit: true, awareness: null }),
  ]);
  const edit = { field: "body" as const, start: 10, end: 17, expected_text: "passage", replacement_text: "section" };
  let baseline: string | undefined;
  await withVaultAgentPresence({ ...input, target: { edit, revision: initial.revision, onBaseline: value => { baseline = value; } } }, async () => {
   const active = (await engine.readVaultPresence(input))!.presence.find(peer => !peer.recentEdit)!;
   const selection = decodePresenceAwareness(active.awareness!).state?.selection as { anchor: string; head: string };
   const doc = new Y.Doc();
   try {
    Y.applyUpdate(doc, Buffer.from(initial.update, "base64"));
    const index = (position: string) => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Buffer.from(position, "base64")), doc)?.index;
    expect([index(selection.anchor), index(selection.head)]).toEqual([10, 17]);
   } finally { doc.destroy(); }
  });
  await write("Read this section.", "write", initial.revision);
  const saved = (await engine.readVaultCollaboration(input))!;
  expect(baseline).toMatch(/^[a-f0-9]{64}$/);
  await recordRecentVaultAgentActivity({ ...input, edit, baseline, revision: saved.revision });
  await recordRecentVaultAgentActivity({ ...input, revision: saved.revision });
  const rows = (await engine.readVaultPresence(input))!.presence;
  expect(rows).toHaveLength(2);
  const caret = rows.find(peer => peer.recentEdit && !peer.recentRead)!;
  expect(caret.userName).toBe("Codex · recent edit");
  const awareness = decodePresenceAwareness(caret.awareness!).state;
  expect(awareness?.selection).toMatchObject({ field: "body", anchor: expect.any(String), head: expect.any(String) });
  expect(awareness?.agentEditReplay).toEqual({
   id: saved.revision, baseline, field: "body", removed: 7, inserted: 7,
   start: expect.any(String), end: expect.any(String),
  });
  expect(JSON.stringify(awareness)).not.toMatch(/passage|section/);
  const notAuthorized = vi.fn().mockRejectedValue(Error("revoked"));
  await expect(recordRecentVaultAgentActivity({ ...input, revision: saved.revision, authorize: notAuthorized })).rejects.toThrow("revoked");
  expect(notAuthorized).toHaveBeenCalledWith(path);
  const stale = vi.fn();
  await recordRecentVaultAgentActivity({ ...input, revision: initial.revision, authorize: stale });
  expect(stale).not.toHaveBeenCalled();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 17_000);
  try { expect((await engine.readVaultPresence(input))?.presence).toHaveLength(0); }
  finally { clock.mockRestore(); }
 } finally { await rm(root, { recursive: true, force: true }); }
});
