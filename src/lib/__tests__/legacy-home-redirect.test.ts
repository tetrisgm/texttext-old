import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ access: vi.fn(), blog: vi.fn(), viewer: vi.fn(), workspace: vi.fn(), grants: vi.fn(), manifest: vi.fn(), publicOrigin: false, redirect: vi.fn((url: string): never => { throw new Error(`REDIRECT:${url}`); }) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers(mocks.publicOrigin ? { "x-texttext-public-origin": "1" } : undefined) }));
vi.mock("@/lib/blog-edit-auth", () => ({ getBlogEditAccess: mocks.access }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.viewer }));
vi.mock("@/lib/store", async (original) => ({ ...await original<object>(), getBlog: mocks.blog, getFolderCollectionLayout: async () => null, getPublicPostLocations: async () => [], getPostStoreContext: async () => null, listVaultTextpacks: mocks.manifest }));
vi.mock("@/lib/permissions", () => ({ resolveWorkspaceAccess: mocks.workspace }));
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
describe("legacy home canonicalization", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("TEXTTEXT_VAULT_ROOT", "/vault"); mocks.publicOrigin = false; mocks.blog.mockResolvedValue({ handle: "ramine", username: "ramine", name: "Workspace" }); mocks.viewer.mockResolvedValue({ userId: "owner", sub: "owner" }); mocks.access.mockResolvedValue({ isOwner: true, canEdit: true, blogId: "workspace", ownerId: "owner" }); mocks.workspace.mockResolvedValue(null); mocks.grants.mockResolvedValue([]); mocks.manifest.mockResolvedValue(listing); });
  afterEach(() => vi.unstubAllEnvs());
  it("redirects the owner from the legacy home with only an exact current folder target", async () => {
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ folder: "notes", layout: "grid", q: "old-search" }) })).rejects.toThrow("REDIRECT:/vault/workspace");
    expect(mocks.manifest).toHaveBeenCalledWith({ root: "/vault", workspaceId: "workspace" });
  });
  it.each(["owner", "workspace grantee"]) ("fails closed when the file backend is unconfigured for a %s", async (principal) => {
    vi.stubEnv("TEXTTEXT_VAULT_ROOT", "");
    if (principal === "workspace grantee") {
      mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
      mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
      mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: true });
    }
    await expect(BlogHomeForHandle({ handle: "ramine" })).rejects.toThrow("REDIRECT:");
    expect(mocks.redirect.mock.calls[0][0]).not.toContain("/vault/");
    expect(mocks.grants).not.toHaveBeenCalled();
    expect(mocks.manifest).not.toHaveBeenCalled();
  });
  it.each([
    [{ item: "visible_item" }, "/vault/workspace?item=visible_item"],
    [{ folder: "folder_research" }, "/vault/workspace?folder=folder_research"],
    [{ folder: "Research" }, "/vault/workspace?folder=folder_research"],
  ])("preserves only current canonical targets for owners (%s)", async (query, href) => {
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve(query) })).rejects.toThrow(`REDIRECT:${href}`);
  });
  it("fails closed to the public profile for a SQL-only scoped grant", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: false });
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ folder: "Research" }) })).rejects.toThrow("REDIRECT:");
    expect(mocks.redirect.mock.calls[0][0]).not.toContain("/vault/");
    expect(mocks.manifest).not.toHaveBeenCalled();
  });
  it("requires authoritative ownership and does not trust the embedded viewer id", async () => {
    mocks.access.mockRejectedValue(new Error("identity unavailable"));
    await expect(BlogHomeForHandle({ handle: "ramine" })).rejects.toThrow("identity unavailable");
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.manifest).not.toHaveBeenCalled();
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
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ item: "visible_item", layout: "grid" }) })).rejects.toThrow("REDIRECT:/vault/workspace?item=visible_item");
    expect(mocks.workspace).toHaveBeenCalledWith({ handle: "ramine", user: { userId: "viewer", sub: "viewer" }, fresh: true });
    expect(mocks.manifest).toHaveBeenCalled();
  });
  it("maps an exact currently granted folder path to its stable folder ID", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: false });
    mocks.grants.mockResolvedValue([{ id: "grant", scope: { type: "folder", key: "Research" }, role: "viewer", folderSignature: "current" }]);
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ folder: "Research" }) })).rejects.toThrow("REDIRECT:/vault/workspace?folder=folder_research");
    expect(mocks.grants).toHaveBeenCalled();
    expect(mocks.manifest).toHaveBeenCalled();
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ folder: "Private" }) })).rejects.toThrow("REDIRECT:/vault/workspace");
  });
  it("keeps a read-only item grantee inside its exact current item scope", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace", ownerId: "owner" });
    mocks.viewer.mockResolvedValue({ userId: "viewer", sub: "viewer" });
    mocks.workspace.mockResolvedValue({ blogId: "workspace", userId: "viewer", canView: false });
    mocks.grants.mockResolvedValue([{ id: "grant", scope: { type: "item", key: "visible_item" }, role: "viewer", folderSignature: null }]);
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ item: "visible_item" }) })).rejects.toThrow("REDIRECT:/vault/workspace?item=visible_item");
    await expect(BlogHomeForHandle({ handle: "ramine", searchParams: Promise.resolve({ item: "private_item" }) })).rejects.toThrow("REDIRECT:/vault/workspace");
    expect(mocks.manifest).toHaveBeenCalled();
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
    expect(mocks.manifest).not.toHaveBeenCalled();
  });
  it("keeps public-origin requests on the public reader", async () => {
    mocks.publicOrigin = true;
    const result = await BlogHome({ params: Promise.resolve({ handle: "ramine" }) });
    expect(result).toBeTruthy();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.workspace).not.toHaveBeenCalled();
    expect(mocks.manifest).not.toHaveBeenCalled();
  });
  it("keeps unknown workspaces not found", async () => {
    mocks.blog.mockResolvedValue(null);
    await expect(BlogHomeForHandle({ handle: "absent" })).rejects.toThrow("NOT_FOUND");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
