import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), move: vi.fn() }));
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: mocks.authorize }));
vi.mock("@/lib/store", () => ({ moveVaultFinderFolder: mocks.move, VaultBusyError: class extends Error {} }));

import { POST } from "./route";

const workspaceId = "8941cc5a-8993-478d-8068-fa0f781cfd48";
const owner = { root: "/vault", actorUserId: "workspace-owner", canManageShares: true, fullAccess: true, canAttributeNativeEditor: true };
const command = {
  operationId: "5325dc62-a5c7-4926-a028-7e2b99740e0e",
  relativePath: "Source", destination: "Destination", folderId: "folder_source", baseManifestRevision: "a".repeat(64),
};
function post(account = owner.actorUserId) {
  return POST(new Request("https://texttext.test/folder-finder-moves", {
    method: "POST", headers: account ? { "X-TextText-Account": account } : {},
    body: JSON.stringify(command),
  }), { params: Promise.resolve({ workspaceId }) });
}

beforeEach(() => {
  mocks.authorize.mockReset().mockResolvedValue(owner);
  mocks.move.mockReset().mockImplementation(async input => {
    await input.authorize();
    return { status: "folder_moved", relativePath: input.destination };
  });
});

test("the app owner gets an exact receipt and the store sees an actor-bound operation", async () => {
  const first = await post();
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ status: "folder_moved", relativePath: command.destination,
    folderId: command.folderId, operationId: command.operationId });
  expect((await post()).status).toBe(200);
  const firstInput = mocks.move.mock.calls[0][0];
  expect(firstInput).toMatchObject({ workspaceId, actorUserId: owner.actorUserId, folderId: command.folderId,
    baseManifestRevision: command.baseManifestRevision, operationId: /^[a-f0-9]{64}$/ });
  expect(mocks.move.mock.calls[1][0].operationId).toBe(firstInput.operationId);
});

test("browser, missing account, and revoked app sessions cannot complete a move", async () => {
  mocks.authorize.mockResolvedValueOnce({ ...owner, canAttributeNativeEditor: false });
  expect((await post()).status).toBe(403);
  expect((await post("")).status).toBe(403);
  expect(mocks.move).not.toHaveBeenCalled();
  mocks.authorize.mockResolvedValueOnce(owner).mockResolvedValueOnce({ ...owner, canManageShares: false });
  expect((await post()).status).toBe(403);
});
