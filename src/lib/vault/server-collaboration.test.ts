import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import * as Y from "yjs";
import { fork } from "node:child_process";
import { once } from "node:events";
import { unzipSync, strFromU8 } from "fflate";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { getBuiltinTemplate } from "@/lib/presentation/templates";
import { authoringSourceFor } from "@/lib/presentation/authoring-source";
import { normalizeItemTypeBlueprint } from "@/lib/presentation/item-type-blueprint";
import { validateTemplateDefinition } from "@/lib/presentation/schema";
import boardDesign from "../../../presets/folder-designs/media-production-task-board.folder-design.json";
import { documentText, documentTags } from "@/lib/collab/document";
import { applyBoardFieldMove } from "@/local-vault/board-move";
import { applyVaultCollaboration, type VaultCollaborationState } from "./collaboration";
import { boardMoveStatusDigest, readVaultCollaboration, waitVaultCollaboration, listVaultTextpacks, pushVaultCollaboration, readVaultTextpack, listVaultRecovery, readVaultRecovery, writeVaultTextpack, writeVaultBinaryEntry, moveVaultTextpack, deleteVaultTextpack, restoreVaultTextpack, mutateVaultDocument, VaultBinaryEntryConflictError, VaultCollaborationEpochError, VaultCollaborationRecoveryError } from "./server-store";
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
function pack(body: string, files?: Record<string, Uint8Array>) {
  const document = emptyDocumentSnapshot(); document.content.body = body;
  return buildTextpack("Note", { document, markdown: `---\ntextTextId: item-1\n---\n\n${body}`, files });
}
function edit(state: VaultCollaborationState, text: string) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(state.update, "base64"));
    const vector = Y.encodeStateVector(doc);
    const body = documentText(doc, "body"); body.insert(body.length, text);
    return Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
  } finally { doc.destroy(); }
}
function body(state: VaultCollaborationState) {
  const doc = new Y.Doc();
  try { Y.applyUpdate(doc, Buffer.from(state.update, "base64")); return documentText(doc, "body").toString(); }
  finally { doc.destroy(); }
}
describe("durable file collaboration", () => {
  let root: string;
  const workspaceId = "workspace-1", itemId = "item-1", relativePath = "Notes/Shared.textpack";
  const audit = { actorUserId: "user-1", actorType: "human" as const };
  const onReceipt = async () => {};
  const location = () => ({ root, workspaceId, itemId, onReceipt });
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-file-collab-"));
    await writeVaultTextpack({ ...location(), relativePath, operationId: "initial", baseRevision: null, bytes: pack("Hello") });
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const push = (operationId: string, state: VaultCollaborationState, update: string) => pushVaultCollaboration({ ...location(), operationId, epoch: state.epoch, updates: [update], audit });

  it("attests only committed human board moves and replays the original move receipt", async () => {
    const receipts: unknown[] = [];
    const original = (await readVaultCollaboration(location()))!;
    const template = validateTemplateDefinition(boardDesign);
    const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
    document.content.body = "Hello";
    document.content.fields.status = "not-started";
    await writeVaultTextpack({ ...location(), relativePath, operationId: "board-template", baseRevision: original.revision,
      bytes: buildTextpack("Note", { document, template, markdown: "---\ntextTextId: item-1\n---\n\nHello" }) });
    const initial = (await readVaultCollaboration(location()))!;
    const docs = new Y.Doc();
    let moveUpdate: string, nextUpdate: string;
    try {
      Y.applyUpdate(docs, Buffer.from(initial.update, "base64"));
      const before = Y.encodeStateVector(docs);
      const move = { itemId, path: relativePath, template: { id: template.id, version: template.version }, field: "status" };
      applyBoardFieldMove(docs, { ...move, from: "not-started", to: "in-progress" });
      moveUpdate = Buffer.from(Y.encodeStateAsUpdate(docs, before)).toString("base64");
      const after = Y.encodeStateVector(docs);
      docs.getMap("agentOperations").clear();
      applyBoardFieldMove(docs, { ...move, from: "in-progress", to: "done" });
      nextUpdate = Buffer.from(Y.encodeStateAsUpdate(docs, after)).toString("base64");
    } finally { docs.destroy(); }
    const input = { ...location(), operationId: "human-board-move", epoch: initial.epoch, updates: [moveUpdate], audit,
      onReceipt: async (receipt: unknown) => { receipts.push(receipt); } };
    const result = await pushVaultCollaboration(input);
    expect(await pushVaultCollaboration(input)).toEqual(result);
    expect(receipts).toEqual(Array(2).fill(expect.objectContaining({
      actionName: "vault.board.move", boardMoves: [boardMoveStatusDigest("status", "in-progress")], result,
    })));
    const moved = (await readVaultCollaboration(location()))!;
    await pushVaultCollaboration({ ...input, operationId: "human-text-only", updates: [edit(moved, " after move")] });
    expect(receipts.at(-1)).not.toHaveProperty("actionName");
    await pushVaultCollaboration({ ...input, operationId: "agent-move", updates: [nextUpdate],
      audit: { ...audit, actorType: "external_agent" } });
    expect(receipts.at(-1)).not.toHaveProperty("actionName");
  });

  it("persists canonical agent tags with a readable checkpoint and exactly-once retry", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const command = { ...location(), operationId: "agent-tags", expectedRevision: initial.revision,
      mutation: { tags: ["Ideas", "ideas", "#Field  Notes", "FIELD NOTES"] },
      audit: { actorUserId: "agent-1", actorType: "external_agent" as const } };
    const result = await mutateVaultDocument(command);
    expect(await mutateVaultDocument(command)).toEqual(result);
    const state = (await readVaultCollaboration(location()))!;
    expect(state.epoch).toBe(initial.epoch);
    expect(state.seq).toBe(initial.seq + 1);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, Buffer.from(state.update, "base64"));
      expect(documentTags(doc).toArray()).toEqual(["ideas", "field notes"]);
    } finally { doc.destroy(); }
    await push("after-agent-tags", state, edit(state, " after tags"));
    const final = (await readVaultTextpack(location()))!;
    expect(body((await readVaultCollaboration(location()))!)).toBe("Hello after tags");
    expect(JSON.parse(strFromU8(unzipSync(final.bytes)["Note.textbundle/document.json"])).content.tags).toEqual(["ideas", "field notes"]);
  });

  it("atomically joins a binary entry change to a live epoch without replacing concurrent text", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    await push("text-before-binary", initial, edit(initial, " live"));
    const before = (await readVaultCollaboration(location()))!;
    const first = new Uint8Array([1, 2, 3]), replacement = new Uint8Array([8, 7, 6]);
    const add = { ...location(), operationId: "add-binary", entryPath: "assets/data.bin",
      expectedHash: null, expectedLifecycle: null, bytes: first, audit };
    const added = await writeVaultBinaryEntry(add);
    expect(await writeVaultBinaryEntry(add)).toEqual(added);
    const changed = (await readVaultCollaboration(location()))!;
    expect(changed.epoch).toBe(before.epoch);
    expect(changed.seq).toBe(before.seq + 1);
    const replace = { ...add, operationId: "replace-binary", expectedHash: hash(first), bytes: replacement };
    await writeVaultBinaryEntry(replace);
    await expect(writeVaultBinaryEntry({ ...replace, operationId: "stale-binary", bytes: first }))
      .rejects.toBeInstanceOf(VaultBinaryEntryConflictError);
    const after = (await readVaultCollaboration(location()))!;
    await push("text-after-binary", after, edit(after, " again"));
    const final = (await readVaultTextpack(location()))!;
    expect(unzipSync(final.bytes)["Note.textbundle/assets/data.bin"]).toEqual(replacement);
    expect(body((await readVaultCollaboration(location()))!)).toBe("Hello live again");
    await expect(writeVaultBinaryEntry({ ...replace, bytes: new Uint8Array([9]) })).rejects.toThrow(/reused/);
    await deleteVaultTextpack({ ...location(), operationId: "delete-after-binary", basePath: relativePath, baseRevision: final.revision });
    await restoreVaultTextpack({ ...location(), operationId: "restore-after-binary", basePath: relativePath,
      relativePath, baseRevision: final.revision });
    await expect(writeVaultBinaryEntry({ ...replace, operationId: "old-lifecycle-binary", expectedHash: hash(replacement) }))
      .rejects.toBeInstanceOf(VaultBinaryEntryConflictError);
  });

  it("durably recovers across every retained epoch and replays its receipt without duplicating edits", async () => {
    const first = (await readVaultCollaboration(location()))!;
    await push("accepted-lost-ack", first, edit(first, " [accepted]"));
    const accepted = (await readVaultCollaboration(location()))!;
    const offline = new Y.Doc();
    let recoveryUpdate: string;
    try {
      Y.applyUpdate(offline, Buffer.from(accepted.update, "base64"));
      Y.applyUpdate(offline, Buffer.from(edit(accepted, " [offline]"), "base64"));
      recoveryUpdate = Buffer.from(Y.encodeStateAsUpdate(offline)).toString("base64");
    } finally { offline.destroy(); }
    let state = accepted;
    for (let n = 0; n < 2; n++) {
      await writeVaultTextpack({ ...location(), relativePath, operationId: `epoch-replace-${n}`,
        baseRevision: state.revision, bytes: pack(body(state) + ` [remote-${n}]`, { "opaque.bin": new Uint8Array([n]) }) });
      state = (await readVaultCollaboration(location()))!;
    }
    expect(state.epoch).toBe(first.epoch + 2);
    const events: unknown[] = [];
    const input = { ...location(), operationId: "recover-offline", epoch: first.epoch, recoveryUpdate, audit,
      onReceipt: async (receipt: unknown) => { events.push(receipt); } };
    const result = await pushVaultCollaboration(input);
    expect(result.status).toBe("written");
    const recovered = (await readVaultCollaboration(location()))!;
    for (const marker of ["[accepted]", "[offline]", "[remote-0]", "[remote-1]"]) expect(body(recovered).split(marker)).toHaveLength(2);
    expect(recovered.epoch).toBe(state.epoch);
    expect(events).toContainEqual(expect.objectContaining({ operationId: input.operationId, ...audit }));
    await push("later-human-edit", recovered, edit(recovered, " [later]"));
    expect(await pushVaultCollaboration(input)).toEqual(result);
    await expect(pushVaultCollaboration({ ...input, beforeCommit: async () => { throw Error("Revoked after commit"); } })).rejects.toThrow("Revoked after commit");
    expect(body((await readVaultCollaboration(location()))!)).toContain("[later]");
    expect(body((await readVaultCollaboration(location()))!).split("[offline]")).toHaveLength(2);
    await expect(pushVaultCollaboration({ ...input, recoveryUpdate: "AAA=" })).rejects.toThrow(/reused/);
    const saved = (await readVaultTextpack(location()))!;
    expect(unzipSync(saved.bytes)["Note.textbundle/opaque.bin"]).toEqual(new Uint8Array([1]));
  });

  it("replays a durable collaboration receipt when the response is lost after commit", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const operationId = "commit-before-ack", update = edit(initial, " committed");
    let loseFirstReceipt = true;
    const delivered: unknown[] = [];
    const input = { ...location(), operationId, epoch: initial.epoch, updates: [update], audit,
      onReceipt: async (receipt: unknown) => {
        if (loseFirstReceipt) { loseFirstReceipt = false; throw new Error("response lost after durable commit"); }
        delivered.push(receipt);
      } };
    await expect(pushVaultCollaboration(input)).rejects.toThrow("response lost after durable commit");
    const committed = (await readVaultCollaboration(location()))!;
    expect(body(committed)).toBe("Hello committed");
    const replay = await pushVaultCollaboration(input);
    const reopened = (await readVaultCollaboration(location()))!;
    expect(replay).toMatchObject({ status: "written", revision: committed.revision });
    expect(reopened.seq).toBe(committed.seq);
    expect(body(reopened)).toBe("Hello committed");
    expect(delivered).toContainEqual(expect.objectContaining({ operationId, ...audit }));
  });

  it("rechecks recovery authorization and refuses to skip a deleted intermediate epoch", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const pending = new Y.Doc(); let recoveryUpdate: string;
    try { Y.applyUpdate(pending, Buffer.from(initial.update, "base64")); Y.applyUpdate(pending, Buffer.from(edit(initial, " pending"), "base64")); recoveryUpdate = Buffer.from(Y.encodeStateAsUpdate(pending)).toString("base64"); }
    finally { pending.destroy(); }
    await writeVaultTextpack({ ...location(), relativePath, operationId: "recovery-epoch", baseRevision: initial.revision,
      bytes: pack("Hello remote", { "opaque.bin": new Uint8Array([1]) }) });
    const current = (await readVaultCollaboration(location()))!;
    const input = { ...location(), operationId: "recover-denied", epoch: initial.epoch, recoveryUpdate, audit };
    await expect(pushVaultCollaboration({ ...input, beforeCommit: async () => { throw Error("Revoked"); } })).rejects.toThrow("Revoked");
    expect((await readVaultTextpack(location()))!.revision).toBe(current.revision);
    await deleteVaultTextpack({ ...location(), operationId: "delete-before-recovery", basePath: relativePath, baseRevision: current.revision });
    await restoreVaultTextpack({ ...location(), operationId: "restore-before-recovery", basePath: relativePath, relativePath, baseRevision: current.revision });
    const restored = (await readVaultTextpack(location()))!;
    await expect(pushVaultCollaboration(input)).rejects.toMatchObject({ code: "recovery_lifecycle" });
    expect((await readVaultTextpack(location()))!.revision).toBe(restored.revision);
  });

  it("preserves files when an older installation has no retained binary epoch", async () => {
    const original = (await readVaultCollaboration(location()))!;
    await writeVaultTextpack({ ...location(), relativePath, operationId: "legacy-reset", baseRevision: original.revision, bytes: pack("Changed") });
    const current = (await readVaultCollaboration(location()))!;
    await fs.rm(path.join(root, workspaceId, ".texttext/collaboration", `${itemId}.epochs`, `${original.epoch}.json`));
    await expect(pushVaultCollaboration({ ...location(), operationId: "legacy-recover", epoch: original.epoch, recoveryUpdate: original.update, audit }))
      .rejects.toBeInstanceOf(VaultCollaborationRecoveryError);
    expect((await readVaultTextpack(location()))!.revision).toBe(current.revision);
  });

  it("keeps pending human edits through template definition additions, changes and removal", async () => {
    let state = (await readVaultCollaboration(location()))!;
    const builtin = getBuiltinTemplate("texttext.note", 1)!;
    for (const [index, template] of [builtin, { ...builtin, name: "My notes" }, undefined].entries()) {
      const pending = edit(state, ` human-template-${index}`);
      const document = emptyDocumentSnapshot(); document.content.body = body(state);
      const templateAuthoringSource = template ? authoringSourceFor(normalizeItemTypeBlueprint({ name: template.name, fields: [], collection: { layout: "list" } })) : undefined;
      const bytes = buildTextpack("Note", { document, markdown: `---\ntextTextId: item-1\n---\n\n${body(state)}`, template, templateAuthoringSource });
      await writeVaultTextpack({ ...location(), relativePath, operationId: `template-${index}`,
        baseRevision: state.revision, bytes, liveReconcile: true });
      expect((await readVaultCollaboration(location()))!.epoch).toBe(state.epoch);
      await push(`pending-template-${index}`, state, pending);
      state = (await readVaultCollaboration(location()))!;
      expect(body(state)).toContain(`human-template-${index}`);
      const entries = unzipSync((await readVaultTextpack(location()))!.bytes);
      expect(entries["Note.textbundle/template.json"]).toEqual(unzipSync(bytes)["Note.textbundle/template.json"]);
      expect(entries["Note.textbundle/template-source.json"]).toEqual(unzipSync(bytes)["Note.textbundle/template-source.json"]);
    }
  });

  it("keeps pending text when a verified file switches to an embedded custom template", async () => {
    const state = (await readVaultCollaboration(location()))!;
    const pending = edit(state, " human during template switch");
    const template = { ...getBuiltinTemplate("texttext.note", 1)!, id: "local.custom-note", name: "Custom note" };
    const document = emptyDocumentSnapshot({ id: template.id, version: template.version }); document.content.body = "Hello";
    await writeVaultTextpack({ ...location(), relativePath, operationId: "switch-template",
      baseRevision: state.revision, bytes: buildTextpack("Note", { document, markdown: "---\ntextTextId: item-1\n---\n\nHello", template }), liveReconcile: true });
    expect((await readVaultCollaboration(location()))!.epoch).toBe(state.epoch);
    await push("pending-switch", state, pending);
    const stored = unzipSync((await readVaultTextpack(location()))!.bytes);
    expect(JSON.parse(strFromU8(stored["Note.textbundle/document.json"])).presentation.template.id).toBe(template.id);
    expect(body((await readVaultCollaboration(location()))!)).toContain("human during template switch");
  });

  it("keeps the epoch when CLI retry receipts arrive during shared editing", async () => {
    const receiptPath = "net.texttext.mutations/" + "a".repeat(64) + ".json";
    const receipt = new TextEncoder().encode(JSON.stringify({ fingerprint: "b".repeat(64) }));
    const state = (await readVaultCollaboration(location()))!;
    const pending = edit(state, " shared edit");
    await writeVaultTextpack({ ...location(), relativePath, operationId: "add-local-receipt",
      baseRevision: state.revision, bytes: pack("Hello CLI", { [receiptPath]: receipt }), liveReconcile: true });
    expect((await readVaultCollaboration(location()))!.epoch).toBe(state.epoch);
    await push("shared-after-receipt", state, pending);
    const merged = body((await readVaultCollaboration(location()))!);
    expect(merged).toContain("CLI"); expect(merged).toContain("shared edit");
    const shared = (await readVaultTextpack(location()))!;
    expect(unzipSync(shared.bytes)["Note.textbundle/" + receiptPath]).toEqual(receipt);
    await mutateVaultDocument({ ...location(), operationId: "agent-after-receipt",
      expectedRevision: shared.revision, mutation: { appendBody: "Agent edit" },
      audit: { actorUserId: "agent-1", actorType: "external_agent" } });
    const saved = (await readVaultTextpack(location()))!;
    expect(unzipSync(saved.bytes)["Note.textbundle/" + receiptPath]).toEqual(receipt);
    expect(strFromU8(unzipSync(saved.bytes)["Note.textbundle/text.md"])).toContain("Agent edit");
  });

  it("does not treat malformed CLI metadata as a valid retry receipt", async () => {
    const state = (await readVaultCollaboration(location()))!;
    const receiptPath = "net.texttext.mutations/" + "a".repeat(64) + ".json";
    await writeVaultTextpack({ ...location(), relativePath, operationId: "malformed-receipt",
      baseRevision: state.revision, bytes: pack("Hello", { [receiptPath]: new TextEncoder().encode('{"fingerprint":"invalid"}') }), liveReconcile: true });
    expect((await readVaultCollaboration(location()))!.epoch).toBe(state.epoch + 1);
  });

  it("preserves the actual Markdown path across edits and renames", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    await push("path-edit", initial, edit(initial, " edited"));
    const saved = (await readVaultTextpack(location()))!;
    expect(strFromU8(unzipSync(saved.bytes)["Note.textbundle/text.md"])).toContain(`slug: "${relativePath}"`);
    await moveVaultTextpack({ ...location(), operationId: "path-move", basePath: relativePath,
      baseRevision: saved.revision, relativePath: "Notes/Renamed.textpack" });
    const moved = (await readVaultCollaboration(location()))!;
    await push("renamed-edit", moved, edit(moved, " again"));
    const renamed = (await readVaultTextpack(location()))!;
    expect(strFromU8(unzipSync(renamed.bytes)["Note.textbundle/text.md"])).toContain('slug: "Notes/Renamed.textpack"');
  });

  it("waits quietly, wakes for a committed edit, and closes an aborted wait", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const checkpoint = path.join(root, workspaceId, ".texttext/collaboration", `${itemId}.json`);
    const before = await fs.stat(checkpoint);
    const idle = await waitVaultCollaboration({ ...location(), epoch: initial.epoch, seq: initial.seq, waitMs: 40 });
    expect(idle).toEqual(initial);
    expect((await fs.stat(checkpoint)).mtimeMs).toBe(before.mtimeMs);
    const waiting = waitVaultCollaboration({ ...location(), epoch: initial.epoch, seq: initial.seq, waitMs: 25000 });
    await push("wake", initial, edit(initial, " changed"));
    expect((await waiting)?.seq).toBe(initial.seq + 1);
    const abort = new AbortController();
    const current = (await readVaultCollaboration(location()))!;
    const canceled = waitVaultCollaboration({ ...location(), epoch: current.epoch, seq: current.seq, waitMs: 25000, signal: abort.signal });
    abort.abort();
    expect(await canceled).toEqual(current);
  });

  it("ignores unrelated workspace notifications until the collaboration cursor changes", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const abort = new AbortController();
    const waiting = waitVaultCollaboration({ ...location(), epoch: initial.epoch, seq: initial.seq, waitMs: 2_000, signal: abort.signal });
    try {
      await new Promise(resolve => setTimeout(resolve, 25));
      await fs.writeFile(path.join(root, workspaceId, "unrelated.txt"), "not a checkpoint");
      const early = await Promise.race([
        waiting.then(() => "woke" as const),
        new Promise<"still-waiting">(resolve => setTimeout(() => resolve("still-waiting"), 50)),
      ]);
      expect(early).toBe("still-waiting");

      await push("wake-after-commit", initial, edit(initial, " committed"));
      expect((await waiting)?.seq).toBe(initial.seq + 1);
    } finally {
      abort.abort();
    }
  });

  it.each(["revoke", "abort"])("rejects a queued writer after %s while waiting on the workspace lock", async (reason) => {
    const initial = (await readVaultCollaboration(location()))!;
    let entered!: () => void, release!: () => void;
    const holding = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const first = pushVaultCollaboration({ ...location(), operationId: "held", epoch: initial.epoch,
      updates: [edit(initial, " committed")], audit, onReceipt: async () => { entered(); await gate; } });
    await holding;
    let allowed = true;
    const abort = new AbortController();
    const second = pushVaultCollaboration({ ...location(), operationId: "queued", epoch: initial.epoch,
      updates: [edit(initial, " forbidden")], audit, signal: abort.signal,
      beforeCommit: async () => { if (!allowed) throw new Error("Permission revoked"); } });
    const outcome = second.then(() => null, error => error as Error);
    try {
      const deadline = Date.now() + 2000;
      while ((await fs.readdir(path.join(root, workspaceId, ".texttext/locks"))).length < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      expect((await fs.readdir(path.join(root, workspaceId, ".texttext/locks"))).length).toBe(2);
      allowed = false;
      if (reason === "abort") abort.abort();
    } finally { release(); }
    await first;
    expect((await outcome)?.message).toMatch(reason === "abort" ? /abort/i : /revoked/);
    expect(body((await readVaultCollaboration(location()))!)).toBe("Hello committed");
  });

  it("serializes concurrent clients, replays each operation once, and follows a rename", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const a = edit(initial, " Alice"), b = edit(initial, " Bob");
    const results = await Promise.all([push("alice", initial, a), push("bob", initial, b)]);
    const merged = (await readVaultCollaboration(location()))!;
    expect(body(merged)).toContain("Alice"); expect(body(merged)).toContain("Bob"); expect(merged.seq).toBe(2);
    expect(await push("alice", initial, a)).toEqual(results[0]);
    expect(await readVaultCollaboration(location())).toEqual(merged);
    await expect(push("alice", initial, b)).rejects.toThrow("reused");
    await moveVaultTextpack({ ...location(), operationId: "move", basePath: relativePath, baseRevision: merged.revision, relativePath: "Moved.textpack" });
    const moved = (await readVaultCollaboration(location()))!;
    expect(moved).toEqual({ ...merged, relativePath: "Moved.textpack" });
    await push("after-move", moved, edit(moved, " moved"));
    expect((await readVaultTextpack(location()))?.relativePath).toBe("Moved.textpack");
  });

  it("projects a verified local file edit into live Yjs without dropping a concurrent editor", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const pendingHuman = edit(initial, " human");
    // A filesystem agent may rewrite text.md without touching document.json.
    const structured = emptyDocumentSnapshot(); structured.content.body = "Hello";
    const fileEdit = buildTextpack("Note", { document: structured,
      markdown: "---\ntextTextId: item-1\n---\n\nHello agent" });
    const written = await writeVaultTextpack({ ...location(), relativePath, operationId: "local-file-edit",
      baseRevision: initial.revision, bytes: fileEdit, liveReconcile: true });
    expect(written.status).toBe("written");
    const projected = (await readVaultCollaboration(location()))!;
    expect(projected.epoch).toBe(initial.epoch);
    expect(projected.seq).toBe(initial.seq + 1);
    expect(body(projected)).toBe("Hello agent");
    await push("human-after-file", initial, pendingHuman);
    const merged = (await readVaultCollaboration(location()))!;
    expect(body(merged)).toContain("agent");
    expect(body(merged)).toContain("human");
    expect((await readVaultTextpack(location()))?.revision).toBe(merged.revision);
  });

  it("keeps live text identities when a verified file edit adds, replaces or removes attachments", async () => {
    let initial = (await readVaultCollaboration(location()))!;
    const cases: Record<string, Uint8Array>[] = [
      { "assets/opaque.bin": new Uint8Array([1, 2, 3]) },
      { "assets/opaque.bin": new Uint8Array([4, 5, 6]), "assets/second.bin": new Uint8Array([7]) },
      {},
    ];
    for (const [index, files] of cases.entries()) {
      const pending = edit(initial, ` human-${index}`);
      const changed = pack(body(initial), files);
      const written = await writeVaultTextpack({ ...location(), relativePath, operationId: `attachment-${index}`,
        baseRevision: initial.revision, bytes: changed, liveReconcile: true });
      expect(written.status).toBe("written");
      const observed = (await readVaultCollaboration(location()))!;
      expect(observed.epoch).toBe(initial.epoch);
      await push(`human-after-attachment-${index}`, initial, pending);
      initial = (await readVaultCollaboration(location()))!;
      expect(body(initial)).toContain(`human-${index}`);
      const stored = (await readVaultTextpack(location()))!;
      const entries = unzipSync(stored.bytes);
      const assets = Object.fromEntries(Object.entries(entries).filter(([name]) => name.includes("/assets/"))
        .map(([name, bytes]) => [name.slice(name.indexOf("assets/")), bytes]));
      expect(assets).toEqual(files);
    }
  });

  it("still fences unrelated opaque pack metadata changes", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const changed = pack("Hello", { "opaque.bin": new Uint8Array([1, 2, 3]) });
    await writeVaultTextpack({ ...location(), relativePath, operationId: "opaque-metadata-edit",
      baseRevision: initial.revision, bytes: changed, liveReconcile: true });
    const reopened = (await readVaultCollaboration(location()))!;
    expect(reopened.epoch).toBe(initial.epoch + 1);
    await expect(push("stale-after-metadata", initial, edit(initial, " stale")))
      .rejects.toBeInstanceOf(VaultCollaborationEpochError);
    const retained = JSON.parse(await fs.readFile(path.join(root, workspaceId, ".texttext/collaboration", `${itemId}.epochs`, `${initial.epoch}.json`), "utf8"));
    expect(retained).toEqual({ version: 1, deleted: false, state: {
      epoch: initial.epoch, seq: initial.seq, revision: initial.revision, update: initial.update,
    } });
  });

  it("retains accepted CRDT identities before raw replacement and never downgrades a deletion barrier", async () => {
    const original = (await readVaultCollaboration(location()))!;
    // Simulate a crash after archive persistence but before invalidation. The
    // live epoch can still accept work if the external replacement was undone.
    const archiveFolder = path.join(root, workspaceId, ".texttext/collaboration", `${itemId}.epochs`);
    await fs.mkdir(archiveFolder);
    await fs.writeFile(path.join(archiveFolder, `${original.epoch}.json`), JSON.stringify({ version: 1, deleted: false,
      state: { epoch: original.epoch, seq: original.seq, revision: original.revision, update: original.update } }));
    await push("accepted-before-reset", original, edit(original, " accepted"));
    const accepted = (await readVaultCollaboration(location()))!;
    const changed = pack("External replacement");
    await fs.writeFile(path.join(root, workspaceId, relativePath), changed);
    await readVaultTextpack(location()); // invalidates, without opening the next epoch
    const archive = path.join(root, workspaceId, ".texttext/collaboration", `${itemId}.epochs`, `${accepted.epoch}.json`);
    const retained = JSON.parse(await fs.readFile(archive, "utf8"));
    expect(retained.state.update).toBe(accepted.update);
    expect(retained.state.revision).toBe(accepted.revision);
    await deleteVaultTextpack({ ...location(), operationId: "delete-invalidated", basePath: relativePath, baseRevision: hash(changed) });
    expect(JSON.parse(await fs.readFile(archive, "utf8")).deleted).toBe(true);
    await readVaultTextpack(location());
    expect(JSON.parse(await fs.readFile(archive, "utf8")).deleted).toBe(true);
  });

  it("projects a raw Markdown-only file edit observed through the cached listing", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const pendingHuman = edit(initial, " human");
    const structured = emptyDocumentSnapshot(); structured.content.body = "Hello";
    await fs.writeFile(path.join(root, workspaceId, relativePath), buildTextpack("Note", {
      document: structured, markdown: "---\ntextTextId: item-1\n---\n\nHello agent",
    }));
    await listVaultTextpacks(location());
    const projected = (await readVaultCollaboration(location()))!;
    expect(projected.epoch).toBe(initial.epoch);
    expect(projected.seq).toBe(initial.seq + 1);
    expect(body(projected)).toBe("Hello agent");
    await push("human-after-raw-file", initial, pendingHuman);
    const merged = (await readVaultCollaboration(location()))!;
    expect(body(merged)).toContain("agent");
    expect(body(merged)).toContain("human");
  });

  it("orders an observed body against accepted edits, retains history and deduplicates only the same observation", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    await push("independent-write", initial, edit(initial, " independent."));
    const displaced = (await readVaultCollaboration(location()))!;
    const replacement = { ...location(), audit, epoch: initial.epoch, externalPath: relativePath,
      externalBody: "Exact replacement.", operationId: "observe-one" };
    const written = await pushVaultCollaboration(replacement);
    const accepted = (await readVaultCollaboration(location()))!;
    expect(accepted.seq).toBe(displaced.seq + 1);
    expect(body(accepted)).toBe("Exact replacement.");
    const { entries } = await listVaultRecovery({ ...location(), path: relativePath });
    const prior = entries.find(entry => entry.hash === displaced.revision)!;
    const recovered = await readVaultRecovery({ ...location(), id: prior.id });
    expect(JSON.parse(strFromU8(unzipSync(recovered.bytes)["Note.textbundle/document.json"])).content.body).toBe("Hello independent.");

    await push("later-edit", accepted, edit(accepted, " Later."));
    expect(await pushVaultCollaboration(replacement)).toEqual(written);
    const latest = (await readVaultCollaboration(location()))!;
    expect(body(latest)).toBe("Exact replacement. Later.");
    await pushVaultCollaboration({ ...replacement, operationId: "observe-another-save" });
    expect(body((await readVaultCollaboration(location()))!)).toBe("Exact replacement.");
    await expect(pushVaultCollaboration({ ...replacement, operationId: "stale-path", externalPath: "Moved.textpack" }))
      .rejects.toBeInstanceOf(VaultCollaborationRecoveryError);
  });

  it("keeps a replacement out of recovery replay if write authority is revoked during staging", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    let checks = 0;
    await expect(pushVaultCollaboration({ ...location(), audit, epoch: initial.epoch, externalPath: relativePath,
      externalBody: "Must not publish.", operationId: "revoked-replacement", beforeCommit: async () => {
        if (++checks === 2) throw new Error("Access revoked");
      } })).rejects.toThrow("Access revoked");
    expect(checks).toBe(2);
    expect(await readVaultCollaboration(location())).toEqual(initial);
    await expect(fs.stat(path.join(root, workspaceId, ".texttext/pending/revoked-replacement")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("orders a raw TextPack replacement once and keeps the displaced shared text recoverable", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    await push("stream-before-replacement", initial, edit(initial, " accepted stream"));
    const displaced = (await readVaultCollaboration(location()))!;
    const pending = edit(displaced, " old live session");

    const replacement = pack("Direct replacement");
    await fs.writeFile(path.join(root, workspaceId, relativePath), replacement);
    await expect(push("outside-replaced-epoch", displaced, pending)).rejects.toBeInstanceOf(VaultCollaborationEpochError);
    const imported = (await readVaultCollaboration(location()))!;
    expect(imported.epoch).toBe(displaced.epoch + 1);
    expect(body(imported)).toBe("Direct replacement");
    await listVaultTextpacks(location());
    expect(await readVaultCollaboration(location())).toEqual(imported);

    await push("stream-after-replacement", imported, edit(imported, " subsequent stream"));
    const reopened = (await readVaultCollaboration(location()))!;
    expect(reopened.epoch).toBe(imported.epoch);
    expect(reopened.seq).toBe(imported.seq + 1);
    expect(body(reopened)).toBe("Direct replacement subsequent stream");
    expect(await readVaultCollaboration(location())).toEqual(reopened);

    const { entries } = await listVaultRecovery({ ...location(), path: relativePath });
    const prior = entries.find(entry => entry.kind === "revision" && entry.hash === displaced.revision);
    expect(prior).toBeDefined();
    const recovered = await readVaultRecovery({ ...location(), id: prior!.id });
    expect(JSON.parse(strFromU8(unzipSync(recovered.bytes)["Note.textbundle/document.json"])).content.body)
      .toBe("Hello accepted stream");
    expect(await readVaultCollaboration(location())).toEqual(reopened);
  });

  it("fences raw file changes and ordinary writes even after original bytes are restored", async () => {
    const initial = (await readVaultCollaboration(location()))!, pending = edit(initial, " pending");
    const original = (await readVaultTextpack(location()))!.bytes;
    const external = pack("External edit");
    await fs.writeFile(path.join(root, workspaceId, relativePath), external);
    await expect(push("stale", initial, pending)).rejects.toBeInstanceOf(VaultCollaborationEpochError);
    const refreshed = (await readVaultCollaboration(location()))!;
    expect(refreshed.epoch).toBe(initial.epoch + 1); expect(body(refreshed)).toBe("External edit");
    await writeVaultTextpack({ ...location(), relativePath, operationId: "restore", baseRevision: hash(external), bytes: original });
    await expect(push("stale-again", initial, pending)).rejects.toBeInstanceOf(VaultCollaborationEpochError);
    const reset = (await readVaultCollaboration(location()))!;
    const changed = pack("Intermediate");
    await writeVaultTextpack({ ...location(), relativePath, operationId: "change", baseRevision: hash(original), bytes: changed });
    await writeVaultTextpack({ ...location(), relativePath, operationId: "undo-change", baseRevision: hash(changed), bytes: original });
    await expect(push("aba", reset, edit(reset, " obsolete"))).rejects.toBeInstanceOf(VaultCollaborationEpochError);
    expect((await readVaultTextpack(location()))!.bytes).toEqual(Buffer.from(original));
  });

  it.each(["list", "read"])("fences observed raw edit-and-revert through %s", async (observer) => {
    const initial = (await readVaultCollaboration(location()))!;
    const original = (await readVaultTextpack(location()))!.bytes;
    await fs.writeFile(path.join(root, workspaceId, relativePath), pack("Observed change"));
    if (observer === "list") await listVaultTextpacks(location());
    else await readVaultTextpack(location());
    await fs.writeFile(path.join(root, workspaceId, relativePath), original);
    await expect(push("observed-aba", initial, edit(initial, " stale"))).rejects.toBeInstanceOf(VaultCollaborationEpochError);
  });

  it("fails closed on a corrupt persisted collaboration checkpoint", async () => {
    const initial = (await readVaultCollaboration(location()))!;
    const file = path.join(root, workspaceId, ".texttext/collaboration", `${itemId}.json`);
    for (const corrupted of [{ ...initial, seq: -1 }, { ...initial, update: "bad" }]) {
      await fs.writeFile(file, JSON.stringify(corrupted));
      await expect(readVaultCollaboration(location())).rejects.toThrow();
    }
  });

  it("never resurrects a deleted file and rejects unaudited changes", async () => {
    const state = (await readVaultCollaboration(location()))!, update = edit(state, " pending");
    await expect(pushVaultCollaboration({ ...location(), onReceipt: undefined, operationId: "no-audit", epoch: state.epoch, updates: [update], audit })).rejects.toThrow("audit sink");
    await deleteVaultTextpack({ ...location(), operationId: "delete", basePath: relativePath, baseRevision: state.revision });
    expect(await readVaultCollaboration(location())).toBeNull();
    await expect(push("late", state, update)).rejects.toThrow("missing or deleted");
    expect(await readVaultTextpack(location())).toBeNull();
  });

  it.each([false, true])("recovers checkpoint and pack from a durable intent (pack already written: %s)", async (written) => {
    const state = (await readVaultCollaboration(location()))!, update = edit(state, " recovered");
    const bytes = (await readVaultTextpack(location()))!.bytes;
    const next = applyVaultCollaboration(state, bytes, [update]);
    const operationId = "interrupted", updates = [update];
    const pending = path.join(root, workspaceId, ".texttext/pending", operationId);
    await fs.mkdir(pending);
    await fs.writeFile(path.join(pending, "payload.textpack"), next.bytes);
    await fs.writeFile(path.join(pending, "intent.json"), JSON.stringify({ itemId, operationId, relativePath,
      baseRevision: state.revision, revision: next.state.revision, workspaceId, audit, collaboration: next.state,
      requestHash: hash(JSON.stringify(["collaboration", itemId, state.epoch, updates, audit])) }));
    if (written) await fs.writeFile(path.join(root, workspaceId, relativePath), next.bytes);
    const recovered = (await readVaultCollaboration(location()))!;
    expect(recovered).toEqual({ ...next.state, relativePath, presentation: { templateJSON: null, templateAuthoringSourceJSON: null } });
    expect((await readVaultTextpack(location()))!.bytes).toEqual(Buffer.from(next.bytes));
    await push(operationId, state, update);
    expect(await readVaultCollaboration(location())).toEqual(recovered);
    expect(await fs.readdir(path.dirname(pending))).toEqual([]);
  });

  it("survives a killed writer and replays its unacknowledged operation exactly once", async () => {
    const state = (await readVaultCollaboration(location()))!, update = edit(state, " survived");
    const payloadFile = path.join(root, "request.json");
    await fs.writeFile(payloadFile, JSON.stringify({ workspaceId, itemId, operationId: "killed-writer", epoch: state.epoch, updates: [update], audit }));
    const child = fork(path.resolve("scripts/fixtures/sync-crash-worker.ts"), [root, payloadFile], {
      execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let errors = "";
    child.stderr?.on("data", chunk => { errors = (errors + chunk).slice(-2000); });
    try {
      const committed = await Promise.race([
        once(child, "message").then(([value]) => value),
        once(child, "exit").then(() => { throw new Error(`Writer exited before commit: ${errors}`); }),
      ]);
      expect(committed).toBe("committed-before-acknowledgement");
      const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
      const recovered = (await readVaultCollaboration(location()))!;
      expect(body(recovered)).toBe("Hello survived");
      await push("killed-writer", state, update);
      expect(await readVaultCollaboration(location())).toEqual(recovered);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }, 15_000);

  it("keeps the committed checkpoint through audit outage without applying updates twice", async () => {
    const state = (await readVaultCollaboration(location()))!, update = edit(state, " audit");
    await expect(pushVaultCollaboration({ ...location(), operationId: "audited", epoch: state.epoch, updates: [update], audit,
      onReceipt: async () => { throw new Error("audit unavailable"); } })).rejects.toThrow("audit unavailable");
    const recovered = (await readVaultCollaboration(location()))!;
    expect(recovered.seq).toBe(1); expect(body(recovered)).toBe("Hello audit");
    await push("audited", state, update);
    expect(await readVaultCollaboration(location())).toEqual(recovered);
  });
});
