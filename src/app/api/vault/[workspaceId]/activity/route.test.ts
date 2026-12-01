import { createHash } from "node:crypto";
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
    expect((await post({ id: "83e24f73-8465-0ae9-4903-2cd9a70922e6", action: "undo", expectedHash: "a".repeat(64) })).status).toBe(200);
    expect(change).toHaveBeenCalledOnce();
  });

  it("accepts durable receipt IDs for Undo and cursor pagination", async () => {
    const digest = createHash("sha256").update(`vault:${workspaceId}:fixture-operation`).digest("hex");
    const receiptId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
    const date = "2026-12-01T09:00:00.000Z";
    const mutation = { id: receiptId, action: "undo", expectedHash: "b".repeat(64) };
    list.mockResolvedValue({ entries: [], cursor: null });
    change.mockResolvedValue({ status: "written" });

    const undo = await POST(new Request(endpoint, { method: "POST", body: JSON.stringify(mutation) }), params);
    expect(undo.status).toBe(200);
    expect(change).toHaveBeenCalledWith(expect.anything(), mutation);

    const cursor = new URLSearchParams({ before: date, id: receiptId });
    const page = await GET(new Request(endpoint + "?" + cursor), params);
    expect(page.status).toBe(200);
    expect(list).toHaveBeenCalledWith(expect.anything(), { cursor: { date: new Date(date), id: receiptId }, folder: undefined });
  });
});
