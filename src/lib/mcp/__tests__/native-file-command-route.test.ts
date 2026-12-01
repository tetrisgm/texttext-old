import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
const mocks = vi.hoisted(() => ({ audit: vi.fn(async () => {}), presence: vi.fn(), itemScope: "", humanEditor: true }));
vi.mock("@/lib/api-tokens", () => ({
  resolveApiToken: async (authorization: string | null) => {
    if (authorization === "Bearer fixture") return { id: "connection", kind: "app", sub: "subject", userId: "owner", scopes: "sync" };
    if (authorization === "Bearer scoped" && mocks.itemScope) return { id: "scoped", kind: "agent", sub: "subject", userId: "owner", scopes: mocks.itemScope };
    return null;
  },
}));
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));
vi.mock("@/app/api/sync/v1/auth", () => ({ resolveSyncWorkspace: async () => ({ sub: "subject", userId: "owner", blog: { handle: "fixture" } }) }));
vi.mock("../vault-agent-presence", async original => ({
  ...await original<typeof import("../vault-agent-presence")>(), withVaultAgentPresence: mocks.presence,
}));
vi.mock("@/app/api/vault/scoped-auth", () => ({
  authorizeVaultItemUsingMetadata: async (request: Request) => ({ root, actorUserId: "owner", canUseHumanPresence: mocks.humanEditor,
    canAttributeNativeEditor: request.headers.get("authorization") === "Bearer fixture" }),
  authorizeVaultItemAtPath: async (request: Request) => ({ actorUserId: request.headers.get("x-test-changed-actor") ?? "owner",
    canUseHumanPresence: mocks.humanEditor, canAttributeNativeEditor: request.headers.get("authorization") === "Bearer fixture" }),
}));
vi.mock("@/lib/store", async () => {
  const engine = await import("@/sync/engine/store");
  return {
    VaultBusyError: engine.VaultBusyError,
    getUserIdBySub: async () => "owner", getOwnedBlog: async () => ({ handle: "fixture", name: "Fixture" }), getBlog: async () => ({ handle: "fixture", name: "Fixture" }), getBlogEditRecord: async () => ({ id: "workspace", ownerId: "owner" }),
    listVaultTextpacks: engine.listVaultTextpacks,
    createVaultFolder: (input: Parameters<typeof engine.createVaultFolder>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.createVaultFolder({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: mocks.audit }),
    readVaultPreview: async (input: Parameters<typeof engine.readVaultTextpack>[0]) => {
      const pack = await engine.readVaultTextpack({ ...input, includeDates: true });
      return pack ? { ...await (await import("@/lib/vault/pack-preview.server")).previewTextpack(pack.bytes, true),
        sourceBytes: pack.bytes.byteLength, updatedAt: pack.updatedAt?.toISOString() } : null;
    },
    moveVaultTextpack: (input: Parameters<typeof engine.moveVaultTextpack>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) =>
      engine.moveVaultTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: mocks.audit }),
    searchVaultTextpacks: async (input: Parameters<typeof engine.listVaultTextpacks>[0], entries: { itemId: string }[], query: string) => {
      const items = [];
      for (const entry of entries) { const pack = await engine.readVaultTextpack({ ...input, itemId: entry.itemId }); if (!pack) continue; const preview = await (await import("@/lib/vault/pack-preview.server")).previewTextpack(pack.bytes, true); if ((preview.title + preview.excerpt).includes(query)) items.push({ path: pack.relativePath, title: preview.title, snippet: preview.excerpt }); }
      return { items, truncated: false };
    },
    readVaultTextpackIdentity: engine.readVaultTextpackIdentity, readVaultTextpack: engine.readVaultTextpack,
    readVaultCollaboration: engine.readVaultCollaboration,
    joinVaultPresence: engine.joinVaultPresence, updateVaultPresence: engine.updateVaultPresence, leaveVaultPresence: engine.leaveVaultPresence,
    advanceVaultPassage: (input: Parameters<typeof engine.advanceVaultPassage>[0]) => engine.advanceVaultPassage({ ...input, onReceipt: mocks.audit }),
    stopVaultPassage: (input: Parameters<typeof engine.stopVaultPassage>[0]) => engine.stopVaultPassage({ ...input, onReceipt: mocks.audit }),
    mutateVaultDocument: (input: Parameters<typeof engine.mutateVaultDocument>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.mutateVaultDocument({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: mocks.audit }),
    writeVaultTextpack: (input: Parameters<typeof engine.writeVaultTextpack>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.writeVaultTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: mocks.audit }),
  };
});
import { POST } from "@/app/api/app/commands/route";
import { POST as runCLICommand } from "@/app/api/agent/commands/route";
import { POST as stopPassage } from "@/app/api/vault/[workspaceId]/items/[itemId]/passage/route";
import { readVaultPresence } from "@/sync/engine/store";
import { MCP_PROTOCOL_VERSION } from "../protocol";
import { handleMcpRequest } from "../streamable-http";
let root: string;
beforeEach(async () => { vi.clearAllMocks(); mocks.itemScope = ""; mocks.humanEditor = true; root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-native-contract-")); vi.stubEnv("TEXTTEXT_VAULT_ROOT", root); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });
async function command(name: string, args: Record<string, unknown>) {
  const response = await POST(new Request("https://texttext.app/api/app/commands", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, args }) }));
  const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(200); return result.result;
}
describe("native file command response and human attribution", () => {
  it("creates an empty folder through the native route and replays the same receipt", async () => {
    const args = { parent_path: "", name: "Empty folder", idempotency_key: "native-folder" };
    const created = await command("create_folder", args);
    expect(created).toEqual({ status: "folder_created", relativePath: "Empty folder" });
    expect(await command("create_folder", args)).toEqual(created);
    const { listVaultTextpacks } = await import("@/sync/engine/store");
    const manifest = await listVaultTextpacks({ root, workspaceId: "workspace" });
    expect(manifest.folders).toContain("Empty folder");expect(manifest.items).toEqual([]);
    expect(mocks.presence).not.toHaveBeenCalled();
    for (const [receipt] of mocks.audit.mock.calls as unknown as [{ actorType: string }][]) expect(receipt.actorType).toBe("human");
  });

  it("creates, reads and appends through the actual native route with stable public fields", async () => {
    const created = await command("create_item", { title: "Native note", body: "Human body", kind: "note", idempotency_key: "create" });
    expect(created.item.id).toMatch(/^[a-f0-9-]{36}$/); expect(created.itemId).toBe(created.item.id);
    expect(created.item.hash).toBe(created.revision); expect(created.item.title).toBe("Native note");
    const { listVaultTextpacks } = await import("@/sync/engine/store");
    const manifest = () => listVaultTextpacks({ root, workspaceId: "workspace" });
    const initial = (await manifest()).items.find(item => item.itemId === created.item.id);
    expect(initial).toMatchObject({ revision: created.revision, lifecycle: expect.any(String) });
    expect(initial).not.toHaveProperty("restoreFromRevision");
    const first = await command("read_item", { id: created.item.id });
    expect(first.markdown).toContain("Human body"); expect(first.item.hash).toBe(created.item.hash);
    const append = { id: created.item.id, markdown: "Native append", if_match_hash: first.item.hash, idempotency_key: "append" };
    const written = await command("append_to_item", append);
    expect(written.item.id).toBe(created.item.id); expect(written.item.title).toBe("Native note");
    expect(await command("append_to_item", append)).toEqual(written);
    expect((await manifest()).items.find(item => item.itemId === created.item.id)).toMatchObject({
      revision: written.revision, lifecycle: initial?.lifecycle,
    });
    const read = await command("read_item", { id: created.item.id });
    expect(read.markdown).toContain("Human body\n\nNative append");
    expect(mocks.presence).not.toHaveBeenCalled();
    expect(mocks.audit.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const [receipt] of mocks.audit.mock.calls as unknown as [{ actorType: string }][]) expect(receipt.actorType).toBe("human");
  });
  it("files a shortcut bookmark in an ordinary folder, moves it by revision and lists newest files first", async () => {
    await command("create_folder", { parent_path: "", name: "Projects", idempotency_key: "projects" });
    await command("create_folder", { parent_path: "Projects", name: "Research", idempotency_key: "research" });
    const folders = await command("list_folders", {});
    expect(folders.folders).toContainEqual(expect.objectContaining({ id: expect.stringMatching(/^folder_/), path: "Projects/Research" }));

    const older = await command("create_item", { kind: "note", title: "Old note", folder_path: "", idempotency_key: "old" });
    const url = "https://example.test/article";
    const created = await command("create_item", { kind: "bookmark", title: "Saved article", fields: { sourceUrl: url },
      folder_path: "Projects/Research", idempotency_key: "bookmark" });
    expect(created.item).toMatchObject({ kind: "bookmark", source_url: url, folder_path: "Projects/Research" });
    const from = await command("read_item", { id: created.item.id });
    const move = { id: created.item.id, path: from.item.path, if_match_hash: from.item.hash, folder_path: "", idempotency_key: "move-root" };
    const receipt = await command("move_item", move);
    expect(receipt).toMatchObject({ status: "moved", itemId: created.item.id, relativePath: expect.stringMatching(/^Saved article-.*\.textpack$/) });
    expect(await command("move_item", move)).toEqual(receipt);
    const moved = await command("read_item", { id: created.item.id });
    expect(moved.item).toMatchObject({ id: created.item.id, hash: created.item.hash, folder_path: "", source_url: url });

    const oldTime = new Date("2026-10-01T12:00:00.000Z");
    const newTime = new Date("2026-11-01T12:00:00.000Z");
    await fs.utimes(path.join(root, "workspace", older.item.path), oldTime, oldTime);
    await fs.utimes(path.join(root, "workspace", moved.item.path), newTime, newTime);
    const recent = await command("list_items", { sort: "modified", limit: 2 });
    expect(recent.items).toMatchObject([
      { id: moved.item.id, updated_at: newTime.toISOString(), kind: "bookmark", source_url: url, folder_path: "" },
      { id: older.item.id, updated_at: oldTime.toISOString(), kind: "note", folder_path: "" },
    ]);
  });

  it("files a Shortcut, CLI note and hosted MCP bookmark privately at root with legacy-named folders present", async () => {
    for (const name of ["Notes", "Bookmarks"]) {
      await command("create_folder", { parent_path: "", name, idempotency_key: name });
    }
    const shortcut = await command("create_item", { kind: "note", title: "Shortcut note", idempotency_key: "shortcut" });
    const cliResponse = await runCLICommand(new Request("https://texttext.app/api/agent/commands", {
      method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer fixture" },
      body: JSON.stringify({ name: "create_item", arguments: { capture: "CLI note", idempotency_key: "cli" } }),
    }));
    const cli = await cliResponse.json();
    expect(cliResponse.status, JSON.stringify(cli)).toBe(200);
    const mcpResponse = await handleMcpRequest(new Request("https://texttext.app/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", authorization: "Bearer fixture",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION, "mcp-method": "tools/call", "mcp-name": "create_item" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        _meta: { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "fixture", version: "1.0.0" } },
        name: "create_item", arguments: { capture: "https://example.test/reference", idempotency_key: "hosted-mcp" },
      } }),
    }));
    const mcp = await mcpResponse.json();
    expect(mcpResponse.status, JSON.stringify(mcp)).toBe(200);
    for (const [result, kind] of [[shortcut, "note"], [cli.structuredContent, "note"], [mcp.result?.structuredContent, "bookmark"]]) {
      expect(result).toMatchObject({
        item: { folder_path: "", status: "draft", kind, path: expect.stringMatching(/^[^/]+\.textpack$/) },
        receipt: { saved_to: "", kind },
      });
    }
    const { listVaultTextpacks } = await import("@/sync/engine/store");
    const manifest = await listVaultTextpacks({ root, workspaceId: "workspace" });
    expect(manifest.items.map(entry => entry.relativePath).sort()).toEqual(
      [shortcut, cli.structuredContent, mcp.result.structuredContent].map(result => result.item.path).sort(),
    );
  });

  it("decodes create, capture, read, append and search using the production Swift response structs", async () => {
    const created = await command("create_item", { title: "Native decoder", body: "needle", kind: "note" });
    const captured = await command("create_item", { capture: "Capture decoder needle", idempotency_key: "capture" });
    expect(captured.receipt).toMatchObject({ item_id: captured.item.id, kind: "note", saved_to: "", title: captured.item.title, path: captured.item.path });
    const read = await command("read_item", { id: created.item.id });
    const appended = await command("append_to_item", { id: created.item.id, markdown: "next", if_match_hash: read.item.hash });
    const search = await command("search", { query: "needle" });
    expect(search.results).toHaveLength(2);
    expect(search.results[0]).toMatchObject({ slug: expect.any(String), kind: "note", status: "draft", folder_path: "", hash: expect.any(String), title: expect.any(String), snippet: expect.any(String) });
    expect(search.items).toEqual(search.results);
    // Compile the actual shipped Decodable definitions, not a TS approximation.
    if (process.platform === "darwin") {
      const source = await fs.readFile("mac/Sources/TextTextFileProviderKit/LiveTextTextSyncAPI.swift", "utf8");
      const start = source.indexOf("public struct TextTextAgentCommandItem");
      const end = source.indexOf("public struct TextTextCLIInventory");
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const definitions = source.slice(start, end);
      const fixture = path.join(root, "responses.json");
      await fs.writeFile(fixture, JSON.stringify([created, captured, read, appended, search].map(structuredContent => ({ structuredContent, content: [] }))));
      const script = path.join(root, "decode.swift");
      await fs.writeFile(script, "import Foundation\n" + definitions + '\nlet replies = try JSONDecoder().decode([TextTextAgentCommandReply].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))\nprecondition(replies.count == 5)\n');
      execFileSync("swift", [script, fixture], { timeout: 60000, stdio: "pipe" });
    }
  }, 70000);
  it("rejects an actor override in untrusted native JSON arguments", async () => {
    const response = await POST(new Request("https://texttext.app/api/app/commands", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "create_item", args: { title: "spoof", actorType: "external_agent" } }) }));
    expect(response.status).toBe(409); expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("starts a named MCP cursor, rejects agent Stop, and returns a durable human Stop to the CLI", async () => {
    const created = await command("create_item", { title: "Progressive note", body: "Opening. Replace this. Ending.", kind: "note" });
    const itemId = created.item.id as string;
    const args = { id: itemId, start: 9, end: 22, expected_text: "Replace this.",
      replacement_text: "accepted ".repeat(100), if_match_hash: created.item.hash, idempotency_key: "external-live" };
    const mcp = handleMcpRequest(new Request("https://texttext.app/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", authorization: "Bearer fixture",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION, "mcp-method": "tools/call", "mcp-name": "write_passage" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        _meta: { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "fixture", version: "1.0.0" } },
        name: "write_passage", arguments: args,
      } }),
    }));
    let streamId: string | undefined;
    try {
      await vi.waitFor(async () => {
        const row = (await readVaultPresence({ root, workspaceId: "workspace", itemId }))?.presence.find(peer => peer.passageStreamId && peer.awareness);
        expect(row?.userName).toBe("Connected agent");
        streamId = row?.passageStreamId;
      }, { timeout: 3000 });
      const stop = () => stopPassage(new Request("https://texttext.app/passage", {
        method: "POST", body: JSON.stringify({ streamId }),
      }), { params: Promise.resolve({ workspaceId: "workspace", itemId }) });
      mocks.humanEditor = false;
      expect((await stop()).status).toBe(403);
      mocks.humanEditor = true;
      const stopped = await stop();
      expect(stopped.status).toBe(200);
      const receipt = await stopped.json();
      expect(receipt).toMatchObject({ state: "stopped", streamId, reason: "stopped_by_person" });
      expect(receipt.appliedChars).toBeGreaterThan(0);
      expect(receipt.appliedChars).toBeLessThan(args.replacement_text.length);
      const live = await (await mcp).json();
      expect(live.result?.structuredContent).toMatchObject(receipt);
      const cli = await runCLICommand(new Request("https://texttext.app/api/agent/commands", {
        method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer fixture" },
        body: JSON.stringify({ name: "write_passage", arguments: args }),
      }));
      expect((await cli.json()).structuredContent).toEqual(receipt);
      const final = await command("read_item", { id: itemId });
      expect(final.markdown).toContain(`Opening. ${args.replacement_text.slice(0, receipt.appliedChars)} Ending.`);
      expect((await readVaultPresence({ root, workspaceId: "workspace", itemId }))?.presence).toEqual([]);
    } finally { await mcp; }
  });

  it("reserves an empty stopped cursor only for the native app's revalidated actor and exact item", async () => {
    const created = await command("create_item", { title: "Early stop", body: "Opening. Replace this. Ending.", kind: "note" });
    const itemId = created.item.id as string;
    const nativeKey = `native-passage:${itemId}:${"a".repeat(64)}`;
    const streamId = createHash("sha256").update(JSON.stringify(["external-passage", "owner", nativeKey])).digest("hex");
    const stop = (headers: Record<string, string>, id = itemId) => stopPassage(new Request("https://texttext.app/passage", {
      method: "POST", headers, body: JSON.stringify({ streamId, nativeKey }),
    }), { params: Promise.resolve({ workspaceId: "workspace", itemId: id }) });
    const native = { authorization: "Bearer fixture" };
    expect((await stop({})).status).toBe(403);
    expect((await stop({ ...native, "x-test-changed-actor": "other" })).status).toBe(403);
    expect((await stop(native, "another-item")).status).toBe(404);
    expect(await (await stop(native)).json()).toMatchObject({ state: "stopped", appliedChars: 0 });
    const write = await runCLICommand(new Request("https://texttext.app/api/agent/commands", {
      method: "POST", headers: { ...native, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "write_passage", arguments: { id: itemId, start: 9, end: 22, expected_text: "Replace this.",
        replacement_text: "Late write", if_match_hash: created.item.hash, idempotency_key: nativeKey } }),
    }));
    expect((await write.json()).structuredContent).toMatchObject({ state: "stopped", appliedChars: 0 });
    expect((await command("read_item", { id: itemId })).markdown).toContain("Opening. Replace this. Ending.");
  });

  it("allows a current item-edit token and refuses a read token", async () => {
    const created = await command("create_item", { title: "Scoped passage", body: "Original", kind: "note" });
    const args = { id: created.item.id, start: 0, end: 8, expected_text: "Original",
      replacement_text: "Updated", if_match_hash: created.item.hash, idempotency_key: "scoped-edit" };
    const scoped = async () => {
      const response = await handleMcpRequest(new Request("https://texttext.app/api/mcp", {
        method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer scoped",
          "mcp-protocol-version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "write_passage", arguments: args } }),
      }));
      return { response, body: await response.json() };
    };
    mocks.itemScope = `item:${args.id}:read`;
    expect((await scoped()).body.result?.structuredContent).toBeUndefined();
    mocks.itemScope = `item:${args.id}:edit`;
    expect((await scoped()).body.result?.structuredContent).toMatchObject({ state: "completed", appliedChars: 7 });
  });
});
