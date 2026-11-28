import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as Y from "yjs";
import { afterEach, expect, it, vi } from "vitest";
import { documentText } from "@/lib/collab/document";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { createVaultFolder, pushVaultCollaboration, readVaultCollaboration, writeVaultTextpack } from "@/sync/engine/store";
import { createSelectionEnvelope } from "../selection-envelope";
import { openLivePassage } from "../live-passage.server";

const audit = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/store", async () => {
  const engine = await import("@/sync/engine/store");
  return {
    getBlogEditRecord: async () => ({ id: "workspace", ownerId: "owner" }),
    readVaultCollaboration: engine.readVaultCollaboration,
    mutateVaultDocument: (input: Parameters<typeof engine.mutateVaultDocument>[0] & { actorUserId: string; actorType: "ai" }) =>
      engine.mutateVaultDocument({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: audit }),
  };
});
afterEach(() => vi.unstubAllEnvs());

it("keeps accepted agent text on Stop and preserves concurrent disjoint human edits", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "texttext-live-passage-"));
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
  const location = { root, workspaceId: "workspace", onReceipt: audit };
  const itemId = randomUUID();
  const relativePath = "Notes/Passage.textpack";
  const document = emptyDocumentSnapshot();
  document.content.title = "Passage";
  document.content.body = "Opening. Change these words. Ending.";
  const expected = "Change these words.";
  const signal = new AbortController();
  const carets: string[] = [];
  try {
    await createVaultFolder({ ...location, relativePath: "Notes", operationId: randomUUID(), audit: { actorType: "human", actorUserId: "owner" }, beforeCommit: async () => {} });
    await writeVaultTextpack({ ...location, itemId, relativePath, operationId: randomUUID(), baseRevision: null,
      bytes: buildTextpack("Note", { document, markdown: `---\ntextTextId: ${itemId}\n---\n\n${document.content.body}` }) });
    const initial = (await readVaultCollaboration({ ...location, itemId }))!;
    const start = document.content.body.indexOf(expected);
    const selection = (await createSelectionEnvelope(itemId, { ...document.content, revision: initial.revision },
      { field: "body", start, end: start + expected.length, text: expected }))!;
    const accept = await openLivePassage({ handle: "fixture", userId: "owner", selection, signal: signal.signal,
      onCaret: async caret => { expect(caret.anchor).toBe(caret.head); carets.push(caret.head); },
    });
    const human = (name: string, edge: "start" | "end", value: string) => {
      const client = new Y.Doc();
      try {
        Y.applyUpdate(client, Buffer.from(initial.update, "base64"));
        const vector = Y.encodeStateVector(client);
        const body = documentText(client, "body");
        body.insert(edge === "start" ? 0 : body.length, value);
        return pushVaultCollaboration({ ...location, itemId, operationId: randomUUID(), epoch: initial.epoch,
          updates: [Buffer.from(Y.encodeStateAsUpdate(client, vector)).toString("base64")], audit: { actorType: "human", actorUserId: name } });
      } finally { client.destroy(); }
    };
    const first = "The assistant saved a durable replacement prefix.";
    const second = " This sentence also arrived before Stop was pressed.";
    const [left, accepted, right] = await Promise.all([
      human("ada", "start", "Ada edited. "),
      accept(first),
      human("grace", "end", " Grace edited."),
    ]);
    expect(left.status).toBe("written");
    expect(right.status).toBe("written");
    expect(accepted).toBe(first);
    await vi.waitFor(() => expect(carets).toHaveLength(1));
    expect(await accept(second)).toBe(second);
    await vi.waitFor(() => expect(carets).toHaveLength(2));
    expect(await accept(" buffered")).toBe("");
    signal.abort();
    await expect(accept(" late text that must never reach the document.", true)).rejects.toMatchObject({ name: "AbortError" });
    const final = (await readVaultCollaboration({ ...location, itemId }))!;
    expect(final.seq - initial.seq).toBe(4);
    const reopened = new Y.Doc();
    try {
      Y.applyUpdate(reopened, Buffer.from(final.update, "base64"));
      const field = documentText(reopened, "body");
      expect(field.toString()).toBe(`Ada edited. Opening. ${first}${second} Ending. Grace edited.`);
      const firstEnd = `Ada edited. Opening. ${first}`.length;
      const offsets = carets.map(caret => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Buffer.from(caret, "base64")), reopened)?.index);
      expect(offsets).toEqual([firstEnd, firstEnd + second.length]);
    } finally { reopened.destroy(); }
    expect(audit.mock.calls.flat().filter(row => (row as { actorType?: string }).actorType === "ai")).toHaveLength(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
