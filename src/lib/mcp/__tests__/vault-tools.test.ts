import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { validateTemplateDefinition } from "@/lib/presentation/schema";
import { createFolderViewPack, exportFolderDesign, parsePortableFolderDesign } from "@/local-vault/folder-view";
import { openPack } from "@/local-vault/pack";
import { folderPagePath } from "@/local-vault/folder-page";
import boardDesign from "../../../../presets/folder-designs/media-production-task-board.folder-design.json";
const mock = vi.hoisted(() => ({ list: vi.fn(), folderViews: vi.fn(), read: vi.fn(), identity: vi.fn(), grants: vi.fn(), user: vi.fn(), owner: vi.fn(), preview: vi.fn(), search: vi.fn(), comments: vi.fn(), commentWrite: vi.fn(), move: vi.fn(), remove: vi.fn(), trash: vi.fn(), restore: vi.fn(), template: vi.fn(), mutate: vi.fn(), recent: vi.fn(), decision: vi.fn(), decisionWrite: vi.fn(), memoryPrivate: vi.fn() }));
const moveTimes = vi.hoisted(() => vi.fn());
const folderCommands = vi.hoisted(() => ({ trash: vi.fn(), restore: vi.fn(), promote: vi.fn() }));
vi.mock("@/lib/store", () => ({ getUserIdBySub: mock.user, getOwnedBlog: async () => ({ handle: "owner", name: "Files" }), getBlog: async () => ({ handle: "owner", name: "Files" }), getBlogEditRecord: mock.owner, listVaultTextpacks: mock.list, listVaultTemplateSources: async ({ items }: { items: { relativePath: string }[] }) => items.filter(item => item.relativePath.startsWith("Templates/")).map(item => item.relativePath), listVaultFolderViews: mock.folderViews, readVaultTextpack: mock.read, readVaultTextpackIdentity: mock.identity, readVaultPreview: mock.preview, readVaultHumanBoardMoveTimes: moveTimes, searchVaultTextpacks: mock.search, listVaultItemComments: mock.comments, mutateVaultItemComments: mock.commentWrite, moveVaultTextpack: mock.move, deleteVaultTextpack: mock.remove, listVaultTrash: mock.trash, restoreVaultTextpack: mock.restore, readVaultTemplate: mock.template, mutateVaultDocument: mock.mutate, readVaultDecisionHistory: mock.decision, supersedeVaultDecision: mock.decisionWrite, listVaultFolderTrash: folderCommands.trash, restoreVaultFolder: folderCommands.restore, promoteVaultPage: folderCommands.promote }));
vi.mock("@/lib/vault/grants", () => ({ activeVaultGrants: mock.grants, isVaultMemoryPrivate: mock.memoryPrivate, roleForVaultFolder: (grants: { folder?: string; role?: string }[], folder: string) => grants.find(g => g.folder === folder)?.role ?? null, roleForVaultItem: (grants: { id: string; role?: string }[], id: string) => { const grant = grants.find(g => g.id === id); return grant ? grant.role ?? "viewer" : null; } }));
vi.mock("../vault-agent-presence", () => ({ recordRecentVaultAgentActivity: mock.recent, withVaultAgentPresence: async (context: {authorize: (path: string) => Promise<void>}, action: () => Promise<unknown>) => { await context.authorize("Notes/Note.textpack"); return action(); } }));
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));
import { executeVaultReadTool } from "../vault-tools";
const id = "11111111-1111-4111-8111-111111111111", secret = "22222222-2222-4222-8222-222222222222";
const auth = { token: "test", clientId: "test", scopes: ["read"], extra: { sub: "subject" } };
const result = (value: Awaited<ReturnType<typeof executeVaultReadTool>>) => JSON.parse(value.content[0].type === "text" ? value.content[0].text : "{}");
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("TEXTTEXT_VAULT_ROOT", "/isolated");
  mock.user.mockResolvedValue("owner"); mock.owner.mockResolvedValue({ id: "workspace", ownerId: "owner" }); mock.grants.mockResolvedValue([]);
  mock.list.mockResolvedValue({ items: [{ itemId: id, relativePath: "Notes/Note.textpack", revision: "hash" }, { itemId: secret, relativePath: "Private/Secret.textpack", revision: "hash" }], problems: [], folders: ["Notes", "Private"] });
  mock.identity.mockImplementation(async ({ itemId }) => ({ itemId, relativePath: itemId === id ? "Notes/Note.textpack" : "Private/Secret.textpack", revision: "hash" }));
  mock.trash.mockResolvedValue({ items: [{ itemId: id, relativePath: "Notes/Note.textpack", revision: "a".repeat(64) }], truncated: false });
  folderCommands.trash.mockResolvedValue({ folders: [], truncated: false });
  mock.restore.mockImplementation(async input => { await input.beforeCommit(input.basePath); return { status: "restored", itemId: input.itemId, relativePath: input.relativePath, revision: "b".repeat(64) }; });
  mock.move.mockImplementation(async input => { await input.beforeCommit(input.basePath); return { status: "moved", itemId: input.itemId, relativePath: input.relativePath, revision: input.baseRevision }; });
  mock.remove.mockImplementation(async input => { await input.beforeCommit(input.basePath); return { status: "deleted", itemId: input.itemId, relativePath: input.basePath, revision: input.baseRevision }; });
  mock.comments.mockResolvedValue({ comments: [], nextCursor: null, revision: "hash", relativePath: "Notes/Note.textpack" });
  mock.commentWrite.mockImplementation(async (input) => { await input.beforeCommit("Notes/Note.textpack"); return { status: "written", commentId: input.operationId }; });
  mock.preview.mockResolvedValue({ sourceBytes: 100, document: emptyDocumentSnapshot(), title: "Real file", excerpt: "File body needle" });
  mock.search.mockImplementation(async (_location, entries) => ({ items: entries.map((entry: { relativePath: string }) => ({ path: entry.relativePath, title: "Real file", snippet: "needle" })), truncated: false }));
  mock.read.mockImplementation(async ({ itemId }) => {
    const document = emptyDocumentSnapshot(); document.content.title = itemId === id ? "Real file" : "Private"; document.content.body = "File body needle";
    return { relativePath: itemId === id ? "Notes/Note.textpack" : "Private/Secret.textpack", revision: "hash", bytes: buildTextpack("Note", { document, markdown: `---\ntextTextId: ${itemId}\n---\n\nFile body needle` }) };
  });
});
describe("canonical file MCP read adapter", () => {
  it("keeps promoted page identity and returns each recursive folder once", async () => {
    const page = folderPagePath("Notes/Research", secret);
    mock.list.mockResolvedValue({ folders: ["Notes", "Notes/Research", "Notes/Research/Drafts"], items: [
      { itemId: id, relativePath: "Notes/Research/Drafts/Note.textpack", revision: "hash" },
      { itemId: secret, relativePath: page, revision: "hash" },
    ] });
    mock.identity.mockImplementation(async ({ itemId }) => ({ itemId,
      relativePath: itemId === secret ? page : "Notes/Research/Drafts/Note.textpack", revision: "hash" }));
    const direct = result(await executeVaultReadTool("list_items", { folder_path: "Notes", include_folders: true }, auth));
    expect(direct.items).toMatchObject([{ id: secret, kind: "folder", path: "Notes/Research", parent_path: "Notes", page_id: secret, hash: "hash" }]);
    const { callTool } = await import("../registry");
    const recursive = result(await callTool("list_items", { folder_path: "Notes", include_folders: true, recursive: true }, { authInfo: auth }));
    expect(recursive.items).toMatchObject([
      { id, kind: "document", parent_path: "Notes/Research/Drafts" },
      { id: secret, kind: "folder", path: "Notes/Research" },
      { kind: "folder", path: "Notes/Research/Drafts", parent_path: "Notes/Research" },
    ]);
    const scoped = { ...auth, extra: { ...auth.extra, folderAgentPath: "Notes/Research" } };
    const granted = result(await executeVaultReadTool("list_folders", {}, scoped));
    expect(granted.folders).toMatchObject([
      { id: secret, path: "Notes/Research", parent_path: null },
      { path: "Notes/Research/Drafts", parent_path: "Notes/Research" },
    ]);
    mock.user.mockResolvedValue("guest");
    mock.grants.mockResolvedValue([{ id: secret }]);
    expect(result(await executeVaultReadTool("list_folders", {}, auth)).folders).toEqual([]);
    expect(result(await executeVaultReadTool("list_items", { include_folders: true }, auth)).items)
      .toMatchObject([{ id: secret, kind: "document", path: page, parent_path: null }]);
  });

  it("hides only validated folder designs from recursive unified inventory", async () => {
    const template = validateTemplateDefinition(boardDesign);
    const pack = createFolderViewPack("Notes/Research", template);
    const marker = openPack(pack.bytes, pack.path, "design-hash").file;
    const { previewTextpack } = await import("@/lib/vault/pack-preview.server");
    const designPreview = await previewTextpack(pack.bytes, true);
    const ordinaryPath = "Notes/Folder view.textpack";
    const entries = [{ itemId: id, relativePath: pack.path, revision: "design-hash" },
      { itemId: secret, relativePath: ordinaryPath, revision: "ordinary-hash" }];
    mock.list.mockResolvedValue({ folders: ["Notes", "Notes/Research"], items: entries });
    mock.identity.mockImplementation(async ({ itemId }) => entries.find(entry => entry.itemId === itemId));
    mock.preview.mockImplementation(async ({ itemId }) => itemId === id ?
      { ...designPreview, sourceBytes: pack.bytes.byteLength } :
      { sourceBytes: 100, title: "Folder view", document: emptyDocumentSnapshot() });
    mock.template.mockResolvedValue({ path: pack.path, hash: "design-hash", templateJSON: marker.templateJSON });
    const listing = result(await executeVaultReadTool("list_items", { folder_path: "", include_folders: true, recursive: true }, auth));
    expect(listing.items).toMatchObject([
      { id: secret, path: ordinaryPath, kind: "document", parent_path: "Notes" },
      { path: "Notes", kind: "folder", parent_path: "" },
      { path: "Notes/Research", kind: "folder", parent_path: "Notes" },
    ]);
    expect(mock.template).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: id }));
  });

  it("keeps a bare directory's opaque ID across a same-volume rename", async () => {
    const { listVaultTextpacks, readVaultTextpackIdentity } = await import("@/sync/engine/store");
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-inventory-"));
    const workspaceId = "99607127-b93b-4cec-be08-e7511645a582";
    mock.owner.mockResolvedValue({ id: workspaceId, ownerId: "owner" });
    mock.folderViews.mockResolvedValue({ files: [] });
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
    try {
      await fs.mkdir(path.join(root, workspaceId, "Notes"), { recursive: true });
      mock.list.mockImplementation(listVaultTextpacks);
      mock.identity.mockImplementation(readVaultTextpackIdentity);
      const first = result(await executeVaultReadTool("list_folders", {}, auth)).folders[0];
      expect(first.id).toMatch(/^folder_[a-f0-9]{64}$/);
      expect(first.page_id).toBeNull();
      expect(result(await executeVaultReadTool("read_item", { id: first.id }, auth))).toMatchObject({
        item: { id: first.id, kind: "folder", path: "Notes", page_id: null }, items: [],
      });
      await fs.mkdir(path.join(root, workspaceId, "Notes", "Child"));
      expect(result(await executeVaultReadTool("read_item", { id: first.id }, auth))).toMatchObject({
        item: { id: first.id, path: "Notes" }, items: [{ kind: "folder", path: "Notes/Child" }],
      });
      expect(new URL(first.url).searchParams.get("folder")).toBe(first.id);
      await fs.rename(path.join(root, workspaceId, "Notes"), path.join(root, workspaceId, "Renamed"));
      expect(result(await executeVaultReadTool("list_folders", {}, auth)).folders)
        .toEqual(expect.arrayContaining([expect.objectContaining({ id: first.id, path: "Renamed", url: first.url })]));
      expect(result(await executeVaultReadTool("list_items", { folder_id: first.id, include_folder_view: true }, auth)))
        .toMatchObject({ items: [], folder_view: { path: "Renamed", url: first.url } });
      expect((await executeVaultReadTool("list_items", { folder_id: first.id, folder_path: "Renamed" }, auth)).isError).toBe(true);
      mock.user.mockResolvedValue("guest");
      mock.grants.mockResolvedValue([{ folder: "Other", role: "viewer" }]);
      expect((await executeVaultReadTool("list_items", { folder_id: first.id }, auth)).isError).toBe(true);
      expect((await executeVaultReadTool("read_item", { id: first.id }, auth)).isError).toBe(true);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("returns the authorized live board and exact saved workflow value independently of publication", async () => {
    const workspaceId = "99607127-b93b-4cec-be08-e7511645a582";
    const template = validateTemplateDefinition(boardDesign);
    const pack = createFolderViewPack("Notes", template);
    const marker = openPack(pack.bytes, pack.path, "board-hash").file;
    mock.folderViews.mockResolvedValue({ files: [marker] });
    const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
    document.content.fields.status = "in-progress";
    mock.owner.mockResolvedValue({ id: workspaceId, ownerId: "owner" });
    mock.preview.mockResolvedValue({ title: "Existing task", excerpt: "Current work", document, incompleteFields: [] });
    mock.read.mockResolvedValue({ relativePath: "Notes/Note.textpack", revision: "hash",
      bytes: buildTextpack("Existing task", { document, template, markdown: `---\ntextTextId: ${id}\n---\nCurrent work` }) });
    moveTimes.mockResolvedValue(new Map([[id, "2026-11-29T10:42:00.000Z"]]));
    const listed = result(await executeVaultReadTool("list_items", { folder_path: "Notes", include_folder_view: true }, auth));
    expect(listed.folder_view).toMatchObject({ layout: "board", path: "Notes", hash: "board-hash", group_by: "status" });
    expect(new URL(listed.folder_view.url).hash).toBe("#folder=Notes");
    const task = { id, status: "draft", workflow_status: { field: "status", value: "in-progress", label: "In progress" } };
    expect(listed.items).toMatchObject([{ ...task, workflow_stage: "active", last_human_board_move_at: "2026-11-29T10:42:00.000Z" }]);
    expect(moveTimes).toHaveBeenCalledWith(workspaceId, [{ id, path: "Notes/Note.textpack", field: "status", value: "in-progress" }]);
    const exact = result(await executeVaultReadTool("read_item", { id }, auth)).item;
    expect(exact).toMatchObject(task);
    expect(new URL(exact.url).searchParams.get("item")).toBe(id);
    const scoped = { ...auth, extra: { ...auth.extra, folderAgentPath: "Notes" } };
    expect((await executeVaultReadTool("list_items", { folder_path: "Private", include_folder_view: true }, scoped)).isError).toBe(true);
    expect(mock.folderViews).toHaveBeenCalledTimes(1);
  });
  it("includes a destination task under an equivalent portable board and checks its template revision", async () => {
    const workspaceId = "99607127-b93b-4cec-be08-e7511645a582";
    const source = validateTemplateDefinition({ ...boardDesign, id: `local.${secret}` });
    const destination = { ...source, id: `local.${id}` };
    const imported = parsePortableFolderDesign(exportFolderDesign(source));
    const pack = createFolderViewPack("Notes", imported);
    mock.folderViews.mockResolvedValue({ files: [openPack(pack.bytes, pack.path, "board-hash").file] });
    const document = emptyDocumentSnapshot({ id: destination.id, version: destination.version });
    document.content.fields.status = "in-progress";
    mock.owner.mockResolvedValue({ id: workspaceId, ownerId: "owner" });
    mock.preview.mockResolvedValue({ title: "Existing task", excerpt: "Current work", document, incompleteFields: [] });
    const pinned = { path: "Notes/Note.textpack", hash: "hash", templateJSON: JSON.stringify(destination) };
    mock.template.mockResolvedValueOnce(pinned).mockResolvedValueOnce({ ...pinned, hash: "stale" });
    moveTimes.mockResolvedValue(new Map());
    const list = async () => result(await executeVaultReadTool("list_items", { folder_path: "Notes", include_folder_view: true }, auth));
    expect((await list()).items).toMatchObject([{ id, workflow_status: { field: "status", value: "in-progress" } }]);
    expect((await list()).items[0].workflow_status).toBeUndefined();
  });
  it("narrows owner reads, search and folders to the server-issued task folder", async () => {
    const scoped = { ...auth, extra: { ...auth.extra, folderAgentPath: "Notes" } };
    expect(result(await executeVaultReadTool("list_folders", {}, scoped)).folders.map((folder: {path: string}) => folder.path)).toEqual(["Notes"]);
    expect(result(await executeVaultReadTool("search", {query: "needle"}, scoped)).items.map((item: {id: string}) => item.id)).toEqual([id]);
    expect((await executeVaultReadTool("read_item", {id: secret}, scoped)).isError).toBe(true);
    expect((await executeVaultReadTool("get_workspace", {}, scoped)).isError).toBe(true);
    mock.identity.mockResolvedValue({itemId: id, relativePath: "Private/Moved.textpack", revision: "hash"});
    expect((await executeVaultReadTool("read_item", {id}, scoped)).isError).toBe(true);
  });
  it("records only a successful authenticated external read, and rechecks access at the actual path", async () => {
    const scoped = { ...auth, extra: { ...auth.extra, folderAgentPath: "Notes", connectionId: "authenticated", connectionName: "Codex" } };
    mock.recent.mockImplementationOnce(async (input: { authorize: (path: string) => Promise<void> }) => {
      await input.authorize("Notes/Note.textpack");
      await expect(input.authorize("Private/Moved.textpack")).rejects.toThrow("Item not found.");
    });
    expect(result(await executeVaultReadTool("read_item", { id }, scoped)).item.id).toBe(id);
    expect(mock.recent).toHaveBeenCalledWith(expect.objectContaining({
      itemId: id, revision: "hash", actorUserId: "owner", connectionId: "authenticated", connectionName: "Codex",
    }));
    await executeVaultReadTool("read_item", { id: secret }, scoped);
    await executeVaultReadTool("read_item", { id }, { ...scoped, extra: { ...scoped.extra, actorType: "human" } });
    await executeVaultReadTool("read_item", { id }, auth);
    expect(mock.recent).toHaveBeenCalledOnce();
  });
  it("rejects malformed folder boundaries before accessing files", async () => {
    for (const folderAgentPath of ["../Notes", "Notes/", "Notes\\Other", null]) {
      expect((await executeVaultReadTool("read_item", {id}, { ...auth, extra: { ...auth.extra, folderAgentPath } })).isError).toBe(true);
    }
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("advertises scoped search and scans only files inside the requested folder tree", async () => {
    const { listTools, callTool } = await import("../registry");
    const search = listTools().find((tool) => tool.name === "search")!;
    expect(search.inputSchema.properties).toHaveProperty("folder_path");
    expect(search.inputSchema.required).not.toContain("folder_path");

    const entries = [
      { itemId: id, relativePath: "Notes/Archive/Note.textpack", revision: "hash" },
      { itemId: secret, relativePath: "Notes-old/Secret.textpack", revision: "hash" },
    ];
    mock.list.mockResolvedValue({ items: entries, problems: [], folders: ["Notes", "Notes/Archive", "Notes-old"] });
    mock.identity.mockImplementation(async ({ itemId }) => entries.find((entry) => entry.itemId === itemId));

    const response = await callTool("search", { query: "needle", folder_path: "Notes" }, { authInfo: auth });
    expect(result(response).items.map((item: { id: string }) => item.id)).toEqual([id]);
    expect(mock.search).toHaveBeenLastCalledWith(expect.anything(), [entries[0]], "needle");
  });

  it("keeps the task authorization boundary when search requests a sibling folder", async () => {
    const { callTool } = await import("../registry");
    const scoped = { ...auth, extra: { ...auth.extra, folderAgentPath: "Notes" } };
    const response = await callTool("search", { query: "needle", folder_path: "Private" }, { authInfo: scoped });
    expect(result(response).items).toEqual([]);
    expect(mock.search).toHaveBeenLastCalledWith(expect.anything(), [], "needle");
    expect(mock.preview).not.toHaveBeenCalled();

    expect((await callTool("search", { query: "needle", folder_path: "../Private" }, { authInfo: scoped })).isError).toBe(true);
    expect(mock.search).toHaveBeenCalledTimes(1);
  });

  it("dispatches the public executor and resource-style call to files, with a narrowed catalog", async () => {
    const { executeMcpTool, runWorkspaceToolForAuth } = await import("../tools");
    const { listTools, callTool } = await import("../registry");
    expect(result(await executeMcpTool("read_item", { id }, { authInfo: auth })).item.id).toBe(id);
    expect(result(await runWorkspaceToolForAuth("list_folders", {}, { authInfo: auth })).folders.map((folder: { path: string }) => folder.path)).toEqual(["Notes", "Private"]);
    expect(listTools().map((tool) => tool.name)).toEqual(["add_feed", "get_workspace", "recall", "remember", "list_folders", "create_folder", "bind_project", "list_items", "read_item", "supersede_decision", "search", "create_item", "update_item", "write_passage", "append_to_item", "add_item_asset", "remove_item_asset", "list_comments", "add_comment", "set_comment_resolved", "move_item", "delete_item", "list_trash", "restore_item", "list_document_templates", "set_item_template", "create_item_type", "save_item_as_look", "update_item_type", "remix_item_type", "retire_document_template", "set_folder_template", "make_view", "move_folder_tree", "trash_folder_tree", "restore_folder_tree", "promote_page"]);
    expect((await callTool("delete_item", { id }, { authInfo: { ...auth, scopes: ["sync"] } })).isError).toBe(true);
    const update = listTools().find((tool) => tool.name === "update_item")!;
    expect(update.inputSchema.properties).toHaveProperty("markdown.type", "string");
  });
  it("exposes scoped decision history and only dispatches explicit owner writes", async () => {
    const { executeMcpTool } = await import("../tools");
    const document = emptyDocumentSnapshot({ id: "texttext.decision", version: 1 });
    document.content.fields = { status: "superseded", supersededBy: secret };
    mock.read.mockResolvedValueOnce({ bytes: buildTextpack("Decision", { document, markdown: `---\ntextTextId: ${id}\n---\n\nEarlier reason.` }), relativePath: "Notes/Note.textpack", revision: "hash" });
    mock.decision.mockResolvedValueOnce({ hash: "hash", previous: [{ id: "prior" }], next: null, current: null });
    const read = result(await executeMcpTool("read_item", { id }, { authInfo: auth }));
    expect(read.decision_history).toEqual({ previous: [{ id: "prior" }], next: null, current: null });
    expect(read.item.document.content.fields).toEqual({ status: "superseded" });

    const args = { id, replacement_id: secret, if_match_hash: "a".repeat(64), idempotency_key: "retry" };
    expect((await executeMcpTool("supersede_decision", args, { authInfo: auth })).isError).toBe(true);
    expect(mock.decisionWrite).not.toHaveBeenCalled();
    mock.decisionWrite.mockResolvedValueOnce({ status: "written", itemId: id });
    const editor = { ...auth, scopes: ["sync"], extra: { ...auth.extra, userId: "owner", connectionId: "connection" } };
    expect(result(await executeMcpTool("supersede_decision", args, { authInfo: editor })).status).toBe("written");
    expect(mock.decisionWrite).toHaveBeenCalledWith(expect.objectContaining({ itemId: id, expectedRevision: args.if_match_hash,
      decisionReplacement: { itemId: secret, allowed: expect.any(Function) } }));
  });
  it("dispatches file comments for readers and editors with a narrowed anchor-free catalog", async () => {
    const { executeMcpTool } = await import("../tools");
    expect(result(await executeMcpTool("list_comments", { id }, { authInfo: auth })).comments).toEqual([]);
    expect((await executeMcpTool("add_comment", { id, body: "hello" }, { authInfo: auth })).isError).toBe(true);
    const editor = { ...auth, scopes: ["sync"], extra: { ...auth.extra, userId: "owner", connectionId: "connection" } };
    const added = await executeMcpTool("add_comment", { id, body: "hello", idempotency_key: "event" }, { authInfo: editor });
    expect(added.isError).not.toBe(true);
    expect(mock.commentWrite).toHaveBeenCalledTimes(1);
    const { listTools } = await import("../registry");
    const schema = listTools().find((tool) => tool.name === "add_comment")!.inputSchema;
    expect(schema.properties).not.toHaveProperty("anchor_quote");
    expect(schema.properties?.body).toMatchObject({ maxLength: 4000 });
  });
  it("requires destination folder grants for public moves and freshly checks revocation", async () => {
    const { executeMcpTool } = await import("../tools");
    mock.user.mockResolvedValue("guest");
    mock.grants.mockResolvedValue([{ id, role: "editor" }]);
    const editor = { ...auth, scopes: ["sync"], extra: { ...auth.extra, userId: "guest", connectionId: "connection" } };
    const input = { id, path: "Notes/Note.textpack", if_match_hash: "a".repeat(64), folder_path: "Research", idempotency_key: "move" };
    expect((await executeMcpTool("move_item", input, { authInfo: editor })).isError).toBe(true);
    expect(mock.move).not.toHaveBeenCalled();
    mock.grants.mockResolvedValue([{ id, role: "editor" }, { folder: "Research", role: "editor" }]);
    const moved = await executeMcpTool("move_item", input, { authInfo: editor });
    expect(moved.isError, JSON.stringify(moved)).not.toBe(true);
    mock.move.mockImplementationOnce(async input => { mock.grants.mockResolvedValue([]); await input.beforeCommit(input.basePath); throw new Error("unreachable"); });
    expect((await executeMcpTool("move_item", input, { authInfo: editor })).isError).toBe(true);
    expect((await executeMcpTool("delete_item", { id, path: input.path, if_match_hash: input.if_match_hash, idempotency_key: "delete" }, { authInfo: { ...editor, scopes: [`item:${id}:edit`] } })).isError).toBe(true);
  });
  it("dispatches file template listing/apply and fences read-only callers", async () => {
    const { executeMcpTool } = await import("../tools");
    const list = await executeMcpTool("list_document_templates", {}, { authInfo: auth });
    expect(list.isError, JSON.stringify(list)).not.toBe(true);
    expect(result(list).templates.some((entry: { definition: { id: string } }) => entry.definition.id === "texttext.note")).toBe(true);
    const input = { id, template_id: "texttext.note", if_match_hash: "a".repeat(64), idempotency_key: "template-once" };
    expect((await executeMcpTool("set_item_template", input, { authInfo: auth })).isError).toBe(true);
    expect(mock.mutate).not.toHaveBeenCalled();
    mock.mutate.mockImplementation(async input => { await input.beforeCommit("Notes/Note.textpack"); return { status: "written", itemId: input.itemId }; });
    const applied = await executeMcpTool("set_item_template", input, { authInfo: { ...auth, scopes: ["sync"], extra: { ...auth.extra, userId: "owner", connectionId: "connection" } } });
    expect(applied.isError, JSON.stringify(applied)).not.toBe(true);
    expect(mock.mutate.mock.calls[0][0]).toMatchObject({ expectedRevision: input.if_match_hash, presentation: { definition: { id: "texttext.note" } } });
  });
  it("lists current authorized tombstones and restores through the public catalog", async () => {
    const { executeMcpTool } = await import("../tools");
    const trash = await executeMcpTool("list_trash", {}, { authInfo: auth });
    expect(result(trash).items).toEqual([{ id, path: "Notes/Note.textpack", hash: "a".repeat(64) }]);
    const response = await executeMcpTool("restore_item", { id, path: "Notes/Note.textpack", if_match_hash: "a".repeat(64), idempotency_key: "restore" }, { authInfo: { ...auth, scopes: ["sync"], extra: { ...auth.extra, userId: "owner", connectionId: "connection" } } });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(result(response).status).toBe("restored");
    mock.user.mockResolvedValue("guest"); mock.grants.mockResolvedValue([{ id: secret }]);
    expect(result(await executeMcpTool("list_trash", {}, { authInfo: auth })).items).toEqual([]);
  });
  it("lists folder Trash only for the owner and dispatches guarded restore and promotion", async () => {
    const { callTool } = await import("../registry");
    const folderId = "folder_1";
    const trashId = "a".repeat(64);
    const deletedAt = "2026-11-29T00:00:00.000Z";
    folderCommands.trash.mockResolvedValue({ folders: [{ folderId, relativePath: "Notes/Deleted", trashId, deletedAt, itemCount: 1 }], truncated: false });
    folderCommands.restore.mockImplementation(async input => {
      await input.authorize();
      return { status: "folder_restored", folderId: input.folderId, relativePath: input.relativePath };
    });
    folderCommands.promote.mockImplementation(async input => {
      await input.beforeCommit(input.basePath);
      return { status: "moved", itemId: input.itemId, relativePath: folderPagePath(input.folder, input.itemId), revision: input.baseRevision };
    });
    expect(result(await callTool("list_trash", {}, { authInfo: auth })).folders).toEqual([
      { id: folderId, path: "Notes/Deleted", trash_id: trashId, deleted_at: deletedAt, item_count: 1 },
    ]);
    const restore = { folder_id: folderId, folder_path: "Notes/Deleted", trash_id: trashId, idempotency_key: "restore-folder" };
    expect((await callTool("restore_folder_tree", restore, { authInfo: auth })).isError).toBe(true);
    const author = { ...auth, scopes: ["sync"], extra: { ...auth.extra, userId: "owner", connectionId: "connection" } };
    expect(result(await callTool("restore_folder_tree", restore, { authInfo: author })).status).toBe("folder_restored");
    const promote = { id, path: "Notes/Note.textpack", if_match_hash: "b".repeat(64), folder_path: "Notes/Promoted", idempotency_key: "promote" };
    expect(result(await callTool("promote_page", promote, { authInfo: author }))).toMatchObject({ itemId: id, folder_path: promote.folder_path });
    expect(folderCommands.promote.mock.calls[0][0]).toMatchObject({ itemId: id, basePath: promote.path, baseRevision: promote.if_match_hash });
    mock.user.mockResolvedValue("guest"); mock.grants.mockResolvedValue([{ id }]);
    expect(result(await callTool("list_trash", {}, { authInfo: auth })).folders).toBeUndefined();
    expect((await callTool("promote_page", promote, { authInfo: author })).isError).toBe(true);
  });
  it("attributes native human comments without the assistant connection label", async () => {
    const response = await executeVaultReadTool("add_comment", { id, body: "Human note" }, { ...auth, scopes: ["sync"], extra: { ...auth.extra, actorType: "human", connectionName: "Assistant" } });
    expect(response.isError).not.toBe(true);
    expect(mock.commentWrite.mock.calls[0][0].actor).toMatchObject({ type: "human", name: "TextText user" });
  });
  it("denies comment writes for file viewers and rechecks revocation after reading", async () => {
    mock.user.mockResolvedValue("guest"); mock.grants.mockResolvedValue([{ id }]);
    const editor = { ...auth, scopes: ["sync"], extra: { ...auth.extra, userId: "guest", connectionId: "connection" } };
    expect((await executeVaultReadTool("add_comment", { id, body: "hello" }, editor)).isError).toBe(true);
    expect(mock.commentWrite).not.toHaveBeenCalled();
    mock.comments.mockImplementation(async () => { mock.grants.mockResolvedValue([]); return { comments: [{ body: "private" }], nextCursor: null, revision: "hash", relativePath: "Notes/Note.textpack" }; });
    const response = await executeVaultReadTool("list_comments", { id }, auth);
    expect(response.isError).toBe(true); expect(JSON.stringify(response)).not.toContain("private");
  });
  it("reads actual packs and searches body; no SQL post source exists", async () => {
    expect(result(await executeVaultReadTool("read_item", { id }, auth)).item).toMatchObject({ id, title: "Real file", body: "File body needle" });
    expect(result(await executeVaultReadTool("search", { query: "needle" }, auth)).items).toHaveLength(2);
    expect(result(await executeVaultReadTool("list_items", { folder_path: "Notes" }, auth)).items).toHaveLength(1);
  });
  it("filters file grants before opening packs and does not leak inaccessible names", async () => {
    mock.user.mockResolvedValue("guest"); mock.grants.mockResolvedValue([{ id }]);
    const response = await executeVaultReadTool("list_items", {}, auth);
    expect(result(response).items).toHaveLength(1);
    expect(JSON.stringify(response)).not.toContain("Secret");
    expect(mock.preview).toHaveBeenCalledTimes(1);
    expect((await executeVaultReadTool("read_item", { id: secret }, auth)).isError).toBe(true);
  });
  it("restricts item tokens before enumeration and rejects malformed mixed scopes", async () => {
    const token = { ...auth, scopes: [`item:${id}:read`] };
    expect((await executeVaultReadTool("list_items", {}, token)).isError).toBe(true);
    expect(mock.list).not.toHaveBeenCalled();
    expect((await executeVaultReadTool("read_item", { id: secret }, token)).isError).toBe(true);
    expect((await executeVaultReadTool("read_item", { id }, { ...token, scopes: [...token.scopes, "sync"] })).isError).toBe(true);
    expect(result(await executeVaultReadTool("read_item", { id }, token)).item.id).toBe(id);
  });
  it("rechecks revoked grants after reading metadata and uses shared search", async () => {
    mock.user.mockResolvedValue("guest"); mock.grants.mockResolvedValue([{ id }]);
    mock.preview.mockImplementation(async () => { mock.grants.mockResolvedValue([]); return { sourceBytes: 100, document: emptyDocumentSnapshot(), title: "secret", excerpt: "secret" }; });
    expect(result(await executeVaultReadTool("list_items", {}, auth)).items).toEqual([]);
    mock.user.mockResolvedValue("owner");
    await executeVaultReadTool("search", { query: "needle" }, auth);
    expect(mock.search).toHaveBeenCalled();
    expect(mock.read).not.toHaveBeenCalled();
  });
  it("handles root-level item folder without truncating its filename", async () => {
    mock.list.mockResolvedValue({ items: [{ itemId: id, relativePath: "Note.textpack", revision: "hash" }], problems: [], folders: ["Notes", "Private"] });
    mock.identity.mockResolvedValue({ itemId: id, relativePath: "Note.textpack", revision: "hash" });
    expect(result(await executeVaultReadTool("list_items", { folder_path: "" }, auth)).items).toHaveLength(1);
    expect(result(await executeVaultReadTool("list_items", { folder_path: "", include_folders: true }, auth)).items)
      .toMatchObject([{ id, parent_path: "" }, { path: "Notes", parent_path: "" }, { path: "Private", parent_path: "" }]);
  });
  it("fails closed with missing storage, revoked access or unsupported mutation", async () => {
    expect((await executeVaultReadTool("delete_item", {}, { ...auth, scopes: ["sync"] })).isError).toBe(true);
    mock.user.mockResolvedValue("guest");
    expect((await executeVaultReadTool("list_items", {}, auth)).isError).toBe(true);
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", "");
    expect((await executeVaultReadTool("list_items", {}, auth)).isError).toBe(true);
    expect(mock.list).not.toHaveBeenCalled();
  });
});
