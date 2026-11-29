#!/usr/bin/env node

import pkg from "@next/env";
import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

pkg.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
if (!process.env.DATABASE_URL) {
  console.log("DATABASE_URL is not configured; skipping notebook instructions migration.");
  process.exit(0);
}

const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql.query(`
    CREATE TABLE IF NOT EXISTS notebook_instructions (
      workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
      owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      folder_key text NOT NULL,
      text text,
      revision uuid NOT NULL DEFAULT gen_random_uuid(),
      PRIMARY KEY (workspace_id, owner_id, folder_key),
      CONSTRAINT notebook_instructions_folder_key_check
        CHECK (folder_key = '' OR folder_key ~ '^[0-9a-f]{64}$'),
      CONSTRAINT notebook_instructions_text_check
        CHECK (text IS NULL OR char_length(text) BETWEEN 1 AND 4000)
    )
  `);
  await sql.query(`
    CREATE TABLE IF NOT EXISTS notebook_memory_preferences (
      workspace_id uuid NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
      owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      folder_key text NOT NULL,
      paused boolean NOT NULL,
      revision uuid NOT NULL DEFAULT gen_random_uuid(),
      PRIMARY KEY (workspace_id, owner_id, folder_key),
      CONSTRAINT notebook_memory_preferences_folder_key_check CHECK (folder_key ~ '^[0-9a-f]{64}$')
    )
  `);
} finally {
  await sql.close();
}
console.log("Notebook instructions and memory preferences are ready.");
