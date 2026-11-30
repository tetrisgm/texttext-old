import { beforeEach, describe, expect, it, vi } from "vitest";
import { VaultFolderTrashConflict, VaultFolderTrashNotEmpty } from "@/sync/engine/store";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), manifest: vi.fn(), trash: vi.fn(), restore: vi.fn() }));
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: mocks.authorize }));
vi.mock("@/lib/store", () => ({ listVaultTextpacks: mocks.manifest, trashVaultFolder: mocks.trash, restoreVaultFolder: mocks.restore }));

import { GET, POST } from "./route";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const actorUserId = "22222222-2222-4222-8222-222222222222";
const operationId = "33333333-3333-4333-8333-333333333333";
const context = { params: Promise.resolve({ workspaceId }) };
const path = "Notes/Archive";
const folderId = "folder_123";
const revision = "a".repeat(64);
const trashId = "b".repeat(64);
const owner = { root: "/test", workspaceId, actorUserId, isOwner: true, canUseHumanPresence: true };
const endpoint = `https://texttext.test/api/vault/${workspaceId}/folder-trash`;
const request = (body: object) => new Request(endpoint, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const guarded = { relativePath: path, folderId, operationId };

describe("folder Trash HTTP commands", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockResolvedValue(owner);
    mocks.manifest.mockResolvedValue({
      revision,
      folderIdentities: [{ relativePath: path, itemId: folderId }],
      items: [{ relativePath: `${path}/Child.textpack` }, { relativePath: `${path}2/Outside.textpack` }],
    });
    mocks.trash.mockImplementation(async command => {
      await command.authorize();
      return { status: "folder_trashed", folderId, relativePath: path, operationId: command.operationId, trashId };
    });
    mocks.restore.mockImplementation(async command => {
      await command.authorize();
      return { status: "folder_restored", folderId, relativePath: path, operationId: command.operationId, trashId };
    });
  });
  it("returns the canonical guard and validates Finder's nonrecursive flag", async () => {
    const response = await GET(new Request(`${endpoint}?path=${encodeURIComponent(path)}`), context);
    const preview = await response.json();
    expect(preview).toEqual({ relativePath: path, itemCount: 1, folderId, baseManifestRevision: revision });
    const command = { ...guarded, baseManifestRevision: revision, requireEmpty: true };
    const deleted = await POST(request(command), context);
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ status: "folder_trashed", operationId, folderId, trashId });
    const internalOperation = mocks.trash.mock.calls[0][0].operationId;
    expect(internalOperation).toMatch(/^[a-f0-9]{64}$/);
    expect(mocks.trash.mock.calls[0][0]).toMatchObject({ requireEmpty: true, actorUserId, actorType: "human" });
    await POST(request(command), context);
    expect(mocks.trash.mock.calls[1][0].operationId).toBe(internalOperation);
    const restored = await POST(request({ ...guarded, trashId }), context);
    expect(await restored.json()).toMatchObject({ status: "folder_restored", operationId, folderId });
    expect(mocks.restore.mock.calls[0][0].operationId).not.toBe(internalOperation);
  });
  it("requires the owner at entry and at commit", async () => {
    mocks.authorize.mockResolvedValueOnce({ ...owner, isOwner: false });
    expect((await GET(new Request(`${endpoint}?path=${encodeURIComponent(path)}`), context)).status).toBe(403);
    mocks.authorize.mockResolvedValueOnce({ ...owner, canUseHumanPresence: false });
    expect((await POST(request({ ...guarded, trashId }), context)).status).toBe(403);
    expect(mocks.restore).not.toHaveBeenCalled();
    mocks.authorize.mockResolvedValueOnce(owner).mockResolvedValueOnce({ ...owner, actorUserId: operationId });
    expect((await POST(request({ ...guarded, trashId }), context)).status).toBe(403);
  });
  it("reports unsupported or conflicting operations without overwriting the selection", async () => {
    expect((await POST(request({ ...guarded, trashId, relativePath: "../Other" }), context)).status).toBe(400);
    mocks.trash.mockRejectedValueOnce(new VaultFolderTrashNotEmpty("The folder is not empty."));
    expect((await POST(request({ ...guarded, requireEmpty: true, baseManifestRevision: revision }), context)).status).toBe(422);
    mocks.restore.mockRejectedValueOnce(new VaultFolderTrashConflict("The original location is occupied."));
    expect((await POST(request({ ...guarded, trashId }), context)).status).toBe(409);
  });
});
