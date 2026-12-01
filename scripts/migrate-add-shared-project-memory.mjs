import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql`CREATE TABLE IF NOT EXISTS shared_project_memory_folders (
    workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
    folder_id text NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    PRIMARY KEY (workspace_id, folder_id)
  )`;
  await sql`CREATE TABLE IF NOT EXISTS shared_project_memory_preferences (
    workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
    folder_id text NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    grant_fence text NOT NULL,
    mode text NOT NULL DEFAULT 'off',
    PRIMARY KEY (workspace_id, folder_id, user_id),
    CONSTRAINT shared_project_memory_preferences_mode_check CHECK (mode IN ('off','recall','recall_save'))
  )`;
  await sql`CREATE TABLE IF NOT EXISTS shared_project_memory_connections (
    workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
    folder_id text NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connection_id uuid NOT NULL,
    grant_fence text NOT NULL,
    mode text NOT NULL DEFAULT 'off',
    PRIMARY KEY (workspace_id, folder_id, user_id, connection_id),
    CONSTRAINT shared_project_memory_connections_mode_check CHECK (mode IN ('off','recall','recall_save'))
  )`;
} finally {
  await sql.close();
}
