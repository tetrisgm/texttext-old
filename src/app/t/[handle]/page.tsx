import type { CSSProperties } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { BlogHomeShell } from "@/components/BlogHomeEditorControls";
const UnifiedDocumentReader = dynamic(() =>
  import("@/components/document/UnifiedDocumentReader").then(
    (module) => module.UnifiedDocumentReader,
  ),
);
import { PostCard } from "@/components/PostCard";
import { getBlogEditAccess } from "@/lib/blog-edit-auth";
import { getCurrentUser } from "@/lib/session";
import { resolveWorkspaceAccess } from "@/lib/permissions";
import { blogFeedAlternateTypes } from "@/lib/feed-links";
import {
  getBlog,
  getDocumentTemplate,
  getFolderCollectionLayout,
  getPostStoreContext,
  getPublicPostLocations,
  listVaultTextpacks,
} from "@/lib/store";
import { activeVaultGrants, roleForVaultFolder, roleForVaultItem } from "@/lib/vault/grants";
import { validVaultItemId } from "@/lib/vault/folder-identity";
import {
  formatArticleDate,
  isVideoFile,
  isYouTube,
  postBodyPreview,
  postAccent,
  postReadingTimeMin,
  youtubeThumb,
} from "@/lib/content";
import type { Blog, BlogHomeLayout, Post } from "@/lib/content";
import { collectionPageLayout, plainTextExcerpt } from "@/lib/content";
import { legacyTemplateId } from "@/lib/documents/legacy";
import type { TemplateDefinition } from "@/lib/presentation/schema";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { resolveCover } from "@/lib/cover";
import { blogPostPath, workspacePublicBaseUrl, workspacePublicPostPath } from "@/lib/public-paths";
import { isPublicOriginRequest } from "@/lib/public-origin";
import { publicSocialMetadata } from "@/lib/public-metadata";
import { publishedPublicLocations } from "@/lib/agent-surface";

interface Props {
  params: Promise<{ handle: string }>;
  searchParams?: Promise<BlogHomeQuery>;
}

type BlogHomeQuery = {
  card?: string | string[];
  date?: string | string[];
  folder?: string | string[];
  layout?: string | string[];
  item?: string | string[];
  q?: string | string[];
  tag?: string | string[];
  view?: string | string[];
};


function blogStyle(blog: Blog): CSSProperties | undefined {
  return blog.accent
    ? ({ "--post-accent": blog.accent } as CSSProperties)
    : undefined;
}

function queryValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function canonicalVaultHomeHref(input: {
  workspaceId: string;
  userId: string | null;
  fullAccess: boolean;
  query: BlogHomeQuery;
  grants?: Awaited<ReturnType<typeof activeVaultGrants>>;
}): Promise<string> {
  const base = `/vault/${encodeURIComponent(input.workspaceId)}`;
  const requestedItem = queryValue(input.query.item);
  const requestedFolder = queryValue(input.query.folder);
  if (!requestedItem && !requestedFolder) return base;
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root || !input.userId) return base;
  const grants = input.grants ?? (input.fullAccess ? [] : await activeVaultGrants({
    root, workspaceId: input.workspaceId, userId: input.userId,
  }));
  const manifest = await listVaultTextpacks({ root, workspaceId: input.workspaceId });
  const visibleItems = manifest.items.filter(item =>
    input.fullAccess || roleForVaultItem(grants, item.itemId, item.relativePath) !== null);
  const visibleFolders = manifest.folders.filter(folder =>
    input.fullAccess || roleForVaultFolder(grants, folder) !== null);
  const params = new URLSearchParams();
  if (requestedItem && validVaultItemId(requestedItem) && visibleItems.some(item => item.itemId === requestedItem)) {
    params.set("item", requestedItem);
  } else {
    if (requestedFolder) {
      const matches = manifest.folderIdentities?.filter(entry =>
        entry.itemId === requestedFolder && visibleFolders.includes(entry.relativePath)) ?? [];
      if (matches.length === 1) {
        params.set("folder", requestedFolder);
      } else if (visibleFolders.includes(requestedFolder)) {
        const pathMatches = manifest.folderIdentities?.filter(entry =>
          entry.relativePath === requestedFolder && visibleFolders.includes(entry.relativePath)) ?? [];
        if (pathMatches.length === 1 && validVaultItemId(pathMatches[0].itemId)) params.set("folder", pathMatches[0].itemId);
      }
    }
  }
  return `${base}${params.size ? `?${params.toString()}` : ""}`;
}

function postTitle(post: Post): string {
  return post.title.trim() || "Untitled";
}

function timelineExcerpt(post: Post): string {
  return post.excerpt?.trim() || plainTextExcerpt(postBodyPreview(post));
}

function timelineMeta(post: Post): string {
  return [formatArticleDate(post.date), `${postReadingTimeMin(post)} min read`]
    .filter(Boolean)
    .join(" / ");
}

function timelineImageSrc(src: string): string {
  if (!isYouTube(src)) return src;
  return youtubeThumb(src) ?? src;
}

function postStyle(blog: Blog, post: Post): CSSProperties | undefined {
  const accent = postAccent(blog, post);
  if (accent) return { "--post-accent": accent } as CSSProperties;
  if (post.accent !== undefined) {
    return { "--post-accent": "var(--ink)" } as CSSProperties;
  }
  return undefined;
}

function BlogTimeline({
  blog,
  hrefFor,
  posts,
}: {
  blog: Blog;
  hrefFor?: (post: Post) => string;
  posts: Post[];
}) {
  return (
    <div className="blog-timeline" aria-label="Posts">
      {posts.map((post) => {
        const title = postTitle(post);
        const cover = resolveCover(post);
        const meta = timelineMeta(post);
        const excerpt = timelineExcerpt(post);
        const thumbnail = cover ? timelineImageSrc(cover) : "";

        return (
          <Link
            key={post.slug}
            className={`blog-timeline-row${thumbnail ? "" : " is-no-thumb"}`}
            href={hrefFor ? hrefFor(post) : blogPostPath(blog, post)}
            prefetch={true}
            style={postStyle(blog, post)}
          >
            <span className="blog-timeline-copy">
              <span className="blog-timeline-chip-row">
                {post.pinned && (
                  <span className="blog-timeline-marker">Pinned</span>
                )}
              </span>
              <span className="blog-timeline-title">{title}</span>
              <span className="blog-timeline-meta">{meta}</span>
              {excerpt && (
                <span className="blog-timeline-excerpt">{excerpt}</span>
              )}
            </span>
            {thumbnail && (
              <span className="blog-timeline-thumb" aria-hidden="true">
                {isVideoFile(cover) ? (
                  <video
                    className="blog-timeline-thumb-media"
                    src={cover}
                    muted
                    playsInline
                    preload="metadata"
                  />
                ) : (
                  // User media can be remote, so plain img avoids next/image config.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    className="blog-timeline-thumb-media"
                    src={thumbnail}
                    alt=""
                    decoding="async"
                    loading="lazy"
                  />
                )}
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}

function BlogIndex({
  blog,
  hrefFor,
  posts,
}: {
  blog: Blog;
  hrefFor?: (post: Post) => string;
  posts: Post[];
}) {
  return (
    <div className="blog-index-list" aria-label="Posts">
      {posts.map((post) => {
        return (
          <Link
            key={post.slug}
            className="blog-index-row"
            href={hrefFor ? hrefFor(post) : blogPostPath(blog, post)}
            prefetch={true}
            style={postStyle(blog, post)}
          >
            <span className="blog-index-title">{postTitle(post)}</span>
            <span className="blog-index-meta">
              {formatArticleDate(post.date)}
              {post.pinned ? " / Pinned" : ""}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

function BlogSingleHome({
  blog,
  post,
  template,
}: {
  blog: Blog;
  post: Post;
  template: TemplateDefinition;
}) {
  return (
    <div className="blog-single-home">
      <UnifiedDocumentReader blog={blog} post={post} template={template} />
    </div>
  );
}

/**
 * The empty state a VISITOR sees. The call site renders this only when the
 * viewer cannot edit, so it is never the owner reading it, and the copy used to
 * address the owner anyway: it told a stranger to add the first item to a
 * collection that is not theirs. It also read as though the workspace were
 * empty, when the ordinary cause is simply that nothing here is published.
 */
function BlogEmptyState({ layout }: { layout: BlogHomeLayout }) {
  // Every layout says something. Timeline used to return null, which left a
  // visitor on a page with a name and nothing under it, indistinguishable
  // from a page that failed to load.
  const copy =
    layout === "single"
      ? "Nothing published here yet."
      : layout === "index"
        ? "No pages published in this index yet."
        : layout === "timeline"
          ? "Nothing published in this timeline yet."
          : "Nothing published in this collection yet.";

  return <p className="blog-home-empty">{copy}</p>;
}

async function PublicBlogHome({ blog }: { blog: Blog }) {
  const layout = collectionPageLayout(
    await getFolderCollectionLayout(blog.handle, "blog"),
  );
  const locations = publishedPublicLocations(
    await getPublicPostLocations(blog.handle),
  );
  const posts = locations.map((location) => location.post);
  const pathByPost = new Map(
    locations.map((location) => [
      location.post,
      workspacePublicPostPath(location.folderPath, location.post.slug),
    ]),
  );
  const hrefFor = (post: Post): string =>
    pathByPost.get(post) ?? "/";
  const singlePost = posts[0];
  const singleContext = singlePost?.id
    ? await getPostStoreContext(singlePost.id)
    : null;
  const singleReference = singlePost
    ? singlePost.template ??
      singlePost.document?.presentation.template ?? {
        id: legacyTemplateId(singlePost.type),
        version: 1,
      }
    : null;
  const singleTemplate = singlePost
    ? (singleContext && singleReference
        ? await getDocumentTemplate(singleContext.blogId, singleReference)
        : null) ?? requireBuiltinTemplate(legacyTemplateId(singlePost.type))
    : null;
  const feedLinks = [
    { href: "/feed.xml", label: "RSS" },
    { href: "/atom.xml", label: "Atom" },
    { href: "/feed.json", label: "JSON Feed" },
  ];

  return (
    <BlogHomeShell
      handle={blog.handle}
      blogName={blog.name}
      initialName={blog.name}
      tagline={blog.tagline}
      canEdit={false}
      publicPath="/"
      initialNamingCeremony={false}
      style={blogStyle(blog)}
    >
      {posts.length === 0 ? <BlogEmptyState layout={layout} /> : null}
      {singlePost && singleTemplate && layout === "single" ? (
        <BlogSingleHome blog={blog} post={singlePost} template={singleTemplate} />
      ) : null}
      {posts.length > 0 && layout === "timeline" ? (
        <BlogTimeline blog={blog} posts={posts} hrefFor={hrefFor} />
      ) : null}
      {posts.length > 0 && layout === "grid" ? (
        <div className="tv-grid">
          {locations.map(({ folderPath, post }) => (
            <PostCard
              key={post.id ?? `${folderPath}/${post.slug}`}
              blog={blog}
              handle={blog.handle}
              href={hrefFor(post)}
              post={post}
              owner={false}
              categoryLabel={folderPath.split("/").at(-1) ?? null}
              tagBasePath="/tags"
              showTypeChip={false}
            />
          ))}
        </div>
      ) : null}
      {posts.length > 0 && layout === "index" ? (
        <BlogIndex blog={blog} posts={posts} hrefFor={hrefFor} />
      ) : null}
      {posts.length > 0 ? (
        <footer className="blog-home-footer" aria-label="Feeds">
          <span className="blog-home-footer-label">Feeds</span>
          {feedLinks.map((feed) => (
            <Link
              key={feed.href}
              className="blog-home-footer-link"
              href={feed.href}
              aria-label={`${blog.name} ${feed.label} feed`}
            >
              {feed.label}
            </Link>
          ))}
        </footer>
      ) : null}
    </BlogHomeShell>
  );
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle } = await params;
  const blog = await getBlog(handle);
  if (!blog) return {};
  const publicBaseUrl = workspacePublicBaseUrl(handle);
  return {
    title: blog.name,
    description: blog.tagline,
    alternates: {
      canonical: publicBaseUrl,
      types: blogFeedAlternateTypes(blog, blog.name),
    },
    ...publicSocialMetadata({
      title: blog.name,
      description: blog.tagline,
      url: publicBaseUrl,
      imageUrl: `${publicBaseUrl}/opengraph-image`,
    }),
  };
}

export async function BlogHomeForHandle({
  handle,
  searchParams,
}: {
  handle: string;
  searchParams?: Promise<BlogHomeQuery>;
}): Promise<never> {
  const [blog, query] = await Promise.all([
    getBlog(handle),
    searchParams ?? Promise.resolve({}),
  ]);
  if (!blog) notFound();

  const access = await getBlogEditAccess(handle);
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (root && access.isOwner && access.blogId) {
    redirect(await canonicalVaultHomeHref({
      workspaceId: access.blogId,
      userId: access.ownerId,
      fullAccess: true,
      query,
    }));
  }

  const viewer = await getCurrentUser();
  const workspaceAccess = viewer && !access.isOwner
    ? await resolveWorkspaceAccess({ handle, user: viewer, fresh: true })
    : null;
  const vaultGrants = root && access.blogId && workspaceAccess?.userId && !access.isOwner
    ? await activeVaultGrants({
        root,
        workspaceId: access.blogId,
        userId: workspaceAccess.userId,
      })
    : [];
  if (root && access.blogId && (workspaceAccess?.canView || vaultGrants.length > 0)) {
    redirect(await canonicalVaultHomeHref({
      workspaceId: access.blogId,
      userId: workspaceAccess?.userId ?? null,
      fullAccess: Boolean(workspaceAccess?.canView),
      grants: vaultGrants,
      query,
    }));
  }

  // SQL-only scoped grants cannot authorize portable file IDs. Keep this
  // entrypoint fail-closed until the collaborator has a current vault grant.
  redirect(workspacePublicBaseUrl(handle));
}

export default async function BlogHome({ params, searchParams }: Props) {
  const { handle } = await params;
  const headerStore = await headers();
  if (isPublicOriginRequest(headerStore)) {
    const blog = await getBlog(handle);
    if (!blog) notFound();
    return <PublicBlogHome blog={blog} />;
  }
  return <BlogHomeForHandle handle={handle} searchParams={searchParams} />;
}
