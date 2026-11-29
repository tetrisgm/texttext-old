import pkg from "@next/env";
import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

pkg.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
if (!process.env.DATABASE_URL) throw new Error("Project memory connection activity requires DATABASE_URL.");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql`CREATE TABLE IF NOT EXISTS project_memory_connection_activity (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connection_id uuid NOT NULL,
    startup_at timestamptz,
    recall_at timestamptz,
    save_at timestamptz,
    PRIMARY KEY (user_id, connection_id)
  )`;
} finally {
  await sql.close();
}
