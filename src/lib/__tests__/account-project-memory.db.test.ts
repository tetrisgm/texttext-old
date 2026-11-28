import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { getAccountProjectMemory, setAccountProjectMemory } from "@/lib/store";

it.skipIf(process.env.TEXTTEXT_PROJECT_MEMORY_DB_TEST !== "1")("keeps consent per account and audits actual transitions once", async () => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || (url.searchParams.has("host") && !url.searchParams.get("host")?.startsWith("/"))) {
    throw new Error("Use a disposable local database for the project memory test.");
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const ids = [randomUUID(), randomUUID()];
  try {
    await pool.query("insert into users (id) values ($1), ($2)", ids);
    expect(await getAccountProjectMemory(ids[0])).toBe(false);
    await Promise.all([setAccountProjectMemory(ids[0], true), setAccountProjectMemory(ids[0], true)]);
    expect(await getAccountProjectMemory(ids[0])).toBe(true);
    expect(await getAccountProjectMemory(ids[1])).toBe(false);
    await setAccountProjectMemory(ids[0], false);
    expect(await getAccountProjectMemory(ids[0])).toBe(false);
    const audit = await pool.query(
      "select actor_type, target_id, output_summary from action_audit where actor_user_id=$1 and action_name='account.project_memory' order by output_summary",
      [ids[0]],
    );
    expect(audit.rows).toEqual(["disabled", "enabled"].map(output_summary => ({
      actor_type: "human", target_id: ids[0], output_summary,
    })));
  } finally {
    try {
      await pool.query("delete from action_audit where actor_user_id = any($1::uuid[])", [ids]);
      await pool.query("delete from users where id = any($1::uuid[])", [ids]);
    } finally {
      await pool.end();
    }
  }
});
