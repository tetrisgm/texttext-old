import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql`
    CREATE TABLE IF NOT EXISTS vault_personal_read (
      workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      PRIMARY KEY (workspace_id, user_id, item_id)
    )
  `;
} finally {
  await sql.close();
}
