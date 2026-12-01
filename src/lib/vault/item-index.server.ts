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

type RankedHit = { path: string; title: string; snippet: string };
type IndexSources = Parameters<typeof readIndexedVaultItems>[0];

/**
 * Rank only the caller's authorized manifest candidates. The index has no
 * path authority: the input path and revision are rechecked before disclosure.
 */
export async function rankIndexedVaultItems(input: IndexSources & { query: string }): Promise<{
  items: RankedHit[]; truncated: boolean; skippedCount: number;
}> {
  if (!db) throw new Error("TextText requires DATABASE_URL");
  input.signal?.throwIfAborted();
  const candidates = input.candidates.slice(0, MAX_CANDIDATES);
  if (input.query.length > 500) throw new Error("Ranked search accepts queries up to 500 characters.");
  const query = input.query.replaceAll("\0", "");
  if (!candidates.length || !query.trim()) return { items: [], truncated: false, skippedCount: 0 };
  const tupleData = JSON.stringify(candidates.map(({ itemId, revision }) => ({ item_id: itemId, revision })));
  const scope = sql`jsonb_to_recordset(${tupleData}::jsonb) as eligible(item_id text, revision text)`;
  const cold = await db.execute<{ item_id: string }>(sql`
    SELECT eligible.item_id FROM ${scope}
    LEFT JOIN vault_item_index i ON i.workspace_id = ${input.workspaceId}::uuid
      AND i.item_id = eligible.item_id AND i.revision = eligible.revision
    WHERE i.item_id IS NULL
  `);
  if (cold.rows.length) {
    const ids = new Set(cold.rows.map(row => row.item_id));
    await readIndexedVaultItems({ ...input, candidates: candidates.filter(item => ids.has(item.itemId)) });
  }
  input.signal?.throwIfAborted();

  // Match the existing GIN expression exactly. The ranking query returns only
  // the best 101 candidates, and computes snippets after applying that limit.
  const matches = await db.execute<{
    item_id: string | null; revision: string | null; title: string | null; snippet: string | null;
    missing: number; partial: boolean;
  }>(sql`
    WITH eligible AS MATERIALIZED (SELECT * FROM ${scope}),
    terms AS (SELECT plainto_tsquery('simple'::regconfig, ${query}) AS value),
    coverage AS (
      SELECT count(*) FILTER (WHERE i.projection IS NULL)::int AS missing,
        coalesce(bool_or(i.projection ->> 'truncated' = 'true'), false) AS partial
      FROM eligible
      LEFT JOIN vault_item_index i ON i.workspace_id = ${input.workspaceId}::uuid
        AND i.item_id = eligible.item_id AND i.revision = eligible.revision
    ),
    hits AS MATERIALIZED (
      SELECT i.item_id, i.revision, i.projection,
        ts_rank_cd(to_tsvector('simple'::regconfig, coalesce(i.projection ->> 'markdown', '')), terms.value) AS rank
      FROM vault_item_index i
      JOIN eligible ON eligible.item_id = i.item_id AND eligible.revision = i.revision
      CROSS JOIN terms
      WHERE i.workspace_id = ${input.workspaceId}::uuid
        AND to_tsvector('simple'::regconfig, coalesce(i.projection ->> 'markdown', '')) @@ terms.value
      ORDER BY rank DESC, i.item_id COLLATE "C"
      LIMIT 101
    )
    SELECT coverage.*, hits.item_id, hits.revision, left(hits.projection ->> 'title', 300) AS title,
      left(replace(replace(ts_headline('simple'::regconfig, coalesce(hits.projection ->> 'body', ''),
        terms.value, 'MaxWords=30, MinWords=10'), '<b>', ''), '</b>', ''), 240) AS snippet
    FROM coverage CROSS JOIN terms LEFT JOIN hits ON true
    ORDER BY hits.rank DESC, hits.item_id COLLATE "C"
  `);
  const byId = new Map(candidates.map(item => [item.itemId, item]));
  const coverage = matches.rows[0];
  let skippedCount = coverage?.missing ?? 0;
  let truncated = input.candidates.length > candidates.length || matches.rows.length > 100 ||
    skippedCount > 0 || Boolean(coverage?.partial);
  const items: RankedHit[] = [];
  for (const hit of matches.rows) {
    input.signal?.throwIfAborted();
    const candidate = hit.item_id ? byId.get(hit.item_id) : undefined;
    if (!candidate || candidate.revision !== hit.revision) continue;
    const current = await input.current(candidate.itemId);
    if (current?.revision !== candidate.revision || current.relativePath !== candidate.relativePath) {
      truncated = true;
      skippedCount++;
      continue;
    }
    if (items.length < 100) items.push({ path: candidate.relativePath, title: hit.title ?? "", snippet: hit.snippet ?? "" });
  }
  return { items, truncated, skippedCount };
}
