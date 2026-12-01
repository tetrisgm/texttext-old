import { createHash } from "node:crypto";
import { z } from "zod";
import { agentTextChanges, type AgentTextChange } from "@/lib/agent-changes";
import type { DocumentSnapshot } from "@/lib/documents/model";

export const ACTIVITY_WRITE = "vault.agent.change";
export const ACTIVITY_UNDO = "vault.agent.undo";
export const DECISION_CORRECTION = "vault.decision.correct";

export function vaultActivityReceiptId(workspaceId: string, operationId: string) {
  const digest = createHash("sha256").update(`vault:${workspaceId}:${operationId}`).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

export const readActivityRecord = (value: string | null) => {
  try {
    return z.object({
      name: z.string().min(1).max(120),
      beforeRevision: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
      sharedProjectId: z.uuid().optional(),
      afterRevision: z.string().regex(/^[a-f0-9]{64}$/),
    }).strict().parse(JSON.parse(value ?? ""));
  } catch { return null; }
};

const typedFields = ["statement", "reason", "source"] as const;
type Change = AgentTextChange | { field: typeof typedFields[number]; before: string; after: string };
type TypedChanges = Partial<Record<typeof typedFields[number], string | null>>;

export function activityChanges(before: DocumentSnapshot, after: DocumentSnapshot): Change[] {
  const text: Change[] = agentTextChanges(before, after);
  for (const field of typedFields) {
    const oldValue = before.content.fields[field], newValue = after.content.fields[field];
    if ((oldValue === undefined || typeof oldValue === "string") &&
        (newValue === undefined || typeof newValue === "string") && oldValue !== newValue) {
      text.push({ field, before: oldValue ?? "", after: newValue ?? "" });
    }
  }
  return text;
}

export function activityUndoMutation(before: DocumentSnapshot, after: DocumentSnapshot, current: DocumentSnapshot) {
  const revertChanges = agentTextChanges(before, after);
  const fields: TypedChanges = {};
  for (const field of typedFields) {
    const oldValue = before.content.fields[field], newValue = after.content.fields[field];
    if (oldValue === newValue) continue;
    if ((oldValue !== undefined && typeof oldValue !== "string") ||
        (newValue !== undefined && typeof newValue !== "string") ||
        current.content.fields[field] !== newValue) {
      throw new Error("The decision fields changed after this edit");
    }
    fields[field] = oldValue ?? null;
  }
  return { ...(revertChanges.length && { revertChanges }), ...(Object.keys(fields).length && { fields }) };
}
