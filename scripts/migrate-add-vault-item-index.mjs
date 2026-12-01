import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql`CREATE TABLE IF NOT EXISTS vault_item_index (
    workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
    item_id text NOT NULL,
    revision text NOT NULL,
    projection jsonb,
    indexed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, item_id)
  )`;
  await sql`CREATE INDEX IF NOT EXISTS vault_item_index_search_idx
    ON vault_item_index USING gin (to_tsvector('simple', coalesce(projection ->> 'markdown', '')))`;
} finally {
  await sql.close();
}
