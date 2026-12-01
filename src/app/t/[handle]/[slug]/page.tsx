import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { getBlogEditAccess } from "@/lib/blog-edit-auth";
import { getCurrentUser } from "@/lib/session";
import { colorForSub } from "@/lib/collab";
import { resolveItemAccess } from "@/lib/permissions";
import {
  readVaultTextpackIdentity,
  getAdjacentPublishedPosts,
  getBlog,
  getPosts,
  getPostById,
  getPostByFolderPath,
  getPostStoreContext,
  getPostSlugAliases,
  getPublicWorkspaceWikiLinkSources,
  getDocumentTemplate,
  resolveDocumentCapability,
  resolveLegacyPublicSlug,
  resolvePostSlug,
} from "@/lib/store";
import type { Blog, Post } from "@/lib/content";
import { blogFeedAlternateTypes } from "@/lib/feed-links";
import { PublicReaderFreshness } from "@/components/document/PublicReaderFreshness";
import { readerRevision } from "@/lib/reader-revision";
import { postSubtitle } from "@/lib/markdown-subtitle";
import { UnifiedDocumentReader } from "@/components/document/UnifiedDocumentReader";
import { StandaloneUnifiedDocumentEditor } from "@/components/document/StandaloneUnifiedDocumentEditor";
import { PostActionBar } from "@/components/PostActionBar";
import { PostShortcuts } from "@/components/PostShortcuts";
import {
  blogHomePath,
  blogPostEditPath,
  blogPostPath,
  blogWorkspacePostPath,
  platformReportUrl,
  tenantWorkspacePostEditPath,
  workspacePublicPostUrl,
} from "@/lib/public-paths";
import {
  extractWikiLinks,
  publicWikiLinkRenderTargets,
} from "@/lib/wikilinks";
import { tenantFromHost } from "@/lib/tenants";
import { documentCapabilityCookieName } from "@/lib/document-capability";
import { legacyTemplateId } from "@/lib/documents/legacy";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";

interface Props {
  params: Promise<{ handle: string; slug: string }>;
  searchParams?: Promise<{ edit?: string | string[]; id?: string | string[] }>;
}
type PostPageQuery = { edit?: string | string[]; id?: string | string[] };

function queryValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function postTitle(title: string): string {
  return title.trim() || "Untitled";
}

function postPathForRequest(
  blog: Blog,
  post: Pick<Post, "slug">,
  tenantHandle: string | null,
  folderPath?: string,
): string {
  if (folderPath && tenantHandle !== blog.handle) {
    return blogWorkspacePostPath(blog, folderPath, post);
  }
  return tenantHandle === blog.handle
    ? `/${encodeURIComponent(post.slug)}`
    : blogPostPath(blog, post);
}

function postEditPathForRequest(
  blog: Blog,
  post: Pick<Post, "id" | "slug">,
  tenantHandle: string | null,
  folderPath?: string,
): string {
  if (folderPath && tenantHandle !== blog.handle) {
    return tenantWorkspacePostEditPath(blog.handle, folderPath, post);
  }
  if (tenantHandle !== blog.handle) return blogPostEditPath(blog, post);
  const params = new URLSearchParams({ edit: "1" });
  if (post.id) params.set("id", post.id);
  return `/${encodeURIComponent(post.slug)}?${params.toString()}`;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle, slug } = await params;
  const [blog, resolution] = await Promise.all([
    getBlog(handle),
    resolveLegacyPublicSlug(handle, slug),
  ]);
  if (!blog || resolution.kind !== "redirect") return {};
  const post = resolution.post;
  const canonical = workspacePublicPostUrl(
    handle,
    resolution.folderPath,
    post.slug,
  );
  const metadata: Metadata = {
    title: `${postTitle(post.title)} · ${blog.name}`,
    description:
      postSubtitle(post) || post.body.split(/\n{2,}/)[0]?.slice(0, 160),
    alternates: {
      canonical: canonical ?? undefined,
      types: blogFeedAlternateTypes(blog, blog.name),
    },
  };
  return metadata;
}

export async function PostPageForHandle({
  handle,
  redirectClaimed = true,
  canonicalUsernameRoute = false,
  searchParams,
  slug,
  folderPath,
}: {
  handle: string;
  redirectClaimed?: boolean;
  searchParams?: Promise<PostPageQuery>;
  slug: string;
  folderPath?: string;
  /** The /@username alias is already canonical; never bounce it through /t. */
  canonicalUsernameRoute?: boolean;
}) {
  const queryPromise: Promise<PostPageQuery> =
    searchParams ?? Promise.resolve({});
  const query = await queryPromise;
  const legacyPublicRequest =
    !canonicalUsernameRoute && !folderPath && queryValue(query.edit) !== "1";
  if (legacyPublicRequest) {
    const legacy = await resolveLegacyPublicSlug(handle, slug);
    if (legacy.kind === "redirect") {
      const destination = workspacePublicPostUrl(
        handle,
        legacy.folderPath,
        legacy.post.slug,
      );
      if (destination) redirect(destination);
    }
  }
  const [blog, slugResolution, access, cookieStore, headerStore] =
    await Promise.all([
      getBlog(handle),
      folderPath
        ? getPostByFolderPath(handle, folderPath, slug).then((post) =>
            post ? ({ kind: "exact", post } as const) : ({ kind: "missing" } as const),
          )
        : resolvePostSlug(handle, slug),
      getBlogEditAccess(handle),
      cookies(),
      headers(),
    ]);
  if (!blog) notFound();
  // Legacy IDs are candidates only; a file must exist in this workspace.
  if (access.isOwner && access.blogId) {
    const requestedId = queryValue(query.id);
    const resolvedPost = slugResolution.kind === "exact" || slugResolution.kind === "history"
      ? slugResolution.post : null;
    const candidate = queryValue(query.edit) === "1" && requestedId
      ? await getPostById(handle, requestedId) : resolvedPost;
    const publicRead = queryValue(query.edit) !== "1" && candidate?.status === "published" && candidate.visibility === "public";
    if (!publicRead) {
      const root = process.env.TEXTTEXT_VAULT_ROOT;
      const candidateId = requestedId && queryValue(query.edit) === "1" ? requestedId : candidate?.id;
      const file = root && candidateId
        ? await readVaultTextpackIdentity({ root, workspaceId: access.blogId, itemId: candidateId }) : null;
      const destination = `/vault/${encodeURIComponent(access.blogId)}`;
      redirect(file ? `${destination}?item=${encodeURIComponent(file.itemId)}` : destination);
    }
  }
  const tenantHandle = tenantFromHost(headerStore.get("host"));
  const editRequested = queryValue(query.edit) === "1";
  const editId = queryValue(query.id);
  let post =
    slugResolution.kind === "exact" || slugResolution.kind === "history"
      ? slugResolution.post
      : null;
  const activeFolderPath = folderPath;

  if (!post) notFound();
  const viewer = await getCurrentUser();
  const capabilityToken = post.id
    ? cookieStore.get(documentCapabilityCookieName(post.id))?.value
    : undefined;
  const capability = capabilityToken
    ? await resolveDocumentCapability(capabilityToken)
    : null;
  const capabilityAccess =
    capability && capability.itemId === post.id ? capability : null;
  const itemAccess = post.id && viewer
    ? await resolveItemAccess({ handle, postId: post.id, user: viewer })
    : null;
  if (
    legacyPublicRequest &&
    !itemAccess?.canView &&
    !capabilityAccess
  ) {
    notFound();
  }
  const isPrivatePost = post.visibility === "private";
  if (
    isPrivatePost &&
    !itemAccess?.canView &&
    !capabilityAccess
  ) {
    notFound();
  }
  const canEditPost =
    Boolean(itemAccess?.canEditContent) ||
    capabilityAccess?.role === "editor";
  const canCommentPost =
    Boolean(itemAccess?.canComment) ||
    capabilityAccess?.role === "editor" ||
    capabilityAccess?.role === "commenter";
  const canUseComments = Boolean(
    viewer && (itemAccess?.canView || capabilityAccess),
  );
  const editMode = canEditPost && editRequested;
  if (post.starred !== undefined) {
    post = { ...post, starred: undefined };
  }
  if (slugResolution.kind === "history") {
    const path = postPathForRequest(blog, post, tenantHandle, activeFolderPath);
    if (!canonicalUsernameRoute) {
      redirect(
        editMode
          ? postEditPathForRequest(blog, post, tenantHandle, activeFolderPath)
          : editRequested
            ? `${path}?edit=1`
            : path,
      );
    }
  }
  if (
    redirectClaimed &&
    blog.username &&
    tenantHandle !== blog.handle &&
    !editMode
  ) {
    const path = blogPostPath(blog, post);
    if (!canonicalUsernameRoute) {
      redirect(
        editRequested ? `${path}?edit=1` : path,
      );
    }
  }

  const currentPostPath = postPathForRequest(
    blog,
    post,
    tenantHandle,
    activeFolderPath,
  );
  const homePath = tenantHandle === blog.handle ? "/" : blogHomePath(blog);

  if (editMode && post.id && editId !== post.id) {
    if (!canonicalUsernameRoute) {
      redirect(postEditPathForRequest(blog, post, tenantHandle, activeFolderPath));
    }
  }

  const adjacent = await getAdjacentPublishedPosts(handle, post.id ?? post.slug);
  const slugAliases = await getPostSlugAliases(handle);
  const templateReference =
    post.template ??
    post.document?.presentation.template ?? {
      id: legacyTemplateId(post.type),
      version: 1,
    };
  const postContext = post.id ? await getPostStoreContext(post.id) : null;
  const template =
    (postContext
      ? await getDocumentTemplate(postContext.blogId, templateReference)
      : null) ??
    requireBuiltinTemplate(legacyTemplateId(post.type));
  // Any signed-in editor joins the same Yjs document; collabAccess enforces
  // the same effective item resolver on every poll and push.
  let collab: {
    postId: string;
    userName: string;
    color: string;
    canEdit: boolean;
  } | null = null;
  if (editMode && post.id) {
    const editorUser = viewer;
    if (editorUser || capabilityAccess?.role === "editor") {
      const identity = editorUser
        ? editorUser.sub
        : `capability:${capabilityAccess?.id ?? post.id}`;
      collab = {
        postId: post.id,
        userName: editorUser
          ? editorUser.name?.trim() ||
            editorUser.email?.split("@")[0] ||
            "You"
          : "Guest editor",
        color: colorForSub(identity),
        canEdit: canEditPost,
      };
    }
  }

  if (editMode) {
    if (!collab) notFound();
    return (
      <StandaloneUnifiedDocumentEditor
        canReviewAgentChanges={access.isOwner}
        key={post.id ?? post.slug}
        blog={blog}
        post={post}
        postPath={currentPostPath}
        template={template}
        collab={collab}
      />
    );
  }

  const [publicPosts, publicWikiLinkSources] = await Promise.all([
    getPosts(handle),
    getPublicWorkspaceWikiLinkSources(handle),
  ]);

  // Public wiki links: targets come only from the same published-public feed
  // the blog lists, plus aliases that resolve to a post in that feed. Anything
  // else fails closed and renders as plain text.
  const wikiLinkTargets = publicWikiLinkRenderTargets({
    blog,
    posts: publicPosts,
    slugAliases,
  });

  const reader = (
    <UnifiedDocumentReader
      blog={blog}
      post={post}
      template={template}
      wikiLinkTargets={wikiLinkTargets}
      comments={
        canUseComments
          ? { canComment: canCommentPost, canResolve: canEditPost }
          : undefined
      }
    />
  );

  // Public "Linked from": sourced from the same published-public feed the
  // blog itself lists, so nothing private can ever appear here. The
  // workspace shell computes its own richer panel from the pool.
  const publicWikiLinkBodyById = new Map(
    publicWikiLinkSources.map((source) => [source.id, source.body]),
  );
  const publicBacklinks = publicPosts
    .filter((source) => {
      if (source.slug === post.slug) return false;
      const body = source.id
        ? (publicWikiLinkBodyById.get(source.id) ?? "")
        : "";
      return extractWikiLinks(body).some(
        (link) =>
          link.target === post.slug ||
          slugAliases[link.target] === post.slug,
      );
    })
    .slice(0, 12);

  return (
    <>
      <PostActionBar
        mode="read"
        owner={false}
        blog={blog}
        post={post}
        adjacent={adjacent}
        homePath={homePath}
        postPath={currentPostPath}
        canEditPost={canEditPost}
        canManagePost={false}
        canCommentPost={canUseComments && canCommentPost}
        canViewComments={canUseComments}
      />
      {post.id && (
        <PublicReaderFreshness postId={post.id} revision={readerRevision(post)} />
      )}
      {!viewer && canCommentPost && (
        <p className="public-report-footer">
          <a href="/signin">Sign in to use comments</a>
        </p>
      )}
      {reader}
      {/* Guideline 1.2 and plain decency: anyone who can read a published
          page can say it should not be here, without an account. */}
      <footer className="public-report-footer">
        <a href={platformReportUrl(currentPostPath, post.id)} rel="nofollow">
          Report this page
        </a>
      </footer>
      {publicBacklinks.length > 0 ? (
        <aside className="backlinks-panel is-public" aria-label="Linked from">
          <h2>Linked from</h2>
          <nav aria-label="Backlinks">
            {publicBacklinks.map((source) => (
              <a key={source.id ?? source.slug} href={blogPostPath(blog, source)}>
                <span>{source.title.trim() || "Untitled"}</span>
                <small>{source.slug}</small>
              </a>
            ))}
          </nav>
        </aside>
      ) : null}
      <PostShortcuts
        homePath={homePath}
        previousPath={
          adjacent.previous
            ? blogPostPath(blog, { slug: adjacent.previous.slug })
            : undefined
        }
        nextPath={
          adjacent.next
            ? blogPostPath(blog, { slug: adjacent.next.slug })
            : undefined
        }
        owner={false}
        handle={handle}
      />
    </>
  );
}

export default async function PostPage({ params, searchParams }: Props) {
  const { handle, slug } = await params;
  return (
    <PostPageForHandle
      handle={handle}
      searchParams={searchParams}
      slug={slug}
    />
  );
}
