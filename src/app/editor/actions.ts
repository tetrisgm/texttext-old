"use server";

import type {
  Blog,
  Folder,
  GalleryItem,
  LinkRef,
  Post,
  ItemKind,
} from "@/lib/content";
import { isSafeLinkHref } from "@/lib/content";
import { isAuthConfigured } from "@/auth";
import { getCurrentUser } from "@/lib/session";
import type { BlogPatch, ItemComment, PostContentPatch } from "@/lib/store";
import {
  resolveDocumentCapability,
  getItemAccessSummary,
  revokeItemAccessLink,
  countPersonalPosts,
  createItemComment,
  createDraft,
  createDraftInFolder,
  getDocumentTemplate,
  getFolderByPath,
  createRootFolder,
  createSubfolder,
  deletePost,
  getAllPosts,
  getFolders,
  getBlog,
  getOwnerPlan,
  getPostById,
  getUserIdBySub,
  listItemComments,
  markCapturePending,
  renameFolder,
  moveFolder,
  savePost,
  savePostContentPatch,
  setPostFolder,
  setPostCreatedAt,
  setPostPinned,
  setPostStarred,
  setItemCommentResolved,
  trashFolder,
  updateBlogByHandle,
} from "@/lib/store";
import {
  inviteScopeShare,
  listScopeShares,
  revokeScopeShare,
  updateScopeShareRole,
} from "@/lib/shares";
import type { ScopeShare, ScopeShareRole } from "@/lib/shares";
import { sendShareInviteEmail } from "@/lib/share-email";
import {
  type CollaboratorScopeType,
  isItemShareRole,
  isWorkspaceMemberRole,
  resolveItemAccess,
  resolveWorkspaceAccess,
} from "@/lib/permissions";
import { after } from "next/server";
import { cookies } from "next/headers";
import { documentCapabilityCookieName } from "@/lib/document-capability";
import { lightCaptureBookmark } from "@/lib/bookmark-fetch";
import { getBlogEditAccess } from "@/lib/blog-edit-auth";
import { cleanPlanTier, planLimits } from "@/lib/product-limits";
import type { PlanTier } from "@/lib/product-limits";
import { TENANT_HANDLE_RE } from "@/lib/tenants";
import {
  tenantPostEditPath,
  tenantWorkspacePostEditPath,
} from "@/lib/public-paths";
import { recordAction, recordSlugChanged } from "@/lib/audit";
import { markdownSubtitle } from "@/lib/markdown-subtitle";
import { hasActiveCoEditors, markCollabMaterialized } from "@/lib/collab";
import {
} from "@/lib/item-assets";
import { sanitizePostSlug } from "@/lib/post-slug";
import { normalizeTags } from "@/lib/tags";
import { revalidateBlogPaths } from "@/lib/revalidate-blog";
import { resolveOwnedWorkspace } from "@/lib/workspace";
import { getBuiltinTemplate } from "@/lib/presentation/templates";
import { templateExample } from "@/app/templates/shared";
import { emptyDocumentSnapshot, type TemplateReference } from "@/lib/documents/model";
import { narrowPostFromPost } from "@/lib/pool/selectors";
import type { WorkspacePoolPost } from "@/lib/pool/types";

// The blog the editor writes to, resolved from the session on the SERVER so a
// client can never target another user's blog. Writing always requires auth,
// so these actions refuse when auth is not configured.
async function editorUser() {
  if (!isAuthConfigured) throw new Error("Editing requires signing in");
  const user = await getCurrentUser();
  if (!user) throw new Error("Not signed in");
  return user;
}

async function editorHandle(): Promise<string> {
  const user = await editorUser();
  const blog = await resolveOwnedWorkspace(user);
  return blog.handle;
}


// The Blog folder's public vocabulary; the blog-home Create picker offers
// exactly these. Notes and bookmarks are created through
// createFolderItemAction and never through the blog picker.
const POST_TYPES: ItemKind[] = ["article", "media_post", "video_post"];
const ALL_POST_TYPES: ItemKind[] = [...POST_TYPES, "note", "bookmark"];
const WORKSPACE_CREATE_TYPES: ItemKind[] = ["article", "note", "bookmark"];

function cleanPostType(value: unknown): ItemKind {
  return POST_TYPES.includes(value as ItemKind) ? (value as ItemKind) : "article";
}

function cleanWorkspaceCreateType(value: unknown): Extract<
  ItemKind,
  "article" | "note" | "bookmark"
> {
  return WORKSPACE_CREATE_TYPES.includes(value as ItemKind)
    ? (value as Extract<ItemKind, "article" | "note" | "bookmark">)
    : "article";
}

/**
 * A look may be one this workspace authored, not only a built-in. Validating
 * against `getBuiltinTemplate` alone meant the composer refused to create an
 * item in a folder whose look the AI had just made: the folder carried the
 * template, the create request named it, and the server answered "Template
 * not found".
 */
async function cleanTemplateReference(
  value: unknown,
  blogId: string | null | undefined,
): Promise<TemplateReference | undefined> {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as { id?: unknown; version?: unknown };
  if (
    typeof candidate.id !== "string" ||
    typeof candidate.version !== "number" ||
    !Number.isInteger(candidate.version)
  ) {
    throw new Error("Template not found");
  }
  const reference = { id: candidate.id, version: candidate.version };
  const resolved = blogId
    ? await getDocumentTemplate(blogId, reference)
    : getBuiltinTemplate(reference.id, reference.version);
  if (!resolved) throw new Error("Template not found");
  return reference;
}

// Notes and bookmarks live in their own folders and are always unlisted.
function isUnlistedPostType(type: ItemKind): boolean {
  return type === "note" || type === "bookmark";
}

function cleanEditablePostType(value: unknown, existing: ItemKind): ItemKind {
  if (!ALL_POST_TYPES.includes(value as ItemKind)) {
    throw new Error("Type must be Article, Media post, or Video post");
  }
  const next = value as ItemKind;
  // An item never crosses between the blog vocabulary and the unlisted kinds
  // (note <-> bookmark moves are folder moves, not type edits, so they are
  // refused here too). Blog kinds keep their switcher freedom.
  if (
    next !== existing &&
    (isUnlistedPostType(next) || isUnlistedPostType(existing))
  ) {
    throw new Error("This item cannot change type");
  }
  return next;
}

function cleanPostId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Post not found");
  }
  return value.trim();
}

function cleanHandle(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Blog not found");
  }
  const handle = value.trim().toLowerCase();
  if (!TENANT_HANDLE_RE.test(handle)) throw new Error("Blog not found");
  return handle;
}

function cleanStatus(value: unknown): Post["status"] {
  if (value === "published" || value === "draft") return value;
  throw new Error("Visibility must be Public or Unlisted");
}

function cleanLine(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be text`);
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
}

function cleanOptionalLine(value: unknown, label: string): string | undefined {
  if (value == null) return undefined;
  return cleanLine(value, label) || undefined;
}

function cleanBody(value: unknown): string {
  if (typeof value !== "string") throw new Error("Body must be text");
  return value.replace(/\u0000/g, "");
}

function assertCurrentEditBase(input: unknown, existing: Post) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const value = (input as Record<string, unknown>).baseUpdatedAt;
  if (value == null || value === "") return;
  if (typeof value !== "string") throw new Error("Invalid edit version");
  const baseTime = Date.parse(value);
  const existingTime = Date.parse(existing.updatedAt ?? "");
  if (!Number.isFinite(baseTime) || !Number.isFinite(existingTime)) return;
  if (existingTime > baseTime) {
    throw new Error(
      "This item changed elsewhere. Your local draft is still available.",
    );
  }
}

// A pool-shell save (the blog owner or a workspace full member) writes
// `posts.body` directly and never enters the shared Yjs document. Letting it
// land while editors are live co-editing would be silently clobbered by their
// next autosave (there is no store -> Yjs bridge), so refuse it with a conflict
// exactly as the sync and MCP write paths do. Item-share collaborators editing
// through the Yjs shell go down a different branch and are never guarded here.
async function refuseWhileCoEdited(postId: string | undefined | null) {
  if (postId && (await hasActiveCoEditors(postId))) {
    throw new Error(
      "This item is being co-edited right now. Open it in the shared editor to join, or try again once the live session ends.",
    );
  }
}

function cleanAccent(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string") throw new Error("Accent must be a hex color");
  const accent = value.trim();
  if (!accent) return undefined;
  if (!/^#[0-9a-fA-F]{6}$/.test(accent)) {
    throw new Error("Accent must be a hex color like #065ec6");
  }
  return accent;
}

function cleanCoverHeight(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("Header height must be a number");
  }
  const rounded = Math.round(value);
  if (rounded < 180 || rounded > 860) {
    throw new Error("Header height is outside the supported range");
  }
  return rounded;
}

function cleanSlug(value: unknown, fallback: string): string {
  if (typeof value !== "string") throw new Error("Slug must be text");
  return sanitizePostSlug(value, fallback);
}

function hasInputKey(values: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, key);
}

function cleanGalleryItem(value: unknown, index: number): GalleryItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Gallery item ${index + 1} must be an object`);
  }

  const values = value as Record<string, unknown>;
  const src = cleanOptionalLine(values.src, `Gallery item ${index + 1} URL`);
  if (!src) return null;

  const caption = cleanOptionalLine(
    values.caption,
    `Gallery item ${index + 1} caption`,
  );
  const poster = cleanOptionalLine(
    values.poster,
    `Gallery item ${index + 1} poster`,
  );
  const item: GalleryItem = { src };
  if (caption) item.caption = caption;
  if (poster) item.poster = poster;
  return item;
}

function cleanGallery(value: unknown): GalleryItem[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error("Gallery must be a list");
  return value
    .map((item, index) => cleanGalleryItem(item, index))
    .filter((item): item is GalleryItem => item !== null);
}

function cleanLinks(value: unknown): LinkRef[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error("Links must be a list");
  const links: LinkRef[] = [];
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Link ${index + 1} must be an object`);
    }
    const values = item as Record<string, unknown>;
    const label = cleanOptionalLine(values.label, `Link ${index + 1} label`);
    const href = cleanOptionalLine(values.href, `Link ${index + 1} URL`);
    if (!href) continue;
    if (!isSafeLinkHref(href)) {
      throw new Error(`Link ${index + 1} must be a web, mail, or in-site URL`);
    }
    links.push({ label: label || href, href });
  }
  return links;
}

function cleanDate(value: unknown): string | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string") throw new Error("Date must be text");
  const date = value.trim();
  if (!date) return undefined;
  if (Number.isNaN(new Date(date).getTime())) throw new Error("Date is invalid");
  return date;
}

function editableInput(input: unknown, existing: Post, fallbackSlug: string) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid post");
  }
  const values = input as Record<string, unknown>;
  const type = hasInputKey(values, "type")
    ? cleanEditablePostType(values.type, existing.type)
    : existing.type;
  const body = cleanBody(values.body);
  return {
    id: cleanPostId(values.id),
    type,
    title: cleanLine(values.title, "Title"),
    excerpt: markdownSubtitle(body) || undefined,
    cover: hasInputKey(values, "cover")
      ? cleanOptionalLine(values.cover, "Cover")
      : existing.cover,
    coverCaption: hasInputKey(values, "coverCaption")
      ? cleanOptionalLine(values.coverCaption, "Cover caption")
      : existing.coverCaption,
    coverHeight: hasInputKey(values, "coverHeight")
      ? cleanCoverHeight(values.coverHeight)
      : existing.coverHeight,
    body,
    // A note or bookmark is unlisted forever: whatever the client sends, its
    // status stays draft (cross-group type changes are refused above, so the
    // resolved type covers the existing type too).
    status: isUnlistedPostType(type)
      ? ("draft" as const)
      : cleanStatus(values.status),
    slug: cleanSlug(values.slug, fallbackSlug),
    accent: cleanAccent(values.accent),
    gallery: hasInputKey(values, "gallery")
      ? cleanGallery(values.gallery)
      : (existing.gallery ?? []),
    links: hasInputKey(values, "links")
      ? cleanLinks(values.links)
      : (existing.links ?? []),
    tags: hasInputKey(values, "tags")
      ? normalizeTags(values.tags)
      : normalizeTags(existing.tags),
    date: hasInputKey(values, "date")
      ? cleanDate(values.date)
      : existing.date,
    videoUrl: hasInputKey(values, "videoUrl")
      ? cleanOptionalLine(values.videoUrl, "Video URL")
      : existing.videoUrl,
    venue: hasInputKey(values, "venue")
      ? cleanOptionalLine(values.venue, "Venue")
      : existing.venue,
    duration: hasInputKey(values, "duration")
      ? cleanOptionalLine(values.duration, "Duration")
      : existing.duration,
  };
}

function collaboratorContentPatch(input: unknown, existing: Post): PostContentPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid post");
  }
  const values = input as Record<string, unknown>;
  return {
    title: hasInputKey(values, "title")
      ? cleanLine(values.title, "Title")
      : existing.title,
    body: hasInputKey(values, "body") ? cleanBody(values.body) : existing.body,
    cover: hasInputKey(values, "cover")
      ? cleanOptionalLine(values.cover, "Cover")
      : existing.cover,
    coverCaption: hasInputKey(values, "coverCaption")
      ? cleanOptionalLine(values.coverCaption, "Cover caption")
      : existing.coverCaption,
    coverHeight: hasInputKey(values, "coverHeight")
      ? cleanCoverHeight(values.coverHeight)
      : existing.coverHeight,
    tags: hasInputKey(values, "tags")
      ? normalizeTags(values.tags)
      : normalizeTags(existing.tags),
  };
}

async function authenticatedPostEditPath(
  handle: string,
  post: Pick<Post, "folderId" | "id" | "slug">,
): Promise<string> {
  if (!post.folderId) return tenantPostEditPath(handle, post);
  const folder = (await getFolders(handle)).find(
    (candidate) => candidate.id === post.folderId,
  );
  return folder
    ? tenantWorkspacePostEditPath(handle, folder.path, post)
    : tenantPostEditPath(handle, post);
}

async function revalidateBlog(
  handle: string,
  slugs: string[] = [],
  blogOverride?: Pick<Blog, "handle" | "username">,
) {
  // A claimed blog is served from /u/{username} (the /@ alias rewrites there),
  // so its cache entries must be invalidated alongside the /t mirror.
  const blog = blogOverride ?? (await getBlog(handle).catch(() => null));
  revalidateBlogPaths(blog ?? { handle }, slugs);
}

async function editableHandleFor(handleInput?: unknown, requireMappedAccount = false) {
  const handle =
    handleInput === undefined ? await editorHandle() : cleanHandle(handleInput);
  const access = requireMappedAccount
    ? await getBlogEditAccess(handle, true)
    : await getBlogEditAccess(handle);
  if (!access.canEdit) throw new Error("You cannot edit this blog");
  return { handle, access };
}

// One audit row per mutation. The editor UI is a human actor; the blog owner
// is the actor id when the session holds one, and guests audit as null.
async function auditEdit(
  access: Awaited<ReturnType<typeof getBlogEditAccess>>,
  actionName: string,
  targetType: "workspace" | "item",
  targetId: string | null | undefined,
  summary?: string,
) {
  await recordAction({
    actorUserId: access.isOwner ? access.ownerId : null,
    actorType: "human",
    actionName,
    targetType,
    targetId,
    inputSummary: summary,
  });
}

async function enforcePostLimit(handle: string) {
  // Every workspace has a server-enforced item cap from its owner's plan.
  const tier: PlanTier = cleanPlanTier(await getOwnerPlan(handle));
  if ((await countPersonalPosts(handle)) >= planLimits(tier).maxPosts) {
    throw new Error("This workspace reached its item limit.");
  }
}

function actionErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function firstWritableArticle(posts: Post[]): Post | undefined {
  // Notes and bookmarks never volunteer as the starter draft: they belong to
  // their own folders and would open in the wrong editor.
  const blogPosts = posts.filter((post) => !isUnlistedPostType(post.type));
  return (
    blogPosts.find(
      (post) => post.type === "article" && post.status === "draft",
    ) ??
    blogPosts.find((post) => post.status === "draft") ??
    blogPosts.find((post) => post.type === "article") ??
    blogPosts[0]
  );
}

async function ensureFirstArticleDraftPath(handle: string): Promise<string> {
  const posts = await getAllPosts(handle);
  let post = firstWritableArticle(posts);

  if (!post) {
    await enforcePostLimit(handle);
    post = await createDraft(handle, "article");
    await auditEdit(
      await getBlogEditAccess(handle),
      "create_post",
      "item",
      post.id,
      "starter draft",
    );
  }

  await revalidateBlog(handle, [post.slug]);
  return authenticatedPostEditPath(handle, post);
}

export async function createStarterDraftPath(): Promise<string> {
  const user = await editorUser();
  const handle = (await resolveOwnedWorkspace(user)).handle;
  return ensureFirstArticleDraftPath(handle);
}

// "Use this template" from the /templates gallery: create a real draft
// shaped by that template, optionally pre-filled with its example content,
// and land in the editor. The route in front guarantees a signed-in user.
export async function createTemplateDraftPath(
  templateSlug: string,
  seed: boolean,
): Promise<string> {
  const example = templateExample(templateSlug);
  if (!example) return "/templates";
  const user = await editorUser();
  const handle = (await resolveOwnedWorkspace(user)).handle;
  const type: ItemKind = example.template.id === "texttext.note" ? "note"
    : example.template.id === "texttext.bookmark" ? "bookmark"
    : example.template.id === "texttext.gallery" ? "media_post"
    : example.template.id === "texttext.talk" ? "video_post"
    : "article";
  const folderPath = type === "note" ? "notes"
    : type === "bookmark" ? "bookmarks"
    : "blog";
  const folder = await getFolderByPath(handle, folderPath);
  if (!folder) throw new Error(`The ${folderPath} folder is unavailable.`);
  await enforcePostLimit(handle);
  const reference = example.document.presentation.template;
  const access = await getBlogEditAccess(handle);
  const post = await createDraftInFolder(handle, folder.id, {
    template: reference,
    document: seed ? example.document : emptyDocumentSnapshot(reference),
    initial: {
      type,
      ...(seed ? { slug: example.document.content.title } : {}),
    },
    audit: {
      actorUserId: access.isOwner ? access.ownerId : null,
      actorType: "human",
      actionName: "create_post",
      targetType: "item",
      inputSummary: seed
        ? `template ${reference.id} with example`
        : `template ${reference.id}`,
    },
  });
  await revalidateBlog(handle, [post.slug]);
  return authenticatedPostEditPath(handle, post);
}

// The signed-in user's workspace home.
export async function resolveWorkspaceHomePath(): Promise<string> {
  const user = await editorUser();
  const blog = await resolveOwnedWorkspace(user);
  const access = await resolveWorkspaceAccess({ handle: blog.handle, user, fresh: true });
  if (!access.isOwner || !access.blogId || !access.userId) throw new Error("Workspace not found");
  return `/vault/${encodeURIComponent(access.blogId)}`;
}

export async function createDraftAction(
  type: ItemKind = "article",
  handleInput?: unknown,
): Promise<Post> {
  const { handle, access } = await editableHandleFor(handleInput);
  await enforcePostLimit(handle);
  // Blog kinds only: notes and bookmarks go through createFolderItemAction.
  const post = await createDraft(handle, cleanPostType(type));
  await auditEdit(access, "create_post", "item", post.id, post.type);
  await revalidateBlog(handle, [post.slug]);
  return post;
}

export async function createWorkspacePostAction(
  handleInput: unknown,
  typeInput: ItemKind = "article",
  folderPathInput?: unknown,
  titleInput?: unknown,
  templateInput?: unknown,
  bodyInput?: unknown,
  options?: { revalidate?: boolean },
): Promise<Post> {
  const { handle, access } = await editableHandleFor(handleInput);
  await enforcePostLimit(handle);
  const type = cleanWorkspaceCreateType(typeInput);
  const template = await cleanTemplateReference(templateInput, access.blogId);
  const title = cleanOptionalLine(titleInput, "Title");
  const body = bodyInput === undefined ? "" : cleanBody(bodyInput);
  const created = await createDraft(handle, type, { template });
  const titled =
    title || body
      ? await savePost(handle, {
          ...created,
          ...(title ? { title } : {}),
          ...(body ? { body } : {}),
        })
      : created;
  const folderPath =
    typeof folderPathInput === "string" ? folderPathInput.trim() : "";
  const saved =
    folderPath && titled.id
      ? await setPostFolder(handle, titled.id, folderPath)
      : titled;
  if (!saved) throw new Error("Post not found");
  await auditEdit(
    access,
    type === "note"
      ? "create_note"
      : type === "bookmark"
        ? "create_bookmark"
        : "create_post",
    "item",
    saved.id,
    type,
  );
  if (options?.revalidate !== false) await revalidateBlog(handle, [saved.slug]);
  return saved;
}

/**
 * Resolve a confirmed capture by its exact item id. A workspace-pool refresh
 * can fail because another saved look is unreadable; that must not turn a
 * successful, idempotent create into an apparently unsaved note.
 */
export async function getSavedCapturePostAction(
  handleInput: unknown,
  postIdInput: unknown,
): Promise<WorkspacePoolPost | null> {
  const handle = cleanHandle(handleInput);
  const postId = cleanPostId(postIdInput);
  const user = await editorUser();
  const access = await resolveItemAccess({ handle, postId, user });
  if (!access.canView || !access.blogId) return null;
  const post = await getPostById(handle, postId);
  return post ? narrowPostFromPost(post, access.blogId) : null;
}

function cleanItemFolder(value: unknown): "notes" | "bookmarks" {
  if (value === "notes" || value === "bookmarks") return value;
  throw new Error("Folder not found");
}

// A bookmark's link: http(s) only, at most 2048 characters, absolute. Bare
// host input ("example.com") gets https:// prepended, same forgiveness as the
// reader's normalizedUrl.
function cleanBookmarkUrl(value: unknown): URL {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("A bookmark needs a link");
  }
  const raw = value.trim();
  if (raw.length > 2048) throw new Error("That link is too long");
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {
    try {
      url = new URL(`https://${raw}`);
    } catch {
      url = null;
    }
  }
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new Error("A bookmark link must start with http or https");
  }
  if (url.toString().length > 2048) throw new Error("That link is too long");
  return url;
}

// Create an item in the Notes or Bookmarks folder. Both are born (and stay)
// unlisted drafts: a note is an empty article-shaped draft, a bookmark keeps
// its URL in links[0] and uses the body for commentary.
export async function createFolderItemAction(
  handleInput: unknown,
  folderInput: "notes" | "bookmarks",
  input?: {
    body?: string;
    description?: string;
    folderPath?: string;
    title?: string;
    template?: TemplateReference;
    url?: string;
  },
  options?: { revalidate?: boolean },
): Promise<Post> {
  const folder = cleanItemFolder(folderInput);
  const { handle, access } = await editableHandleFor(handleInput);
  await enforcePostLimit(handle);

  if (folder === "notes") {
    const title = cleanOptionalLine(input?.title, "Title");
    const body = input?.body === undefined ? "" : cleanBody(input.body);
    const created = await createDraft(handle, "note", {
      template: await cleanTemplateReference(input?.template, access.blogId),
    });
    const titled =
      title || body
        ? await savePost(handle, {
            ...created,
            ...(title ? { title } : {}),
            ...(body ? { body } : {}),
          })
        : created;
    const folderPath = input?.folderPath?.trim();
    const post =
      folderPath && titled.id
        ? (await setPostFolder(handle, titled.id, folderPath)) ?? titled
        : titled;
    await auditEdit(access, "create_note", "item", post.id, post.title);
    if (options?.revalidate !== false) await revalidateBlog(handle, [post.slug]);
    return post;
  }

  const url = cleanBookmarkUrl(input?.url);
  const host = url.hostname.replace(/^www\./, "");
  const title = cleanOptionalLine(input?.title, "Title") || host;
  const description = cleanOptionalLine(input?.description, "Description");
  const created = await createDraft(handle, "bookmark", {
    template: await cleanTemplateReference(input?.template, access.blogId),
  });
  const saved = await savePost(handle, {
    ...created,
    title,
    excerpt: description || undefined,
    links: [{ label: host || title, href: url.toString() }],
    body: "",
  });
  const folderPath = input?.folderPath?.trim();
  const placed =
    folderPath && saved.id
      ? (await setPostFolder(handle, saved.id, folderPath)) ?? saved
      : saved;
  // Enter the capture pipeline: pending until a capture agent (the Mac app)
  // grabs the readable text, original HTML, and screenshot. The server's own
  // light fetch fills title/description meanwhile without settling the state.
  if (placed.id) {
    await markCapturePending(handle, placed.id, url.toString());
    // `after`, not a floating promise. A serverless instance can be frozen the
    // moment the response is returned, so fire-and-forget work never finishes
    // there - the bookmark kept its hostname title forever while the same code
    // filled the title in correctly against a long-lived local server. `after`
    // is the platform's own contract for work that outlives the response.
    const capture = { id: placed.id, url: url.toString() };
    after(async () => {
      try {
        await lightCaptureBookmark(handle, capture.id, capture.url);
      } catch (error) {
        console.warn("bookmark light capture failed", error);
      }
    });
  }
  await auditEdit(access, "create_bookmark", "item", placed.id, url.toString());
  await revalidateBlog(handle, [placed.slug]);
  return {
    ...placed,
    captureStatus: "pending",
    capture: { ...(placed.capture ?? {}), url: url.toString() },
  };
}

export async function updateBlogAction(
  patch: BlogPatch,
  handleInput?: unknown,
): Promise<Blog> {
  const { handle, access } = await editableHandleFor(handleInput);
  const updated = await updateBlogByHandle(handle, patch, {
    allowHandleChange: access.isOwner,
  });
  await auditEdit(
    access,
    "update_blog",
    "workspace",
    access.blogId,
    Object.keys(patch as Record<string, unknown>).join(", "),
  );
  await revalidateBlog(
    handle,
    [],
    updated.handle === handle ? updated : undefined,
  );
  if (updated.handle !== handle) {
    await revalidateBlog(updated.handle, [], updated);
  }
  return updated;
}

export async function createArticleDraftPathAction(
  handleInput?: unknown,
): Promise<string> {
  const { handle, access } = await editableHandleFor(handleInput);
  await enforcePostLimit(handle);
  const post = await createDraft(handle, "article");
  await auditEdit(access, "create_post", "item", post.id, post.type);
  await revalidateBlog(handle, [post.slug]);
  return authenticatedPostEditPath(handle, post);
}

export async function saveEditablePostAction(
  handleOrInput: unknown,
  maybeInput?: unknown,
  options: { revalidate?: boolean } = {},
): Promise<Post> {
  const handle =
    maybeInput === undefined
      ? await editorHandle().catch(() => null)
      : cleanHandle(handleOrInput);
  const input = maybeInput === undefined ? handleOrInput : maybeInput;
  const id = cleanPostId(
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>).id
      : undefined,
  );
  if (!handle) throw new Error("You cannot edit this blog");
  const access = await getBlogEditAccess(handle);
  const existing = await getPostById(handle, id);
  if (!existing) throw new Error("Post not found");
  assertCurrentEditBase(input, existing);

  if (!access.canEdit) {
    const user = await getCurrentUser();
    const itemAccess = await resolveItemAccess({
      handle,
      postId: existing.id ?? id,
      user,
    });
    if (!itemAccess.canEditContent) throw new Error("You cannot edit this post");
    const patch = collaboratorContentPatch(input, existing);
    const saved = await savePostContentPatch(handle, existing, patch, {
      expectedRevision: existing.revision,
    });
    // This is the Yjs-shell co-editing autosave: record that the live session
    // materialized posts.body @ its new revision, so the catch-up staleness check
    // never reseeds away the session's own body.
    if (typeof saved.revision === "number" && saved.id) {
      await markCollabMaterialized(saved.id, saved.revision).catch(() => {});
    }
    await recordAction({
      actorUserId: itemAccess.userId ?? (user ? await getUserIdBySub(user.sub) : null),
      actorType: "human",
      actionName: "share.save_post",
      targetType: "item",
      targetId: saved.id,
      inputSummary: saved.title,
    });
    if (options.revalidate !== false) {
      await revalidateBlog(handle, [existing.slug]);
    }
    return saved;
  }

  await refuseWhileCoEdited(existing.id ?? id);
  const patch = editableInput(input, existing, existing.slug);
  const saved = await savePost(
    handle,
    {
      ...existing,
      ...patch,
      pinned: existing.pinned,
    },
    // The editor's assertCurrentEditBase above is a check-then-write; the
    // revision compare-and-swap makes the save atomic so a concurrent write
    // (another tab, the Mac app, an agent) conflicts instead of being clobbered.
    { expectedRevision: existing.revision },
  );
  await recordSlugChanged({
    actorUserId: access.isOwner ? access.ownerId : null,
    actorType: "human",
    targetId: saved.id,
    oldSlug: existing.slug,
    newSlug: saved.slug,
  });
  await auditEdit(access, "save_post", "item", saved.id, saved.title);
  if (options.revalidate !== false) {
    await revalidateBlog(handle, [existing.slug, saved.slug]);
  }
  return saved;
}

// MARK: Comments and bookmark recapture

export type ItemCommentView = {
  id: string;
  parentId: string | null;
  body: string;
  authorName: string;
  createdAt: string;
  updatedAt: string;
  resolved: boolean;
  resolvedAt: string | null;
  anchor: ItemComment["anchor"];
};

function itemCommentView(comment: ItemComment): ItemCommentView {
  const actorLabel =
    comment.author.actorType === "ai"
      ? "AI"
      : comment.author.actorType === "external_agent"
        ? "External agent"
        : "Someone";
  return {
    id: comment.id,
    parentId: comment.parentId,
    body: comment.body,
    authorName: comment.authorName?.trim() || actorLabel,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    resolved: comment.resolved,
    resolvedAt: comment.resolvedAt,
    anchor: comment.anchor,
  };
}

async function storedItemComments(postId: string): Promise<ItemCommentView[]> {
  return (await listItemComments(postId)).map(itemCommentView);
}

function cleanCommentBody(value: unknown): string {
  if (typeof value !== "string") throw new Error("Comment must be text");
  const body = value.replace(/\u0000/g, "").trim();
  if (!body) throw new Error("Add a comment first");
  if (body.length > 4_000) throw new Error("Comments can be up to 4,000 characters");
  return body;
}

async function accessibleItemForComments(
  handleInput: unknown,
  postIdInput: unknown,
  permission: "view" | "comment" | "edit",
) {
  const handle = cleanHandle(handleInput);
  const postId = cleanPostId(postIdInput);
  const user = await getCurrentUser();
  if (!user) throw new Error("Sign in to use comments");
  const access = await resolveItemAccess({ handle, postId, user });
  const token = (await cookies()).get(documentCapabilityCookieName(postId))?.value;
  const resolved = token ? await resolveDocumentCapability(token) : null;
  const capability = resolved?.itemId === postId ? resolved : null;
  const capabilityCanComment =
    capability?.role === "commenter" || capability?.role === "editor";
  if (!access.canView && !capability) {
    throw new Error("You cannot view comments on this item");
  }
  if (permission === "comment" && !access.canComment && !capabilityCanComment) {
    throw new Error("You cannot comment on this item");
  }
  if (
    permission === "edit" &&
    !access.canEditContent &&
    capability?.role !== "editor"
  ) {
    throw new Error("You cannot resolve comments on this item");
  }
  const actorUserId =
    access.userId ?? user.userId ?? (await getUserIdBySub(user.sub));
  if (!actorUserId) throw new Error("Your account could not be resolved");
  return { access, actorUserId, handle, postId, user };
}

export async function listItemCommentsAction(
  handleInput: unknown,
  postIdInput: unknown,
): Promise<ItemCommentView[]> {
  const item = await accessibleItemForComments(handleInput, postIdInput, "view");
  return storedItemComments(item.postId);
}

export async function addItemCommentAction(
  handleInput: unknown,
  postIdInput: unknown,
  bodyInput: unknown,
  anchorFieldInput?: unknown,
  anchorExactInput?: unknown,
  anchorStartInput?: unknown,
  anchorEndInput?: unknown,
): Promise<ItemCommentView[]> {
  const item = await accessibleItemForComments(handleInput, postIdInput, "comment");
  const body = cleanCommentBody(bodyInput);
  const anchorField =
    anchorFieldInput === "title" ||
    anchorFieldInput === "excerpt" ||
    anchorFieldInput === "body"
      ? anchorFieldInput
      : undefined;
  const anchorExact =
    typeof anchorExactInput === "string" && anchorExactInput.trim()
      ? anchorExactInput.slice(0, 4_000)
      : undefined;
  if ((anchorField && !anchorExact) || (!anchorField && anchorExact)) {
    throw new Error("Anchored comments need a field and quoted text");
  }
  const anchorStart =
    typeof anchorStartInput === "number" && Number.isInteger(anchorStartInput)
      ? anchorStartInput
      : undefined;
  const anchorEnd =
    typeof anchorEndInput === "number" && Number.isInteger(anchorEndInput)
      ? anchorEndInput
      : undefined;
  if ((anchorStart === undefined) !== (anchorEnd === undefined)) {
    throw new Error("Anchored comments need both start and end offsets");
  }
  await createItemComment(
    {
      itemId: item.postId,
      body,
      anchor:
        anchorField && anchorExact
          ? {
              field: anchorField,
              exactQuote: anchorExact,
              ...(anchorStart === undefined ? {} : { start: anchorStart }),
              ...(anchorEnd === undefined ? {} : { end: anchorEnd }),
            }
          : null,
    },
    {
      actorUserId: item.actorUserId,
      actorType: "human",
      actorName:
        item.user.name?.trim() || item.user.email?.split("@")[0] || "Someone",
    },
  );
  await recordAction({
    actorUserId: item.actorUserId,
    actorType: "human",
    actionName: "comment.add",
    targetType: "item",
    targetId: item.postId,
    inputSummary: body,
  });
  return storedItemComments(item.postId);
}

export async function replyItemCommentAction(
  handleInput: unknown,
  postIdInput: unknown,
  parentCommentIdInput: unknown,
  bodyInput: unknown,
): Promise<ItemCommentView[]> {
  const item = await accessibleItemForComments(handleInput, postIdInput, "comment");
  const parentId = cleanPostId(parentCommentIdInput);
  const body = cleanCommentBody(bodyInput);
  const comments = await storedItemComments(item.postId);
  const parent = comments.find((comment) => comment.id === parentId);
  if (!parent || parent.parentId) {
    throw new Error("Comment thread not found");
  }
  await createItemComment(
    { itemId: item.postId, parentId, body },
    {
      actorUserId: item.actorUserId,
      actorType: "human",
      actorName:
        item.user.name?.trim() || item.user.email?.split("@")[0] || "Someone",
    },
  );
  await recordAction({
    actorUserId: item.actorUserId,
    actorType: "human",
    actionName: "comment.reply",
    targetType: "item",
    targetId: item.postId,
    inputSummary: `${parentId}: ${body}`,
  });
  return storedItemComments(item.postId);
}

async function setItemCommentResolutionAction(
  handleInput: unknown,
  postIdInput: unknown,
  commentIdInput: unknown,
  resolved: boolean,
): Promise<ItemCommentView[]> {
  const item = await accessibleItemForComments(handleInput, postIdInput, "edit");
  const commentId = cleanPostId(commentIdInput);
  const comments = await storedItemComments(item.postId);
  const comment = comments.find((candidate) => candidate.id === commentId);
  if (!comment || comment.parentId) {
    throw new Error("Comment thread not found");
  }
  await setItemCommentResolved(item.postId, commentId, resolved, {
    actorUserId: item.actorUserId,
    actorType: "human",
    actorName:
      item.user.name?.trim() || item.user.email?.split("@")[0] || "Someone",
  });
  await recordAction({
    actorUserId: item.actorUserId,
    actorType: "human",
    actionName: resolved ? "comment.resolve" : "comment.reopen",
    targetType: "item",
    targetId: item.postId,
    inputSummary: commentId,
  });
  return storedItemComments(item.postId);
}

export async function resolveItemCommentAction(
  handleInput: unknown,
  postIdInput: unknown,
  commentIdInput: unknown,
): Promise<ItemCommentView[]> {
  return setItemCommentResolutionAction(
    handleInput,
    postIdInput,
    commentIdInput,
    true,
  );
}

export async function reopenItemCommentAction(
  handleInput: unknown,
  postIdInput: unknown,
  commentIdInput: unknown,
): Promise<ItemCommentView[]> {
  return setItemCommentResolutionAction(
    handleInput,
    postIdInput,
    commentIdInput,
    false,
  );
}

export async function recaptureBookmarkAction(
  handleInput: unknown,
  postIdInput: unknown,
): Promise<Post> {
  const handle = cleanHandle(handleInput);
  const postId = cleanPostId(postIdInput);
  const user = await getCurrentUser();
  if (!user) throw new Error("Sign in to recapture bookmarks");
  const access = await resolveItemAccess({ handle, postId, user });
  if (!access.isOwner) throw new Error("Only the owner can recapture bookmarks");
  const post = await getPostById(handle, postId);
  if (!post || post.type !== "bookmark") throw new Error("Bookmark not found");
  const url = cleanBookmarkUrl(post.links?.[0]?.href ?? post.capture?.url);
  const pending = await markCapturePending(handle, postId, url.toString());
  if (!pending) throw new Error("Bookmark not found");
  await recordAction({
    actorUserId:
      access.userId ?? user.userId ?? (await getUserIdBySub(user.sub)),
    actorType: "human",
    actionName: "recapture_bookmark",
    targetType: "item",
    targetId: postId,
    inputSummary: url.toString(),
  });
  await revalidateBlog(handle, [post.slug]);
  return pending;
}

// MARK: Item covers and assets

// MARK: Sharing

function cleanScopeType(value: unknown): CollaboratorScopeType {
  if (value === "workspace" || value === "folder" || value === "item") {
    return value;
  }
  throw new Error("Share scope not found");
}

function cleanScopeRole(
  scopeType: CollaboratorScopeType,
  value: unknown,
): ScopeShareRole {
  if (scopeType === "workspace") {
    return isWorkspaceMemberRole(value) ? value : "guest";
  }
  return isItemShareRole(value) ? value : "viewer";
}

async function manageableScopeForSharing(
  handleInput: unknown,
  scopeTypeInput: unknown,
  scopeIdInput: unknown,
) {
  const handle = cleanHandle(handleInput);
  const scopeType = cleanScopeType(scopeTypeInput);
  const user = await getCurrentUser();
  if (!user) throw new Error("Sign in to share");
  const access = await getBlogEditAccess(handle);
  const workspaceAccess = await resolveWorkspaceAccess({ handle, user });
  if (!access.isOwner && !workspaceAccess.canManage) {
    throw new Error("Only the owner can share");
  }

  if (scopeType === "workspace") {
    if (!access.blogId) throw new Error("Workspace not found");
    return { handle, scopeType, scopeId: access.blogId, user, post: null };
  }

  if (scopeType === "folder") {
    const scopeId = cleanPostId(scopeIdInput);
    const folder = (await getFolders(handle)).find((entry) => entry.id === scopeId);
    if (!folder) throw new Error("Folder not found");
    return { handle, scopeType, scopeId: folder.id, user, post: null };
  }

  const postId = cleanPostId(scopeIdInput);
  const post = await getPostById(handle, postId);
  if (!post?.id) throw new Error("Post not found");
  return { handle, scopeType, scopeId: post.id, user, post };
}

export async function shareScopeAction(
  handleInput: unknown,
  scopeTypeInput: unknown,
  scopeIdInput: unknown,
  emailInput: unknown,
  roleInput: unknown,
): Promise<{ accessGranted: true; emailStatus: "sent" | "not_sent" | "failed" }> {
  const scope = await manageableScopeForSharing(
    handleInput,
    scopeTypeInput,
    scopeIdInput,
  );
  const email = typeof emailInput === "string" ? emailInput : "";
  const role = cleanScopeRole(scope.scopeType, roleInput);
  const share = await inviteScopeShare({
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    email,
    role,
    invitedBySub: scope.user.sub,
  });
  let emailStatus: "sent" | "not_sent" | "failed" = "not_sent";
  if ((scope.scopeType === "item" && scope.post) || scope.scopeType === "workspace") {
    try {
      emailStatus = await sendShareInviteEmail({
        to: share.email,
        ...(scope.post
          ? { role: role === "editor" ? "editor" as const : role === "commenter" ? "commenter" as const : "viewer" as const, post: scope.post }
          : { role: role === "member" ? "member" as const : "guest" as const }),
        handle: scope.handle,
        inviterName: scope.user.name ?? scope.user.email ?? "Someone",
      });
    } catch {
      // The audited grant already committed. Email failure does not undo access.
      emailStatus = "failed";
    }
  }
  return { accessGranted: true, emailStatus };
}

export async function getItemAccessSummaryAction(handleInput: unknown, itemIdInput: unknown) {
  const scope = await manageableScopeForSharing(handleInput, "item", itemIdInput);
  return getItemAccessSummary(scope.handle, scope.scopeId);
}

export async function revokeItemAccessLinkAction(
  handleInput: unknown, itemIdInput: unknown, linkIdInput: unknown,
) {
  const scope = await manageableScopeForSharing(handleInput, "item", itemIdInput);
  const linkId = cleanPostId(linkIdInput);
  await revokeItemAccessLink(scope.handle, scope.scopeId, linkId, {
    actorType: "human",
    actorUserId: scope.user.userId ?? await getUserIdBySub(scope.user.sub),
  });
}

export async function updateScopeShareRoleAction(
  handleInput: unknown,
  scopeTypeInput: unknown,
  scopeIdInput: unknown,
  shareIdInput: unknown,
  roleInput: unknown,
): Promise<ScopeShare[]> {
  const scope = await manageableScopeForSharing(
    handleInput,
    scopeTypeInput,
    scopeIdInput,
  );
  const shareId = cleanPostId(shareIdInput);
  await updateScopeShareRole({
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    shareId,
    role: cleanScopeRole(scope.scopeType, roleInput),
    updatedBySub: scope.user.sub,
  });
  return listScopeShares(scope.scopeType, scope.scopeId);
}

export async function revokeScopeShareAction(
  handleInput: unknown,
  scopeTypeInput: unknown,
  scopeIdInput: unknown,
  shareIdInput: unknown,
): Promise<ScopeShare[]> {
  const scope = await manageableScopeForSharing(
    handleInput,
    scopeTypeInput,
    scopeIdInput,
  );
  const shareId = cleanPostId(shareIdInput);
  await revokeScopeShare(scope.scopeType, scope.scopeId, shareId, scope.user.sub);
  return listScopeShares(scope.scopeType, scope.scopeId);
}

export async function listScopeSharesAction(
  handleInput: unknown,
  scopeTypeInput: unknown,
  scopeIdInput: unknown,
): Promise<ScopeShare[]> {
  const scope = await manageableScopeForSharing(
    handleInput,
    scopeTypeInput,
    scopeIdInput,
  );
  return listScopeShares(scope.scopeType, scope.scopeId);
}

// MARK: Folders

export async function createSubfolderAction(
  handleInput: unknown,
  parentPathInput: unknown,
  nameInput: unknown,
): Promise<Folder> {
  const { handle, access } = await editableHandleFor(handleInput);
  const parentPath =
    typeof parentPathInput === "string" ? parentPathInput.trim() : "";
  const name = typeof nameInput === "string" ? nameInput : "";
  const folder = await createSubfolder(handle, parentPath, name);
  await auditEdit(access, "create_folder", "workspace", folder.id, folder.path);
  await revalidateBlog(handle);
  return folder;
}

export async function createRootFolderAction(
  handleInput: unknown,
  nameInput: unknown,
): Promise<Folder> {
  const { handle, access } = await editableHandleFor(handleInput);
  const name = typeof nameInput === "string" ? nameInput : "";
  const folder = await createRootFolder(handle, name);
  await auditEdit(access, "create_folder", "workspace", folder.id, folder.path);
  await revalidateBlog(handle);
  return folder;
}

export async function renameFolderAction(
  handleInput: unknown,
  folderIdInput: unknown,
  nameInput: unknown,
): Promise<Folder> {
  const { handle, access } = await editableHandleFor(handleInput);
  const folderId = cleanPostId(folderIdInput);
  const name = typeof nameInput === "string" ? nameInput : "";
  const folder = await renameFolder(handle, folderId, name);
  await auditEdit(access, "rename_folder", "workspace", folder.id, folder.name);
  await revalidateBlog(handle);
  return folder;
}

export async function moveFolderAction(
  handleInput: unknown,
  folderIdInput: unknown,
  parentIdInput: unknown,
): Promise<Folder> {
  const { handle, access } = await editableHandleFor(handleInput);
  if (!access.isOwner) throw new Error("Only the workspace owner can move folders.");
  const folderId = cleanPostId(folderIdInput);
  const parentId = parentIdInput === null ? null : cleanPostId(parentIdInput);
  const folder = await moveFolder(handle, folderId, parentId, { audit: {
    actorUserId: access.ownerId, actorType: "human", actionName: "move_folder",
    targetType: "workspace", inputSummary: parentId ?? "Workspace root",
  } });
  await revalidateBlog(handle);
  return folder;
}

export async function trashFolderAction(
  handleInput: unknown,
  folderIdInput: unknown,
): Promise<{ folderId: string }> {
  const { handle, access } = await editableHandleFor(handleInput);
  const folderId = cleanPostId(folderIdInput);
  await trashFolder(handle, folderId);
  await auditEdit(access, "trash_folder", "workspace", folderId);
  await revalidateBlog(handle);
  return { folderId };
}

export async function movePostToFolderAction(
  handleInput: unknown,
  postIdInput: unknown,
  folderPathInput: unknown,
): Promise<Post> {
  const { handle, access } = await editableHandleFor(handleInput);
  const postId = cleanPostId(postIdInput);
  const folderPath =
    typeof folderPathInput === "string" ? folderPathInput.trim() : "";
  if (!postId) throw new Error("Post not found");
  const moved = await setPostFolder(handle, postId, folderPath);
  if (!moved) throw new Error("Post not found");
  await auditEdit(access, "move_post", "item", moved.id, folderPath);
  await revalidateBlog(handle, [moved.slug]);
  return moved;
}

export async function toggleEditablePostPinnedAction(
  handleOrId: unknown,
  maybeId?: unknown,
): Promise<Post> {
  const { handle, access } = await editableHandleFor(
    maybeId === undefined ? undefined : handleOrId,
  );
  const id = maybeId === undefined ? handleOrId : maybeId;
  const postId = cleanPostId(id);
  const existing = await getPostById(handle, postId);
  if (!existing) throw new Error("Post not found");
  const saved = await setPostPinned(handle, postId, !existing.pinned);
  await auditEdit(
    access,
    saved.pinned ? "pin_post" : "unpin_post",
    "item",
    saved.id,
    saved.title,
  );
  await revalidateBlog(handle, [existing.slug]);
  return saved;
}

export async function toggleEditablePostStarredAction(
  handleOrId: unknown,
  maybeId?: unknown,
): Promise<Post> {
  const { handle, access } = await editableHandleFor(
    maybeId === undefined ? undefined : handleOrId,
  );
  const id = maybeId === undefined ? handleOrId : maybeId;
  const postId = cleanPostId(id);
  const existing = await getPostById(handle, postId);
  if (!existing) throw new Error("Post not found");
  const saved = await setPostStarred(handle, postId, !existing.starred);
  await auditEdit(
    access,
    saved.starred ? "star_post" : "unstar_post",
    "item",
    saved.id,
    saved.title,
  );
  await revalidateBlog(handle, [existing.slug]);
  return saved;
}

export async function setEditablePostCreatedAtAction(
  handleInput: unknown,
  postIdInput: unknown,
  dateInput: unknown,
): Promise<Post> {
  const { handle, access } = await editableHandleFor(handleInput);
  const postId = cleanPostId(postIdInput);
  const date = typeof dateInput === "string" ? dateInput.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Choose a valid date");
  const saved = await setPostCreatedAt(
    handle,
    postId,
    new Date(`${date}T12:00:00.000Z`),
  );
  await auditEdit(access, "change_post_date", "item", saved.id, date);
  await revalidateBlog(handle, [saved.slug]);
  return saved;
}

export async function setEditablePostStatusAction(
  handleInput: unknown,
  postIdInput: unknown,
  statusInput: unknown,
): Promise<Post> {
  const { handle, access } = await editableHandleFor(handleInput);
  const postId = cleanPostId(postIdInput);
  const existing = await getPostById(handle, postId);
  if (!existing) throw new Error("Post not found");
  const status = isUnlistedPostType(existing.type)
    ? ("draft" as const)
    : cleanStatus(statusInput);
  const saved = await savePost(
    handle,
    {
      ...existing,
      status,
      visibility: status === "published" ? "public" : "private",
    },
    { expectedRevision: existing.revision },
  );
  await auditEdit(
    access,
    status === "published" ? "publish_post" : "unpublish_post",
    "item",
    saved.id,
    saved.title,
  );
  await revalidateBlog(handle, [existing.slug, saved.slug]);
  return saved;
}

export async function deleteEditablePostAction(
  handleOrId: unknown,
  maybeId?: unknown,
): Promise<{ handle: string }> {
  const handle =
    maybeId === undefined ? await editorHandle() : cleanHandle(handleOrId);
  const id = maybeId === undefined ? handleOrId : maybeId;
  const postId = cleanPostId(id);
  const access = await getBlogEditAccess(handle);
  const existing = await getPostById(handle, postId);
  if (!existing) throw new Error("Post not found");
  if (!access.canEdit) throw new Error("You cannot edit this blog");
  await deletePost(handle, postId);
  await auditEdit(access, "delete_post", "item", postId, existing.title);
  await revalidateBlog(handle, [existing.slug]);
  return { handle };
}

export async function updateBlogNameAction(
  handleInput: unknown,
  nameInput: unknown,
  expected?: { accountId: string; workspaceId: string },
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  try {
    const { handle, access } = await editableHandleFor(handleInput, Boolean(expected));
    if (expected && (access.ownerId !== expected.accountId || access.blogId !== expected.workspaceId)) {
      return { ok: false, error: "Open settings in the account that owns this workspace." };
    }
    const updated = await updateBlogByHandle(
      handle,
      { name: typeof nameInput === "string" ? nameInput : "" },
      { allowHandleChange: access.isOwner, expected },
    );
    await auditEdit(access, "rename_blog", "workspace", access.blogId, updated.name);
    await revalidateBlog(handle, [], updated);
    return { ok: true, name: updated.name };
  } catch (error) {
    return { ok: false, error: actionErrorMessage(error, "Could not save") };
  }
}
