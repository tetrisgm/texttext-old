import { beforeEach, describe, expect, it, vi } from "vitest";

const authenticate = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
const change = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: authenticate }));
vi.mock("@/lib/vault/activity.server", () => ({ listVaultActivity: list, changeVaultActivity: change }));
import { GET, POST } from "./route";

const workspaceId = "97df46d8-c4e8-4016-8a12-a0de6a764495";
const id = "2c0f9b33-f0a7-4845-bc2e-7fee8929e4c6";
const origin = "https://texttext.test";
const endpoint = `${origin}/api/vault/${workspaceId}/activity`;
const params = { params: Promise.resolve({ workspaceId }) };
const owner = { root: "/vault", actorUserId: "user", isOwner: true, canUseHumanPresence: true };

describe("Activity route", () => {
  beforeEach(() => { vi.clearAllMocks(); authenticate.mockResolvedValue(owner); });

  it("only enables history and undo for a trusted owner session", async () => {
    for (const untrusted of [{ ...owner, isOwner: false }, { ...owner, canUseHumanPresence: false }]) {
      authenticate.mockResolvedValue(untrusted);
      expect((await GET(new Request(endpoint), params)).status).toBe(404);
      expect((await POST(new Request(endpoint, { method: "POST" }), params)).status).toBe(404);
    }
    expect(list).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it("checks the account again after a scoped history read", async () => {
    list.mockResolvedValue({ entries: [{ title: "private" }], cursor: null });
    authenticate.mockResolvedValueOnce(owner).mockResolvedValueOnce({ ...owner, actorUserId: "other" });
    const response = await GET(new Request(endpoint + "?folder=Research"), params);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("private");
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ workspaceId }), { cursor: undefined, folder: "Research" });
  });

  it("accepts only bounded guarded Activity commands", async () => {
    change.mockResolvedValue({ status: "written" });
    const post = (body: unknown) => POST(new Request(endpoint, { method: "POST", body: JSON.stringify(body) }), params);
    expect((await post({ id, action: "undo" })).status).toBe(400);
    expect((await post({ id, action: "undo", expectedHash: "a".repeat(64), extra: true })).status).toBe(400);
    expect((await post({ id, action: "undo", expectedHash: "a".repeat(64) })).status).toBe(200);
    expect(change).toHaveBeenCalledOnce();
  });
});
