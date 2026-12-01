import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import {
  exchangeOAuthAuthorizationCode,
  issueOAuthAuthorizationCode,
  pkceS256Challenge,
  type OAuthClient,
} from "@/lib/oauth";
import { getAccountProjectMemory, setAccountProjectMemory } from "@/lib/store";

it.skipIf(process.env.TEXTTEXT_PROJECT_MEMORY_DB_TEST !== "1")(
  "activates private memory only in a successful and current OAuth token transaction",
  async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        (url.searchParams.has("host") && !url.searchParams.get("host")?.startsWith("/"))) {
      throw new Error("Use a disposable local database for the project memory test.");
    }
    const pool = new Pool({ connectionString: url.href });
    const userId = randomUUID();
    const otherId = randomUUID();
    const clients: OAuthClient[] = [
      { clientId: "fixture-client", name: "Fixture", redirectUris: ["https://connector.example/callback"] },
    ];
    const codeVerifier = "v".repeat(43);
    const common = { userId, clientId: clients[0].clientId,
      redirectUri: clients[0].redirectUris[0], resource: "https://texttext.example/api/mcp" };
    const issue = (consent = false) => issueOAuthAuthorizationCode({
      ...common, codeChallenge: pkceS256Challenge(codeVerifier), scope: "sync",
      ...(consent ? { enablePrivateMemory: true } : {}),
    });
    const exchange = (code: string, verifier = codeVerifier) => exchangeOAuthAuthorizationCode({
      ...common, code, codeVerifier: verifier,
    }, { clients });
    const preference = () => getAccountProjectMemory(userId);
    const events = async () => (await pool.query(
      "select output_summary from action_audit where actor_user_id=$1 and action_name='account.project_memory' order by created_at",
      [userId],
    )).rows.map(row => row.output_summary);

    try {
      await pool.query("insert into users (id) values ($1), ($2)", [userId, otherId]);
      await pool.query("insert into blogs (handle, name, owner_id) values ($1::uuid::text, 'OAuth consent fixture', $1::uuid)",
        [userId]);
      await exchange((await issue()).code);
      expect(await preference()).toBe(false);
      const invalid = await issue(true);
      expect(await preference()).toBe(false);
      await expect(exchange(invalid.code, "z".repeat(43))).rejects.toMatchObject({ code: "invalid_grant" });
      expect(await preference()).toBe(false);

      const failed = await issue(true);
      await pool.query("update blogs set deleted_at=now() where owner_id=$1", [userId]);
      await expect(exchange(failed.code)).rejects.toMatchObject({ code: "invalid_grant" });
      expect(await preference()).toBe(false);
      expect(await events()).toEqual([]);
      await pool.query("update blogs set deleted_at=null where owner_id=$1", [userId]);

      const stale = await issue(true);
      await setAccountProjectMemory(userId, true);
      await setAccountProjectMemory(userId, false);
      await exchange(stale.code);
      expect(await preference()).toBe(false);
      expect(await events()).toEqual(["enabled", "disabled"]);

      const accepted = await issue(true);
      expect(await preference()).toBe(false);
      await exchange(accepted.code);
      expect(await preference()).toBe(true);
      expect(await getAccountProjectMemory(otherId)).toBe(false);
      await expect(exchange(accepted.code)).rejects.toMatchObject({ code: "invalid_grant" });
      expect(await events()).toEqual(["enabled", "disabled", "enabled"]);
    } finally {
      try {
        await pool.query("delete from action_audit where actor_user_id = $1", [userId]);
        await pool.query("delete from connector_oauth_refresh_token_families where user_id = $1", [userId]);
        await pool.query("delete from api_tokens where user_id = $1", [userId]);
        await pool.query("delete from blogs where owner_id = $1", [userId]);
        await pool.query("delete from users where id = any($1::uuid[])", [[userId, otherId]]);
      } finally {
        await pool.end();
      }
    }
  },
);
