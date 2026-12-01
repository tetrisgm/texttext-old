import { describe, expect, it, vi } from "vitest";
import { inspectCaptureRecovery } from "./capture-recovery-session";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import type { VaultFile } from "./bridge";
import type { NativeCaptureRecoveryRecord } from "./native-capture-recovery";

const id = "a1111111-1111-4111-8111-111111111111";
const raw: NativeCaptureRecoveryRecord = { id, sequence: 3, hash: "3".repeat(64), recoveryOnly: true,
  snapshot: { text: " Exact café\r\n🦊 ", title: " Raw title ", folder: "Research/Nested", mode: "mixed" } };
const file = (itemId: string, path = "Research/Existing.textpack"): VaultFile => ({ path, hash: "f".repeat(64),
  markdown: `---\ntextTextId: "${itemId}"\ntitle: "Existing"\n---\n\nAlready saved and later edited.`, documentJSON: JSON.stringify(emptyDocumentSnapshot()) });

describe("capture recovery inspection", () => {
  it("reopens the existing stable identity after rename and edits instead of recreating it", async () => {
    const record = { ...raw, created: { itemId: id, path: "Old location.textpack", fileHash: "a".repeat(64) } };
    const current = file(id, "Renamed/Current.textpack");
    const read = vi.fn(async () => current), resolve = vi.fn(async () => ({ path: current.path }));
    const result = await inspectCaptureRecovery(record, { read, resolve, assertCurrent: () => {} });
    expect(result).toEqual({ kind: "created", file: current });
    expect(resolve).toHaveBeenCalledWith(id);
    expect(read).toHaveBeenCalledWith(current.path);
    expect(record.created.fileHash).not.toBe(current.hash);
  });
  it("fails closed when the resolver's file has a different identity", async () => {
    const record = { ...raw, created: { itemId: id, path: "Old.textpack", fileHash: "a".repeat(64) } };
    await expect(inspectCaptureRecovery(record, { resolve: async () => ({ path: "Other.textpack" }),
      read: async () => file("b2222222-2222-4222-8222-222222222222"), assertCurrent: () => {} })).rejects.toThrow("changed identity");
    expect(record.snapshot).toEqual(raw.snapshot);
  });
  it("restores an ordinary raw draft without reading or filing any document", async () => {
    const read = vi.fn(), resolve = vi.fn();
    expect(await inspectCaptureRecovery(raw, { read, resolve, assertCurrent: () => {} })).toEqual({ kind: "draft", look: undefined });
    expect(read).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled();
    expect(raw.snapshot.text).toBe(" Exact café\r\n🦊 ");
  });
  it("revalidates a pinned private bookmark look without dropping raw fields or copying contents", async () => {
    const template = { ...requireBuiltinTemplate("texttext.bookmark"), id: "local.private-bookmark" };
    const source = { ...file(id, "Templates/Private.textpack"), templateJSON: JSON.stringify(template) };
    const record = { ...raw, snapshot: { ...raw.snapshot, mode: "bookmark" as const, look: { path: source.path, hash: source.hash } } };
    const read = vi.fn(async () => source);
    const result = await inspectCaptureRecovery(record, { read, resolve: vi.fn(), assertCurrent: () => {} });
    expect(result).toEqual({ kind: "draft", look: { kind: "bookmark", source, template } });
    expect(read).toHaveBeenCalledWith(source.path);
    await expect(inspectCaptureRecovery(record, { read: async () => ({ ...source, hash: "e".repeat(64) }),
      resolve: vi.fn(), assertCurrent: () => {} })).rejects.toThrow("template changed");
    await expect(inspectCaptureRecovery(record, { read: async () => ({ ...source, templateJSON: '{"unsafe":true}' }),
      resolve: vi.fn(), assertCurrent: () => {} })).rejects.toThrow();
    expect(record.snapshot.title).toBe(raw.snapshot.title);
  });
  it("rechecks account/root authority after an awaited file lookup", async () => {
    let current = true;
    const assertCurrent = () => { if (!current) throw Error("Scope changed"); };
    const record = { ...raw, created: { itemId: id, path: "Old.textpack", fileHash: "a".repeat(64) } };
    const read = vi.fn();
    await expect(inspectCaptureRecovery(record, { assertCurrent, read,
      resolve: async () => { current = false; return { path: "Other.textpack" }; } })).rejects.toThrow("Scope changed");
    expect(read).not.toHaveBeenCalled();
  });
  it("rejects unsafe recovered destinations before reading files", async () => {
    const read = vi.fn(), resolve = vi.fn();
    await expect(inspectCaptureRecovery({ ...raw, snapshot: { ...raw.snapshot, folder: "../Other" } },
      { read, resolve, assertCurrent: () => {} })).rejects.toThrow("portable folder");
    expect(read).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled();
  });
});
