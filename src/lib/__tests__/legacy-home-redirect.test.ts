import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ access: vi.fn(), pool: vi.fn(), blog: vi.fn(), viewer: vi.fn(), workspace: vi.fn(), folderAccess: vi.fn(), grants: vi.fn(), manifest: vi.fn(), legacyFolders: vi.fn(), publicOrigin: false, redirect: vi.fn((url: string): never => { throw new Error(`REDIRECT:${url}`); }) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers(mocks.publicOrigin ? { "x-texttext-public-origin": "1" } : undefined) }));
vi.mock("@/lib/blog-edit-auth", () => ({ getBlogEditAccess: mocks.access }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.viewer }));
vi.mock("@/lib/store", async (original) => ({ ...await original<object>(), getBlog: mocks.blog, getBlogEditRecord: async () => ({ id: "workspace", ownerId: "owner" }), getWorkspacePoolPosts: mocks.pool, getFolderCollectionLayout: async () => null, getPublicPostLocations: async () => [], getFolderPosts: async () => [], getFolderCounts: async () => ({}), getAccessibleFolderPosts: async () => [], getAccessibleFolderCounts: async () => ({}), getAccessibleFolders: mocks.legacyFolders, listVaultTextpacks: mocks.manifest }));
vi.mock("@/lib/permissions", () => ({ resolveWorkspaceAccess: mocks.workspace, resolveFolderAccess: mocks.folderAccess }));
vi.mock("@/lib/vault/grants", async (original) => ({ ...await original<object>(), activeVaultGrants: mocks.grants }));
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));
import BlogHome, { BlogHomeForHandle } from "@/app/t/[handle]/page";
const listing = {
  folders: ["Research", "Private"],
  folderIdentities: [{ relativePath: "Research", itemId: "folder_research" }, { relativePath: "Private", itemId: "folder_private" }],
  items: [
    { itemId: "visible_item", relativePath: "Research/Visible.textpack" },
    { itemId: "private_item", relativePath: "Private/Secret.textpack" },
  ],
};
describe("legacy owner home canonicalization", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("TEXTTEXT_VAULT_ROOT", "/vault"); mocks.publicOrigin = false; mocks.blog.mockResolvedValue({ handle: "ramine", username: "ramine", name: "Workspace" }); mocks.viewer.mockResolvedValue({ userId: "owner", sub: "owner" }); mocks.access.mockResolvedValue({ isOwner: true, canEdit: true, blogId: "workspace", ownerId: "owner" }); mocks.workspace.mockResolvedValue(null); mocks.folderAccess.mockResolvedValue(null); mocks.grants.mockResolvedValue([]); mocks.manifest.mockResolvedValue(listing); mocks.legacyFolders.mockResolvedValue([]); });
  afterEach(() => vi.unstubAllEnvs());
  it.each([true, false])("redirects handle and username entry before loading the SQL pool (claimed=%s)", async (redirectClaimed) => {
    await expect(BlogHomeForHandle({ handle: "ramine", redirectClaimed, searchParams: Promise.resolve({ folder: "notes", layout: "grid", q: "old-search" }) })).rejects.toThrow("REDIRECT:/vault/workspace");
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it.each([
    [{ item: "visible_item" }, "/vault/workspace?item=visible_item"],
    [{ folder: "folder_research" }, "/vault/workspace?folder=folder_research"],
    [{ folder: "Research" }, "/vault/workspace?folder=folder_research"],
  ])("preserves only current canonical targets for owners (%s)", async (query, href) => {
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve(query) })).rejects.toThrow(`REDIRECT:${href}`);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("does not redirect an SQL-only scoped grant into a vault scope it cannot represent", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: false });
    mocks.folderAccess.mockResolvedValue({ canView: true, canEditContent: false, canComment: false });
    mocks.legacyFolders.mockResolvedValue([{ id: "legacy-folder-id", name: "Research", path: "Research", mode: "notes" }]);
    const result = await BlogHomeForHandle({ handle: "ramine", redirectClaimed: false, searchParams: Promise.resolve({ folder: "Research" }) });
    expect(result && typeof result === "object" && "type" in result ? result.type : null).toBeTruthy();
    expect(mocks.legacyFolders).toHaveBeenCalledWith("ramine", { userId: "viewer", sub: "viewer" });
    expect(mocks.manifest).not.toHaveBeenCalled();
    expect(mocks.pool).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
  it("requires authoritative ownership and does not trust the embedded viewer id", async () => {
    mocks.access.mockRejectedValue(new Error("identity unavailable"));
    await expect(BlogHomeForHandle({ handle: "ramine" })).rejects.toThrow("identity unavailable");
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("does not redirect a nonowner to the private vault", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue(null);
    await expect(BlogHomeForHandle({ handle: "ramine" })).rejects.toThrow("REDIRECT:");
    expect(mocks.redirect.mock.calls[0][0]).not.toContain("/vault/");
  });
  it("sends a fresh read-only workspace grantee to the canonical vault before loading SQL content", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: true });
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ item: "visible_item", pane: "news", news: "for-you" }) })).rejects.toThrow("REDIRECT:/vault/workspace?item=visible_item");
    expect(mocks.workspace).toHaveBeenCalledWith({ handle: "ramine", user: { userId: "viewer", sub: "viewer" }, fresh: true });
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("maps an exact currently granted folder path to its stable folder ID", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: false });
    mocks.grants.mockResolvedValue([{ id: "grant", scope: { type: "folder", key: "Research" }, role: "viewer", folderSignature: "current" }]);
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ folder: "Research", pane: "news" }) })).rejects.toThrow("REDIRECT:/vault/workspace?folder=folder_research");
    expect(mocks.grants).toHaveBeenCalled();
    expect(mocks.manifest).toHaveBeenCalled();
    expect(mocks.pool).not.toHaveBeenCalled();
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ folder: "Private" }) })).rejects.toThrow("REDIRECT:/vault/workspace");
  });
  it("keeps a read-only item grantee inside its exact current item scope", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: false });
    mocks.grants.mockResolvedValue([{ id: "grant", scope: { type: "item", key: "visible_item" }, role: "viewer", folderSignature: null }]);
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ item: "visible_item" }) })).rejects.toThrow("REDIRECT:/vault/workspace?item=visible_item");
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ item: "private_item" }) })).rejects.toThrow("REDIRECT:/vault/workspace");
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it.each([
    ["outsider", null],
    ["revoked grant", { blogId: "workspace", userId: "viewer", canView: false }],
  ])("keeps %s out of the canonical vault", async (_case, workspaceAccess) => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue(workspaceAccess);
    mocks.grants.mockResolvedValue([]);
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ folder: "Research" }) })).rejects.toThrow("REDIRECT:");
    expect(mocks.redirect.mock.calls[0][0]).not.toContain("/vault/");
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("keeps public-origin requests on the public reader", async () => {
    mocks.publicOrigin = true;
    const result = await BlogHome({ params: Promise.resolve({ handle: "ramine" }) });
    expect(result).toBeTruthy();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.workspace).not.toHaveBeenCalled();
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("keeps unknown workspaces not found", async () => {
    mocks.blog.mockResolvedValue(null);
    await expect(BlogHomeForHandle({ handle: "absent" })).rejects.toThrow("NOT_FOUND");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
