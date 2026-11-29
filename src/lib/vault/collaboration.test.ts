import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { getBuiltinTemplate } from "@/lib/presentation/templates";
import { documentText, documentFields, documentTheme, documentPresentation, documentTags, documentSnapshotFromYDoc } from "@/lib/collab/document";
import { applyBoardFieldMove } from "@/local-vault/board-move";
import { openPack } from "@/local-vault/pack";
import { readDocument } from "@/local-vault/model";
import { seedVaultCollaboration, applyVaultCollaboration, projectVaultFileEdit, reconcileVaultCollaborationEpoch, MAX_VAULT_COLLABORATION_BYTES } from "./collaboration";

function fixture() {
  const document = emptyDocumentSnapshot({ id: "texttext.note", version: 1 });
  document.content.title = "Shared note";
  document.content.body = "Hello";
  const entries = unzipSync(buildTextpack("Shared", { document, markdown: '---\ntextTextId: item-1\ntitle: "Shared note"\n---\n\nHello' }));
  entries["Shared.textbundle/template.json"] = strToU8(JSON.stringify(getBuiltinTemplate("texttext.note", 1), null, 2));
  entries["Shared.textbundle/assets/picture.bin"] = new Uint8Array([0, 255, 33]);
  entries["Shared.textbundle/opaque.dat"] = new Uint8Array([4, 7, 9]);
  return zipSync(entries);
}
const encode = (value: Uint8Array) => Buffer.from(value).toString("base64");
function client(update: string) { const doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from(update, "base64")); return doc; }
function mutation(doc: Y.Doc, change: () => void) {
  const vector = Y.encodeStateVector(doc);
  change();
  return encode(Y.encodeStateAsUpdate(doc, vector));
}

describe("file pack full-document collaboration", () => {
  it("keeps a partial title ending in a space readable after its acknowledged update", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1);
    const writer = client(initial.update);
    try {
      const update = mutation(writer, () => documentText(writer, "title").insert(documentText(writer, "title").length, " partial "));
      const accepted = applyVaultCollaboration(initial, bytes, [update]);
      // collaborationCheckpoint validates an existing revision through this
      // same empty-update path before returning the authoritative GET state.
      expect(readDocument(openPack(accepted.bytes, "Shared.textpack", accepted.state.revision).file).content.title).toBe("Shared note partial ");
      const read = applyVaultCollaboration(accepted.state, accepted.bytes, ["AAA="]);
      expect(read.bytes).toEqual(accepted.bytes);
      const continued = client(accepted.state.update);
      try {
        const next = mutation(continued, () => documentText(continued, "body").insert(5, " still editing"));
        const saved = applyVaultCollaboration(accepted.state, accepted.bytes, [next]);
        expect(readDocument(openPack(saved.bytes, "Shared.textpack", saved.state.revision).file).content.title).toBe("Shared note partial ");
        expect(readDocument(openPack(saved.bytes, "Shared.textpack", saved.state.revision).file).content.body).toBe("Hello still editing");
      } finally { continued.destroy(); }
    } finally { writer.destroy(); }
  });
  it("keeps authored canonical tags in both Yjs and the pack through later edits and replay", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1);
    const writer = client(initial.update), concurrent = client(initial.update);
    try {
      const tags = mutation(writer, () => documentTags(writer).insert(0, ["Ideas", "ideas", "#Field  Notes", "FIELD NOTES"]));
      const later = mutation(writer, () => documentText(writer, "body").insert(5, " later"));
      const independent = mutation(concurrent, () => documentText(concurrent, "body").insert(0, "Together "));
      const first = applyVaultCollaboration(initial, bytes, [tags]);
      const next = applyVaultCollaboration(first.state, first.bytes, [later, independent]);
      const pack = readDocument(openPack(next.bytes, "Note.textpack", next.state.revision).file);
      expect(pack.content.tags).toEqual(["ideas", "field notes"]);
      expect(pack.content.body).toBe("Together Hello later");
      Y.applyUpdate(writer, Buffer.from(next.state.update, "base64"));
      Y.applyUpdate(concurrent, Buffer.from(next.state.update, "base64"));
      expect(documentSnapshotFromYDoc(writer)).toEqual(pack);
      expect(documentSnapshotFromYDoc(concurrent)).toEqual(pack);
      const replay = applyVaultCollaboration(next.state, next.bytes, [tags, later, independent]);
      expect(replay.bytes).toEqual(next.bytes);
      expect(replay.state.epoch).toBe(initial.epoch);
      for (const name of ["assets/picture.bin", "opaque.dat", "info.json", "template.json"]) {
        expect(unzipSync(next.bytes)[`Shared.textbundle/${name}`]).toEqual(unzipSync(bytes)[`Shared.textbundle/${name}`]);
      }
    } finally { writer.destroy(); concurrent.destroy(); }
  });

  it("recovers an old epoch without duplicating lost ACKs or dropping unseen accepted edits", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1);
    const writer = client(initial.update);
    try {
      const accepted = mutation(writer, () => documentText(writer, "body").insert(5, " [accepted]"));
      const committed = applyVaultCollaboration(initial, bytes, [accepted]);
      const unseen = client(committed.state.update);
      let finalOld;
      try {
        const update = mutation(unseen, () => documentText(unseen, "body").insert(0, "[unseen] "));
        finalOld = applyVaultCollaboration(committed.state, committed.bytes, [update]);
      } finally { unseen.destroy(); }
      // No ACK/read reaches writer. It keeps working from its old Yjs state.
      documentText(writer, "body").insert(documentText(writer, "body").length, " [pc-cli]");
      const snapshot = readDocument(openPack(finalOld.bytes, "Note.textpack", finalOld.state.revision).file);
      snapshot.content.body += " [mac-cli]";
      const replaced = buildTextpack("Shared", { document: snapshot, markdown: `---\ntextTextId: item-1\n---\n\n${snapshot.content.body}` });
      const current = seedVaultCollaboration(replaced, "item-1", 2);
      const result = reconcileVaultCollaborationEpoch({ version: 1, deleted: false, state: finalOld.state }, encode(Y.encodeStateAsUpdate(writer)), current, replaced);
      expect(result.status).toBe("merged");
      if (result.status !== "merged") throw Error("Expected recovery");
      const recovered = readDocument(openPack(result.bytes, "Note.textpack", result.state.revision).file).content.body;
      for (const marker of ["[accepted]", "[unseen]", "[pc-cli]", "[mac-cli]"]) expect(recovered.split(marker)).toHaveLength(2);
      expect(result.state.epoch).toBe(2);
      expect(() => reconcileVaultCollaborationEpoch({ version: 1, deleted: true, state: finalOld.state }, encode(Y.encodeStateAsUpdate(writer)), current, replaced)).toThrow(/lifecycle/);
      expect(() => reconcileVaultCollaborationEpoch({ version: 1, deleted: false, state: finalOld.state }, encode(Y.encodeStateAsUpdate(writer)), { ...current, epoch: 3 }, replaced)).toThrow(/lifecycle/);
    } finally { writer.destroy(); }
  });

  it("does not turn conflicting old-epoch replacements into a writable result", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1), local = client(initial.update);
    try {
      const text = documentText(local, "body"); text.delete(0, text.length); text.insert(0, "Local replacement");
      const snapshot = readDocument(openPack(bytes, "Note.textpack", initial.revision).file); snapshot.content.body = "Remote replacement";
      const remoteBytes = buildTextpack("Shared", { document: snapshot, markdown: "---\ntextTextId: item-1\n---\n\nRemote replacement" });
      const remote = seedVaultCollaboration(remoteBytes, "item-1", 2);
      expect(reconcileVaultCollaborationEpoch({ version: 1, state: initial, deleted: false }, encode(Y.encodeStateAsUpdate(local)), remote, remoteBytes))
        .toEqual({ status: "conflict", paths: ["/content/body"] });
    } finally { local.destroy(); }
  });

  it("adopts a pending offline board move only while its expected field remains canonical", () => {
    const path = "Document.textpack", itemId = "item-1";
    const template = { id: "texttext.note", version: 1 };
    const pack = (status: string, body: string) => {
      const document = emptyDocumentSnapshot(template);
      document.content.fields.status = status;
      document.content.body = body;
      return buildTextpack("Shared", { document, markdown: `---\ntextTextId: item-1\n---\n\n${body}` });
    };
    const initial = seedVaultCollaboration(pack("open", "Rationale"), itemId, 1);
    const retained = { version: 1 as const, deleted: false, state: initial };
    const writer = client(initial.update);
    try {
      applyBoardFieldMove(writer, { itemId, path, template, field: "status", from: "open", to: "declined" });
      const pending = encode(Y.encodeStateAsUpdate(writer));
      const stillOpen = pack("open", "New rationale");
      const moved = reconcileVaultCollaborationEpoch(retained, pending, seedVaultCollaboration(stillOpen, itemId, 2), stillOpen, path);
      expect(moved.status).toBe("merged");
      if (moved.status !== "merged") throw new Error("Expected guarded recovery");
      expect(moved.boardMoves).toMatchObject([{ field: "status", from: "open", to: "declined" }]);
      const reopened = readDocument(openPack(moved.bytes, path, moved.state.revision).file);
      expect(reopened.content.body).toBe("New rationale");
      expect(reopened.content.fields.status).toBe("declined");
      const alreadyAdopted = pack("adopted", "New rationale");
      const refused = reconcileVaultCollaborationEpoch(retained, pending, seedVaultCollaboration(alreadyAdopted, itemId, 2), alreadyAdopted, path);
      expect(refused.status).toBe("conflict");
    } finally { writer.destroy(); }
  });

  it("clears acknowledged board intents and retains unrelated updates authored from an older state", () => {
    const bytes = fixture(), state = seedVaultCollaboration(bytes, "item-1", 1);
    const board = client(state.update), peer = client(state.update);
    try {
      const guarded = mutation(board, () => applyBoardFieldMove(board, {
        itemId: "item-1", path: "Document.textpack", template: { id: "texttext.note", version: 1 },
        field: "status", from: null, to: "adopted",
      }));
      const saved = applyVaultCollaboration(state, bytes, [guarded]);
      Y.applyUpdate(board, Buffer.from(saved.state.update, "base64"));
      expect(board.getMap("agentOperations").size).toBe(0);
      const body = mutation(peer, () => documentText(peer, "body").insert(5, " from another writer"));
      const updated = applyVaultCollaboration(saved.state, saved.bytes, [body]);
      const snapshot = readDocument(openPack(updated.bytes, "Document.textpack", updated.state.revision).file);
      expect(snapshot.content.body).toBe("Hello from another writer");
      expect(snapshot.content.fields.status).toBe("adopted");
    } finally { board.destroy(); peer.destroy(); }
  });

  it("rejects changed malformed template sidecars but preserves unchanged legacy provenance", () => {
    const entries = unzipSync(fixture());
    entries["Shared.textbundle/template-source.json"] = strToU8('{"legacy":true}');
    const bytes = zipSync(entries), state = seedVaultCollaboration(bytes, "item-1", 1);
    const identical = projectVaultFileEdit(state, bytes, bytes, "item-1");
    expect(identical?.epoch).toBe(1);
    for (const name of ["template.json", "template-source.json"]) {
      const changed = zipSync({ ...entries, [`Shared.textbundle/${name}`]: strToU8('{"invalid":true}') });
      expect(() => projectVaultFileEdit(state, bytes, changed, "item-1")).toThrow();
    }
  });
  it("keeps a replaced asset through a live file projection and later Yjs edit", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1);
    const writer = client(initial.update);
    try {
      const update = mutation(writer, () => documentText(writer, "body").insert(5, " live"));
      const accepted = applyVaultCollaboration(initial, bytes, [update]);
      const entries = unzipSync(accepted.bytes);
      const replacement = new Uint8Array([9, 8, 7, 6]);
      entries["Shared.textbundle/assets/picture.bin"] = replacement;
      const changed = zipSync(entries);
      const projected = projectVaultFileEdit(accepted.state, accepted.bytes, changed, "item-1");
      expect(projected).toMatchObject({ epoch: 1, seq: accepted.state.seq + 1 });
      expect(projected?.revision).not.toBe(accepted.state.revision);
      if (!projected) throw Error("Expected asset projection");
      const later = client(projected.update);
      try {
        const more = mutation(later, () => documentText(later, "body").insert(0, "next "));
        const final = applyVaultCollaboration(projected, changed, [more]);
        expect(readDocument(openPack(final.bytes, "Note.textpack", final.state.revision).file).content.body).toBe("next Hello live");
        expect(unzipSync(final.bytes)["Shared.textbundle/assets/picture.bin"]).toEqual(replacement);
      } finally { later.destroy(); }
    } finally { writer.destroy(); }
  });
  it("seeds JSON-safe optional image fields and reads older valid undefined omissions", () => {
    const entries = unzipSync(fixture());
    const document = emptyDocumentSnapshot();
    document.content.title = "Shared note"; document.content.body = "Hello";
    document.content.assets = [{ id: "photo", kind: "image", src: "assets/photo.png", caption: undefined, poster: undefined }];
    entries["Shared.textbundle/document.json"] = strToU8(JSON.stringify(document));
    const bytes = zipSync(entries), state = seedVaultCollaboration(bytes, "item-1", 1), doc = client(state.update);
    try {
      const assets = doc.getMap("document").get("assets") as Y.Array<Record<string, unknown>>;
      expect(Object.values(assets.get(0))).not.toContain(undefined);
      const legacy = { ...assets.get(0), caption: undefined, poster: undefined };
      assets.delete(0, 1); assets.insert(0, [legacy]);
      const retained = { ...state, update: encode(Y.encodeStateAsUpdate(doc)) };
      expect(() => applyVaultCollaboration(retained, bytes, ["AAA="])).not.toThrow();
      assets.delete(0, 1); assets.insert(0, [{ ...legacy, unknown: undefined }]);
      expect(() => applyVaultCollaboration({ ...state, update: encode(Y.encodeStateAsUpdate(doc)) }, bytes, ["AAA="])).toThrow();
      assets.delete(0, 1); assets.insert(0, [{ ...legacy, id: undefined }]);
      expect(() => applyVaultCollaboration({ ...state, update: encode(Y.encodeStateAsUpdate(doc)) }, bytes, ["AAA="])).toThrow();
    } finally { doc.destroy(); }
  });
  it("merges concurrent text, fields and presentation from one canonical baseline and keeps opaque bytes", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1);
    expect(seedVaultCollaboration(bytes, "item-1", 1)).toEqual(initial);
    const alice = client(initial.update), bob = client(initial.update);
    try {
      const a = mutation(alice, () => { documentText(alice, "body").insert(5, " Alice"); documentFields(alice).set("topic", "Notes"); });
      const b = mutation(bob, () => { documentText(bob, "body").insert(0, "Bob "); documentTheme(bob).set("accent", "#336699"); documentFields(bob).set("author", "Bob"); });
      const first = applyVaultCollaboration(initial, bytes, [a]);
      const final = applyVaultCollaboration(first.state, first.bytes, [b]);
      const reversed = applyVaultCollaboration(initial, bytes, [b, a]);
      expect(final.bytes).toEqual(reversed.bytes);
      const snapshot = readDocument(openPack(final.bytes, "Note.textpack", final.state.revision).file);
      expect(snapshot.content.body).toBe("Bob Hello Alice");
      expect(snapshot.content.fields.topic).toBe("Notes");
      expect(snapshot.presentation.theme.accent).toBe("#336699");
      const originalEntries = unzipSync(bytes), finalEntries = unzipSync(final.bytes);
      for (const name of ["assets/picture.bin", "opaque.dat", "info.json", "template.json"]) expect(finalEntries[`Shared.textbundle/${name}`]).toEqual(originalEntries[`Shared.textbundle/${name}`]);
      const replay = applyVaultCollaboration(final.state, final.bytes, [a, b]);
      expect(replay.bytes).toEqual(final.bytes);
      expect(replay.state.seq).toBe(final.state.seq + 1);
      Y.applyUpdate(alice, Buffer.from(final.state.update, "base64"));
      Y.applyUpdate(bob, Buffer.from(final.state.update, "base64"));
      expect(documentText(alice, "body").toString()).toBe(documentText(bob, "body").toString());
    } finally { alice.destroy(); bob.destroy(); }
  });

  it("rejects malformed, noncanonical, oversized, excessive and missing-dependency updates", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1), doc = client(initial.update);
    try {
      const first = mutation(doc, () => documentText(doc, "body").insert(5, " first"));
      const dependent = mutation(doc, () => documentText(doc, "body").insert(11, " dependent"));
      const pendingDelete = mutation(doc, () => documentText(doc, "body").delete(5, 1));
      for (const updates of [["!!!="], ["AA=="], [first + "\n"], ["A".repeat(512 * 1024 + 4)], Array(65).fill(first), [dependent], [pendingDelete], []]) {
        expect(() => applyVaultCollaboration(initial, bytes, updates)).toThrow();
      }
      expect(() => applyVaultCollaboration(initial, bytes, [dependent, first])).not.toThrow();
      expect(() => applyVaultCollaboration({ ...initial, revision: "0".repeat(64) }, bytes, [first])).toThrow();
      expect(() => seedVaultCollaboration(bytes, "other-id", 1)).toThrow();
      expect(() => seedVaultCollaboration(bytes, "item-1", 0)).toThrow();
      expect(() => applyVaultCollaboration({ ...initial, update: Buffer.alloc(MAX_VAULT_COLLABORATION_BYTES + 1).toString("base64") }, bytes, [first])).toThrow();
      const oversized = unzipSync(bytes);
      const markdown = '---\ntextTextId: item-1\n---\n\n' + "x".repeat(MAX_VAULT_COLLABORATION_BYTES);
      oversized["Shared.textbundle/text.md"] = strToU8(markdown);
      expect(() => seedVaultCollaboration(zipSync(oversized), "item-1", 1)).toThrow();
    } finally { doc.destroy(); }
  });

  it("rejects unknown roots, unsupported embedded Y values and missing template definitions", () => {
    const bytes = fixture(), initial = seedVaultCollaboration(bytes, "item-1", 1);
    const cases = [
      (doc: Y.Doc) => doc.getMap("other").set("secret", "ignored"),
      (doc: Y.Doc) => documentFields(doc).set("nested", new Y.Text("hidden")),
      (doc: Y.Doc) => doc.getMap("document").set("extra", "ignored"),
      (doc: Y.Doc) => documentText(doc, "body").setAttribute("hidden", true),
      (doc: Y.Doc) => documentText(doc, "body").insertEmbed(0, { hidden: true }),
      (doc: Y.Doc) => documentPresentation(doc).set("templateId", "texttext.gallery"),
    ];
    for (const change of cases) {
      const doc = client(initial.update);
      try { const update = mutation(doc, () => change(doc)); expect(() => applyVaultCollaboration(initial, bytes, [update])).toThrow(); }
      finally { doc.destroy(); }
    }
  });
});
