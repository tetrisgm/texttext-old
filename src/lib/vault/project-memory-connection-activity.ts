import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { projectMemoryConnectionActivity as activity, projectMemoryNotebookRecall as notebookRecall } from "@/lib/db/schema";

import { validVaultItemId } from "./folder-identity";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** The server records successful operations, without prompt or notebook content. */
export async function recordProjectMemoryConnectionActivity(
  userId: string,
  connectionId: string,
  field: "startupAt" | "recallAt" | "saveAt",
) {
  if (!db || !UUID.test(connectionId)) return;
  const now = sql`statement_timestamp()`;
  await db.insert(activity).values({ userId, connectionId, [field]: now })
    .onConflictDoUpdate({
      target: [activity.userId, activity.connectionId],
      set: { [field]: sql`greatest(${activity[field]}, ${now})` },
    });
}

type Notebook = { workspaceId: string; ownerId: string; folderId: string };

/** Keep only the server's last complete recall timestamp for this stable notebook. */
export async function recordProjectMemoryNotebookRecall(notebook: Notebook) {
  if (!db || !validVaultItemId(notebook.folderId)) return;
  const now = sql`statement_timestamp()`;
  await db.insert(notebookRecall).values({ ...notebook, recallAt: now })
    .onConflictDoUpdate({
      target: [notebookRecall.workspaceId, notebookRecall.ownerId, notebookRecall.folderId],
      set: { recallAt: sql`greatest(${notebookRecall.recallAt}, ${now})` },
    });
}

export async function readProjectMemoryNotebookRecall({ workspaceId, ownerId, folderId }: Notebook) {
  if (!db || !validVaultItemId(folderId)) return null;
  const [row] = await db.select({ recallAt: notebookRecall.recallAt }).from(notebookRecall).where(and(
    eq(notebookRecall.workspaceId, workspaceId), eq(notebookRecall.ownerId, ownerId), eq(notebookRecall.folderId, folderId),
  ));
  return row?.recallAt.toISOString() ?? null;
}
