import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { blogs } from "@/lib/db/schema";

export class WorkspaceClosedForMediaError extends Error {
  constructor() {
    super("Workspace is unavailable for media uploads");
    this.name = "WorkspaceClosedForMediaError";
  }
}

/** Bind the previously authorized workspace ID and handle to the media write.
 * Acquire the lock after reading request bytes. Account close takes an
 * incompatible lock before starting its sweep, so an upload either finishes
 * ahead of the sweep or sees the committed closed state. */
export async function withWorkspaceMediaWrite<T>(
  workspaceId: string | null, handle: string, write: () => Promise<T>,
): Promise<T> {
  if (!db || !workspaceId) throw new WorkspaceClosedForMediaError();
  return db.transaction(async tx => {
    const [workspace] = await tx.select({ id: blogs.id }).from(blogs).where(and(
      eq(blogs.id, workspaceId), eq(blogs.handle, handle), isNull(blogs.deletedAt),
    )).for("share");
    if (!workspace) throw new WorkspaceClosedForMediaError();
    return write();
  });
}
