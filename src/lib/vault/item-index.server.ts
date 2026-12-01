import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { vaultItemIndex } from "@/lib/db/schema";
import { projectVaultItem, type VaultIndexProjection } from "./item-index";

type Database = NonNullable<typeof db>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type VaultIndexCandidate = { itemId: string; relativePath: string; revision: string };
export type VaultIndexedItem = VaultIndexCandidate & VaultIndexProjection;

export function indexProjection(bytes: Uint8Array, path: string, revision: string) {
  try { return projectVaultItem(bytes, path, revision); }
  catch { return null; }
}

export async function deleteVaultItemIndexRows(tx: Transaction, workspaceId: string, itemIds: readonly string[]) {
  for (let start = 0; start < itemIds.length; start += 500) {
    await tx.delete(vaultItemIndex).where(and(eq(vaultItemIndex.workspaceId, workspaceId),
      inArray(vaultItemIndex.itemId, itemIds.slice(start, start + 500))));
  }
}

/** Called after the file receipt's audit insert succeeds in the same transaction. */
export async function applyVaultItemIndexReceipt(tx: Transaction, workspaceId: string,
  itemId: string, revision: string, projection: VaultIndexProjection | null, deleted: boolean) {
  if (deleted) {
    await deleteVaultItemIndexRows(tx, workspaceId, [itemId]);
    return;
  }
  await tx.insert(vaultItemIndex).values({ workspaceId, itemId, revision, projection })
    .onConflictDoUpdate({ target: [vaultItemIndex.workspaceId, vaultItemIndex.itemId],
      set: { revision, projection, indexedAt: sql`now()` } });
}

const MAX_CANDIDATES = 500;
const MAX_NEW_BYTES = 128 * 1024 * 1024;
const MAX_RESULT_BYTES = 16 * 1024 * 1024;
const BATCH_SIZE = 32;
type CurrentItem = VaultIndexCandidate & { bytes: Uint8Array };

export async function readIndexedVaultItems(input: {
  workspaceId: string;
  candidates: readonly VaultIndexCandidate[];
  read: (itemId: string) => Promise<CurrentItem | null>;
  current: (itemId: string) => Promise<VaultIndexCandidate | null>;
  signal?: AbortSignal;
  refresh?: boolean;
}): Promise<{ rows: VaultIndexedItem[]; incomplete: boolean }> {
  if (!db) throw new Error("TextText requires DATABASE_URL");
  const database = db;
  const { workspaceId, candidates } = input;
  const rows: VaultIndexedItem[] = [];
  let incomplete = candidates.length > MAX_CANDIDATES;
  let remainingReadBytes = MAX_NEW_BYTES;
  let remainingResultBytes = MAX_RESULT_BYTES;
  const selected = candidates.slice(0, MAX_CANDIDATES);
  for (let start = 0; start < selected.length; start += BATCH_SIZE) {
    input.signal?.throwIfAborted();
    const batch = selected.slice(start, start + BATCH_SIZE);
    const indexed = new Map((await database.select().from(vaultItemIndex).where(and(
      eq(vaultItemIndex.workspaceId, workspaceId),
      inArray(vaultItemIndex.itemId, batch.map(item => item.itemId)),
    ))).map(row => [row.itemId, row]));
    for (const item of batch) {
      input.signal?.throwIfAborted();
      const previous = indexed.get(item.itemId);
      let projection = previous?.projection ?? null;
      if (input.refresh || previous?.revision !== item.revision || (projection && typeof projection.decisionTemplate !== "boolean")) {
        if (remainingReadBytes <= 0) return { rows, incomplete: true };
        const file = await input.read(item.itemId);
        if (file?.revision !== item.revision || file.relativePath !== item.relativePath) { incomplete = true; continue; }
        remainingReadBytes -= file.bytes.length;
        if (remainingReadBytes < 0) return { rows, incomplete: true };
        projection = indexProjection(file.bytes, item.relativePath, item.revision);
        const values = { workspaceId, itemId: item.itemId, revision: item.revision, projection };
        // Comparison with the previously observed cache row prevents a rebuild
        // from trampling a newer receipt delivered while it was opening a pack.
        const insert = database.insert(vaultItemIndex).values(values);
        if (previous) await insert.onConflictDoUpdate({
          target: [vaultItemIndex.workspaceId, vaultItemIndex.itemId],
          set: { revision: item.revision, projection, indexedAt: sql`now()` },
          setWhere: eq(vaultItemIndex.revision, previous.revision),
        });
        else await insert.onConflictDoNothing();
      }
      const current = await input.current(item.itemId);
      if (!projection || current?.revision !== item.revision || current.relativePath !== item.relativePath) {
        incomplete = true;
        continue;
      }
      remainingResultBytes -= Buffer.byteLength(JSON.stringify(projection));
      if (remainingResultBytes < 0) return { rows, incomplete: true };
      rows.push({ ...item, ...projection });
      if (projection.truncated) incomplete = true;
    }
  }
  return { rows, incomplete };
}
