import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), see: vi.fn(), read: vi.fn(), path: vi.fn(), preview: vi.fn(),
}));
vi.mock("@/app/api/vault/scoped-auth", () => ({
  authorizeVaultWorkspaceOrScoped: mocks.auth, canSeeVaultItem: mocks.see,
}));
vi.mock("@/lib/store", () => ({ readVaultTextpack: mocks.read, readVaultTextpackPath: mocks.path }));
vi.mock("@/lib/vault/pack-preview.server", () => ({ previewTextpack: mocks.preview }));

import { POST } from "./route";

const context = { params: Promise.resolve({ workspaceId: "fixture" }) };
const access = { root: "/tmp/fixture", actorUserId: "owner", fullAccess: false, grants: [] };
const request = (items: unknown[]) => new Request("https://texttext.test/sidebar-titles", {
  method: "POST", body: JSON.stringify({ items }),
});

describe("sidebar title batch", () => {
  it("returns only authorized titles that remain at the exact path", async () => {
    mocks.auth.mockResolvedValue(access);
    mocks.see.mockImplementation((_grants, id) => id !== "denied");
    mocks.read.mockImplementation(async ({ itemId }) => ({ relativePath: `Shared/${itemId}.textpack`, bytes: new Uint8Array([1]) }));
    mocks.preview.mockResolvedValue({ title: "Saved title", excerpt: "Private body" });
    mocks.path.mockImplementation(async ({ itemId }) => itemId === "moved" ? "Private/moved.textpack" : `Shared/${itemId}.textpack`);
    const items = ["allowed", "denied", "moved"].map(id => ({ id, path: `Shared/${id}.textpack` }));
    const response = await POST(request(items), context);
    expect(await response.json()).toEqual({ titles: [{ path: "Shared/allowed.textpack", title: "Saved title" }] });
    expect(mocks.read.mock.calls.map(([value]) => value.itemId)).toEqual(["allowed", "moved"]);
    expect(mocks.preview).toHaveBeenCalledWith(new Uint8Array([1]), true);
  });

  it("rejects an oversized batch before reading any packs", async () => {
    mocks.auth.mockResolvedValue(access);
    mocks.read.mockClear();
    const response = await POST(request(Array.from({ length: 25 }, (_, i) => ({ id: `doc-${i}`, path: `doc-${i}.textpack` }))), context);
    expect(response.status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
