import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createVaultFolder, listVaultProjectBindings, listVaultTextpacks, writeVaultTextpack } from "@/sync/engine/store";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { vaultToolDefinitions } from "../vault-contract";
import { parseWorkspaceToolInput } from "@/lib/ai/tools";
import { projectMemoryFolderName, projectMemoryFolderOperationId } from "@/lib/vault/project-memory-folder";
import { notebookForFolder } from "@/lib/vault/project-memory-path";
const readInstructions = vi.hoisted(() => vi.fn());
const onBeforeWrite = vi.hoisted(() => vi.fn());
const recordMemoryActivity = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/vault/project-memory-connection-activity", () => ({ recordProjectMemoryConnectionActivity: recordMemoryActivity }));
const authority = vi.hoisted(() => ({ owner: "actor", user: "actor", workspace: "workspace", projectMemory: true, pausedFolders: [] as string[], sharedWorkspace: false, sharedItems: [] as string[], grants: [] as unknown[], sharedFolders: [] as string[] }));
vi.mock("@/lib/store", async () => {
  const engine = await import("@/sync/engine/store");
  return {
    getUserIdBySub: async () => authority.user, getOwnedBlog: async () => ({ handle: "fixture", name: "Fixture" }), getBlogEditRecord: async () => ({ id: authority.workspace, ownerId: authority.owner }),
    readNotebookInstructions: readInstructions,
    readProjectMemoryPreference: async ({ folderPath }: { folderPath: string }) => ({
      accountEnabled: authority.projectMemory, paused: authority.pausedFolders.some(folder => notebookForFolder(folderPath) === folder),
    }),
    readVaultProjectFolder: engine.readVaultProjectFolder,
    resolveVaultProjectBinding: engine.resolveVaultProjectBinding,
    vaultProjectFolderMatches: engine.vaultProjectFolderMatches,
    bindVaultProject: (input: Parameters<typeof engine.bindVaultProject>[0] & { actorType: "external_agent" | "human" }) =>
      engine.bindVaultProject({ ...input, audit: { actorUserId: input.ownerId, actorType: input.actorType }, onReceipt: async () => {} }),
    readVaultTextpack: engine.readVaultTextpack,
    readVaultTextpackIdentity: engine.readVaultTextpackIdentity,
    writeVaultTextpack: (input: Parameters<typeof engine.writeVaultTextpack>[0] & { actorUserId: string; actorType: "external_agent" | "human" }) => {
      onBeforeWrite(input.relativePath);
      return engine.writeVaultTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} });
    },
    mutateVaultDocument: (input: Parameters<typeof engine.mutateVaultDocument>[0] & { actorUserId: string; actorType: "external_agent" | "human" }) => engine.mutateVaultDocument({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
    moveVaultTextpack: (input: Parameters<typeof engine.moveVaultTextpack>[0] & { actorUserId: string; actorType: "external_agent" | "human" }) => engine.moveVaultTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
    createVaultFolder: (input: Parameters<typeof engine.createVaultFolder>[0] & { actorUserId: string; actorType: "external_agent" | "human" }) => engine.createVaultFolder({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
  };
});
vi.mock("@/lib/vault/grants", () => ({
  activeVaultGrants: async () => authority.grants,
  isVaultMemoryPrivate: async (_workspace: string, _owner: string, folder: string, itemId?: string) =>
    !authority.sharedWorkspace && !authority.sharedFolders.includes(folder) && (!itemId || !authority.sharedItems.includes(itemId)),
  roleForVaultFolder: (_grants: unknown[], folder: string) => folder === "Research" && authority.grants.length ? "editor" : null,
  roleForVaultItem: () => null,
}));
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));
let root: string;
const audit = { actorUserId: "actor", actorType: "external_agent" as const };
const beforeCommit = vi.fn(async () => {});
const onReceipt = vi.fn(async () => {});
const input = () => ({ root, workspaceId: "workspace", operationId: "create-folder", relativePath: "Research", audit, beforeCommit, onReceipt });
const authInfo = { token: "fixture", clientId: "fixture", scopes: ["sync"], extra: { sub: "subject", userId: "actor", connectionId: "test-connection" } };
beforeEach(async () => {
  vi.clearAllMocks();
  readInstructions.mockResolvedValue(null);
  Object.assign(authority, { owner: "actor", user: "actor", workspace: "workspace", projectMemory: true, pausedFolders: [], sharedWorkspace: false, sharedItems: [], grants: [], sharedFolders: [] });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-folders-"));
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });
describe("canonical durable folder creation", () => {
  it("records only confirmed startup, guarded save and private recall for the authenticated connection", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const args = { project_id: "github.com/id/457" };
    const client = { authInfo: { ...authInfo, extra: { ...authInfo.extra, codexMemoryStartup: true, presenceConnectionId: "oauth-family" } } };
    await callTool("get_workspace", args, { authInfo });
    authority.projectMemory = false;
    await callTool("get_workspace", args, client);
    expect(recordMemoryActivity).not.toHaveBeenCalled();
    authority.projectMemory = true;
    await callTool("get_workspace", args, client);
    expect(recordMemoryActivity).toHaveBeenCalledExactlyOnceWith("actor", "oauth-family", "startupAt");

    const folder = await callTool("create_folder", args, client);
    const capture = { capture: "Relay agreement\n\nKeep the slow retry.", folder_path: folder.structuredContent!.relativePath,
      idempotency_key: "relay-agreement", project_memory: true };
    const rejected = await callTool("create_item", capture, { authInfo: { ...client.authInfo, scopes: ["read"] } });
    expect(rejected.isError).toBe(true);
    expect(recordMemoryActivity).toHaveBeenCalledTimes(1);
    const created = await callTool("create_item", capture, client);
    expect(created.isError).toBeUndefined();
    expect(recordMemoryActivity).toHaveBeenLastCalledWith("actor", "oauth-family", "saveAt");
    const id = created.structuredContent!.itemId as string;
    expect((await callTool("read_item", { id: "11111111-1111-4111-8111-111111111111" }, client)).isError).toBe(true);
    authority.sharedItems = [id];
    await callTool("read_item", { id }, client);
    expect(recordMemoryActivity).toHaveBeenCalledTimes(2);
    authority.sharedItems = [];
    await callTool("read_item", { id }, client);
    expect(recordMemoryActivity).toHaveBeenLastCalledWith("actor", "oauth-family", "recallAt");
    expect(recordMemoryActivity).toHaveBeenCalledTimes(3);
  });
  it("dispatches public creation against files and enforces read-only and parent grants", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { executeMcpTool } = await import("../tools");
    const args = { parent_path: "", name: "Research", idempotency_key: "public" };
    expect((await executeMcpTool("create_folder", args, { authInfo: { ...authInfo, scopes: ["readonly"] } })).isError).toBe(true);
    const created = await executeMcpTool("create_folder", args, { authInfo }); expect(created, JSON.stringify(created)).not.toHaveProperty("isError", true);
    expect((await listVaultTextpacks(input())).folders).toEqual(["Research"]);
    authority.owner = "other"; authority.grants = [{}];
    expect((await executeMcpTool("create_folder", { ...args, name: "Denied", idempotency_key: "denied" }, { authInfo })).isError).toBe(true);
    expect((await executeMcpTool("create_folder", { parent_path: "Research", name: "Allowed", idempotency_key: "child" }, { authInfo })).isError).not.toBe(true);
    expect((await listVaultTextpacks(input())).folders).toEqual(["Research", "Research/Allowed"]);
    authority.grants = [];
    expect((await executeMcpTool("create_folder", args, { authInfo })).isError).toBe(true);
  });
  it("exposes a stable retry key in the catalog and parses root creation", () => {
    const definition = vaultToolDefinitions().find(tool => tool.name === "create_folder")!;
    expect(definition.inputSchema.anyOf).toMatchObject([
      { required: ["parent_path", "name", "idempotency_key"] },
      { required: ["project_id"] },
      { required: ["project_inbox"] },
    ]);
    expect(parseWorkspaceToolInput("create_folder", { parent_path: "", name: "Research", idempotency_key: "create-folder" })).toEqual({ parent_path: "", name: "Research", idempotency_key: "create-folder" });
    expect(() => parseWorkspaceToolInput("create_folder", { project_id: "github.com/id/1204", parent_path: "" })).toThrow();
    expect(() => parseWorkspaceToolInput("get_workspace", { project_id: "https://user@github.com/org/project" })).toThrow();
  });
  it("uses the private inbox for unresolved records and corrects their folder without copying or replacing a note", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const inbox = { project_inbox: true };
    const lookup = await callTool("get_workspace", inbox, { authInfo });
    expect(lookup.structuredContent).toMatchObject({ project_inbox: { folder_path: "Project Memory Inbox", status: "missing", private: true } });
    authority.sharedFolders = ["Project Memory Inbox"];
    expect((await callTool("get_workspace", inbox, { authInfo })).structuredContent).toMatchObject({ project_inbox: { private: false } });
    expect((await callTool("create_folder", inbox, { authInfo })).isError).toBe(true);
    authority.sharedFolders = [];
    expect((await callTool("create_folder", inbox, { authInfo })).structuredContent).toEqual({ status: "folder_created", relativePath: "Project Memory Inbox", project_inbox: true });

    const project = await callTool("create_folder", { project_id: "github.com/id/1204" }, { authInfo });
    const destination = project.structuredContent!.relativePath as string;
    const relativePath = "Project Memory Inbox/Agreed decision.textpack";
    const itemId = "11111111-1111-4111-8111-111111111111";
    const otherId = "22222222-2222-4222-8222-222222222222";
    const projectPath = `${destination}/Agreed decision.textpack`;
    const save = (id: string, filePath: string, body: string) => {
      const document = emptyDocumentSnapshot();
      document.content.title = "Agreed decision";
      document.content.body = body;
      return writeVaultTextpack({ ...input(), itemId: id, relativePath: filePath, operationId: id, baseRevision: null, bytes: buildTextpack("Note", { document, markdown: `---\ntextTextId: ${id}\n---\n\n${body}` }) });
    };
    await save(itemId, relativePath, "Project: unresolved");
    await save(otherId, projectPath, "Existing owner note");
    const read = await callTool("read_item", { id: itemId }, { authInfo });
    const note = read.structuredContent!.item as { hash: string; path: string; status: string };
    expect(note).toMatchObject({ path: relativePath, status: "draft" });
    const move = { id: itemId, path: note.path, if_match_hash: note.hash, folder_path: destination, idempotency_key: "owner-correction" };
    expect((await callTool("move_item", move, { authInfo })).isError).toBe(true);
    expect((await listVaultTextpacks(input())).items.map(({ itemId, relativePath }) => [itemId, relativePath]))
      .toEqual(expect.arrayContaining([[itemId, relativePath], [otherId, projectPath]]));

    const otherProject = await callTool("create_folder", { project_id: "github.com/id/1205" }, { authInfo });
    const corrected = { ...move, folder_path: otherProject.structuredContent!.relativePath, idempotency_key: "owner-correction-confirmed" };
    const moved = await callTool("move_item", corrected, { authInfo });
    expect(moved.structuredContent).toMatchObject({ itemId, relativePath: `${corrected.folder_path}/Agreed decision.textpack`, status: "moved" });
    expect((await callTool("move_item", corrected, { authInfo })).structuredContent).toEqual(moved.structuredContent);
    expect((await callTool("read_item", { id: itemId }, { authInfo })).structuredContent).toMatchObject({
      item: { id: itemId, body: "Project: unresolved", hash: note.hash, status: "draft" },
    });
  });

  it("rechecks consent, workspace sharing, folder sharing and item access on automatic writes", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const project = { project_id: "github.com/id/1206" };
    const inbox = await callTool("create_folder", { project_inbox: true }, { authInfo });
    const folder = await callTool("create_folder", project, { authInfo });
    const destination = folder.structuredContent!.relativePath as string;
    const source = inbox.structuredContent!.relativePath as string;
    const capture = { title: "Agreed decision", body: "Make it reversible", kind: "note", folder_path: source, idempotency_key: "automatic", project_memory: true };
    authority.projectMemory = false;
    expect((await callTool("create_item", capture, { authInfo })).isError).toBe(true);
    authority.projectMemory = true;
    authority.sharedWorkspace = true;
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent).toMatchObject({ project: { private: false } });
    expect((await callTool("create_item", capture, { authInfo })).isError).toBe(true);
    authority.sharedWorkspace = false;
    authority.sharedFolders = [source];
    expect((await callTool("create_item", capture, { authInfo })).isError).toBe(true);
    expect((await listVaultTextpacks(input())).items).toEqual([]);
    authority.sharedFolders = [];
    const created = await callTool("create_item", capture, { authInfo });
    expect(created.isError, JSON.stringify(created.content)).not.toBe(true);
    const item = created.structuredContent!.item as { id: string; path: string; hash: string };
    const manual = { id: item.id, path: item.path, if_match_hash: item.hash, folder_path: destination, idempotency_key: "automatic-move" };
    const moveArgs = { ...manual, project_memory: true };
    const update = { id: item.id, if_match_hash: item.hash, body: "Revise it", project_memory: true };
    const human = { ...authInfo, extra: { ...authInfo.extra, actorType: "human" } };
    authority.sharedItems = [item.id];
    expect((await callTool("update_item", update, { authInfo: human })).isError).toBe(true);
    expect((await callTool("move_item", moveArgs, { authInfo })).isError).toBe(true);
    authority.sharedItems = [];
    authority.sharedFolders = [destination];
    expect((await callTool("move_item", moveArgs, { authInfo })).isError).toBe(true);
    authority.sharedFolders = [];
    authority.projectMemory = false;
    expect((await callTool("move_item", moveArgs, { authInfo })).isError).toBe(true);
    expect((await listVaultTextpacks(input())).items).toMatchObject([{ itemId: item.id, relativePath: item.path, revision: item.hash }]);
    expect((await callTool("move_item", manual, { authInfo })).structuredContent).toMatchObject({ itemId: item.id, status: "moved" });
    authority.projectMemory = true;
    const updated = await callTool("update_item", update, { authInfo: human });
    expect(updated.isError, JSON.stringify(updated.content)).not.toBe(true);
    expect((await callTool("read_item", { id: item.id }, { authInfo })).structuredContent).toMatchObject({ item: { body: "Revise it" } });
  });
  it.each([{ project_id: "github.com/id/1280" }, { project_inbox: true }])(
    "keeps a reserved folder available for provisioning after a premature automatic write (%j)",
    async (destination) => {
      vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
      const { callTool } = await import("../registry");
      const lookup = () => callTool("get_workspace", destination, { authInfo });
      const key = destination.project_inbox ? "project_inbox" : "project";
      const initial = (await lookup()).structuredContent?.[key] as { folder_path: string; status: string };
      expect(initial.status).toBe("missing");
      const capture = { title: "First decision", body: "Keep the dated receipt.", kind: "note", folder_path: initial.folder_path,
        idempotency_key: "first-capture", project_memory: true };
      const early = await callTool("create_item", capture, { authInfo });
      expect(early).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("Provision") }] });
      expect((await listVaultTextpacks(input())).folders).toEqual([]);
      expect((await lookup()).structuredContent?.[key]).toMatchObject({ status: "missing" });
      expect((await callTool("create_folder", destination, { authInfo })).structuredContent).toMatchObject({ status: "folder_created" });
      const saved = await callTool("create_item", capture, { authInfo });
      expect(saved.structuredContent).toMatchObject({ status: "written" });
      expect((await lookup()).structuredContent?.[key]).toMatchObject({ status: "ready" });
      expect((await listVaultTextpacks(input())).items).toHaveLength(1);
    }
  );
  it("blocks automatic lookup and writes in one paused notebook while explicit requests still work", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const project = { project_id: "github.com/id/1281" };
    const sibling = { project_id: "github.com/id/1282" };
    const paused = (await callTool("create_folder", project, { authInfo })).structuredContent!.relativePath as string;
    const active = (await callTool("create_folder", sibling, { authInfo })).structuredContent!.relativePath as string;
    const nested = `${paused}/Notes`;
    await callTool("create_folder", { parent_path: paused, name: "Notes", idempotency_key: "nested" }, { authInfo });
    authority.pausedFolders = [paused];
    readInstructions.mockResolvedValue({ effective: { text: "Cite the release receipt." } });
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent?.project)
      .toMatchObject({ status: "ready", private: true, memory_enabled: false, memory_paused: true, instructions: null });
    expect((await callTool("get_workspace", sibling, { authInfo })).structuredContent?.project)
      .toMatchObject({ memory_enabled: true, instructions: { text: "Cite the release receipt." } });
    const create = { kind: "note", title: "Decision", body: "Use the receipt", folder_path: nested, idempotency_key: "paused-note" };
    expect((await callTool("create_item", { ...create, project_memory: true }, { authInfo })).isError).toBe(true);
    const saved = await callTool("create_item", create, { authInfo });
    const item = saved.structuredContent!.item as { id: string; path: string; hash: string };
    const update = { id: item.id, if_match_hash: item.hash, body: "Use the dated receipt" };
    const human = { ...authInfo, extra: { ...authInfo.extra, actorType: "human" } };
    expect((await callTool("update_item", { ...update, project_memory: true }, { authInfo })).isError).toBe(true);
    expect((await callTool("update_item", update, { authInfo: human })).structuredContent).toMatchObject({ status: "written", itemId: item.id });
    const revised = (await callTool("read_item", { id: item.id }, { authInfo })).structuredContent!.item as typeof item;
    const move = { id: revised.id, if_match_hash: revised.hash, path: revised.path, folder_path: active, idempotency_key: "paused-move" };
    expect((await callTool("move_item", { ...move, project_memory: true }, { authInfo })).isError).toBe(true);
    expect((await callTool("move_item", move, { authInfo })).structuredContent).toMatchObject({ itemId: item.id, status: "moved" });
    const moved = (await callTool("read_item", { id: item.id }, { authInfo })).structuredContent!.item as typeof item;
    expect((await callTool("move_item", { id: moved.id, if_match_hash: moved.hash, path: moved.path,
      folder_path: nested, idempotency_key: "move-into-pause", project_memory: true }, { authInfo })).isError).toBe(true);
    const body = "Use the final dated receipt";
    const updated = await callTool("update_item", { ...update, body, if_match_hash: moved.hash, project_memory: true }, { authInfo: human });
    expect(updated.structuredContent, JSON.stringify(updated.content)).toMatchObject({ status: "written" });
    expect((await callTool("read_item", { id: item.id }, { authInfo })).structuredContent).toMatchObject({ item: { body } });
    authority.projectMemory = false;
    expect((await callTool("get_workspace", sibling, { authInfo })).structuredContent?.project).toMatchObject({ memory_enabled: false, instructions: null });
  });
  it("rechecks notebook pause between preflight and commit, and before returning a completed retry", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const project = { project_id: "github.com/id/1283" };
    const folder = (await callTool("create_folder", project, { authInfo })).structuredContent!.relativePath as string;
    const create = { kind: "note", title: "Stable decision", body: "Use the verified receipt",
      folder_path: folder, idempotency_key: "pause-during-write", project_memory: true };
    const denied = { isError: true, content: [{ text: expect.stringContaining("paused for this notebook") }] };
    onBeforeWrite.mockImplementationOnce(() => { authority.pausedFolders = [folder]; });
    expect(await callTool("create_item", create, { authInfo })).toMatchObject(denied);
    expect((await listVaultTextpacks(input())).items).toEqual([]);
    authority.pausedFolders = [];
    const accepted = await callTool("create_item", create, { authInfo });
    expect(accepted.structuredContent).toMatchObject({ status: "written" });
    expect((await callTool("create_item", create, { authInfo })).structuredContent).toEqual(accepted.structuredContent);
    onBeforeWrite.mockImplementationOnce(() => { authority.pausedFolders = [folder]; });
    expect(await callTool("create_item", create, { authInfo })).toMatchObject(denied);
    expect((await listVaultTextpacks(input())).items).toHaveLength(1);
  });
  it("looks up without creating and provisions once across concurrent clients", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const project = { project_id: "github.com/id/1204" };
    const lookup = await callTool("get_workspace", project, { authInfo: { ...authInfo, scopes: ["read"] } });
    expect(lookup.structuredContent).toMatchObject({ project: { ...project, status: "missing", memory_enabled: true } });
    const folderPath = (lookup.structuredContent?.project as { folder_path: string }).folder_path;
    expect((await listVaultTextpacks(input())).folders).toEqual([]);
    const [created, confirmed] = await Promise.all([
      callTool("create_folder", project, { authInfo }),
      callTool("create_folder", project, { authInfo: { ...authInfo, extra: { ...authInfo.extra, actorType: "human" } } }),
    ]);
    expect(created.structuredContent, JSON.stringify(created.content)).toEqual({ ...project, status: "folder_created", relativePath: folderPath });
    expect(confirmed.structuredContent, JSON.stringify(confirmed.content)).toEqual(created.structuredContent);
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent).toMatchObject({ project: { ...project, status: "ready", folder_path: folderPath } });
    const rule = { scope: "notebook", revision: "owner-revision", folderPath, text: "Cite the receipt." };
    readInstructions.mockResolvedValue({ effective: rule });
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent?.project)
      .toMatchObject({ instructions: rule });
    expect(readInstructions).toHaveBeenLastCalledWith({ workspaceId: "workspace", ownerId: "actor", root, folderPath },
      { requireMemoryOptIn: true });
    readInstructions.mockClear();
    authority.projectMemory = false;
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent?.project)
      .toMatchObject({ instructions: null });
    authority.projectMemory = true;
    authority.sharedFolders = [folderPath];
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent?.project)
      .toMatchObject({ instructions: null });
    expect(readInstructions).not.toHaveBeenCalled();
    authority.sharedFolders = [];


    const fork = await callTool("create_folder", { project_id: "github.com/id/1205" }, { authInfo });
    expect(fork.structuredContent?.relativePath).not.toBe(folderPath);
    expect((await listVaultTextpacks(input())).folders).toHaveLength(2);
    authority.workspace = "another";
    const scoped = await callTool("get_workspace", project, { authInfo });
    expect(scoped.structuredContent).toMatchObject({ project: { status: "missing" } });
    expect((scoped.structuredContent?.project as { folder_path: string }).folder_path).not.toBe(folderPath);
  });

  it("refuses a foreign path and follows the original physical project folder after a move", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const project = { project_id: "github.com/acme/project" };
    const lookup = await callTool("get_workspace", project, { authInfo });
    const folderPath = (lookup.structuredContent?.project as { folder_path: string }).folder_path;
    const folder = path.join(root, "workspace", folderPath);
    await fs.mkdir(folder);
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent).toMatchObject({ project: { status: "conflict" } });
    expect((await callTool("create_item", { title: "Automatic capture", body: "Still private", kind: "note",
      folder_path: folderPath, idempotency_key: "foreign-folder", project_memory: true }, { authInfo })).isError).toBe(true);
    expect(await fs.readdir(folder)).toEqual([]);
    expect((await callTool("create_folder", project, { authInfo })).isError).toBe(true);
    await fs.rmdir(folder);

    authority.projectMemory = false;
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent).toMatchObject({ project: { memory_enabled: false } });
    expect((await callTool("create_folder", project, { authInfo })).isError).toBe(true);
    authority.projectMemory = true;
    expect((await callTool("create_folder", project, { authInfo: { ...authInfo, scopes: ["read"] } })).isError).toBe(true);
    expect((await callTool("create_folder", project, { authInfo })).structuredContent?.status).toBe("folder_created");
    const task = { ...authInfo, extra: { ...authInfo.extra, folderAgentPath: folderPath } };
    expect((await callTool("get_workspace", project, { authInfo: task })).isError).toBe(true);
    expect((await callTool("create_folder", project, { authInfo: task })).isError).toBe(true);
    await fs.rename(folder, folder + " moved");
    await fs.mkdir(folder);
    const moved = await callTool("get_workspace", project, { authInfo });
    expect(moved.structuredContent).toMatchObject({ project: { status: "ready", folder_path: folderPath + " moved" } });
    expect((await callTool("create_folder", project, { authInfo })).structuredContent?.relativePath).toBe(folderPath + " moved");
    await fs.rm(path.join(folder + " moved", ".texttext-folder-id"));
    await fs.rm(folder + " moved", { recursive: true });
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent).toMatchObject({ project: { status: "conflict" } });


    authority.owner = "another-account";
    authority.grants = [{}];
    expect((await callTool("get_workspace", project, { authInfo })).isError).toBe(true);
    expect((await callTool("create_folder", project, { authInfo })).isError).toBe(true);
    authority.user = authority.owner;
    const otherAccount = await callTool("get_workspace", project, { authInfo });
    expect(otherAccount.structuredContent).toMatchObject({ project: { status: "missing" } });
    expect((otherAccount.structuredContent?.project as { folder_path: string }).folder_path).not.toBe(folderPath);
  });
  it("binds a named checkout by UUID and resolves aliases by stable ID after a move and same-name replacement", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const locator = "remote/" + "a".repeat(64);
    const ordinary = await callTool("create_folder", { name: "Release notes", parent_path: "", idempotency_key: "existing" }, { authInfo });
    const before = (await listVaultTextpacks(input())).folderIdentities[0];
    expect(ordinary.structuredContent?.relativePath).toBe(before.relativePath);
    authority.projectMemory = false;
    const bound = await callTool("bind_project", { folder_id: before.itemId, project_id: locator }, { authInfo });
    expect(bound.structuredContent, JSON.stringify(bound.content)).toMatchObject({ status: "project_bound",
      project_id: expect.stringMatching(/^[0-9a-f-]{36}$/), folder_id: before.itemId, folder_path: before.relativePath });
    const uuid = bound.structuredContent!.project_id;
    expect((await callTool("bind_project", { folder_id: before.itemId, project_id: "github.com/id/543" }, { authInfo })).isError).toBe(true);
    expect((await callTool("bind_project", { folder_id: before.itemId, project_id: uuid }, { authInfo })).structuredContent)
      .toEqual(bound.structuredContent);
    authority.projectMemory = true;
    await fs.mkdir(path.join(root, "workspace", "Archive"));
    await fs.rename(path.join(root, "workspace", before.relativePath), path.join(root, "workspace", "Archive", "Releases"));
    await fs.mkdir(path.join(root, "workspace", before.relativePath));
    const ready = { project: { canonical_project_id: uuid, folder_id: before.itemId, folder_path: "Archive/Releases", status: "ready" } };
    expect((await callTool("get_workspace", { project_id: uuid }, { authInfo })).structuredContent).toMatchObject(ready);
    expect((await callTool("get_workspace", { project_id: locator }, { authInfo })).structuredContent).toMatchObject(ready);
    expect(await listVaultProjectBindings({ ...input(), ownerId: "actor", authorize: beforeCommit })).toEqual(["Archive/Releases"]);
    expect(await listVaultProjectBindings({ ...input(), ownerId: "other", authorize: beforeCommit })).toEqual([]);
  });

  it("preserves previous hashed project receipts and gives distinct notebooks readable collision names", async () => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    const { callTool } = await import("../registry");
    const original = "github.com/id/188";
    const operationId = projectMemoryFolderOperationId("workspace", audit.actorUserId, original);
    const legacyPath = projectMemoryFolderName(operationId);
    await createVaultFolder({ ...input(), operationId, relativePath: legacyPath, project: true });
    const lookup = await callTool("get_workspace", { project_id: original }, { authInfo });
    expect(lookup.structuredContent).toMatchObject({ project: { project_id: original, folder_path: legacyPath, status: "ready" } });
    const metadata = (lookup.structuredContent!.project as { canonical_project_id: string });
    expect((await callTool("get_workspace", { project_id: metadata.canonical_project_id }, { authInfo })).structuredContent)
      .toMatchObject({ project: { folder_path: legacyPath, status: "ready" } });
    for (const [id, suffix] of [["github.com/id/189", ""], ["github.com/id/190", " ("]] as const) {
      const result = await callTool("create_folder", { project_id: id, project_name: "Readable notebook" }, { authInfo });
      expect(result.structuredContent?.relativePath).toMatch(suffix ? /^Readable notebook \([a-f0-9]{8}\)$/ : /^Readable notebook$/);
    }
  });
  it("creates a discoverable empty directory and retries the same durable result", async () => {
    const first = await createVaultFolder(input());
    expect(await createVaultFolder(input())).toEqual(first);
    expect((await listVaultTextpacks(input())).folders).toEqual(["Research"]);
    expect(onReceipt).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: "actor", result: first }));
  });
  it("supports children only under existing parents and rejects occupied case variants", async () => {
    await expect(createVaultFolder({ ...input(), relativePath: "Missing/Child" })).rejects.toThrow();
    await createVaultFolder(input());
    await createVaultFolder({ ...input(), operationId: "child", relativePath: "Research/Ideas" });
    await expect(createVaultFolder({ ...input(), operationId: "collision", relativePath: "research" })).rejects.toThrow("occupied");
    expect((await listVaultTextpacks(input())).folders).toEqual(["Research", "Research/Ideas"]);
  });
  it("recovers a committed intent before its receipt and rejects foreign case collisions", async () => {
    onReceipt.mockRejectedValueOnce(new Error("lost receipt acknowledgement"));
    await expect(createVaultFolder(input())).rejects.toThrow();
    await fs.unlink(path.join(root, "workspace", ".texttext", "receipts", "create-folder.json"));
    await fs.rename(path.join(root, "workspace", "Research"), path.join(root, "removed-first-attempt"));
    await fs.mkdir(path.join(root, "workspace", "research"));
    await expect(createVaultFolder(input())).rejects.toThrow("occupied");
    await fs.rmdir(path.join(root, "workspace", "research"));
    expect((await createVaultFolder(input())).status).toBe("folder_created");
    expect((await listVaultTextpacks(input())).folders).toEqual(["Research"]);
  });
  it.each(["Fake.textpack", "Bad?", "CON", "Trailing."])("rejects folder names native clients cannot materialize: %s", async relativePath => {
    await expect(createVaultFolder({ ...input(), relativePath })).rejects.toThrow("Invalid folder");
  });
  it("rejects traversal and symlinks without touching outside content", async () => {
    await expect(createVaultFolder({ ...input(), relativePath: "../Escape" })).rejects.toThrow();
    await listVaultTextpacks(input());
    await fs.symlink(root, path.join(root, "workspace", "Link"));
    await expect(createVaultFolder({ ...input(), relativePath: "Link/Escape" })).rejects.toThrow("Parent folder");
    await expect(fs.stat(path.join(root, "Escape"))).rejects.toThrow();
  });
  it("rejects reused keys and revoked replay, including receipt-only recovery", async () => {
    await expect(createVaultFolder({ ...input(), receiptOnly: true })).rejects.toThrow("No completed receipt");
    const first = await createVaultFolder(input());
    expect(await createVaultFolder({ ...input(), receiptOnly: true })).toEqual(first);
    await expect(createVaultFolder({ ...input(), relativePath: "Elsewhere" })).rejects.toThrow("reused");
    beforeCommit.mockRejectedValueOnce(new Error("revoked"));
    await expect(createVaultFolder(input())).rejects.toThrow("revoked");
  });
  it("recovers a lost audit acknowledgement without repeating or recreating the directory", async () => {
    onReceipt.mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(createVaultFolder(input())).rejects.toThrow("audit unavailable");
    const result = await createVaultFolder(input());
    expect(result.relativePath).toBe("Research");
    const receipts = await fs.readdir(path.join(root, "workspace", ".texttext", "receipts"));
    expect(receipts).toHaveLength(1);
    await fs.rename(path.join(root, "workspace", "Research"), path.join(root, "removed-after-receipt"));
    expect(await createVaultFolder(input())).toEqual(result);
    await expect(fs.stat(path.join(root, "workspace", "Research"))).rejects.toThrow();
  });
  it("rechecks permission immediately before journaling", async () => {
    beforeCommit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("revoked"));
    await expect(createVaultFolder(input())).rejects.toThrow("revoked");
    await expect(fs.stat(path.join(root, "workspace", "Research"))).rejects.toThrow();
  });
});
