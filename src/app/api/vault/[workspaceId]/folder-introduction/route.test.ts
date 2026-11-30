import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), create: vi.fn() }));
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: mocks.authorize }));
vi.mock("@/lib/store", () => ({ createVaultFolderIntroduction: mocks.create }));

import { POST } from "./route";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const actorUserId = "22222222-2222-4222-8222-222222222222";
const operationId = "33333333-3333-4333-8333-333333333333";
const context = { params: Promise.resolve({ workspaceId }) };
const body = { relativePath: "Notebook/Empty", folderId: "folder_abc", operationId };
const access = { root: "/test", actorUserId, fullAccess: true, canEditContent: true, canUseHumanPresence: true };
const request = (value: object = body) => new Request("https://texttext.test/api/vault/folder-introduction", {
  method: "POST", body: JSON.stringify(value),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorize.mockResolvedValue(access);
  mocks.create.mockImplementation(async input => {
    await input.beforeCommit();
    return { status: "written", itemId: input.itemId, relativePath: `${input.folder}/Folder page ${input.itemId}.textpack` };
  });
});

it("uses the same stable item and operation when the editor retries", async () => {
  const first = await POST(request(), context);
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ status: "written", itemId: operationId });
  expect((await POST(request(), context)).status).toBe(200);
  expect(mocks.create.mock.calls[0][0]).toMatchObject({ folder: body.relativePath, folderId: body.folderId, actorUserId, itemId: operationId });
  expect(mocks.create.mock.calls[0][0].operationId).toBe(mocks.create.mock.calls[1][0].operationId);
});

it("rejects untrusted writers and rechecks the authorized identity at commit", async () => {
  mocks.authorize.mockResolvedValueOnce({ ...access, canUseHumanPresence: false });
  expect((await POST(request(), context)).status).toBe(403);
  expect(mocks.create).not.toHaveBeenCalled();
  mocks.authorize.mockResolvedValueOnce(access).mockResolvedValueOnce({ ...access, actorUserId: operationId });
  expect((await POST(request(), context)).status).toBe(403);
  expect((await POST(request({ ...body, relativePath: "../Other" }), context)).status).toBe(400);
});
