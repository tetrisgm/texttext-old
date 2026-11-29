import type { Doc } from "yjs";
import type { DocumentSnapshot } from "@/lib/documents/model";
import { z } from "zod";

const prefix = "texttext-board-move-v1:";
const boardIntentSchema = z.object({
  path: z.string().min(1).max(4096),
  template: z.object({ id: z.string().min(1).max(160), version: z.number().int().positive() }).strict(),
  field: z.string().regex(/^[a-z][A-Za-z0-9_.-]{0,119}$/),
  from: z.string().max(20_000).nullable(),
  to: z.string().max(20_000),
}).strict();

export type BoardIntent = z.infer<typeof boardIntentSchema>;

export class BoardStatusChangedError extends Error {
  constructor() {
    super("This task changed before the board move could be saved. Check its latest status.");
    this.name = "BoardStatusChangedError";
  }
}

/** Keep the expected status in the exact Yjs update and durable replay journal. */
export function recordBoardIntent(doc: Doc, intent: BoardIntent) {
  const { path, template, field, from, to } = intent;
  const checked = boardIntentSchema.parse({ path, template, field, from, to });
  doc.getMap("agentOperations").set(prefix + JSON.stringify(checked), 1);
}

export function verifyBoardIntents(doc: Doc, current: DocumentSnapshot, proposed: DocumentSnapshot, path: string, recovery = false) {
  const applied: BoardIntent[] = [];
  if (!doc.share.has("agentOperations")) return applied;
  const pending = doc.getMap("agentOperations");
  const keys = [...pending.keys()].filter(key => key.startsWith(prefix));
  const fields = new Set<string>();
  for (const key of keys) {
    const intent = boardIntentSchema.parse(JSON.parse(key.slice(prefix.length)));
    const { field, template, from, to } = intent;
    const matches = (snapshot: DocumentSnapshot) =>
      snapshot.presentation.template.id === template.id && snapshot.presentation.template.version === template.version;
    const prior = current.content.fields[field] ?? null;
    if (fields.has(field) || intent.path !== path || !matches(current) || !matches(proposed) ||
        (prior !== from && (!recovery || prior !== to)) || proposed.content.fields[field] !== to) {
      throw new BoardStatusChangedError();
    }
    fields.add(field);
    if (prior !== to) applied.push(intent);
  }
  if (!recovery && keys.length) doc.transact(() => { for (const key of keys) pending.delete(key); }, "board-intent-ack");
  return applied;
}
