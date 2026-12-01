import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ access: vi.fn(), pool: vi.fn(), blog: vi.fn(), resolve: vi.fn(), file: vi.fn(), legacy: vi.fn(), byId: vi.fn(), viewer: vi.fn(), cookieToken: vi.fn(), capability: vi.fn(), adjacent: vi.fn(), aliases: vi.fn(), context: vi.fn(), documentTemplate: vi.fn(), posts: vi.fn(), wiki: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string): never => { throw new Error(`REDIRECT:${url}`); }, notFound: (): never => { throw new Error("NOT_FOUND"); }, useRouter: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => mocks.cookieToken() ? { value: mocks.cookieToken() } : undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/blog-edit-auth", () => ({ getBlogEditAccess: mocks.access }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.viewer }));
vi.mock("@/lib/store", async (original) => ({ ...await original<object>(), getBlog: mocks.blog, resolvePostSlug: mocks.resolve, resolveLegacyPublicSlug: mocks.legacy, readVaultTextpackIdentity: mocks.file, getPostById: mocks.byId, getWorkspacePoolPosts: mocks.pool, resolveDocumentCapability: mocks.capability, getAdjacentPublishedPosts: mocks.adjacent, getPostSlugAliases: mocks.aliases, getPostStoreContext: mocks.context, getDocumentTemplate: mocks.documentTemplate, getPosts: mocks.posts, getPublicWorkspaceWikiLinkSources: mocks.wiki }));
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));
vi.mock("@/components/document/StandaloneUnifiedDocumentEditor", () => ({ StandaloneUnifiedDocumentEditor: () => null }));
vi.mock("@/lib/presentation/templates", async (original) => ({ ...await original<object>(), requireBuiltinTemplate: () => ({ id: "texttext.note", version: 1 }) }));
import { PostPageForHandle } from "@/app/t/[handle]/[slug]/page";
import { StandaloneUnifiedDocumentEditor } from "@/components/document/StandaloneUnifiedDocumentEditor";
import { PostActionBar } from "@/components/PostActionBar";
describe("legacy owner item canonicalization", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.clearAllMocks(); vi.stubEnv("TEXTTEXT_VAULT_ROOT", "/fixture");
    mocks.access.mockResolvedValue({ isOwner: true, canEdit: true, blogId: "workspace" });
    mocks.blog.mockResolvedValue({ handle: "owner", name: "Workspace" });
    mocks.resolve.mockResolvedValue({ kind: "exact", post: { id: "file-id", slug: "old", status: "draft", visibility: "private" } });
    mocks.legacy.mockResolvedValue({ kind: "missing" }); mocks.file.mockResolvedValue({ itemId: "file-id" });
    mocks.cookieToken.mockReturnValue(undefined); mocks.capability.mockResolvedValue(null);
    mocks.adjacent.mockResolvedValue({ previous: null, next: null }); mocks.aliases.mockResolvedValue({});
    mocks.context.mockResolvedValue(null); mocks.documentTemplate.mockResolvedValue(null);
    mocks.posts.mockResolvedValue([]); mocks.wiki.mockResolvedValue([]);
  });
  it.each([true, false])("opens only an attested canonical item (username alias=%s)", async canonicalUsernameRoute => {
    await expect(PostPageForHandle({ handle: "owner", slug: "old", canonicalUsernameRoute })).rejects.toThrow("REDIRECT:/vault/workspace?item=file-id");
    expect(mocks.file).toHaveBeenCalledWith({ root: "/fixture", workspaceId: "workspace", itemId: "file-id" });
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("falls back to home when the legacy item has no canonical file", async () => {
    mocks.file.mockResolvedValue(null);
    await expect(PostPageForHandle({ handle: "owner", slug: "old" })).rejects.toThrow("REDIRECT:/vault/workspace");
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("resolves direct edit IDs only within the authenticated workspace", async () => {
    mocks.resolve.mockResolvedValue({ kind: "missing" }); mocks.byId.mockResolvedValue(null);
    await expect(PostPageForHandle({ handle: "owner", slug: "stale", searchParams: Promise.resolve({ edit: ["1"], id: ["file-id"] }) })).rejects.toThrow("REDIRECT:/vault/workspace?item=file-id");
    expect(mocks.file.mock.calls[0][0].workspaceId).toBe("workspace");
  });
  it("leaves anonymous public redirects intact without probing private files", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace" });
    mocks.legacy.mockResolvedValue({ kind: "redirect", folderPath: "blog", post: { slug: "published" } });
    await expect(PostPageForHandle({ handle: "owner", slug: "old" })).rejects.toThrow("REDIRECT:");
    expect(mocks.file).not.toHaveBeenCalled(); expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("keeps the owner's published reader URL on the public access path", async () => {
    mocks.resolve.mockResolvedValue({ kind: "exact", post: { id: "file-id", slug: "public", status: "published", visibility: "public" } });
    mocks.viewer.mockResolvedValue(null);
    const page = await PostPageForHandle({ handle: "owner", slug: "public", canonicalUsernameRoute: true });
    const children = (page as React.ReactElement<{ children: React.ReactNode }>).props.children as React.ReactNode[];
    expect(children.some(child => React.isValidElement(child) && child.type === PostActionBar)).toBe(true);
    expect(mocks.file).not.toHaveBeenCalled(); expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("keeps a private item closed without item access or an exact capability", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace" });
    mocks.viewer.mockResolvedValue(null);
    await expect(PostPageForHandle({ handle: "owner", slug: "old", canonicalUsernameRoute: true })).rejects.toThrow("NOT_FOUND");
  });
  it("opens the standalone editor only for a matching editor capability", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace" });
    mocks.viewer.mockResolvedValue(null);
    mocks.cookieToken.mockReturnValue("valid-capability");
    mocks.capability.mockResolvedValue({ id: "capability", itemId: "file-id", role: "editor" });
    const page = await PostPageForHandle({ handle: "owner", slug: "old", canonicalUsernameRoute: true,
      searchParams: Promise.resolve({ edit: "1", id: "file-id" }) });
    expect(React.isValidElement(page)).toBe(true);
    expect((page as React.ReactElement).type).toBe(StandaloneUnifiedDocumentEditor);
    expect((page as React.ReactElement<{ collab: { canEdit: boolean } }>).props.collab.canEdit).toBe(true);
  });
  it("does not redirect nonowners or missing blogs into a private workspace", async () => {
    mocks.access.mockResolvedValue({ isOwner: false, canEdit: false, blogId: "workspace" }); mocks.resolve.mockResolvedValue({ kind: "missing" });
    await expect(PostPageForHandle({ handle: "owner", slug: "absent" })).rejects.toThrow("NOT_FOUND");
    mocks.blog.mockResolvedValue(null); mocks.access.mockResolvedValue({ isOwner: true, canEdit: true, blogId: "workspace" });
    await expect(PostPageForHandle({ handle: "absent", slug: "old" })).rejects.toThrow("NOT_FOUND");
    expect(mocks.file).not.toHaveBeenCalled();
  });
});
