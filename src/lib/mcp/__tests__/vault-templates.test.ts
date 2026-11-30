import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { documentText } from "@/lib/collab/document";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { buildTextpack } from "@/lib/github/textpack";
import { parseWorkspaceToolInput } from "@/lib/ai/tools";
import { writeVaultTextpack, readVaultTextpack, readVaultCollaboration, mutateVaultDocument, pushVaultCollaboration } from "@/sync/engine/store";
import { openPack } from "@/local-vault/pack";
import { readDocument, readTemplate } from "@/local-vault/model";
vi.mock("@/lib/store", async () => {
  const engine = await import("@/sync/engine/store");
  return { getUserIdBySub: async () => "actor", getOwnedBlog: async () => ({ handle: "fixture", name: "Fixture" }), getBlogEditRecord: async () => ({ id: workspaceId, ownerId: "actor" }), readVaultTextpackIdentity: engine.readVaultTextpackIdentity,
    createVaultTemplate: (input: Parameters<typeof engine.createVaultTemplate>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.createVaultTemplate({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
    retireVaultTemplate: (input: Parameters<typeof engine.retireVaultTemplate>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.retireVaultTemplate({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
    readVaultTextpack: engine.readVaultTextpack,
    listVaultFolderViews: engine.listVaultFolderViews,
    readVaultHumanBoardMoveTimes: async () => new Map<string, string>(),
    setVaultFolderTemplate: (input: Parameters<typeof engine.setVaultFolderTemplate>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.setVaultFolderTemplate({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
    writeVaultTextpack: (input: Parameters<typeof engine.writeVaultTextpack>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.writeVaultTextpack({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }),
    readVaultPreview: async (input: { root: string; workspaceId: string; itemId: string; metadataOnly?: boolean }) => {
      const pack = await engine.readVaultTextpack(input);
      if (!pack) return null;
      const { previewTextpack } = await import("@/lib/vault/pack-preview.server");
      return { ...await previewTextpack(pack.bytes, input.metadataOnly), sourceBytes: pack.bytes.length };
    },
    listVaultTemplateSources: engine.listVaultTemplateSources, listVaultTextpacks: engine.listVaultTextpacks, readVaultTemplate: engine.readVaultTemplate,
    mutateVaultDocument: (input: Parameters<typeof engine.mutateVaultDocument>[0] & { actorUserId: string; actorType: "human" | "external_agent" }) => engine.mutateVaultDocument({ ...input, audit: { actorUserId: input.actorUserId, actorType: input.actorType }, onReceipt: async () => {} }) };
});
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));
import { executeVaultTemplateTool } from "../vault-templates";
let root: string, revision: string, sourceRevision: string;
const target = "11111111-1111-4111-8111-111111111111", source = "22222222-2222-4222-8222-222222222222";
const custom = { ...structuredClone(requireBuiltinTemplate("texttext.note")), id: "custom.test", name: "Custom note" };
const authorize = vi.fn<(id: string, path: string, write: boolean) => Promise<void>>(async () => {});
const workspaceId = "99607127-b93b-4cec-be08-e7511645a582";
const location = () => ({ root, workspaceId });
const authorizeCreation = vi.fn<(path: string) => Promise<void>>(async () => {});
const context = () => ({ ...location(), authorizeCreation, actorUserId: "actor", actorType: "external_agent" as const, authorize });
const input = () => parseWorkspaceToolInput("set_item_template", { id: target, template_id: custom.id, source_item_id: source, source_hash: sourceRevision, if_match_hash: revision, idempotency_key: "apply" });
beforeEach(async () => {
  vi.resetAllMocks(); root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-templates-"));
  for (const [id, relativePath, template] of [[target, "Notes/Original.textpack", requireBuiltinTemplate("texttext.article")], [source, "Templates/Custom.textpack", custom]] as const) {
    const document = emptyDocumentSnapshot({ id: template.id, version: template.version }); document.content.title = "Preserved title"; document.content.body = "Preserved body";
    const entries = unzipSync(buildTextpack("Document", { document, template, markdown: `---\ntextTextId: ${id}\n---\n\nPreserved body` }));
    entries["opaque.bin"] = new Uint8Array([1, 2, 3]);
    const saved = await writeVaultTextpack({ ...location(), itemId: id, operationId: id, relativePath, baseRevision: null, bytes: zipSync(entries) });
    if (id === target) revision = saved.revision!; else sourceRevision = saved.revision!;
  }
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });
it("lists built-ins and validated file looks with pinned identity, without inaccessible contents", async () => {
  const list = await executeVaultTemplateTool("list_document_templates", {}, context());
  expect("templates" in list && list.templates?.some(row => "source_item_id" in row && row.source_item_id === source)).toBe(true);
  authorize.mockRejectedValue(new Error("not accessible"));
  const filtered = await executeVaultTemplateTool("list_document_templates", { template_id: custom.id }, context());
  expect("templates" in filtered && filtered.templates).toEqual([]);
});
it("applies a custom look in the existing Yjs epoch, preserves content and opaque entries, and replays after source changes", async () => {
  const before = (await readVaultCollaboration({ ...location(), itemId: target }))!;
  const peer = new Y.Doc(); Y.applyUpdate(peer, Buffer.from(before.update, "base64"));
  const vector = Y.encodeStateVector(peer); documentText(peer, "body").insert(0, "Concurrent human ");
  const humanUpdate = Buffer.from(Y.encodeStateAsUpdate(peer, vector)).toString("base64"); peer.destroy();
  const first = await executeVaultTemplateTool("set_item_template", input(), context());
  const pack = (await readVaultTextpack({ ...location(), itemId: target }))!;
  const opened = openPack(pack.bytes, pack.relativePath, pack.revision, target);
  expect(readDocument(opened.file).content).toEqual(readDocument(openPack((await fs.readFile(path.join(root, workspaceId, ".texttext/history", target, `${revision}.textpack`))), "Notes/Original.textpack", revision, target).file).content);
  expect(readTemplate(opened.file, readDocument(opened.file)).id).toBe(custom.id);
  expect(unzipSync(pack.bytes)["opaque.bin"]).toEqual(new Uint8Array([1, 2, 3]));
  expect((await readVaultCollaboration({ ...location(), itemId: target }))!.epoch).toBe(before.epoch);
  await mutateVaultDocument({ ...location(), itemId: source, operationId: "source-edit", expectedRevision: sourceRevision, mutation: { appendBody: "Later source body" }, audit: { actorUserId: "actor", actorType: "human" }, onReceipt: async () => {} });
  expect(await executeVaultTemplateTool("set_item_template", input(), context())).toEqual(first);
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(pack.revision);
  const state = (await readVaultCollaboration({ ...location(), itemId: target }))!;
  expect(JSON.parse(state.presentation.templateJSON!).id).toBe(custom.id);
  await pushVaultCollaboration({ ...location(), itemId: target, epoch: before.epoch, operationId: "human-peer", updates: [humanUpdate], audit: { actorUserId: "human", actorType: "human" }, onReceipt: async () => {} });
  const merged = (await readVaultTextpack({ ...location(), itemId: target }))!;
  const mergedFile = openPack(merged.bytes, merged.relativePath, merged.revision).file;
  expect(readDocument(mergedFile).content.body).toBe("Concurrent human Preserved body");
  expect(readTemplate(mergedFile, readDocument(mergedFile)).id).toBe(custom.id);
});
it("fences stale target and source revisions and rechecks source permission under commit", async () => {
  await expect(executeVaultTemplateTool("set_item_template", { ...input(), if_match_hash: "a".repeat(64) }, context())).rejects.toThrow("changed");
  await expect(executeVaultTemplateTool("set_item_template", { ...input(), source_hash: "a".repeat(64) }, context())).rejects.toThrow("source changed");
  authorize.mockImplementation(async id => { if (id === source) throw new Error("source revoked"); });
  await expect(executeVaultTemplateTool("set_item_template", input(), context())).rejects.toThrow("source revoked");
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(revision);
});
it("applies built-ins and rejects reused keys, while revoked replay cannot return contents", async () => {
  const args = { id: target, template_id: "texttext.note", if_match_hash: revision, idempotency_key: "builtin" };
  await executeVaultTemplateTool("set_item_template", args, context());
  await expect(executeVaultTemplateTool("set_item_template", { ...args, template_id: "texttext.gallery" }, context())).rejects.toThrow("Operation id was reused");
  authorize.mockRejectedValue(new Error("revoked"));
  await expect(executeVaultTemplateTool("set_item_template", args, context())).rejects.toThrow("revoked");
});
it("rejects malformed embedded custom render definitions", async () => {
  const sourcePack = (await readVaultTextpack({ ...location(), itemId: source }))!;
  const entries = unzipSync(sourcePack.bytes), name = Object.keys(entries).find(name => name.endsWith("/template.json"))!;
  entries[name] = strToU8(JSON.stringify({ ...custom, render: { type: "script", code: "untrusted" } }));
  // A raw file edit is discovered, but its template still must validate before use.
  await fs.writeFile(path.join(root, workspaceId, sourcePack.relativePath), zipSync(entries));
  const changed = (await readVaultTextpack({ ...location(), itemId: source }))!;
  await expect(executeVaultTemplateTool("set_item_template", { ...input(), source_hash: changed.revision }, context())).rejects.toThrow();
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(revision);
});

const blueprint = { name: "Review", fields: [{ id: "rating", label: "Rating", type: "number" }], collection: { layout: "list" }, starter: { body: "## Notes", fields: { rating: 5 } } };
it("creates an editable blueprint TextPack through public dispatch and replays once", async () => {
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
  const { executeMcpTool } = await import("../tools");
  const authInfo = { token: "fixture", clientId: "fixture", scopes: ["sync"], extra: { sub: "subject", userId: "actor", connectionId: "fixture" } };
  const args = { blueprint, idempotency_key: "new-type" };
  const result = await executeMcpTool("create_item_type", args, { authInfo });
  expect(result, JSON.stringify(result)).not.toHaveProperty("isError", true);
  const created = result.structuredContent as { itemId: string; revision: string; relativePath: string };
  const pack = (await readVaultTextpack({ ...location(), itemId: created.itemId }))!;
  const file = openPack(pack.bytes, pack.relativePath, pack.revision).file;
  expect(file.templateAuthoringSourceJSON).toContain('"rating"');
  expect(readTemplate(file, readDocument(file)).name).toBe("Review");
  expect((await executeMcpTool("create_item_type", args, { authInfo })).structuredContent).toEqual(result.structuredContent);
  expect((await executeMcpTool("create_item_type", args, { authInfo: { ...authInfo, scopes: ["readonly"] } })).isError).toBe(true);
});
it("pins a saved look source and replay survives later source edits without copying private writing", async () => {
  const args = parseWorkspaceToolInput("save_item_as_look", { id: target, name: "Saved story", if_match_hash: revision, idempotency_key: "save-look" });
  const created = await executeVaultTemplateTool("save_item_as_look", args, context());
  if (!("itemId" in created)) throw new Error("missing created file");
  const pack = (await readVaultTextpack({ ...location(), itemId: created.itemId }))!;
  const file = openPack(pack.bytes, pack.relativePath, pack.revision).file;
  expect(readTemplate(file, readDocument(file)).name).toBe("Saved story");
  expect(readDocument(file).content.body).not.toBe("Preserved body");
  expect(unzipSync(pack.bytes)).not.toHaveProperty("opaque.bin");
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(revision);
  await mutateVaultDocument({ ...location(), itemId: target, operationId: "after-save", expectedRevision: revision, mutation: { appendBody: "Later writing" }, audit: { actorUserId: "actor", actorType: "human" }, onReceipt: async () => {} });
  expect(await executeVaultTemplateTool("save_item_as_look", args, context())).toEqual(created);
  await expect(executeVaultTemplateTool("save_item_as_look", { ...args, name: "Different" }, context())).rejects.toThrow("reused");
  await expect(executeVaultTemplateTool("save_item_as_look", { ...args, idempotency_key: "stale-new" }, context())).rejects.toThrow("source changed");
  authorize.mockRejectedValue(new Error("source revoked"));
  await expect(executeVaultTemplateTool("save_item_as_look", args, context())).rejects.toThrow("source revoked");
});
it("fails closed for malformed blueprint, prohibited scope and revoked library access", async () => {
  await expect(executeVaultTemplateTool("create_item_type", { blueprint: { name: "Bad", script: "alert(1)" }, idempotency_key: "bad" }, context())).rejects.toThrow();
  await expect(executeVaultTemplateTool("create_item_type", { blueprint, folder_path: "Notes", idempotency_key: "bad-scope" }, context())).rejects.toThrow("does not change");
  authorizeCreation.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("library revoked"));
  await expect(executeVaultTemplateTool("create_item_type", { blueprint, idempotency_key: "revoked" }, context())).rejects.toThrow("library revoked");
});

it("recovers a failed audit acknowledgement after a source edit with the original artifact", async () => {
  const { createVaultTemplate } = await import("@/sync/engine/store");
  const audit = { actorUserId: "actor", actorType: "external_agent" as const };
  const onReceipt = vi.fn(async () => {}).mockRejectedValueOnce(new Error("audit unavailable"));
  const input = { ...location(), itemId: "33333333-3333-4333-8333-333333333333", operationId: "lost-authoring", creation: { sourceItemId: source, sourceHash: sourceRevision, name: "Saved copy" }, audit, onReceipt, beforeCommit: authorizeCreation, beforeSourceRead: (id: string, path: string) => authorize(id, path, false) };
  await expect(createVaultTemplate(input)).rejects.toThrow("audit unavailable");
  const first = await readVaultTextpack({ ...location(), itemId: input.itemId, onReceipt });
  await mutateVaultDocument({ ...location(), itemId: source, operationId: "after-authoring", expectedRevision: sourceRevision, mutation: { appendBody: "Changed source" }, audit, onReceipt: async () => {} });
  expect((await createVaultTemplate(input)).revision).toBe(first!.revision);
  expect((await createVaultTemplate({ ...input, receiptOnly: true })).revision).toBe(first!.revision);
  expect((await readVaultTextpack({ ...location(), itemId: input.itemId }))!.revision).toBe(first!.revision);
});
it("updates an authored look as a new immutable version and advertises editable source", async () => {
  const created = await executeVaultTemplateTool("create_item_type", { blueprint, idempotency_key: "authored-v1" }, context());
  if (!("template_id" in created)) throw new Error("missing template");
  const base = (await readVaultTextpack({ ...location(), itemId: created.itemId }))!;
  await executeVaultTemplateTool("set_item_template", { id: target, template_id: created.template_id, source_item_id: created.itemId, source_hash: base.revision, if_match_hash: revision, idempotency_key: "pin-v1" }, context());
  const pinned = (await readVaultTextpack({ ...location(), itemId: target }))!;
  const updated = await executeVaultTemplateTool("update_item_type", parseWorkspaceToolInput("update_item_type", {
    template_id: created.template_id, base_version: 1, source_item_id: created.itemId, source_hash: base.revision,
    blueprint: { ...blueprint, name: "Review improved" }, idempotency_key: "authored-v2", save_scope: { mode: "version" },
  }), context());
  if (!("template_id" in updated)) throw new Error("missing updated template");
  expect(await executeVaultTemplateTool("update_item_type", parseWorkspaceToolInput("update_item_type", { template_id: created.template_id, base_version: 1, source_item_id: created.itemId, source_hash: base.revision, blueprint: { ...blueprint, name: "Review improved" }, idempotency_key: "authored-v2" }), context())).toEqual(updated);
  expect(updated.template_id).toBe(created.template_id); expect(updated.template_version).toBe(2);
  expect(updated.itemId).not.toBe(created.itemId);
  expect((await readVaultTextpack({ ...location(), itemId: created.itemId }))!.revision).toBe(base.revision);
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(pinned.revision);
  const file = openPack(pinned.bytes, pinned.relativePath, pinned.revision).file;
  expect(readTemplate(file, readDocument(file)).version).toBe(1);
  const list = await executeVaultTemplateTool("list_document_templates", { template_id: created.template_id }, context());
  if (!("templates" in list) || !list.templates) throw new Error("missing list");
  expect(list.templates.map(item => item.definition.version).sort()).toEqual([1, 2]);
  expect(list.templates).toEqual(expect.arrayContaining([expect.objectContaining({ authoring_source: expect.objectContaining({ blueprint: expect.objectContaining({ name: "Review improved" }) }) })]));
});
it("serializes competing look updates, replays after source edits and refuses revoked replay", async () => {
  const args = { template_id: custom.id, base_version: 1, source_item_id: source, source_hash: sourceRevision,
    definition: { ...custom, name: "Version two" }, idempotency_key: "v2" };
  const candidates = await Promise.allSettled([
    executeVaultTemplateTool("update_item_type", args, context()),
    executeVaultTemplateTool("update_item_type", { ...args, definition: { ...custom, name: "Competing two" }, idempotency_key: "competing-v2" }, context()),
  ]);
  expect(candidates.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(candidates.filter(result => result.status === "rejected")).toHaveLength(1);
  const winnerIndex = candidates.findIndex(result => result.status === "fulfilled");
  const winnerArgs = winnerIndex === 0 ? args : { ...args, definition: { ...custom, name: "Competing two" }, idempotency_key: "competing-v2" };
  const winner = candidates[winnerIndex] as PromiseFulfilledResult<Awaited<ReturnType<typeof executeVaultTemplateTool>>>;
  await mutateVaultDocument({ ...location(), itemId: source, operationId: "edited-base", expectedRevision: sourceRevision, mutation: { appendBody: "Later edit" }, audit: { actorUserId: "actor", actorType: "human" }, onReceipt: async () => {} });
  expect(await executeVaultTemplateTool("update_item_type", winnerArgs, context())).toEqual(winner.value);
  await expect(executeVaultTemplateTool("update_item_type", { ...winnerArgs, definition: { ...custom, name: "Changed payload" } }, context())).rejects.toThrow("reused");
  await expect(executeVaultTemplateTool("update_item_type", { ...args, idempotency_key: "stale-source" }, context())).rejects.toThrow("source changed");
  authorize.mockRejectedValue(new Error("source edit revoked"));
  await expect(executeVaultTemplateTool("update_item_type", winnerArgs, context())).rejects.toThrow("source edit revoked");
});
it("rejects incompatible fields, false base identity/version and implicit application", async () => {
  const created = await executeVaultTemplateTool("create_item_type", { blueprint, idempotency_key: "compat-v1" }, context());
  if (!("template_id" in created)) throw new Error("missing template");
  const args = { template_id: created.template_id, base_version: 1, source_item_id: created.itemId, source_hash: created.revision, blueprint, idempotency_key: "compat-v2" };
  await expect(executeVaultTemplateTool("update_item_type", { ...args, blueprint: { ...blueprint, fields: [{ id: "rating", label: "Rating", type: "text" }], starter: undefined } }, context())).rejects.toThrow();
  await expect(executeVaultTemplateTool("update_item_type", { ...args, base_version: 5 }, context())).rejects.toThrow("current workspace template");
  await expect(executeVaultTemplateTool("update_item_type", { ...args, template_id: "other.id" }, context())).rejects.toThrow("current workspace template");
  await expect(executeVaultTemplateTool("update_item_type", { ...args, apply: true }, context())).rejects.toThrow("separately");
  for (const save_scope of [{ mode: "folder", folderPath: "Notes" }, { mode: "usages", folderPaths: ["Notes"] }]) await expect(executeVaultTemplateTool("update_item_type", { ...args, save_scope }, context())).rejects.toThrow("separately");
  authorizeCreation.mockRejectedValue(new Error("library revoked"));
  await expect(executeVaultTemplateTool("update_item_type", args, context())).rejects.toThrow("library revoked");
});

it("remixes an exact built-in through public dispatch once without changing source or pinned items", async () => {
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
  const { executeMcpTool } = await import("../tools");
  const authInfo = { token: "fixture", clientId: "fixture", scopes: ["sync"], extra: { sub: "subject", userId: "actor", connectionId: "fixture" } };
  const original = requireBuiltinTemplate("texttext.note");
  const args = { template_id: original.id, template_version: original.version, name: "My note", idempotency_key: "remix-builtin" };
  const result = await executeMcpTool("remix_item_type", args, { authInfo });
  expect(result, JSON.stringify(result)).not.toHaveProperty("isError", true);
  const created = result.structuredContent as { itemId: string; revision: string; template_id: string };
  const saved = (await readVaultTextpack({ ...location(), itemId: created.itemId }))!;
  const file = openPack(saved.bytes, saved.relativePath, saved.revision).file;
  expect(readTemplate(file, readDocument(file))).toEqual({ ...original, id: created.template_id, version: 1, name: "My note" });
  expect((await executeMcpTool("remix_item_type", args, { authInfo })).structuredContent).toEqual(result.structuredContent);
  expect((await executeMcpTool("remix_item_type", args, { authInfo: { ...authInfo, scopes: ["readonly"] } })).isError).toBe(true);
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(revision);
  expect((await readVaultTextpack({ ...location(), itemId: source }))!.revision).toBe(sourceRevision);
});
it("remixes custom definitions without private contents and replays after the source changes", async () => {
  const args = { template_id: custom.id, template_version: custom.version, source_item_id: source, source_hash: sourceRevision, name: "Remixed", idempotency_key: "remix-custom" };
  const created = await executeVaultTemplateTool("remix_item_type", args, context());
  if (!("itemId" in created)) throw new Error("Missing artifact");
  const saved = (await readVaultTextpack({ ...location(), itemId: created.itemId }))!;
  const file = openPack(saved.bytes, saved.relativePath, saved.revision).file;
  expect(file.markdown).not.toContain("Preserved body");
  expect(unzipSync(saved.bytes)["opaque.bin"]).toBeUndefined();
  expect(readTemplate(file, readDocument(file))).toEqual({ ...custom, id: `local.${created.itemId}`, version: 1, name: "Remixed" });
  await mutateVaultDocument({ ...location(), itemId: source, operationId: "changed-remix-source", expectedRevision: sourceRevision, mutation: { appendBody: "changed" }, audit: { actorUserId: "actor", actorType: "human" }, onReceipt: async () => {} });
  expect(await executeVaultTemplateTool("remix_item_type", args, context())).toEqual(created);
  await expect(executeVaultTemplateTool("remix_item_type", { ...args, name: "Different" }, context())).rejects.toThrow("reused");
  await expect(executeVaultTemplateTool("remix_item_type", { ...args, idempotency_key: "new-remix" }, context())).rejects.toThrow("source changed");
  authorize.mockRejectedValue(new Error("source revoked"));
  await expect(executeVaultTemplateTool("remix_item_type", args, context())).rejects.toThrow("source revoked");
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(revision);
});
it("retains editable authored source on remix and checks exact identity and library authority", async () => {
  const original = await executeVaultTemplateTool("create_item_type", { blueprint, idempotency_key: "remix-authored-source" }, context());
  if (!("template_id" in original)) throw new Error("Missing artifact");
  const args = { template_id: original.template_id, template_version: 1, source_item_id: original.itemId, source_hash: original.revision, name: "Review copy", idempotency_key: "remix-authored" };
  await expect(executeVaultTemplateTool("remix_item_type", { ...args, template_version: 2 }, context())).rejects.toThrow("exact workspace template");
  const created = await executeVaultTemplateTool("remix_item_type", args, context());
  if (!("itemId" in created)) throw new Error("Missing artifact");
  const saved = (await readVaultTextpack({ ...location(), itemId: created.itemId }))!;
  const file = openPack(saved.bytes, saved.relativePath, saved.revision).file;
  expect(JSON.parse(file.templateAuthoringSourceJSON!).blueprint).toMatchObject({ ...blueprint, name: "Review copy" });
  const sourcePack = (await readVaultTextpack({ ...location(), itemId: original.itemId }))!;
  const sourceFile = openPack(sourcePack.bytes, sourcePack.relativePath, sourcePack.revision).file;
  const sourceDefinition = readTemplate(sourceFile, readDocument(sourceFile));
  const copiedDefinition = readTemplate(file, readDocument(file));
  for (const key of ["fields", "item", "collection", "theme", "starter"] as const) expect(copiedDefinition[key]).toEqual(sourceDefinition[key]);
  authorizeCreation.mockRejectedValue(new Error("library revoked"));
  await expect(executeVaultTemplateTool("remix_item_type", args, context())).rejects.toThrow("library revoked");
  await expect(executeVaultTemplateTool("remix_item_type", { template_id: "texttext.note", template_version: 999, name: "No", idempotency_key: "wrong-version" }, context())).rejects.toThrow("exact built-in");
});

it("retires through the public external-agent dispatcher and hides every version without changing the source", async () => {
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
  const { executeMcpTool } = await import("../tools");
  const authInfo = { token: "fixture", clientId: "fixture", scopes: ["sync"], extra: { sub: "subject", userId: "actor", connectionId: "fixture" } };
  const args = { template_id: custom.id, source_item_id: source, source_hash: sourceRevision, idempotency_key: "retire-public" };
  const first = await executeMcpTool("retire_document_template", args, { authInfo });
  expect(first, JSON.stringify(first)).not.toHaveProperty("isError", true);
  expect((await executeMcpTool("retire_document_template", args, { authInfo })).structuredContent).toEqual(first.structuredContent);
  const list = await executeVaultTemplateTool("list_document_templates", { template_id: custom.id }, context());
  expect("templates" in list && list.templates).toEqual([]);
  expect((await readVaultTextpack({ ...location(), itemId: source }))!.revision).toBe(sourceRevision);
  expect((await executeMcpTool("retire_document_template", args, { authInfo: { ...authInfo, scopes: ["readonly"] } })).isError).toBe(true);
});

it("applying a folder design activates its collection without changing pinned defaults or children", async () => {
  const beforeChild = await readVaultTextpack({ ...location(), itemId: target });
  const folderId = "33333333-3333-4333-8333-333333333333";
  const template = requireBuiltinTemplate("texttext.note");
  const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
  document.content.fields = { texttextFolderView: "v1", texttextFolderStandardLayout: "v1", texttextFolderDefault: "pinned unchanged" };
  const bytes = buildTextpack("Folder", { document, template, markdown: `---\ntextTextId: ${folderId}\n---\n\n` });
  const saved = await writeVaultTextpack({ ...location(), itemId: folderId, operationId: "folder-create", relativePath: "Notes/Folder view.textpack", baseRevision: null, bytes });
  await executeVaultTemplateTool("set_item_template", { ...input(), id: folderId, if_match_hash: saved.revision, idempotency_key: "folder-design" }, context());
  const result = (await readVaultTextpack({ ...location(), itemId: folderId }))!;
  const file = openPack(result.bytes, result.relativePath, result.revision).file;
  const changed = readDocument(file);
  expect(changed.content.fields.texttextFolderStandardLayout).toBeUndefined();
  expect(changed.content.fields.texttextFolderView).toBe("v1");
  expect(changed.content.fields.texttextFolderDefault).toBe("pinned unchanged");
  expect(readTemplate(file, changed).id).toBe(custom.id);
  expect((await readVaultTextpack({ ...location(), itemId: target }))!.revision).toBe(beforeChild!.revision);
});

it("saves a private sourced draft and attaches an editable board without copying its task", async () => {
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
  const { executeMcpTool } = await import("../tools");
  const authInfo = { token: "fixture", clientId: "fixture", scopes: ["sync"], extra: { sub: "subject", userId: "actor", connectionId: "fixture" } };
  const call = async (name: Parameters<typeof executeMcpTool>[0], parameters: Record<string, unknown>) => {
    const result = await executeMcpTool(name, parameters, { authInfo });
    expect(result, JSON.stringify(result)).not.toHaveProperty("isError", true);
    return result.structuredContent as Record<string, unknown>;
  };
  const type = await call("create_item_type", {
    idempotency_key: "project-task-type",
    blueprint: {
      name: "Release task", collection: { layout: "board", groupBy: "status" },
      fields: [{ id: "status", label: "Status", type: "enum",
        options: [{ value: "todo", label: "To do" }, { value: "in-progress", label: "In progress" }, { value: "done", label: "Done" }],
        workflow: { initial: "todo", completed: ["done"], transitions: [{ from: "todo", to: "in-progress" }, { from: "in-progress", to: "done" }] } }],
    },
  });
  const folder = "Reboot/Tasks";
  const task = await call("create_item", { title: "Verify backups", body: "Keep the dated restore receipt.", folder_path: folder,
    template_id: type.template_id, template_version: type.template_version, fields: { status: "todo" }, idempotency_key: "project-task" });
  const draftArgs = { kind: "article", title: "Shipping the reboot", folder_path: "Reboot", idempotency_key: "reboot-blog-first-edition",
    body: `The release gate included a restore check. [Verify backups](${(task.item as { url: string }).url})` };
  const draft = await call("create_item", draftArgs);
  expect(draft.item).toMatchObject({ kind: "article", status: "draft", url: expect.stringContaining(`?item=${draft.itemId}`) });
  expect(draftArgs.body).toContain(`?item=${task.itemId}`);
  const human = { ...authInfo, extra: { ...authInfo.extra, actorType: "human" } };
  const edited = await executeMcpTool("update_item", { id: draft.itemId, if_match_hash: draft.revision, body: `${draftArgs.body}

Human wording stays.`, idempotency_key: "human-draft-edit" }, { authInfo: human });
  expect(edited, JSON.stringify(edited)).not.toHaveProperty("isError", true);
  expect((await call("create_item", draftArgs)).itemId).toBe(draft.itemId);
  expect((await call("read_item", { id: draft.itemId })).item).toMatchObject({ body: `${draftArgs.body}

Human wording stays.` });

  const empty = await call("list_items", { folder_path: folder, include_folder_view: true });
  expect(empty.folder_view).toMatchObject({ hash: null, layout: "standard" });
  const attachArgs = { folder_path: folder, target: "collection", template_id: type.template_id, template_version: type.template_version,
    source_item_id: type.itemId, source_hash: type.revision, if_match_hash: null, idempotency_key: "attach-release-board" };
  const attached = await call("set_folder_template", attachArgs);
  expect(attached.url).toEqual(expect.stringContaining("#folder=Reboot%2FTasks"));
  expect(await call("set_folder_template", attachArgs)).toEqual(attached);
  const listed = await call("list_items", { folder_path: folder, include_folder_view: true });
  expect(listed.folder_view).toMatchObject({ layout: "board", hash: attached.revision, group_by: "status" });
  expect(listed.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: task.itemId, hash: task.revision, workflow_status: { field: "status", value: "todo", label: "To do" } })]));
  const moved = await executeMcpTool("update_item", { id: task.itemId, fields: { status: "in-progress" }, if_match_hash: task.revision, idempotency_key: "move-task" }, { authInfo: human });
  expect(moved, JSON.stringify(moved)).not.toHaveProperty("isError", true);
  expect((await call("read_item", { id: task.itemId })).item).toMatchObject({ body: "Keep the dated restore receipt.", status: "draft",
    workflow_status: { field: "status", value: "in-progress", label: "In progress" } });
});

it("discovers a source after an arbitrary rename and reuses its exact version", async () => {
  const created = await executeVaultTemplateTool("save_item_as_look", { id: target, name: "Moved look",
    if_match_hash: revision, idempotency_key: "moved-look" }, context());
  if (!("template_id" in created) || !created.revision) throw new Error("Missing artifact");
  const { moveVaultTextpack } = await import("@/sync/engine/store");
  const relativePath = "Design systems/Research.textpack";
  await moveVaultTextpack({ ...location(), itemId: created.itemId, operationId: "move-look", basePath: created.relativePath,
    baseRevision: created.revision, relativePath });
  const listing = await executeVaultTemplateTool("list_document_templates", { template_id: created.template_id }, context());
  expect(listing).toMatchObject({ templates: [expect.objectContaining({ source_item_id: created.itemId, path: relativePath })] });
});

it("keeps the retirement after moving its record and hides the retired look from a scoped reader", async () => {
  const { listVaultTextpacks, moveVaultTextpack, retireVaultTemplate } = await import("@/sync/engine/store");
  const marker = await retireVaultTemplate({
    ...location(), templateId: custom.id, sourceItemId: source, sourceHash: sourceRevision, operationId: "retire-moved-record",
    audit: { actorUserId: "actor", actorType: "human" }, beforeCommit: async () => {}, beforeSourceRead: async () => {},
    onReceipt: async () => {},
  });
  if (marker.status !== "written") throw new Error("Missing retirement record");
  const destination = "Private records/Moved retirement.textpack";
  await moveVaultTextpack({ ...location(), itemId: marker.itemId, operationId: "move-retirement-record",
    basePath: marker.relativePath, baseRevision: marker.revision, relativePath: destination });
  expect((await listVaultTextpacks(location())).items).toContainEqual(expect.objectContaining({ itemId: marker.itemId, relativePath: destination }));
  const scoped = { ...context(), authorize: async (itemId: string) => {
    if (itemId !== source) throw new Error("Private record");
  } };
  await expect(executeVaultTemplateTool("list_document_templates", { template_id: custom.id }, scoped))
    .resolves.toEqual({ templates: [], truncated: false, skipped: 0 });
});
