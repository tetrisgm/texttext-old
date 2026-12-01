import pkg from "@next/env";
import { connectMigrationDatabase } from "./lib/postgres-migration.mjs";

pkg.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
if (!process.env.DATABASE_URL) throw new Error("Account deletion migration requires DATABASE_URL.");
const sql = await connectMigrationDatabase(process.env.DATABASE_URL);
try {
  await sql.query(`
    BEGIN;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamp;
    ALTER TABLE deleted_accounts ADD COLUMN IF NOT EXISTS reopened_at timestamp;
    CREATE INDEX IF NOT EXISTS deleted_accounts_user_idx ON deleted_accounts (user_id);
    CREATE TABLE IF NOT EXISTS deleted_account_workspaces (
      workspace_id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      handle text NOT NULL,
      vault_root text
    );
    CREATE INDEX IF NOT EXISTS deleted_account_workspaces_user_idx ON deleted_account_workspaces (user_id);
    CREATE INDEX IF NOT EXISTS deleted_account_workspaces_handle_idx ON deleted_account_workspaces (handle);
    CREATE OR REPLACE FUNCTION texttext_require_live_workspace_owner() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.owner_id IS NOT NULL THEN
        PERFORM id FROM users WHERE id = NEW.owner_id AND deleted_at IS NULL FOR NO KEY UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Workspace owner is unavailable' USING ERRCODE = '23503';
        END IF;
      END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE TRIGGER blogs_live_owner BEFORE INSERT OR UPDATE OF owner_id ON blogs
      FOR EACH ROW EXECUTE FUNCTION texttext_require_live_workspace_owner();
    COMMIT;
  `);
} finally {
  await sql.close();
}
