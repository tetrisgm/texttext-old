import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { generateApiToken, hashApiToken, listApiTokens, resolveApiToken, revokeApiToken } from "@/lib/api-tokens";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { actionAudit, apiTokens, oauthAccessTokens, oauthRefreshTokenFamilies, users } from "@/lib/db/schema";
import { recordProjectMemoryConnectionActivity } from "./project-memory-connection-activity";

it.skipIf(process.env.TEXTTEXT_PROJECT_MEMORY_DB_TEST !== "1")("retains receipts for the authorized owner across OAuth token rotation", async () => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !db) throw new Error("Use disposable local Postgres.");
  const [owner, other, direct, first, second, family] = Array.from({ length: 6 }, () => randomUUID());
  const expiry = new Date("2099-01-01Z");
  const idle = new Date("2098-01-01Z");
  const bearer = generateApiToken();
  await db.insert(users).values([{ id: owner, appleSub: owner, projectMemoryEnabled: true }, { id: other }]);
  try {
    await db.insert(apiTokens).values([
      { id: direct, userId: owner, name: "Direct", tokenHash: direct, scopes: "read", expiresAt: new Date("2020-01-01Z") },
      { id: first, userId: owner, name: "OAuth", tokenHash: first, createdAt: new Date("2020-01-01Z") },
    ]);
    await db.insert(oauthRefreshTokenFamilies).values({
      id: family, userId: owner, clientId: "test", scope: "sync", resource: "https://texttext.app/api/mcp",
      absoluteExpiresAt: expiry, inactivityExpiresAt: idle,
    });
    const registerAccess = (apiTokenId: string) => db!.insert(oauthAccessTokens).values({ apiTokenId, refreshTokenFamilyId: family });
    await registerAccess(first);
    await Promise.all([
      recordProjectMemoryConnectionActivity(owner, family, "startupAt"),
      recordProjectMemoryConnectionActivity(owner, family, "saveAt"),
      recordProjectMemoryConnectionActivity(owner, direct, "recallAt"),
    ]);
    const original = (await listApiTokens(owner)).find(token => token.id === first)?.projectMemory;
    expect(original).toMatchObject({ enabled: true, startupAt: expect.any(String), saveAt: expect.any(String), recallAt: null });

    await db.insert(apiTokens).values({ id: second, userId: owner, name: "OAuth", tokenHash: hashApiToken(bearer),
      expiresAt: new Date("2020-02-01Z"), createdAt: new Date("2020-02-01Z") });
    await registerAccess(second);
    const listed = await listApiTokens(owner);
    expect(listed).toHaveLength(2);
    expect(listed.find(token => token.id === second)).toMatchObject({ authorizationExpired: false, authorizationExpiresAt: idle.toISOString(), projectMemory: original });
    expect(listed.find(token => token.id === direct)).toMatchObject({ authorizationExpired: true,
      projectMemory: { enabled: true, startupAt: null, saveAt: null, recallAt: expect.any(String) } });
    expect(await listApiTokens(other)).toEqual([]);
    await db.update(oauthRefreshTokenFamilies).set({ absoluteExpiresAt: new Date("2020-03-01Z") }).where(eq(oauthRefreshTokenFamilies.id, family));
    expect((await listApiTokens(owner)).find(token => token.id === second)?.authorizationExpired).toBe(true);
    await db.update(apiTokens).set({ expiresAt: expiry }).where(eq(apiTokens.id, second));
    expect(await resolveApiToken(`Bearer ${bearer}`)).toMatchObject({ id: second });
    expect((await listApiTokens(owner)).find(token => token.id === second)).toMatchObject({
      authorizationExpired: false, authorizationExpiresAt: expiry.toISOString(),
    });
    await db.update(users).set({ projectMemoryEnabled: false }).where(eq(users.id, owner));
    expect((await listApiTokens(owner)).find(token => token.id === second)?.projectMemory?.enabled).toBe(false);
    expect(await revokeApiToken(owner, second)).toBe(true);
    expect((await listApiTokens(owner)).map(token => token.id)).toEqual([direct]);
  } finally {
    try {
      await db.delete(actionAudit).where(eq(actionAudit.actorUserId, owner));
      await db.delete(apiTokens).where(eq(apiTokens.userId, owner));
      await db.delete(users).where(inArray(users.id, [owner, other]));
    } finally {
      await closeDatabaseConnections();
    }
  }
});
