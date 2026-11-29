import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { projectMemoryConnectionActivity as activity } from "@/lib/db/schema";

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
