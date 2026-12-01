import { and, eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { actionAudit, users } from "@/lib/db/schema";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Apply a human's explicit choice in the caller's transaction. */
export async function setAccountProjectMemoryInTransaction(tx: Transaction, userId: string, enabled: boolean) {
  const changed = await tx.update(users).set({ projectMemoryEnabled: enabled })
    .where(and(eq(users.id, userId), eq(users.projectMemoryEnabled, !enabled))).returning({ id: users.id });
  if (changed.length) await tx.insert(actionAudit).values({
    actorUserId: userId, actorType: "human", actionName: "account.project_memory",
    targetType: "account", targetId: userId, inputSummary: enabled ? "enable" : "disable",
    outputSummary: enabled ? "enabled" : "disabled",
  });
}
