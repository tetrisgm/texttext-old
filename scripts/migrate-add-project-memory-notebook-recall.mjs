import pkg from "@next/env";
import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

pkg.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
if (!process.env.DATABASE_URL) throw new Error("Notebook recall activity requires DATABASE_URL.");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql`CREATE TABLE IF NOT EXISTS project_memory_notebook_recall (
    workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id varchar(128) NOT NULL,
    recall_at timestamptz NOT NULL,
    PRIMARY KEY (workspace_id, owner_id, folder_id)
  )`;
} finally {
  await sql.close();
}
