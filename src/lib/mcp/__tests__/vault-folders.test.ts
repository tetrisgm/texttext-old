import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createVaultFolder, listVaultTextpacks, writeVaultTextpack } from "@/sync/engine/store";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { vaultToolDefinitions } from "../vault-contract";
import { parseWorkspaceToolInput } from "@/lib/ai/tools";
const readInstructions = vi.hoisted(() => vi.fn());
const authority = vi.hoisted(() => ({ owner: "actor", user: "actor", workspace: "workspace", projectMemory: true, sharedWorkspace: false, sharedItems: [] as string[], grants: [] as unknown[], sharedFolders: [] as string[] }));
vi.mock("@/lib/store", async () => {
  const engine = await import("@/sync/engine/store");
  return {
    getUserIdBySub: async () => authority.user, getOwnedBlog: async () => ({ handle: "fixture", name: "Fixture" }), getBlogEditRecord: async () => ({ id: authority.workspace, ownerId: authority.owner }),
    readNotebookInstructions: readInstructions,
    getAccountProjectMemory: async () => authority.projectMemory,
    readVaultProjectFolder: engine.readVaultProjectFolder,
    readVaultTextpack: engine.readVaultTextpack,
    readVaultTextpackIdentity: engine.readVaultTextpackIdentity,
    writeVaultTextpack: (input: Parameters<typeof engine.writeVaultTextpack>[0] & { actorUserId: string; actorType: "external_agent" | "human" }) => engine.writeVaultTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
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
  Object.assign(authority, { owner: "actor", user: "actor", workspace: "workspace", projectMemory: true, sharedWorkspace: false, sharedItems: [], grants: [], sharedFolders: [] });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-folders-"));
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });
describe("canonical durable folder creation", () => {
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

  it("fails closed for a foreign path, a removed marker, and callers outside owner scope", async () => {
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
    expect((await callTool("get_workspace", project, { authInfo })).structuredContent).toMatchObject({ project: { status: "conflict" } });
    expect((await callTool("create_folder", project, { authInfo })).isError).toBe(true);

    authority.owner = "another-account";
    authority.grants = [{}];
    expect((await callTool("get_workspace", project, { authInfo })).isError).toBe(true);
    expect((await callTool("create_folder", project, { authInfo })).isError).toBe(true);
    authority.user = authority.owner;
    const otherAccount = await callTool("get_workspace", project, { authInfo });
    expect(otherAccount.structuredContent).toMatchObject({ project: { status: "missing" } });
    expect((otherAccount.structuredContent?.project as { folder_path: string }).folder_path).not.toBe(folderPath);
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
    await fs.rmdir(path.join(root, "workspace", "Research"));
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
    await fs.rmdir(path.join(root, "workspace", "Research"));
    expect(await createVaultFolder(input())).toEqual(result);
    await expect(fs.stat(path.join(root, "workspace", "Research"))).rejects.toThrow();
  });
  it("rechecks permission immediately before journaling", async () => {
    beforeCommit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("revoked"));
    await expect(createVaultFolder(input())).rejects.toThrow("revoked");
    await expect(fs.stat(path.join(root, "workspace", "Research"))).rejects.toThrow();
  });
});
