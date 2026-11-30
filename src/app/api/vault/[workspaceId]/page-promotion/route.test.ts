import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ authorize: vi.fn(), promote: vi.fn() }));
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: mocks.authorize }));
vi.mock("@/lib/store", () => ({ promoteVaultPage: mocks.promote }));
import { POST } from "./route";

const workspaceId = "8941cc5a-8993-478d-8068-fa0f781cfd48";
const actorUserId = "5325dc62-a5c7-4926-a028-7e2b99740e0e";
const access = { workspaceId, root: "/fixture", actorUserId, fullAccess: true, canEditContent: true, canUseHumanPresence: true };
const input = { itemId: "original", operationId: "049329af-1d7d-4b66-8b98-dadb210fb693", folder: "Research/Page",
  basePath: "Research/Original.textpack", baseRevision: "a".repeat(64) };
const post = (command = input) => POST(new Request("https://texttext.test/page-promotion", {
  method: "POST", body: JSON.stringify(command),
}), { params: Promise.resolve({ workspaceId }) });

describe("page promotion endpoint", () => {
  beforeEach(() => {
    mocks.authorize.mockReset().mockResolvedValue(access);
    mocks.promote.mockReset().mockImplementation(async ({ beforeCommit }) => {
      await beforeCommit();
      return { status: "moved", itemId: input.itemId, relativePath: "Research/Page/Folder page original.textpack", revision: input.baseRevision };
    });
  });

  it("binds a retry to the same actor and operation inside the same workspace", async () => {
    const first = await post(), retry = await post();
    expect(first.status).toBe(200);
    expect(await retry.json()).toEqual(await first.json());
    expect(mocks.promote.mock.calls[0][0]).toMatchObject({ actorUserId, workspaceId, basePath: input.basePath, baseRevision: input.baseRevision });
    expect(mocks.promote.mock.calls[0][0].operationId).toBe(mocks.promote.mock.calls[1][0].operationId);
  });

  it("denies a scoped or revoked editor and rejects invalid revision and path", async () => {
    mocks.authorize.mockResolvedValueOnce({ ...access, fullAccess: false });
    expect((await post()).status).toBe(403);
    expect((await post({ ...input, baseRevision: "stale" })).status).toBe(400);
    expect((await post({ ...input, folder: "../escape" })).status).toBe(400);
    expect(mocks.promote).not.toHaveBeenCalled();
    mocks.authorize.mockResolvedValueOnce(access).mockResolvedValueOnce({ ...access, canEditContent: false });
    expect((await post()).status).toBe(409);
  });
});
