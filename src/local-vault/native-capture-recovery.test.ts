import { describe, expect, it } from "vitest";
import { NativeCaptureRecoveryAdmission, NativeCaptureRecoveryOwner, parseNativeCaptureRecoveryRecord, readNativeCaptureRecovery,
  type NativeCaptureRecoveryMethod, type NativeCaptureRecoveryRecord, type NativeCaptureRecoverySnapshot } from "./native-capture-recovery";
import { NativeCaptureHandoff } from "./native-capture";

const id = "11111111-1111-4111-8111-111111111111";
const raw: NativeCaptureRecoverySnapshot = { text: "  Exact café\r\n🦊  ", title: "  Raw title  ", mode: "mixed", folder: "Research/Nested",
  look: { path: "Designs/Private.textpack", hash: "a".repeat(64) } };
const receipt = (snapshot: NativeCaptureRecoverySnapshot, sequence = 0): NativeCaptureRecoveryRecord => ({
  id, sequence, hash: String(sequence % 10).repeat(64), snapshot: structuredClone(snapshot), recoveryOnly: true,
});
function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("raw native capture recovery owner", () => {
  it("holds a replayed clipboard launch until recovery restores the newer raw draft", async () => {
    const admission = new NativeCaptureRecoveryAdmission(), handoff = new NativeCaptureHandoff();
    const ticket = admission.begin("/Workspace"), recovery = gate<NativeCaptureRecoveryRecord[]>();
    const opened: string[] = [];
    let hasDraft = false;
    const launch = { text: "Original clipboard", mode: "mixed", workspaceRoot: "/Workspace" };
    const accept = () => admission.ready("/Workspace") && handoff.accept(launch,
      { root: "/Workspace", busy: false, hasDraft }, value => opened.push(value.text));
    expect(accept()).toBe(false);
    expect(accept()).toBe(false);
    const restoring = recovery.promise.then(records => {
      opened.push(records[0].snapshot.text);
      hasDraft = true; // synchronous ref, before React commits the form render
      handoff.setDirty(true);
      admission.complete(ticket);
    });
    recovery.resolve([receipt({ ...raw, text: "Newer typed text after clipboard" })]);
    await restoring;
    expect(accept()).toBe(true);
    expect(opened).toEqual(["Newer typed text after clipboard"]);
    expect(handoff.mayClose()).toBe(false);
  });

  it("does not let an old A read unlock a later A lifetime or an unsettled/failed read", () => {
    const admission = new NativeCaptureRecoveryAdmission();
    expect(admission.ready("/A")).toBe(false);
    const oldA = admission.begin("/A");
    admission.begin("/B");
    const newA = admission.begin("/A");
    expect(admission.complete(oldA)).toBe(false);
    expect(admission.ready("/A")).toBe(false);
    expect(admission.ready("/B")).toBe(false);
    expect(admission.complete(newA)).toBe(true);
    expect(admission.ready("/A")).toBe(true);
  });

  it("serializes one write and coalesces typing into the newest exact pending snapshot", async () => {
    const begin = gate<unknown>(), checkpoint = gate<unknown>(), checkpointEntered = gate<void>();
    const calls: { method: NativeCaptureRecoveryMethod; params: Record<string, unknown> }[] = [];
    let active = 0, maximumActive = 0;
    const owner = new NativeCaptureRecoveryOwner(async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      if (method === "captureRecoveryCheckpoint") checkpointEntered.resolve();
      maximumActive = Math.max(maximumActive, ++active);
      try { return await (method === "captureRecoveryBegin" ? begin.promise : checkpoint.promise); }
      finally { active--; }
    });
    owner.update(raw); owner.update(structuredClone(raw));
    expect(calls).toHaveLength(1);
    owner.update({ ...raw, text: "Intermediate" });
    const latest = { ...raw, text: " Last raw\r\n🦊 ", title: "Newest title" };
    owner.update(latest);
    const firstFlush = owner.flushRaw(), secondFlush = owner.flushRaw();
    begin.resolve(receipt(raw));
    await checkpointEntered.promise;
    expect(calls[1]).toEqual({ method: "captureRecoveryCheckpoint", params: { id, sequence: 1, expectedHash: "0".repeat(64), snapshot: latest } });
    checkpoint.resolve(receipt(latest, 1));
    expect(await firstFlush).toEqual(receipt(latest, 1));
    expect(await secondFlush).toEqual(receipt(latest, 1));
    expect(maximumActive).toBe(1);
    expect(owner.rawSnapshot).toEqual(latest);
    expect(owner.status.phase).toBe("recovery-copy");
    expect(owner.status.message).not.toMatch(/^saved/i);
    expect(owner.record).not.toHaveProperty("durability");
    const exposed = owner.rawSnapshot!; exposed.text = "Mutated by caller";
    expect(owner.rawSnapshot).toEqual(latest);
  });

  it("retries the same uncertain CAS before writing later typing", async () => {
    const calls: Record<string, unknown>[] = [];
    let fail = true;
    const owner = new NativeCaptureRecoveryOwner(async (method, params) => {
      if (method === "captureRecoveryBegin") return receipt(params.snapshot as NativeCaptureRecoverySnapshot);
      calls.push(structuredClone(params));
      if (fail) { fail = false; throw Error("Reply lost after native commit"); }
      return receipt(params.snapshot as NativeCaptureRecoverySnapshot, params.sequence as number);
    });
    await owner.begin(raw);
    const uncertain = { ...raw, text: "Uncertain exact text" };
    owner.update(uncertain);
    await expect(owner.flushRaw()).rejects.toThrow("Reply lost");
    const newest = { ...raw, text: "New typing after the lost receipt" };
    owner.update(newest);
    expect(calls).toHaveLength(1);
    expect(owner.rawSnapshot).toEqual(newest);
    expect(await owner.flushRaw()).toEqual(receipt(newest, 2));
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[2]).toEqual({ id, sequence: 2, expectedHash: "1".repeat(64), snapshot: newest });
  });

  it("retains the original begin request across a lost response and newer input", async () => {
    let fail = true;
    const calls: { method: NativeCaptureRecoveryMethod; params: Record<string, unknown> }[] = [];
    const owner = new NativeCaptureRecoveryOwner(async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      if (fail) { fail = false; throw Error("Unknown begin result"); }
      return receipt(params.snapshot as NativeCaptureRecoverySnapshot, (params.sequence as number | undefined) ?? 0);
    });
    await expect(owner.begin(raw)).rejects.toThrow("Unknown begin");
    const later = { ...raw, title: "Typed title retained" };
    owner.update(later);
    await owner.flushRaw();
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[2].params.snapshot).toEqual(later);
    expect(owner.record?.sequence).toBe(1);
  });

  it("rejects mismatched acknowledgments and preserves raw input until exact retry succeeds", async () => {
    let wrong = true;
    const owner = new NativeCaptureRecoveryOwner(async (_method, params) => {
      if (wrong) { wrong = false; return receipt({ ...raw, text: "Wrong draft" }); }
      return receipt(params.snapshot as NativeCaptureRecoverySnapshot);
    });
    await expect(owner.begin(raw)).rejects.toThrow("does not match");
    expect(owner.rawSnapshot).toEqual(raw);
    expect(owner.status.phase).toBe("error");
    expect(owner.record).toBeNull();
    expect(await owner.flushRaw()).toEqual(receipt(raw));
  });

  it("orders explicit discard after the latest checkpoint and uses its CAS receipt", async () => {
    const pending = gate<unknown>(), discardEntered = gate<void>();
    const calls: { method: NativeCaptureRecoveryMethod; params: Record<string, unknown> }[] = [];
    const owner = new NativeCaptureRecoveryOwner(async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      if (method === "captureRecoveryBegin") return pending.promise;
      discardEntered.resolve(); return { recoveryOnly: true, discarded: true };
    });
    owner.update(raw);
    const closing = owner.discard();
    expect(calls).toHaveLength(1);
    owner.update({ ...raw, text: "Late input from a closing form effect" });
    expect(owner.rawSnapshot).toEqual(raw);
    pending.resolve(receipt(raw));
    await discardEntered.promise; await closing;
    expect(calls[1]).toEqual({ method: "captureRecoveryDiscard", params: { id, sequence: 0, hash: "0".repeat(64) } });
    expect(owner.status.phase).toBe("discarded");
    expect(owner.rawSnapshot).toBeNull();
    owner.update(raw);
    expect(owner.rawSnapshot).toBeNull();
    await owner.discard();
    expect(calls).toHaveLength(2);
  });

  it("keeps the raw form and acknowledged record when discard fails", async () => {
    const owner = new NativeCaptureRecoveryOwner(async method => {
      if (method === "captureRecoveryDiscard") throw Error("CAS conflict");
      return receipt(raw);
    });
    await owner.begin(raw);
    await expect(owner.discard()).rejects.toThrow("CAS conflict");
    expect(owner.rawSnapshot).toEqual(raw);
    expect(owner.record).toEqual(receipt(raw));
    expect(owner.status.phase).toBe("error");
  });

  it("restores a read record without writing, preserves creation evidence, and resumes at the next sequence", async () => {
    const recovered = { ...receipt(raw, 4), created: { itemId: "created-item", path: "Research/Created.textpack", fileHash: "f".repeat(64) } };
    const calls: { method: NativeCaptureRecoveryMethod; params: Record<string, unknown> }[] = [];
    const transport = async (method: NativeCaptureRecoveryMethod, params: Record<string, unknown>) => {
      calls.push({ method, params: structuredClone(params) });
      return method === "captureRecoveryRead" ? { records: [recovered] } : receipt(params.snapshot as NativeCaptureRecoverySnapshot, params.sequence as number);
    };
    expect(await readNativeCaptureRecovery(transport)).toEqual([recovered]);
    expect(await readNativeCaptureRecovery(transport, id)).toEqual([recovered]);
    expect(calls.map(call => call.params)).toEqual([{}, { id }]);
    const owner = new NativeCaptureRecoveryOwner(transport, { record: recovered });
    expect(owner.record?.created).toEqual(recovered.created);
    const next = { ...raw, folder: "Different destination", mode: "bookmark" as const };
    owner.update(next); await owner.flushRaw();
    expect(calls[2].params).toEqual({ id, sequence: 5, expectedHash: "4".repeat(64), snapshot: next });
  });

  it("rejects document durability receipts and malformed recovery metadata", () => {
    for (const value of [{ ok: true, durability: { outcome: "durable" } }, { ...receipt(raw), recoveryOnly: false },
      { ...receipt(raw), sequence: -1 }, { ...receipt(raw), hash: "bad" }, { ...receipt(raw), snapshot: { ...raw, mode: "notes" } },
      { ...receipt(raw), created: { itemId: "id", path: "file", fileHash: "bad" } }]) {
      expect(() => parseNativeCaptureRecoveryRecord(value)).toThrow();
    }
  });
});
