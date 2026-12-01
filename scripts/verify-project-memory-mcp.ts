import assert from "node:assert/strict";
import { once } from "node:events";
import { lstat, mkdir, rename } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { POST } from "@/app/api/mcp/route";
import { POST as postAgentCommand } from "@/app/api/agent/commands/route";
import { POST as postNativeCommand } from "@/app/api/app/commands/route";
import { GET as listWorkspaceItems } from "@/app/api/vault/[workspaceId]/items/route";
import { GET as searchWorkspaceItems } from "@/app/api/vault/[workspaceId]/search/route";
import { POST as postRecordView } from "@/app/api/vault/[workspaceId]/folder-view/route";
import { POST as postBoardStatus } from "@/app/api/vault/[workspaceId]/items/[itemId]/board-status/route";
import { changeVaultGrant, inviteVaultGrant } from "@/lib/vault/grants";
import { GET as getNotebookInstructions } from "@/app/api/agent/notebook-instructions/route";
import { GET as readCollaboration, POST as pushCollaboration } from "@/app/api/vault/[workspaceId]/items/[itemId]/collaboration/route";
import * as Y from "yjs";
import { decideWorkspaceWriteProposal } from "@/lib/ai/write-proposals.server";
import { createApiToken } from "@/lib/api-tokens";
import { approveDeviceLink, startDeviceLink } from "@/lib/device-link";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { blogs, users } from "@/lib/db/schema";
import { MCP_PROTOCOL_VERSION } from "@/lib/mcp/protocol";
import { getAccountProjectMemory, readProjectMemoryPreference, readVaultTextpack, saveProjectMemoryPreference, setAccountProjectMemory, writeVaultTextpack } from "@/lib/store";
import { emptyDocumentSnapshot, type DocumentSnapshot } from "@/lib/documents/model";
import { documentText } from "@/lib/collab/document";
import { compileItemTypeBlueprint, ITEM_TYPE_STARTERS } from "@/lib/presentation/item-type-blueprint";
import { applyBoardFieldMove } from "@/local-vault/board-move";
import { createFolderViewPack, exportFolderDesign, parsePortableFolderDesign, readFolderView } from "@/local-vault/folder-view";
import { emptyPack, encodePack, openPack } from "@/local-vault/pack";
import { writePayload } from "@/local-vault/model";

type Item = { id: string; path: string; hash: string; body: string; status: string; document: DocumentSnapshot };
type SavedRecord = { status: string; itemId: string; relativePath: string; revision: string };
type RecalledProject = {
  project: Project;
  decisions: { id: string; statement: string; reason: string; source: string }[];
  tasks: { id: string; status: string }[];
  last_session_note: { id: string } | null;
  incomplete: boolean;
};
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
    { appleSub: "memory-other", username: "memory-other", name: "Memory Other", email: "memory-other@example.test" },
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
      const listing = incoming.method === "GET" && pathname.match(/^\/api\/vault\/([^/]+)\/items$/);
      const search = incoming.method === "GET" && pathname.match(/^\/api\/vault\/([^/]+)\/search$/);
      const recordView = incoming.method === "POST" && pathname.match(/^\/api\/vault\/([^/]+)\/folder-view$/);
      const boardStatus = incoming.method === "POST" && pathname.match(/^\/api\/vault\/([^/]+)\/items\/([^/]+)\/board-status$/);
      const mcp = incoming.method === "POST" && pathname === "/api/mcp";
      const command = incoming.method === "POST" && ["/api/agent/commands", "/api/app/commands"].includes(pathname);
      const notebooks = incoming.method === "GET" && pathname === "/api/agent/notebook-instructions";
      if (!listing && !search && !recordView && !boardStatus && !mcp && !command && !notebooks && (!collaboration || (incoming.method !== "GET" && incoming.method !== "POST"))) {
        outgoing.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
        method: incoming.method, headers: incoming.headers as HeadersInit,
        ...(incoming.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      });
      const response = listing
        ? await listWorkspaceItems(request, { params: Promise.resolve({ workspaceId: listing[1] }) })
        : search ? await searchWorkspaceItems(request, { params: Promise.resolve({ workspaceId: search[1] }) })
        : recordView ? await postRecordView(request, { params: Promise.resolve({ workspaceId: recordView[1] }) })
        : boardStatus ? await postBoardStatus(request, { params: Promise.resolve({ workspaceId: boardStatus[1], itemId: boardStatus[2] }) })
        : collaboration
        ? await (incoming.method === "GET" ? readCollaboration : pushCollaboration)(request, {
          params: Promise.resolve({ workspaceId: collaboration[1], itemId: collaboration[2] }),
        })
        : notebooks ? await getNotebookInstructions(request)
          : command ? await (pathname === "/api/agent/commands" ? postAgentCommand : postNativeCommand)(request) : await POST(request);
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
      return async function call<Result>(name: string, args: Record<string, unknown>, denied = false, expectedHttpStatus = 200): Promise<Result> {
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
        assert.equal(response.status, expectedHttpStatus, name);
        if (expectedHttpStatus === 403) {
          assert.equal((await response.json()).error, "insufficient_scope");
          return undefined as Result;
        }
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
    const callCommand = async <Result>(route: "agent" | "app", token: string, name: string, args: Record<string, unknown>) => {
      const response = await fetch(new URL(`/api/${route}/commands`, url), {
        method: "POST", signal: AbortSignal.timeout(8_000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name, [route === "agent" ? "arguments" : "args"]: args }),
      });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      assert(!result.isError, JSON.stringify(result));
      return (route === "agent" ? result.structuredContent : result.result) as Result;
    };
    const initial = (await write<{project: Project}>("get_workspace", project)).project;
    assert.equal(initial.status, "missing");
    assert.equal(initial.memory_enabled, false);
    const standardLink = await startDeviceLink("Setup test link only");
    assert(await approveDeviceLink(standardLink.code, owner.id));
    assert.equal(await getAccountProjectMemory(owner.id), false);
    const combinedLink = await startDeviceLink("Setup test link and enable");
    assert(await approveDeviceLink(combinedLink.code, owner.id, { enableProjectMemory: true }));
    assert.equal(await getAccountProjectMemory(owner.id), true);
    await setAccountProjectMemory(owner.id, false);
    assert.equal(await approveDeviceLink(combinedLink.code, owner.id, { enableProjectMemory: true }), false);
    assert.equal(await getAccountProjectMemory(owner.id), false);
    await write("create_folder", project, true);
    assert.equal((await write<RecalledProject>("recall", project)).project.status, "disabled");
    const first = { project_id: "github.com/id/81003", type: "decision", topic_key: "archive-format",
      statement: "Keep the archive readable as Markdown.", reason: "A second tool verifies it.",
      source: "https://example.test/receipts/archive-format", idempotency_key: "remember-archive-format" };
    await write("remember", first, true);
    await setAccountProjectMemory(owner.id, true);
    assert.equal((await fresh<RecalledProject>("recall", { project_id: first.project_id })).project.status, "missing");
    const memoryProject = { project_id: first.project_id };
    const [saved, simultaneous] = await Promise.all([
      write<SavedRecord>("remember", first),
      callCommand<SavedRecord>("agent", freshToken, "remember", first),
    ]);
    assert.deepEqual(saved, simultaneous, "same-key concurrent create returns one receipt on MCP and CLI");
    assert.deepEqual(await fresh("remember", { ...first, idempotency_key: "other-attempt-on-the-same-topic" }), saved);
    await fresh("remember", { ...first, statement: "A conflicting proposal.", idempotency_key: "other-content-on-the-same-topic" }, true);
    await fresh("remember", { ...first, statement: "Changed request with the same operation key." }, true);
    const started = await callCommand<RecalledProject>("agent", freshToken, "recall", memoryProject);
    assert.equal(started.project.status, "ready");
    assert.equal(started.incomplete, false);
    assert.deepEqual(started.decisions.map(record => [record.id, record.statement, record.reason, record.source]),
      [[saved.itemId, first.statement, first.reason, first.source]]);
    assert.deepEqual((await isolated<RecalledProject>("recall", memoryProject)).decisions, []);
    assert.equal((await callCommand<RecalledProject>("app", appToken, "recall", memoryProject)).decisions[0].id, saved.itemId);

    const human = await callCommand<SavedRecord>("app", appToken, "append_to_item", {
      id: saved.itemId, markdown: "Human annotation to preserve.", if_match_hash: saved.revision, idempotency_key: "memory-human-annotation",
    });
    const revisedRecord = { ...first, statement: "Keep Markdown and the exact assets.",
      if_match_hash: human.revision, idempotency_key: "remember-archive-format-revision" };
    await write("remember", { ...revisedRecord, if_match_hash: saved.revision }, true);
    const changed = await callCommand<SavedRecord>("app", appToken, "remember", revisedRecord);
    assert.deepEqual(await callCommand<SavedRecord>("app", appToken, "remember", revisedRecord), changed);
    const exact = (await fresh<{ item: Item }>("read_item", { id: saved.itemId })).item;
    assert.equal(exact.document.content.fields.statement, revisedRecord.statement);
    assert.equal(exact.body.trim(), "Human annotation to preserve.");
    assert.equal(exact.document.content.fields.reason, first.reason);
    const replacement = await write<SavedRecord>("remember", { ...first, topic_key: "archive-format-v2", idempotency_key: "remember-archive-format-v2" });
    await write("supersede_decision", {
      id: saved.itemId, replacement_id: replacement.itemId, if_match_hash: changed.revision,
      idempotency_key: "supersede-memory-archive-format",
    });
    const task = await write<SavedRecord>("remember", {
      ...memoryProject, type: "task", topic_key: "inspect-archive", status: "in-progress",
      statement: "Inspect the archive.", idempotency_key: "remember-task",
    });
    await write("remember", {
      ...memoryProject, type: "task", topic_key: "finish-archive", status: "done",
      statement: "Finish the archive.", idempotency_key: "remember-task-done",
    });
    const session = await write<SavedRecord>("remember", {
      ...memoryProject, type: "session_note", topic_key: "last-session",
      statement: "Review the paired backup.", idempotency_key: "remember-session-note",
    });
    const active = await fresh<RecalledProject>("recall", memoryProject);
    assert.deepEqual(active.decisions.map(record => record.id), [replacement.itemId]);
    assert.deepEqual(active.tasks.map(record => [record.id, record.status]), [[task.itemId, "in-progress"]]);
    assert.equal(active.last_session_note?.id, session.itemId);

    // A real stable-folder binding survives an external move, a replacement at
    // the old path, and reopening via both the checkout UUID and remote digest.
    const chosen = await write<{ relativePath: string }>("create_folder", {
      name: "Release notebook", parent_path: "", idempotency_key: "binding-directory",
    });
    const catalog = await write<{ folders: { id: string; path: string }[] }>("list_folders", {});
    const folderId = catalog.folders.find(folder => folder.path === chosen.relativePath)!.id;
    const locator = "remote/" + "b".repeat(64);
    const binding = await callCommand<{ project_id: string; folder_id: string }>("agent", freshToken, "bind_project", {
      project_id: locator, folder_id: folderId,
    });
    assert.equal(binding.folder_id, folderId);
    assert.match(binding.project_id, /^[0-9a-f-]{36}$/);
    const markerRecord = await write<SavedRecord>("remember", {
      project_id: binding.project_id, type: "decision", topic_key: "verify-notebook-binding",
      statement: "Keep this decision through a folder move.", idempotency_key: "binding-decision",
    });
    const bindingRoot = process.env.TEXTTEXT_VAULT_ROOT!;
    const projectTarget = { root: bindingRoot, workspaceId: workspace.id, ownerId: owner.id, folderPath: chosen.relativePath };
    const paused = await saveProjectMemoryPreference(projectTarget, { memoryPaused: true, expectedRevision: null });
    const newPath = "Archive/Renamed release notebook";
    await mkdir(path.join(bindingRoot, workspace.id, "Archive"));
    await rename(path.join(bindingRoot, workspace.id, chosen.relativePath), path.join(bindingRoot, workspace.id, newPath));
    await mkdir(path.join(bindingRoot, workspace.id, chosen.relativePath));
    const panelUrl = new URL("/api/agent/notebook-instructions", url);
    panelUrl.search = new URLSearchParams({ workspaceId: workspace.id, folderPath: newPath, connections: "1" }).toString();
    const pausedRecall = await fresh<RecalledProject>("recall", { project_id: locator });
    assert.equal(pausedRecall.project.status, "paused");
    assert.deepEqual(pausedRecall.decisions, []);
    const pausedPanel = await fetch(panelUrl, { headers: { Authorization: `Bearer ${appToken}` } });
    assert.equal(pausedPanel.status, 200);
    assert.equal((await pausedPanel.json()).lastNotebookRecall, null);
    const renamedTarget = { ...projectTarget, folderPath: newPath };
    assert.deepEqual(await readProjectMemoryPreference(renamedTarget), paused);
    await saveProjectMemoryPreference(renamedTarget, { memoryPaused: false, expectedRevision: paused.revision });
    for (const project_id of [locator, binding.project_id]) {
      const afterMove = await fresh<RecalledProject>("recall", { project_id });
      assert.equal(afterMove.project.folder_path, newPath);
      assert.equal(afterMove.incomplete, false);
      assert.deepEqual(afterMove.decisions.map(decision => decision.id), [markerRecord.itemId]);
    }
    assert.deepEqual((await isolated<RecalledProject>("recall", { project_id: binding.project_id })).decisions, []);
    const notebookList = new URL(`/api/agent/notebook-instructions?workspaceId=${workspace.id}&list=1`, url);
    const notebookResult = await fetch(notebookList, { headers: { Authorization: `Bearer ${appToken}` } });
    assert.equal(notebookResult.status, 200);
    const { paths } = await notebookResult.json() as { paths: string[] };
    assert(paths.includes(newPath));
    assert(!paths.includes(chosen.relativePath));
    assert.equal((await fetch(notebookList, { headers: { Authorization: `Bearer ${otherToken}` } })).status, 404);
    const panelResponse = await fetch(panelUrl, { headers: { Authorization: `Bearer ${appToken}` } });
    assert.equal(panelResponse.status, 200);
    const panel = await panelResponse.json() as { connections: Array<Record<string, unknown>>; lastNotebookRecall: string };
    assert(Number.isFinite(Date.parse(panel.lastNotebookRecall)));
    assert(panel.connections.some(connection => connection.name === "Fixture board editor"));
    assert(panel.connections.every(connection => Object.keys(connection).sort().join(",") === "name,recallAt,status"));
    assert.equal((await fetch(panelUrl, { headers: { Authorization: `Bearer ${writerToken}` } })).status, 403);
    assert.equal((await fetch(panelUrl, { headers: { Authorization: `Bearer ${otherToken}` } })).status, 404);
    panelUrl.searchParams.set("folderPath", chosen.relativePath);
    const replacementPanel = await fetch(panelUrl, { headers: { Authorization: `Bearer ${appToken}` } });
    assert.equal(replacementPanel.status, 200);
    const replacementSummary = await replacementPanel.json();
    assert(!("connections" in replacementSummary));
    assert(!("lastNotebookRecall" in replacementSummary));
    const revisedBinding = await write<SavedRecord>("remember", {
      project_id: locator, type: "decision", topic_key: "verify-notebook-binding",
      statement: "Revise the same decision at its new location.", idempotency_key: "binding-decision-update", if_match_hash: markerRecord.revision,
    });
    assert.equal(revisedBinding.itemId, markerRecord.itemId);
    assert(revisedBinding.relativePath.startsWith(newPath + "/"));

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

    const inbox = await write<{ relativePath: string }>("create_folder", { project_inbox: true });
    const inboxNote = await write<{ itemId: string }>("create_item", {
      capture: "Unresolved retention decision\n\nProject: unresolved\n\n## Current state\n\nRetain plain Markdown.",
      folder_path: inbox.relativePath, idempotency_key: "inbox-retention-fixture", project_memory: true,
    });
    const uncategorized = (await fresh<{ item: Item }>("read_item", { id: inboxNote.itemId })).item;
    const correction = { id: uncategorized.id, path: uncategorized.path, if_match_hash: uncategorized.hash,
      folder_path: ready.folder_path, idempotency_key: "file-retention-fixture", project_memory: true };
    const filed = await fresh<{ relativePath: string }>("move_item", correction);
    assert.deepEqual(await write("move_item", correction), filed);
    const filedItem = (await fresh<{ item: Item }>("read_item", { id: inboxNote.itemId })).item;
    assert.equal(filedItem.path, filed.relativePath);
    const revise = { id: filedItem.id, if_match_hash: filedItem.hash,
      body: `Project: ${project.project_id}\n\n## Current state\n\nSupersedes the earlier choice. Retain TextPack.`,
      idempotency_key: "revise-retention-fixture", project_memory: true };
    const revision = await fresh("update_item", revise);
    assert.deepEqual(await write("update_item", revise), revision);
    const revised = (await fresh<{ item: Item }>("read_item", { id: inboxNote.itemId })).item;
    assert.equal(revised.body, revise.body);
    assert.equal(revised.id, uncategorized.id);
    await write("update_item", { ...revise, idempotency_key: "stale-retention-fixture", body: "Wrong stale body." }, true);

    const record = {
      title: "Keep the archive machine-readable",
      body: "Status: adopted. Reason: independent verification needs a portable format. Source: https://example.test/decision/81001",
      kind: "note", folder_path: ready.folder_path, idempotency_key: "record-81001-adopted",
    };
    const created = await write<{ itemId: string; relativePath: string }>("create_item", record);
    assert.deepEqual(await fresh("create_item", record), created);
    const found = await fresh<{ results: Item[] }>("search", { query: "archive machine-readable", folder_path: ready.folder_path });
    assert.deepEqual(found.results.map(item => item.id), [created.itemId]);
    const searchArgs = { query: "achine", folder_path: ready.folder_path };
    const literal = await fresh<{ results: Item[] }>("search", searchArgs);
    assert.deepEqual(literal.results.map(item => item.id), [created.itemId]);
    assert.deepEqual(await fresh("search", { ...searchArgs, mode: "literal" }), literal);
    assert.deepEqual((await fresh<{ results: Item[] }>("search", { ...searchArgs, mode: "ranked" })).results, []);
    assert.deepEqual((await callCommand<{ results: Item[] }>("agent", freshToken, "search", {
      ...searchArgs, query: "archive", mode: "ranked",
    })).results.map(item => item.id), [created.itemId]);
    await fresh("search", { ...searchArgs, mode: "semantic" }, true);
    const searchUrl = new URL(`/api/vault/${workspace.id}/search`, url);
    searchUrl.searchParams.set("folder", ready.folder_path);
    searchUrl.searchParams.set("q", "achine");
    const webSearch = async (mode?: string) => {
      if (mode) searchUrl.searchParams.set("mode", mode);
      const response = await fetch(searchUrl, { headers: { Authorization: `Bearer ${appToken}` }, signal: AbortSignal.timeout(8_000) });
      return { status: response.status, body: await response.json() };
    };
    const webLiteral = await webSearch();
    assert.equal(webLiteral.status, 200);
    assert.equal(webLiteral.body.items[0].path, created.relativePath);
    assert.deepEqual(await webSearch("literal"), webLiteral);
    assert.deepEqual(await webSearch("ranked"), { status: 200, body: { items: [], truncated: false, skippedCount: 0 } });
    assert.equal((await webSearch("semantic")).status, 400);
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
    const viewFolder = (await write<{ relativePath: string }>("create_folder", {
      parent_path: "", name: "One-call board", idempotency_key: "one-call-board-folder",
    })).relativePath;
    const viewRequest = { folder_path: viewFolder, layout: "board", idempotency_key: "one-call-board" };
    type ViewReceipt = SavedRecord & { folder_id: string; url: string };
    type BoardList = {
      items: { id: string; workflow_status?: { value: string } }[];
      folder_view: { hash: string; layout: string; group_by: string };
    };
    const view = await write<ViewReceipt>("make_view", viewRequest);
    assert.equal(new URL(view.url).searchParams.get("folder"), view.folder_id);
    const directBoard = await callCommand<ViewReceipt>("agent", freshToken, "make_view", viewRequest);
    assert.deepEqual(directBoard, view);
    const board = { folder_id: view.folder_id, include_folder_view: true };
    const blank = await fresh<BoardList>("list_items", board);
    assert.equal(blank.folder_view.layout, "board");
    assert.equal(blank.folder_view.group_by, "status");
    assert.deepEqual(blank.items, []);
    const card = await write<SavedRecord>("create_item", {
      title: "Review the project brief", body: "Original annotations remain.", folder_path: viewFolder,
      idempotency_key: "one-call-board-card",
    });
    const notes = await write<SavedRecord>("create_item", {
      title: "Ordinary cached note", body: "Keep this file intact.", kind: "note", folder_path: viewFolder, fields: { customPreserved: "Original field" },
      idempotency_key: "one-call-board-notes",
    });
    const prior = await fresh<BoardList>("list_items", board);
    assert.equal(prior.items.find(item => item.id === card.itemId)?.workflow_status?.value, "not-started");
    await write("update_item", { id: card.itemId, if_match_hash: card.revision, fields: { status: "in-progress" }, idempotency_key: "one-call-board-move" });
    assert.deepEqual(await fresh<ViewReceipt>("make_view", viewRequest), view);
    const after = await fresh<BoardList>("list_items", board);
    assert.deepEqual(after.items.map(item => item.id), prior.items.map(item => item.id));
    assert.equal(after.items.find(item => item.id === card.itemId)?.workflow_status?.value, "in-progress");
    const originalNote = (await fresh<{ item: Item }>("read_item", { id: notes.itemId })).item;
    assert.equal(originalNote.hash, notes.revision);
    const adoptionPath = new URL(`/api/vault/${workspace.id}/items/${notes.itemId}/board-status`, url);
    const adoption = { operationId: crypto.randomUUID(), itemHash: originalNote.hash, viewHash: after.folder_view.hash, status: "done" };
    const sendAdoption = async (token: string, body: unknown, status: number) => {
      const result = await fetch(adoptionPath, {
        method: "POST", signal: AbortSignal.timeout(8_000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      assert.equal(result.status, status, await result.clone().text());
      return result.json();
    };
    await sendAdoption(appToken, { ...adoption, itemHash: "1".repeat(64) }, 409);
    await sendAdoption(appToken, { ...adoption, viewHash: "2".repeat(64) }, 409);
    await sendAdoption(writerToken, adoption, 403);
    const adopted = await sendAdoption(appToken, adoption, 200) as SavedRecord;
    assert.deepEqual(await sendAdoption(appToken, adoption, 200), adopted);
    assert.equal(adopted.itemId, originalNote.id);
    assert.equal(adopted.relativePath, originalNote.path);
    const changedNote = (await fresh<{ item: Item }>("read_item", { id: originalNote.id })).item;
    assert.equal(changedNote.body, originalNote.body);
    assert.deepEqual(changedNote.document.content.fields, { ...originalNote.document.content.fields, status: "done" });
    const withAdopted = await fresh<BoardList>("list_items", board);
    assert.equal(withAdopted.items.find(item => item.id === originalNote.id)?.workflow_status?.value, "done");
    await write("update_item", { id: originalNote.id, if_match_hash: changedNote.hash,
      fields: { status: "not-started" }, idempotency_key: "move-adopted-note-again" });

    await write("make_view", { ...viewRequest, layout: "list" }, true);
    await write("make_view", { ...viewRequest, layout: "list", idempotency_key: "replace-with-list" }, true);
    const listView = await write<ViewReceipt>("make_view", {
      ...viewRequest, layout: "list", idempotency_key: "replace-with-list", if_match_hash: after.folder_view.hash,
    });
    assert.equal(listView.folder_id, view.folder_id);
    assert.equal(listView.itemId, view.itemId);
    assert.equal(listView.url, view.url);
    assert.equal((await fresh<BoardList>("list_items", board)).folder_view.layout, "list");
    await isolated("make_view", { ...viewRequest, idempotency_key: "foreign-board" }, true);
    const readOnlyToken = (await createApiToken(owner.id, "Fixture view-only reader", { scopes: "read" })).raw;
    await connect(readOnlyToken, "Fixture view-only reader")("make_view", { ...viewRequest, idempotency_key: "read-only-board" }, true, 403);
    for (const [layout, collection] of [["gallery", "cards"], ["reader", "list"]] as const) {
      const folder = (await write<{ relativePath: string }>("create_folder", {
        parent_path: "", name: `One-call ${layout}`, idempotency_key: `one-call-${layout}-folder`,
      })).relativePath;
      const saved = await write<ViewReceipt>("make_view", { folder_path: folder, layout, idempotency_key: `one-call-${layout}` });
      const opened = await fresh<BoardList>("list_items", { folder_id: saved.folder_id, include_folder_view: true });
      assert.equal(opened.folder_view.layout, collection);
    }

    const authoredFolder = (await fresh<{ relativePath: string }>("create_folder", {
      parent_path: "", name: "Authored triage", idempotency_key: "authored-triage-folder",
    })).relativePath;
    const originalTriageNote = await write<SavedRecord>("create_item", {
      title: "Keep this note", kind: "note", body: "Independent prose.", folder_path: authoredFolder, idempotency_key: "authored-triage-note",
    });
    const authoredRequest = {
      folder_path: authoredFolder, idempotency_key: "authored-triage-board",
      blueprint: {
        name: "Intake triage",
        fields: [{ id: "status", label: "Triage", type: "enum", options: [
          { value: "queued", label: "Queued" }, { value: "cleared", label: "Cleared" },
        ] }],
        collection: { layout: "board", groupBy: "status" },
      },
    };
    const authored = await write<ViewReceipt & { layout: string }>("make_view", authoredRequest);
    assert.equal(authored.layout, "board");
    assert.deepEqual(await fresh<ViewReceipt>("make_view", authoredRequest), authored);
    assert.deepEqual(await fresh<ViewReceipt>("make_view", { ...authoredRequest, idempotency_key: "equivalent-triage-board" }), authored);
    await write("make_view", { ...authoredRequest, layout: "list" }, true);
    await write("make_view", { ...authoredRequest, blueprint: { ...authoredRequest.blueprint, script: "unsupported" } }, true);
    const triage = await fresh<BoardList>("list_items", { folder_id: authored.folder_id, include_folder_view: true });
    assert.equal(triage.folder_view.group_by, "status");
    assert.equal((await fresh<{ item: Item }>("read_item", { id: originalTriageNote.itemId })).item.hash, originalTriageNote.revision);
    const triageCard = await write<SavedRecord>("create_item", {
      title: "Review the intake", folder_path: authoredFolder, idempotency_key: "authored-triage-card",
    });
    const authoredCard = (await fresh<{ item: Item }>("read_item", { id: triageCard.itemId })).item;
    assert.equal(authoredCard.document.content.fields.status, "queued");
    await write("update_item", { id: triageCard.itemId, if_match_hash: authoredCard.hash,
      fields: { status: "cleared" }, idempotency_key: "authored-triage-move" });
    const refreshedTriage = await fresh<BoardList>("list_items", { folder_id: authored.folder_id, include_folder_view: true });
    assert.equal(refreshedTriage.items.find(entry => entry.id === triageCard.itemId)?.workflow_status?.value, "cleared");
    const plainSource = await fresh<{ relativePath: string }>("create_folder", {
      name: "Query board source", parent_path: "", idempotency_key: "query-board-source",
    });
    const queryBoardFolder = await fresh<{ relativePath: string }>("create_folder", {
      name: "Query board presentation", parent_path: "", idempotency_key: "query-board-target",
    });
    const boardFolders = (await fresh<{ folders: { id: string; path: string }[] }>("list_folders", {})).folders;
    const sourceFolderId = boardFolders.find(folder => folder.path === plainSource.relativePath)!.id;
    const queryNote = await fresh<SavedRecord>("create_item", {
      title: "An ordinary source note", body: "Keep these exact words.", kind: "note",
      folder_path: plainSource.relativePath, idempotency_key: "query-board-source-note",
    });
    const queryBoard = await fresh<ViewReceipt>("make_view", {
      folder_path: queryBoardFolder.relativePath, layout: "board", idempotency_key: "query-board-view",
      query: { record_type: "note", source_folder_id: sourceFolderId },
    });
    const hostedBoardCard = new URL(`/api/vault/${workspace.id}/items/${queryNote.itemId}/board-status`, url);
    const boardAdoption = {
      operationId: crypto.randomUUID(), itemHash: queryNote.revision, viewHash: queryBoard.revision, status: "done",
      queryBoard: { folderPath: queryBoardFolder.relativePath, folderId: queryBoard.folder_id },
    };
    const adoptQueryNote = (request: typeof boardAdoption, path = hostedBoardCard, token = appToken) => fetch(path, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    assert.equal((await adoptQueryNote({ ...boardAdoption, queryBoard: { ...boardAdoption.queryBoard, folderId: sourceFolderId } })).status, 409);
    const outsideCard = new URL(`/api/vault/${workspace.id}/items/${originalTriageNote.itemId}/board-status`, url);
    assert.equal((await adoptQueryNote({ ...boardAdoption, itemHash: originalTriageNote.revision }, outsideCard)).status, 409);
    const adoptionGrant = { root: process.env.TEXTTEXT_VAULT_ROOT!, workspaceId: workspace.id, actorUserId: owner.id };
    const adoptionEmail = "memory-other@example.test";
    const otherBoardEditor = (await createApiToken(other.id, "Fixture query board editor", { kind: "app", scopes: "sync" })).raw;
    const boardShare = await inviteVaultGrant({ ...adoptionGrant,
      scope: { type: "folder", key: queryBoardFolder.relativePath }, role: "viewer", email: adoptionEmail });
    const itemShare = await inviteVaultGrant({ ...adoptionGrant,
      scope: { type: "item", key: queryNote.itemId }, role: "editor", email: adoptionEmail });
    assert.equal((await adoptQueryNote(boardAdoption, hostedBoardCard, otherBoardEditor)).status, 404);
    assert(await changeVaultGrant({ ...adoptionGrant, scope: { type: "folder", key: queryBoardFolder.relativePath }, grantId: boardShare.id, revoke: true }));
    assert(await changeVaultGrant({ ...adoptionGrant, scope: { type: "item", key: queryNote.itemId }, grantId: itemShare.id, revoke: true }));
    const adoptedQueryNote = await adoptQueryNote(boardAdoption);
    assert.equal(adoptedQueryNote.status, 200, await adoptedQueryNote.clone().text());
    assert.deepEqual(await (await adoptQueryNote(boardAdoption)).json(), await adoptedQueryNote.json());
    const checkedQueryNote = (await fresh<{ item: Item }>("read_item", { id: queryNote.itemId })).item;
    assert.equal(checkedQueryNote.document.content.fields.status, "done");
    assert.equal(checkedQueryNote.document.content.body, "Keep these exact words.");
    assert.equal(checkedQueryNote.path, queryNote.relativePath);
    const queryBoardRead = await fresh<BoardList>("list_items", { folder_id: queryBoard.folder_id, include_folder_view: true });
    assert(queryBoardRead.items.some(entry => entry.id === queryNote.itemId && entry.workflow_status?.value === "done"));
    const queryFolder = (await fresh<{ relativePath: string }>("create_folder", {
      parent_path: "", name: "Current task query", idempotency_key: "current-task-query-folder",
    })).relativePath;
    const queryRequest = {
      folder_path: queryFolder, layout: "list", idempotency_key: "current-task-query",
      query: { record_type: "task", workflow_status: "in-progress" },
    };
    const queryCatalog = await write<{ folders: { id: string; path: string }[] }>("list_folders", {});
    const queryFolderId = queryCatalog.folders.find(folder => folder.path === queryFolder)!.id;
    const humanViewUrl = new URL(`/api/vault/${workspace.id}/folder-view`, url);
    const saveRecordView = (token: string, folderId: string, command = queryRequest) => fetch(humanViewUrl, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ folderId, command }),
    });
    assert.equal((await saveRecordView(writerToken, queryFolderId)).status, 403);
    assert.equal((await saveRecordView(appToken, view.folder_id)).status, 409);
    const createdQuery = await saveRecordView(appToken, queryFolderId);
    assert.equal(createdQuery.status, 200, await createdQuery.clone().text());
    const queryView = await createdQuery.json() as ViewReceipt;
    assert.equal(queryView.folder_id, queryFolderId);
    const repeatedQuery = await saveRecordView(appToken, queryFolderId);
    assert.equal(repeatedQuery.status, 200);
    assert.deepEqual(await repeatedQuery.json(), queryView);
    assert.equal((await saveRecordView(appToken, queryFolderId, { ...queryRequest, idempotency_key: "stale-human-query", layout: "reader" })).status, 409);
    assert.deepEqual(await write<ViewReceipt>("make_view", { ...queryRequest, idempotency_key: "same-query-through-mcp" }), queryView);
    const resultQuery = { folder_id: queryView.folder_id, include_folder_view: true };
    const matching = await fresh<BoardList>("list_items", resultQuery);
    assert.deepEqual(new Set(matching.items.map(item => item.id)), new Set([task.itemId, card.itemId]));
    assert.equal(new Set(matching.items.map(item => item.id)).size, 2);
    const queryPath = new URL(`/api/vault/${workspace.id}/items`, url);
    queryPath.searchParams.set("folderViews", queryFolder);
    const browserQuery = async (token: string) => {
      const response = await fetch(queryPath, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).query as { itemIds: string[]; incomplete: boolean };
    };
    assert.deepEqual(new Set((await browserQuery(appToken)).itemIds), new Set([task.itemId, card.itemId]));
    const nativeQueryPath = new URL(queryPath);
    nativeQueryPath.searchParams.set("queryOnly", "1");
    const nativeQuery = await fetch(nativeQueryPath, {
      headers: { Authorization: `Bearer ${appToken}` }, signal: AbortSignal.timeout(8_000),
    });
    assert.equal(nativeQuery.status, 200, await nativeQuery.clone().text());
    const onlyProjection = await nativeQuery.json() as { query: { viewHash: string; itemIds: string[] } };
    assert.deepEqual(Object.keys(onlyProjection), ["query"]);
    assert.equal(onlyProjection.query.viewHash, queryView.revision);
    assert.deepEqual(new Set(onlyProjection.query.itemIds), new Set([task.itemId, card.itemId]));

    const grant = { root: process.env.TEXTTEXT_VAULT_ROOT!, workspaceId: workspace.id, actorUserId: owner.id };
    const recipient = "memory-other@example.test";
    const viewer = (await createApiToken(other.id, "Fixture query viewer", { kind: "app", scopes: "sync" })).raw;
    await inviteVaultGrant({ ...grant, scope: { type: "folder", key: queryFolder }, email: recipient, role: "viewer" });
    assert.deepEqual((await browserQuery(viewer)).itemIds, []);
    const readCard = await inviteVaultGrant({ ...grant, scope: { type: "item", key: card.itemId }, email: recipient, role: "viewer" });
    assert.deepEqual((await browserQuery(viewer)).itemIds, [card.itemId]);
    assert(await changeVaultGrant({ ...grant, scope: { type: "item", key: card.itemId }, grantId: readCard.id, revoke: true }));
    assert.deepEqual((await browserQuery(viewer)).itemIds, []);

    await isolated("list_items", resultQuery, true);
    await write("make_view", { ...queryRequest, query: {}, idempotency_key: "empty-query" }, true);
    const scoped = await write<ViewReceipt>("make_view", {
      ...queryRequest, layout: "board", source_record_id: card.itemId,
      query: { ...queryRequest.query, source_folder_id: view.folder_id }, if_match_hash: queryView.revision,
      idempotency_key: "folder-scoped-query",
    });
    assert.equal(scoped.url, queryView.url);
    const narrowed = await fresh<BoardList>("list_items", resultQuery);
    assert.deepEqual(narrowed.items.map(item => [item.id, item.workflow_status?.value]), [[card.itemId, "in-progress"]]);
    const queryMetadata = await fetch(queryPath, {
      headers: { Authorization: `Bearer ${appToken}` }, signal: AbortSignal.timeout(8_000),
    });
    assert.equal(queryMetadata.status, 200);
    const queryDesign = await queryMetadata.json() as { files: { templateJSON: string }[] };
    const layoutExport = exportFolderDesign(JSON.parse(queryDesign.files[0].templateJSON));
    for (const privateValue of [view.folder_id, card.itemId, "Original annotations remain."]) {
      assert(!layoutExport.includes(privateValue));
    }
    const changedCard = (await write<{ item: Item }>("read_item", { id: card.itemId })).item;
    await write("update_item", { id: card.itemId, if_match_hash: changedCard.hash, fields: { status: "done" }, idempotency_key: "move-out-of-query" });
    assert.deepEqual((await fresh<BoardList>("list_items", resultQuery)).items, []);
    await write("make_view", {
      ...queryRequest, query: { record_type: "note", source_folder_id: view.folder_id },
      if_match_hash: scoped.revision, idempotency_key: "adopted-still-a-note",
    });
    assert.deepEqual((await fresh<BoardList>("list_items", resultQuery)).items.map(item => item.id), [notes.itemId]);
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
      if (starterId === "project-board") {
        await write("make_view", { folder_path: viewFolder, layout: "board", source_record_id: itemId,
          idempotency_key: "source-in-another-folder" }, true);
        const templateBoard = await fresh<ViewReceipt>("make_view", {
          folder_path: ready.folder_path, layout: "board", source_record_id: itemId, idempotency_key: "one-call-custom-board",
        });
        const result = await fresh<BoardList>("list_items", { folder_id: templateBoard.folder_id, include_folder_view: true });
        assert.equal(result.folder_view.layout, "board");
        assert.equal(result.items.find(item => item.id === itemId)?.workflow_status?.value, from);
      } else {
        await write("make_view", { folder_path: ready.folder_path, layout: "board",
          idempotency_key: "ambiguous-board-workflow" }, true);
      }
      const collaborationUrl = new URL(`/api/vault/${workspace.id}/items/${itemId}/collaboration`, url);
      const headers = { Authorization: `Bearer ${appToken}`, "Content-Type": "application/json", "X-TextText-Edit-Origin": "native-editor" };
      const opened = await fetch(collaborationUrl, { headers, signal: AbortSignal.timeout(8_000) });
      collaborationCalls++;
      assert.equal(opened.status, 200, `Open ${starterId}: ${await opened.clone().text()}`);
      const { update, epoch } = await opened.json() as { update: string; epoch: number };
      let editedBody = record.content.body;
      if (starterId === "decision-review") {
        const peer = new Y.Doc();
        try {
          Y.applyUpdate(peer, Buffer.from(update, "base64"));
          const before = Y.encodeStateVector(peer);
          const text = documentText(peer, "body");
          text.insert(text.length, " Additional live rationale.");
          editedBody = text.toString();
          const pushed = await fetch(collaborationUrl, { method: "POST", headers, signal: AbortSignal.timeout(8_000),
            body: JSON.stringify({ epoch, operationId: "edit-independent-rationale", updates: [Buffer.from(Y.encodeStateAsUpdate(peer, before)).toString("base64")] }),
          });
          collaborationCalls++;
          assert.equal(pushed.status, 200, await pushed.clone().text());
        } finally { peer.destroy(); }
      }
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, Buffer.from(update, "base64"));
        if (starterId === "decision-review") doc.clientID = 1;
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
      assert.equal(readBack.body, editedBody);
      assert.deepEqual(readBack.document.presentation.template, reference);

      if (starterId === "decision-review") {
        const stale = new Y.Doc();
        try {
          Y.applyUpdate(stale, Buffer.from(update, "base64"));
          stale.clientID = 4_294_967_295;
          const before = Y.encodeStateVector(stale);
          applyBoardFieldMove(stale, { itemId, path: relativePath, template: reference, field: "status", from, to: "declined" });
          const reply = await fetch(collaborationUrl, { method: "POST", headers, signal: AbortSignal.timeout(8_000),
            body: JSON.stringify({ epoch, operationId: "late-decline", updates: [Buffer.from(Y.encodeStateAsUpdate(stale, before)).toString("base64")] }),
          });
          collaborationCalls++;
          assert.equal(reply.status, 409, await reply.clone().text());
          assert.equal((await reply.json()).code, "board_status_changed");
          const current = (await fresh<{ item: Item }>("read_item", { id: itemId })).item;
          assert.equal(current.document.content.fields.status, "adopted");
          assert.equal(current.body, editedBody);
        } finally { stale.destroy(); }

        for (const [prior, next] of [["adopted", "open"], ["open", "adopted"]] as const) {
          const latest = await fetch(collaborationUrl, { headers, signal: AbortSignal.timeout(8_000) });
          collaborationCalls++;
          assert.equal(latest.status, 200, await latest.clone().text());
          const baseline = await latest.json() as { update: string; epoch: number };
          const later = new Y.Doc();
          try {
            Y.applyUpdate(later, Buffer.from(baseline.update, "base64"));
            const before = Y.encodeStateVector(later);
            applyBoardFieldMove(later, { itemId, path: relativePath, template: reference, field: "status", from: prior, to: next });
            const reply = await fetch(collaborationUrl, { method: "POST", headers, signal: AbortSignal.timeout(8_000),
              body: JSON.stringify({ epoch: baseline.epoch, operationId: `correct-decision-${next}`, updates: [Buffer.from(Y.encodeStateAsUpdate(later, before)).toString("base64")] }),
            });
            collaborationCalls++;
            assert.equal(reply.status, 200, await reply.clone().text());
            const current = (await fresh<{ item: Item }>("read_item", { id: itemId })).item;
            assert.equal(current.document.content.fields.status, next);
            assert.equal(current.body, editedBody);
          } finally { later.destroy(); }
        }
      }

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
      distinctForkMappings: 1, records: 2, createReplays: 1, restoreReplays: 1, wrongAccountReadsDenied: 2,
      inboxCorrections: 1, moveReplays: 1, updateReplays: 1, staleMemoryUpdatesDenied: 1,
      collaborationCalls, editablePageReadbacks: 2, staleBoardMovesDenied: 1, portableDesignsReused: 2 }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : "MCP project-memory acceptance failed");
  process.exitCode = 1;
}).finally(closeDatabaseConnections);
