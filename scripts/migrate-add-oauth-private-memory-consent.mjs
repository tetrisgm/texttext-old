import pkg from "@next/env";
import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

pkg.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
if (!process.env.DATABASE_URL) throw new Error("OAuth private memory migration requires DATABASE_URL.");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS project_memory_revision integer NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE connector_oauth_authorization_codes ADD COLUMN IF NOT EXISTS private_memory_revision integer`;
} finally {
  await sql.close();
}
