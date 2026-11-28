import pkg from "@next/env";
import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

pkg.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
if (!process.env.DATABASE_URL) throw new Error("Project memory migration requires DATABASE_URL.");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS project_memory_enabled boolean NOT NULL DEFAULT false`;
} finally {
  await sql.close();
}
