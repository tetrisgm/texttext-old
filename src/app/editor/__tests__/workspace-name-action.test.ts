import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ access: vi.fn(), update: vi.fn(), audit: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/auth", () => ({ isAuthConfigured: true }));
vi.mock("@/lib/blog-edit-auth", () => ({ getBlogEditAccess: mocks.access }));
vi.mock("@/lib/store", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/store")>(),
  updateBlogByHandle: mocks.update,
}));
vi.mock("@/lib/audit", () => ({ recordAction: mocks.audit }));
vi.mock("@/lib/revalidate-blog", () => ({ revalidateBlogPaths: mocks.revalidate }));

import { updateBlogNameAction } from "@/app/editor/actions";

const expected = { accountId: "user-1", workspaceId: "blog-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ canEdit: true, isOwner: true, blogId: expected.workspaceId, ownerId: expected.accountId });
  mocks.update.mockResolvedValue({ name: "Renamed", handle: "writer" });
});

it("renames and audits the exact owned workspace", async () => {
  await expect(updateBlogNameAction("writer", "Renamed", expected)).resolves.toEqual({ ok: true, name: "Renamed" });
  expect(mocks.access).toHaveBeenCalledExactlyOnceWith("writer", true);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith("writer", { name: "Renamed" }, { allowHandleChange: true, expected });
  expect(mocks.audit).toHaveBeenCalledOnce();
});

it.each([
  { canEdit: false, isOwner: false, blogId: "blog-1", ownerId: "user-1" },
  { canEdit: true, isOwner: true, blogId: "blog-1", ownerId: "user-2" },
  { canEdit: true, isOwner: true, blogId: "blog-2", ownerId: "user-1" },
])("denies a stale or unowned target without changing its name (%j)", async access => {
  mocks.access.mockResolvedValue(access);
  await expect(updateBlogNameAction("writer", "Renamed", expected)).resolves.toMatchObject({ ok: false });
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});
