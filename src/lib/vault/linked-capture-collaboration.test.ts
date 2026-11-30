import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as Y from "yjs";
import { applyDocumentSnapshot, documentSnapshotFromYDoc, documentText } from "@/lib/collab/document";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { readDocument, writePayload } from "@/local-vault/model";
import { encodePack, openPack } from "@/local-vault/pack";
import { applyLinkedPageCapture } from "./article-capture";
import { pushVaultCollaboration, readVaultCollaboration, readVaultTextpack, waitVaultCollaboration, writeVaultTextpack } from "./server-store";

const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

const itemId = "ordinary-capture-note", workspaceId = "capture-workspace", relativePath = "Ordinary note.textpack";
const sourceURL = "https://example.test/captured-page";
const body = `Preserve the original introduction.\n\n[Other link](https://example.test/other) and [chosen link](${sourceURL}).`;
const selected = { sourceURL, markdown: "# Publisher excerpt\n\n" + "Published source text. ".repeat(400), capturedAt: "2026-11-30T04:04:00.000Z" };
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const encoded = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const audit = { actorUserId: "test-editor", actorType: "human" as const };
const onReceipt = async () => {};

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "texttext-capture-collab-"));
  roots.push(root);
  const document = emptyDocumentSnapshot({ id: "texttext.note", version: 2 });
  document.content.title = "Ordinary note";
  document.content.body = body;
  const markdown = `---\ntextTextId: ${itemId}\ntitle: "Ordinary note"\n---\n\n${body}`;
  const bytes = buildTextpack("Ordinary note", { document, markdown, files: { "assets/opaque.bin": Uint8Array.of(1, 13, 255) } });
  const location = { root, workspaceId, itemId };
  await writeVaultTextpack({ ...location, operationId: "create", baseRevision: null, relativePath, bytes });
  const baseline = (await readVaultCollaboration(location))!;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(baseline.update, "base64"));
  const before = documentSnapshotFromYDoc(doc), vector = Y.encodeStateVector(doc);
  const captured = applyLinkedPageCapture(before, before, selected).document;
  applyDocumentSnapshot(doc, captured, "linked-page-capture");
  return { root, bytes, location, baseline, doc, captured, update: encoded(Y.encodeStateAsUpdate(doc, vector)) };
}

it("an open waiting read can reopen a newly captured source with the same authored prose and epoch", async () => {
  const f = await fixture();
  try {
    const watching = waitVaultCollaboration({ ...f.location, epoch: f.baseline.epoch, seq: f.baseline.seq, waitMs: 1500 });
    const saved = await pushVaultCollaboration({ ...f.location, operationId: "capture", epoch: f.baseline.epoch, updates: [f.update], audit, onReceipt });
    expect(saved.status).toBe("written");
    const after = (await watching)!;
    expect(after).toMatchObject({ revision: saved.revision, epoch: f.baseline.epoch, seq: f.baseline.seq + 1 });
    expect((await readVaultCollaboration(f.location))?.update).toBe(after.update);
    const pack = (await readVaultTextpack(f.location))!;
    const snapshot = readDocument(openPack(pack.bytes, relativePath, pack.revision).file);
    expect(snapshot.content.body).toBe(body);
    expect(snapshot.content.fields).toMatchObject({ sourceUrl: sourceURL, sourceLabel: sourceURL, links: [{ label: sourceURL, href: sourceURL }], capturedSourceBody: selected.markdown });
  } finally { f.doc.destroy(); }
});

it("repairs a saved legacy singleton checkpoint in the same epoch without rewriting the archive", async () => {
  const f = await fixture();
  try {
    const oldPack = openPack(f.bytes, relativePath, f.baseline.revision);
    const legacy = encodePack(oldPack, writePayload(oldPack.file, f.captured));
    const revision = hash(legacy);
    const checkpointPath = path.join(f.root, workspaceId, ".texttext", "collaboration", itemId + ".json");
    const physical = path.join(f.root, workspaceId, relativePath);
    await writeFile(physical, legacy);
    const vector = Y.encodeStateVector(f.doc);
    const legacyState = { epoch: f.baseline.epoch, seq: 1, revision, update: encoded(Y.encodeStateAsUpdate(f.doc)) };
    await writeFile(checkpointPath, JSON.stringify(legacyState));
    const restored = (await readVaultCollaboration(f.location))!;
    expect(restored).toMatchObject({ revision, epoch: legacyState.epoch, seq: 2 });
    expect(await readFile(physical)).toEqual(Buffer.from(legacy));
    expect(JSON.parse(await readFile(checkpointPath, "utf8"))).toMatchObject({ revision, seq: 2 });
    expect((await readVaultCollaboration(f.location))?.seq).toBe(2);
    const repairedDoc = new Y.Doc();
    Y.applyUpdate(repairedDoc, Buffer.from(restored.update, "base64"));
    const repairedVector = Y.decodeStateVector(Y.encodeStateVector(repairedDoc));
    for (const [client, clock] of Y.decodeStateVector(vector)) expect(repairedVector.get(client)).toBeGreaterThanOrEqual(clock);
    repairedDoc.destroy();

    // An existing writer can still submit a causal update from the original snapshot.
    documentText(f.doc, "body").insert(body.length, " An independent edit survives.");
    const edit = await pushVaultCollaboration({ ...f.location, operationId: "continue-edit", epoch: legacyState.epoch,
      updates: [encoded(Y.encodeStateAsUpdate(f.doc, vector))], audit, onReceipt });
    expect(edit.status).toBe("written");
    const edited = (await readVaultTextpack(f.location))!;
    expect(readDocument(openPack(edited.bytes, relativePath, edited.revision).file).content.body).toBe(body + " An independent edit survives.");
  } finally { f.doc.destroy(); }
});

it("refuses a checkpoint with a genuine authored mismatch besides projected source fields", async () => {
  const f = await fixture();
  try {
    const oldPack = openPack(f.bytes, relativePath, f.baseline.revision);
    const different = { ...f.captured, content: { ...f.captured.content, body: "A distinct authored edit." } };
    const bytes = encodePack(oldPack, writePayload(oldPack.file, different));
    const revision = hash(bytes);
    const checkpointPath = path.join(f.root, workspaceId, ".texttext", "collaboration", itemId + ".json");
    const physical = path.join(f.root, workspaceId, relativePath);
    await writeFile(physical, bytes);
    const json = JSON.stringify({ epoch: f.baseline.epoch, seq: 1, revision, update: encoded(Y.encodeStateAsUpdate(f.doc)) });
    await writeFile(checkpointPath, json);
    await expect(readVaultCollaboration(f.location)).rejects.toThrow("Invalid or incomplete file collaboration state");
    expect(await readFile(physical)).toEqual(Buffer.from(bytes));
    expect(await readFile(checkpointPath, "utf8")).toBe(json);
  } finally { f.doc.destroy(); }
});
