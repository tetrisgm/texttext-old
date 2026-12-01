import { isUuid, resolveItemAccess } from "@/lib/permissions";
import { isMediaStorageConfigured } from "@/lib/media-storage";
import { isAuthConfigured } from "@/auth";
import { getBlogEditAccess } from "@/lib/blog-edit-auth";
import { getCurrentUser } from "@/lib/session";
import { ensureOwnerBlog } from "@/lib/store";
import { TENANT_HANDLE_RE } from "@/lib/tenants";
import { withWorkspaceMediaWrite, WorkspaceClosedForMediaError } from "@/lib/workspace-media-write";

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;
const MAX_REQUEST_SIZE_BYTES = MAX_FILE_SIZE_BYTES + 1024 * 1024;
const UPLOAD_FIELD_NAME = "file";
const UPLOAD_PREFIX = "editor/media";

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

function isMediaContentType(contentType: string) {
  const normalized = contentType.toLowerCase();
  return normalized.startsWith("image/") || normalized.startsWith("video/");
}

function isUploadFile(value: FormDataEntryValue | null): value is File {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as File).arrayBuffer === "function" &&
    typeof (value as File).name === "string" &&
    typeof (value as File).size === "number" &&
    typeof (value as File).type === "string"
  );
}

function safePathSegment(name: string) {
  const trimmed = name.trim().toLowerCase();
  const safe = trimmed
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");

  return safe || "upload";
}

function uploadPathname(handle: string, file: File) {
  const date = new Date().toISOString().slice(0, 10);
  return `${UPLOAD_PREFIX}/${safePathSegment(handle)}/${date}/${safePathSegment(file.name)}`;
}

export async function POST(request: Request) {
  const storageConfigured = isMediaStorageConfigured();

  if (!storageConfigured) {
    return jsonError("Media upload is not configured.", 503);
  }

  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return jsonError("Upload was not authorized.", 403);
  const requestedHandle = new URL(request.url).searchParams.get("handle");
  let uploadHandle: string;
  if (requestedHandle) {
    const handle = requestedHandle.trim().toLowerCase();
    if (!TENANT_HANDLE_RE.test(handle)) return jsonError("Blog not found.", 404);
    uploadHandle = handle;
  } else {
    // The legacy /editor upload path resolves the claimed owner's blog from the
    // session. Public blog editing passes an explicit handle and is checked above.
    if (!isAuthConfigured) {
      return jsonError("Media upload requires authentication.", 503);
    }
    const user = await getCurrentUser();
    if (!user) {
      return jsonError("Sign in to upload media.", 401);
    }
    uploadHandle = (await ensureOwnerBlog(user)).handle;
  }
  const access = await getBlogEditAccess(uploadHandle, true);
  if (!access.canEdit || !access.blogId) return jsonError("You cannot upload to this blog.", 403);

  const postId = new URL(request.url).searchParams.get("postId");
  if (postId && (!isUuid(postId) || !(await resolveItemAccess({ handle: uploadHandle, postId, user: await getCurrentUser() })).canEditContent)) {
    return jsonError("You cannot upload to this item.", 403);
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return jsonError("Expected multipart/form-data with a single file field.", 415);
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_SIZE_BYTES) {
    return jsonError("Media must be 50 MB or smaller.", 413);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonError("Invalid multipart form data.", 400);
  }

  const files = formData.getAll(UPLOAD_FIELD_NAME).filter(isUploadFile);
  if (files.length !== 1) {
    return jsonError("Upload exactly one media file in the file field.", 400);
  }

  const file = files[0];
  if (file.size === 0) {
    return jsonError("Media file must not be empty.", 400);
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    return jsonError("Media must be 50 MB or smaller.", 413);
  }

  if (!isMediaContentType(file.type)) {
    return jsonError("Only photos and videos can be uploaded.", 415);
  }

  try {
    const { put } = await import("@/lib/media-storage");
    const pathname = postId ? `documents/${uploadHandle}/${postId}/assets/${safePathSegment(file.name)}` : uploadPathname(uploadHandle, file);
    const blob = await withWorkspaceMediaWrite(access.blogId, uploadHandle, () => put(pathname, file, { contentType: file.type }));

    return Response.json({ url: blob.url });
  } catch (error) {
    if (error instanceof WorkspaceClosedForMediaError) return jsonError("Blog not found.", 404);
    console.error("Media upload failed", error instanceof Error ? error.name : "unknown error");
    return jsonError("Media upload failed.", 502);
  }
}
