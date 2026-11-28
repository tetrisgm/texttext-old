// Run via verify-vault-collaboration-http.sh, which provisions private scratch state.
import assert from "node:assert/strict";
import { once } from "node:events";
import { lstat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import * as Y from "yjs";
import { createApiToken } from "@/lib/api-tokens";
import { documentText } from "@/lib/collab/document";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { actionAudit, blogs, collaborators, users } from "@/lib/db/schema";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { readVaultTextpack, writeVaultTextpack } from "@/lib/store";
import { GET, POST } from "@/app/api/vault/[workspaceId]/items/[itemId]/collaboration/route";

type State = { update: string; epoch: number; seq: number };
type Mutation = { operationId: string; epoch: number; updates: string[] };

async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  const root = process.env.TEXTTEXT_VAULT_ROOT ?? "";
  const socketDir = database.searchParams.get("host") ?? "";
  assert.match(socketDir, /^\/Users\/Shared\/texttext-collab\.[A-Za-z0-9]+$/);
  assert.equal(database.hostname, "localhost");
  assert.equal(database.port, "55473");
  assert.equal(database.pathname, "/texttext_fixture");
  assert.equal(root, path.join(socketDir, "vault"));
  assert((await lstat(path.join(socketDir, ".s.PGSQL.55473"))).isSocket());
  assert(db);

  const [owner, guest] = await db.insert(users).values([
    { appleSub: "fixture-owner", username: "fixture-owner", name: "Fixture Owner" },
    { appleSub: "fixture-guest", username: "fixture-guest", name: "Fixture Guest" },
  ]).returning();
  const [workspace] = await db.insert(blogs).values({
    handle: "fixture-vault", name: "Fixture Vault", ownerId: owner.id,
  }).returning();
  const [grant] = await db.insert(collaborators).values({
    scopeType: "workspace", scopeId: workspace.id, userId: guest.id, role: "member",
  }).returning();
  const [a, b] = await Promise.all([
    createApiToken(owner.id, "Fixture owner", { kind: "app", scopes: "sync" }),
    createApiToken(guest.id, "Fixture guest", { kind: "app", scopes: "sync" }),
  ]);
  const itemId = "fixture-note";
  const location = { root, workspaceId: workspace.id, itemId };
  const document = emptyDocumentSnapshot();
  document.content.body = "Baseline.";
  await writeVaultTextpack({
    ...location, relativePath: "Notes/Fixture.textpack", operationId: "initial",
    baseRevision: null, actorUserId: owner.id, actorType: "human",
    bytes: buildTextpack("Note", { document, markdown: "---\ntextTextId: fixture-note\n---\n\nBaseline." }),
  });

  const route = `/api/vault/${workspace.id}/items/${itemId}/collaboration`;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== route) {
        outgoing.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const isPush = incoming.method === "POST";
      const request = new Request(url, {
        method: incoming.method, headers: incoming.headers as HeadersInit,
        ...(isPush ? { body: Buffer.concat(chunks) } : {}),
      });
      const response = await (isPush ? POST : GET)(request, {
        params: Promise.resolve({ workspaceId: workspace.id, itemId }),
      });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500).end();
    }
  });

  const docs: Y.Doc[] = [];
  let requests = 0;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}${route}`;
    async function request<Result = State>(token: string, payload?: Mutation, expected = 200): Promise<Result> {
      const headers = new Headers({ Authorization: `Bearer ${token}` });
      if (payload) {
        headers.set("Content-Type", "application/json");
        headers.set("X-TextText-Edit-Origin", "native-editor");
      }
      const response = await fetch(url, {
        headers, signal: AbortSignal.timeout(8_000),
        ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
      });
      requests++;
      const result = await response.json();
      assert.equal(response.status, expected, result.error);
      return result;
    }
    function open(state: State) {
      const doc = new Y.Doc();
      docs.push(doc);
      Y.applyUpdate(doc, Buffer.from(state.update, "base64"));
      return doc;
    }
    function edit(state: State, text: string, operationId: string): Mutation {
      const doc = open(state);
      const vector = Y.encodeStateVector(doc);
      const body = documentText(doc, "body");
      body.insert(body.length, text);
      return { operationId, epoch: state.epoch, updates: [Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64")] };
    }

    const [baseA, baseB] = await Promise.all([request(a.raw), request(b.raw)]);
    assert.equal(baseA.update, baseB.update);
    await Promise.all([
      request(a.raw, edit(baseA, " A-live.", "a-live")),
      request(b.raw, edit(baseB, " B-live.", "b-live")),
    ]);
    const shared = await request(a.raw);
    assert.equal(shared.seq, baseA.seq + 2);

    const offline = edit(shared, " B-offline.", "b-offline");
    await request(a.raw, edit(shared, " A-later.", "a-later"));
    const receipt = await request(b.raw, offline);
    assert.deepEqual(await request(b.raw, offline), receipt);

    const reopened = await request(a.raw);
    assert.equal(reopened.seq, baseA.seq + 4);
    const body = documentText(open(reopened), "body").toString();
    const markers = ["Baseline.", "A-live.", "B-live.", "A-later.", "B-offline."];
    for (const marker of markers) assert.equal(body.split(marker).length - 1, 1);
    const textpack = await readVaultTextpack(location);
    assert(textpack);
    const pack = unzipSync(textpack.bytes);
    assert.equal(JSON.parse(strFromU8(pack["Note.textbundle/document.json"])).content.body, body);

    const queued = edit(reopened, " Must not publish.", "b-revoked");
    await db.update(collaborators).set({ revokedAt: new Date() }).where(eq(collaborators.id, grant.id));
    await request(b.raw, queued, 404);
    const final = await request(a.raw);
    assert.equal(final.seq, reopened.seq);

    const audits = await db.select().from(actionAudit).where(eq(actionAudit.targetId, itemId));
    const writes = audits.filter(row => row.actionName === "vault.write" && row.inputSummary !== "operation initial");
    assert.deepEqual(writes.map(row => row.inputSummary).sort(),
      ["operation a-later", "operation a-live", "operation b-live", "operation b-offline"]);
    console.log(JSON.stringify({
      clients: 2, requests, acceptedDistinctUpdates: 4, duplicateReceiptsReplayed: 1,
      revokedUploadsDenied: 1, reopenedSequence: final.seq, persistedMarkers: markers.length,
      collaborationAudits: writes.length,
    }));
  } finally {
    for (const doc of docs) doc.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : "Vault collaboration fixture failed");
  process.exitCode = 1;
}).finally(closeDatabaseConnections);
