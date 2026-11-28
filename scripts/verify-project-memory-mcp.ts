import assert from "node:assert/strict";
import { once } from "node:events";
import { lstat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { POST } from "@/app/api/mcp/route";
import { GET as readCollaboration, POST as pushCollaboration } from "@/app/api/vault/[workspaceId]/items/[itemId]/collaboration/route";
import * as Y from "yjs";
import { decideWorkspaceWriteProposal } from "@/lib/ai/write-proposals.server";
import { createApiToken } from "@/lib/api-tokens";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { blogs, users } from "@/lib/db/schema";
import { MCP_PROTOCOL_VERSION } from "@/lib/mcp/protocol";
import { readVaultTextpack, setAccountProjectMemory, writeVaultTextpack } from "@/lib/store";
import { emptyDocumentSnapshot, type DocumentSnapshot } from "@/lib/documents/model";
import { compileItemTypeBlueprint, ITEM_TYPE_STARTERS } from "@/lib/presentation/item-type-blueprint";
import { applyBoardFieldMove } from "@/local-vault/board-move";
import { createFolderViewPack, exportFolderDesign, parsePortableFolderDesign, readFolderView } from "@/local-vault/folder-view";
import { emptyPack, encodePack, openPack } from "@/local-vault/pack";
import { writePayload } from "@/local-vault/model";

type Item = { id: string; path: string; hash: string; body: string; status: string; document: DocumentSnapshot };
type Project = { folder_path: string; status: string; memory_enabled: boolean };
type WireResult = { result?: { isError?: boolean; structuredContent?: unknown; content?: Array<{ text?: string }> }; error?: { message: string } };

async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  const socketDir = database.searchParams.get("host") ?? "";
  assert.match(socketDir, /^\/Users\/Shared\/texttext-memory\.[A-Za-z0-9]+$/);
  assert.equal(database.host, "localhost:55473");
  assert.equal(database.pathname, "/texttext_fixture");
  assert.equal(process.env.TEXTTEXT_VAULT_ROOT, path.join(socketDir, "vault"));
  assert((await lstat(path.join(socketDir, ".s.PGSQL.55473"))).isSocket());
  assert(db);
  const accounts = await db.insert(users).values([
    { appleSub: "memory-owner", username: "memory-owner", name: "Memory Owner" },
    { appleSub: "memory-other", username: "memory-other", name: "Memory Other" },
  ]).returning();
  const [workspace] = await db.insert(blogs).values(accounts.map(account => ({
    ownerId: account.id, handle: account.username!, name: account.name!,
  }))).returning();
  const [owner, other] = accounts;
  const rawToken = async (id: string, name: string) => (await createApiToken(id, name, { scopes: "sync" })).raw;
  const [writerToken, freshToken, otherToken] = await Promise.all([
    rawToken(owner.id, "Fixture writer"),
    rawToken(owner.id, "Fixture fresh reader"),
    rawToken(other.id, "Fixture isolated user"),
  ]);
  const appToken = (await createApiToken(owner.id, "Fixture board editor", { kind: "app", scopes: "sync" })).raw;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const pathname = new URL(incoming.url ?? "/", "http://127.0.0.1").pathname;
      const collaboration = pathname.match(/^\/api\/vault\/([^/]+)\/items\/([^/]+)\/collaboration$/);
      const mcp = incoming.method === "POST" && pathname === "/api/mcp";
      if (!mcp && (!collaboration || (incoming.method !== "GET" && incoming.method !== "POST"))) {
        outgoing.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
        method: incoming.method, headers: incoming.headers as HeadersInit,
        ...(incoming.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      });
      const response = collaboration
        ? await (incoming.method === "GET" ? readCollaboration : pushCollaboration)(request, {
          params: Promise.resolve({ workspaceId: collaboration[1], itemId: collaboration[2] }),
        })
        : await POST(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500).end();
    }
  });

  let calls = 0;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`;
    function connect(token: string, clientName: string) {
      return async function call<Result>(name: string, args: Record<string, unknown>, denied = false): Promise<Result> {
        const id = ++calls;
        const version = { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION };
        const response = await fetch(url, {
          method: "POST", signal: AbortSignal.timeout(8_000),
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json",
            Accept: "application/json, text/event-stream", "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
            "Mcp-Method": "tools/call", "Mcp-Name": name },
          body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", _meta: version,
            params: { name, arguments: args, _meta: { ...version,
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: clientName, version: "1.0.0" },
            } },
          }),
        });
        assert.equal(response.status, 200, name);
        const wire: WireResult = await response.json();
        assert(!wire.error, `${name}: ${wire.error?.message}`);
        assert.equal(Boolean(wire.result?.isError), denied, `Call ${id} ${clientName} ${name}: ${wire.result?.isError ? wire.result.content?.[0]?.text : "unexpected success"}`);
        return wire.result?.structuredContent as Result;
      };
    }
    const write = connect(writerToken, "Fixture writer");
    const fresh = connect(freshToken, "Fixture fresh reader");
    const isolated = connect(otherToken, "Fixture isolated reader");
    const project = { project_id: "github.com/id/81001" };
    const fork = { project_id: "github.com/id/81002" };
    const initial = (await write<{project: Project}>("get_workspace", project)).project;
    assert.equal(initial.status, "missing");
    assert.equal(initial.memory_enabled, false);
    await write("create_folder", project, true);
    await setAccountProjectMemory(owner.id, true);
    const provisioned = await Promise.all([
      write<{ relativePath: string }>("create_folder", project),
      fresh<{ relativePath: string }>("create_folder", project),
    ]);
    assert.deepEqual(provisioned[0], provisioned[1]);
    const ready = (await fresh<{project: Project}>("get_workspace", project)).project;
    assert.equal(ready.status, "ready");
    assert.equal(ready.folder_path, provisioned[0].relativePath);
    const separateFork = (await fresh<{project: Project}>("get_workspace", fork)).project;
    assert.equal(separateFork.status, "missing");
    assert.notEqual(separateFork.folder_path, ready.folder_path);

    const record = {
      title: "Keep the archive machine-readable",
      body: "Status: adopted. Reason: independent verification needs a portable format. Source: https://example.test/decision/81001",
      kind: "note", folder_path: ready.folder_path, idempotency_key: "record-81001-adopted",
    };
    const created = await write<{ itemId: string; relativePath: string }>("create_item", record);
    assert.deepEqual(await fresh("create_item", record), created);
    const found = await fresh<{ results: Item[] }>("search", { query: "archive machine-readable", folder_path: ready.folder_path });
    assert.deepEqual(found.results.map(item => item.id), [created.itemId]);
    const original = (await fresh<{ item: Item }>("read_item", { id: created.itemId })).item;
    assert.equal(original.body, record.body);
    assert.equal(original.path, created.relativePath);
    assert.equal(original.status, "draft");

    const otherProject = (await isolated<{project: Project}>("get_workspace", project)).project;
    assert.equal(otherProject.status, "missing");
    assert.notEqual(otherProject.folder_path, ready.folder_path);
    await isolated("read_item", { id: created.itemId }, true);
    await isolated("create_folder", project, true);

    const deleted = { id: original.id, path: original.path, if_match_hash: original.hash, idempotency_key: "delete-81001" };
    const proposal = await write<{ approvalRequired: boolean; proposalId: string }>("delete_item", deleted);
    assert.equal(proposal.approvalRequired, true);
    assert.equal((await fresh<{ item: Item }>("read_item", { id: original.id })).item.hash, original.hash);
    const decision = await decideWorkspaceWriteProposal({
      actor: { sub: "memory-owner", userId: owner.id, handle: "memory-owner" },
      proposalId: proposal.proposalId, decision: "approve",
    });
    assert.equal(decision.status, "completed");

    await fresh("read_item", { id: original.id }, true);
    const trash = await fresh<{ items: Item[] }>("list_trash", {});
    const trashed = trash.items.find(item => item.id === original.id);
    assert(trashed);
    const restore = { id: trashed.id, path: trashed.path, if_match_hash: trashed.hash, idempotency_key: "restore-81001" };
    const restored = await fresh("restore_item", restore);
    assert.deepEqual(await write("restore_item", restore), restored);
    const final = (await fresh<{ item: Item }>("read_item", { id: original.id })).item;
    assert.equal(final.id, original.id);
    assert.equal(final.body, original.body);
    assert.equal(final.path, original.path);
    assert.equal(final.status, "draft");
    await isolated("read_item", { id: original.id }, true);
    const destination = await fresh<{ relativePath: string }>("create_folder", fork);
    let collaborationCalls = 0;
    for (const [starterId, from, to] of [["project-board", "not-started", "done"], ["decision-review", "open", "adopted"]] as const) {
      const blueprint = ITEM_TYPE_STARTERS.find(starter => starter.id === starterId)!.blueprint;
      const template = compileItemTypeBlueprint(blueprint, { id: starterId });
      const itemId = `editable-page-${starterId}`;
      const relativePath = `${ready.folder_path}/${itemId}.textpack`;
      const reference = { id: template.id, version: template.version };
      const record = emptyDocumentSnapshot(reference);
      record.content = { ...record.content, title: starterId, body: "Private rationale and source https://example.test/decision/private", fields: { status: from } };
      await writeVaultTextpack({
        root: process.env.TEXTTEXT_VAULT_ROOT!, workspaceId: workspace.id, itemId, relativePath,
        operationId: `seed-${itemId}`, baseRevision: null, actorUserId: owner.id, actorType: "human",
        bytes: encodePack(emptyPack(), writePayload({
          path: relativePath, hash: "", markdown: `---\ntextTextId: ${itemId}\n---\n`,
        }, record, { template })),
      });
      const collaborationUrl = new URL(`/api/vault/${workspace.id}/items/${itemId}/collaboration`, url);
      const headers = { Authorization: `Bearer ${appToken}`, "Content-Type": "application/json", "X-TextText-Edit-Origin": "native-editor" };
      const opened = await fetch(collaborationUrl, { headers, signal: AbortSignal.timeout(8_000) });
      collaborationCalls++;
      assert.equal(opened.status, 200, `Open ${starterId}: ${await opened.clone().text()}`);
      const { update, epoch } = await opened.json() as { update: string; epoch: number };
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, Buffer.from(update, "base64"));
        const before = Y.encodeStateVector(doc);
        applyBoardFieldMove(doc, { itemId, path: relativePath, template: reference, field: "status", from, to });
        const pushed = await fetch(collaborationUrl, { method: "POST", headers, signal: AbortSignal.timeout(8_000),
          body: JSON.stringify({ epoch, operationId: `move-${itemId}`, updates: [Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64")] }),
        });
        collaborationCalls++;
        assert.equal(pushed.status, 200, `Move ${starterId}: ${await pushed.clone().text()}`);
      } finally { doc.destroy(); }
      const readBack = (await fresh<{ item: Item }>("read_item", { id: itemId })).item;
      assert.equal(readBack.document.content.fields.status, to);
      assert.equal(readBack.body, record.content.body);
      assert.deepEqual(readBack.document.presentation.template, reference);

      const portable = exportFolderDesign({ ...template, example: { title: "Private example", body: record.content.body, fields: { sourceItem: itemId }, tags: ["private-tag"] } });
      for (const privateValue of ["Private example", "private-tag", record.content.body, itemId]) assert(!portable.includes(privateValue));
      const portableTemplate = parsePortableFolderDesign(portable);
      const folder = await fresh<{ relativePath: string }>("create_folder", {
        parent_path: destination.relativePath, name: starterId, idempotency_key: `folder-${starterId}`,
      });
      const reused = createFolderViewPack(folder.relativePath, portableTemplate);
      const layoutId = openPack(reused.bytes, reused.path, "new").itemId;
      const location = { root: process.env.TEXTTEXT_VAULT_ROOT!, workspaceId: workspace.id, itemId: layoutId };
      await writeVaultTextpack({
        ...location, relativePath: reused.path, operationId: `reuse-${starterId}`,
        baseRevision: null, actorUserId: owner.id, actorType: "human", bytes: reused.bytes,
      });
      const persisted = await readVaultTextpack(location);
      assert(persisted);
      assert.deepEqual(readFolderView(openPack(persisted.bytes, persisted.relativePath, persisted.revision).file)?.template, portableTemplate);
    }
    console.log(JSON.stringify({ calls, accounts: 2, concurrentProvisionReceipts: 2, canonicalFolders: 1,
      distinctForkMappings: 1, records: 1, createReplays: 1, restoreReplays: 1, wrongAccountReadsDenied: 2,
      collaborationCalls, editablePageReadbacks: 2, portableDesignsReused: 2 }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : "MCP project-memory acceptance failed");
  process.exitCode = 1;
}).finally(closeDatabaseConnections);
