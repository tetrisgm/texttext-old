import { sharedProjectMemoryAvailable } from "./vault/shared-memory-feature";
// Bearer tokens for the machine surface (sync API and hosted MCP). This is
// the one module that touches the api_tokens table. Only the SHA-256 hash of a
// token is stored; the raw "wsk_..." secret is returned once at creation and
// verified by exact hash lookup in SQL, so no secret is ever string-compared in
// application code.

import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { auditInsertQuery, type AuditEntry } from "./audit";
import { sql } from "drizzle-orm";
import { db } from "./db/client";
import { apiTokens, oauthAccessTokens, oauthRefreshTokenFamilies, projectMemoryConnectionActivity, users } from "./db/schema";
import {
  API_TOKEN_KINDS,
  type ApiTokenKind,
} from "./api-token-kinds";

export { API_TOKEN_KINDS, apiTokenKindLabel } from "./api-token-kinds";
export type { ApiTokenKind } from "./api-token-kinds";

/** "wsk_" + 43 base64url chars (32 random bytes, unpadded). */
const API_TOKEN_RE = /^wsk_[A-Za-z0-9_-]{43}$/;

// last_used_at is display-grade ("used 2 hours ago"), so it is written at most
// once per hour instead of on every sync request.
const LAST_USED_TOUCH_MS = 60 * 60 * 1000;

export type ApiTokenIdentity = {
  id: string;
  oauthFamilyId?: string;
  userId: string;
  /** user-visible connection name supplied when the capability is created */
  name: string;
  kind: ApiTokenKind;
  /** the owning user's Apple sub, the key getOwnedBlog resolves blogs by */
  sub: string;
  /** space-separated scopes, e.g. "sync" */
  scopes: string;
  /** null for non-expiring manually-created tokens */
  expiresAt: Date | null;
  audience: string | null;
};

export type ApiTokenSummary = {
  id: string;
  name: string;
  kind: ApiTokenKind;
  createdAt: string;
  lastUsedAt: string | null;
  scopes?: string;
  expiresAt?: string | null;
  authorizationExpiresAt?: string;
  authorizationExpired?: boolean;
  projectScopeConnectionId?: string;
  projectMemory?: {
    enabled: boolean;
    startupAt: string | null;
    recallAt: string | null;
    saveAt: string | null;
  };
};

function mapToken(row: typeof apiTokens.$inferSelect): ApiTokenSummary {
  return {
    id: row.id,
    name: row.name,
    kind: normalizeTokenKind(row.kind),
    scopes: row.scopes,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  };
}

function normalizeTokenKind(value: string | null | undefined): ApiTokenKind {
  return (API_TOKEN_KINDS as readonly string[]).includes(value ?? "")
    ? (value as ApiTokenKind)
    : "manual";
}

export function generateApiToken(): string {
  return `wsk_${randomBytes(32).toString("base64url")}`;
}

export function hashApiToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/**
 * The token from an Authorization header, or null unless it is a well-formed
 * "Bearer wsk_..." (scheme case-insensitive per RFC 9110, exactly one token).
 */
export function parseBearerApiToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  return API_TOKEN_RE.test(match[1]) ? match[1] : null;
}

/** Mint a token for a user. The raw secret is returned here and never again. */
export async function createApiToken(
  userId: string,
  name: string,
  options: {
    kind?: ApiTokenKind;
    scopes?: string;
    audience?: string;
    expiresAt?: Date;
    audit?: AuditEntry;
  } = {},
): Promise<{ raw: string; record: ApiTokenSummary }> {
  if (!db) throw new Error("createApiToken requires DATABASE_URL");
  const raw = generateApiToken();
  const insert = (executor: NonNullable<typeof db>) => executor
    .insert(apiTokens)
    .values({
      userId,
      name,
      kind: options.kind ?? "manual",
      tokenHash: hashApiToken(raw),
      scopes: options.scopes,
      audience: options.audience,
      expiresAt: options.expiresAt,
    })
    .returning();
  const audit = options.audit ?? { actorUserId: userId, actorType: "human" as const,
    actionName: "token.create", targetType: "workspace" as const, inputSummary: name };
  const inserted = await db.transaction(async tx => {
    const [owner] = await tx.select({ id: users.id }).from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt))).for("no key update");
    if (!owner) throw new Error("Account is unavailable");
    const tokens = await insert(tx);
    await auditInsertQuery(audit, tx);
    return tokens;
  });
  if (!inserted[0]) throw new Error("failed to create the token");
  return { raw, record: mapToken(inserted[0]) };
}

export async function listApiTokens(userId: string): Promise<ApiTokenSummary[]> {
  if (!db) return [];
  const rows = await db
    .select({ token: apiTokens, family: oauthRefreshTokenFamilies, memory: projectMemoryConnectionActivity, memoryEnabled: users.projectMemoryEnabled })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .leftJoin(oauthAccessTokens, eq(oauthAccessTokens.apiTokenId, apiTokens.id))
    .leftJoin(oauthRefreshTokenFamilies, eq(oauthRefreshTokenFamilies.id, oauthAccessTokens.refreshTokenFamilyId))
    .leftJoin(projectMemoryConnectionActivity, and(
      eq(projectMemoryConnectionActivity.userId, apiTokens.userId),
      eq(projectMemoryConnectionActivity.connectionId, sql`coalesce(${oauthRefreshTokenFamilies.id}, ${apiTokens.id})`),
    ))
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), isNull(oauthRefreshTokenFamilies.revokedAt)))
    .orderBy(desc(apiTokens.createdAt));
  const families = new Set<string>();
  const now = Date.now();
  return rows.flatMap(({ token, family, memory, memoryEnabled }) => {
    if (family) {
      if (families.has(family.id)) return [];
      families.add(family.id);
    }
    // An OAuth client can use its current bearer until that bearer expires,
    // even when its refresh grant has reached a deadline.
    const expiresAt = family ? new Date(Math.max(
      Math.min(family.absoluteExpiresAt.getTime(), family.inactivityExpiresAt.getTime()),
      token.expiresAt?.getTime() ?? 0,
    )) : token.expiresAt;
    return [{
      ...mapToken(token),
      authorizationExpired: expiresAt !== null && expiresAt.getTime() <= now,
      ...(family && expiresAt && { authorizationExpiresAt: expiresAt.toISOString() }),
      ...(family && sharedProjectMemoryAvailable() && { projectScopeConnectionId: family.id }),
      projectMemory: {
        enabled: memoryEnabled,
        startupAt: memory?.startupAt?.toISOString() ?? null,
        recallAt: memory?.recallAt?.toISOString() ?? null,
        saveAt: memory?.saveAt?.toISOString() ?? null,
      },
    }];
  });
}

/** Revoke one manual token or the complete OAuth grant it belongs to. */
export async function revokeApiToken(
  userId: string,
  id: string,
  audit?: AuditEntry,
): Promise<boolean> {
  if (!db) throw new Error("revokeApiToken requires DATABASE_URL");
  const entry: AuditEntry = audit ?? { actorUserId: userId, actorType: "human" as const,
    actionName: "token.revoke", targetType: "workspace" as const, inputSummary: id };
  return db.transaction(async (transaction) => {
    const family = await transaction.execute<{ family_id: string }>(sql`
      SELECT access.refresh_token_family_id AS family_id
      FROM ${oauthAccessTokens} AS access
      INNER JOIN ${apiTokens} AS token ON token.id = access.api_token_id
      WHERE access.api_token_id = ${id}::uuid AND token.user_id = ${userId}::uuid
    `);
    const familyId = family.rows[0]?.family_id;
    let changed = false;
    if (familyId) {
      // Refresh rotation locks the family before touching access tokens. Lock
      // in the same order, then revoke every token, including a rotation that
      // completed while this transaction waited. An older token id still
      // identifies the grant after rotation.
      const locked = await transaction.execute(sql`
        SELECT id FROM ${oauthRefreshTokenFamilies}
        WHERE id = ${familyId}::uuid AND user_id = ${userId}::uuid
        FOR UPDATE
      `);
      if (locked.rows.length === 0) return false;
      const revokedFamily = await transaction.execute(sql`
        UPDATE ${oauthRefreshTokenFamilies}
        SET revoked_at = now()
        WHERE id = ${familyId}::uuid AND user_id = ${userId}::uuid
          AND revoked_at IS NULL
        RETURNING id
      `);
      const revokedAccess = await transaction.execute(sql`
        UPDATE ${apiTokens} SET revoked_at = now()
        WHERE user_id = ${userId}::uuid AND revoked_at IS NULL
          AND id IN (SELECT api_token_id FROM ${oauthAccessTokens}
                     WHERE refresh_token_family_id = ${familyId}::uuid)
        RETURNING id
      `);
      changed = revokedFamily.rows.length > 0 || revokedAccess.rows.length > 0;
    } else {
      const revokedManual = await transaction.execute(sql`
        UPDATE ${apiTokens} SET revoked_at = now()
        WHERE id = ${id}::uuid AND user_id = ${userId}::uuid
          AND revoked_at IS NULL
        RETURNING id
      `);
      changed = revokedManual.rows.length > 0;
    }
    if (!changed) return false;
    await auditInsertQuery(entry, transaction);
    return true;
  });
}

/**
 * The identity behind an Authorization header, or null when the header is
 * missing/malformed, the token is unknown or revoked, or there is no database.
 */
export async function resolveApiToken(
  header: string | null,
  expectedAudience?: string,
): Promise<ApiTokenIdentity | null> {
  const token = parseBearerApiToken(header);
  if (!token || !db) return null;
  const now = new Date();

  const rows = await db
    .select({
      id: apiTokens.id,
      oauthFamilyId: oauthAccessTokens.refreshTokenFamilyId,
      userId: apiTokens.userId,
      name: apiTokens.name,
      kind: apiTokens.kind,
      scopes: apiTokens.scopes,
      audience: apiTokens.audience,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
      sub: users.appleSub,
    })
    .from(apiTokens)
    .leftJoin(oauthAccessTokens, eq(oauthAccessTokens.apiTokenId, apiTokens.id))
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(
      and(
        eq(apiTokens.tokenHash, hashApiToken(token)),
        isNull(users.deletedAt),
        isNull(apiTokens.revokedAt),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row || !row.sub) return null;
  // Audience-bound OAuth credentials work only at their exact MCP resource.
  // Null preserves the long-standing manual token behavior.
  if (row.audience && row.audience !== expectedAudience) return null;

  if (
    !row.lastUsedAt ||
    Date.now() - row.lastUsedAt.getTime() > LAST_USED_TOUCH_MS
  ) {
    try {
      await db
        .update(apiTokens)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiTokens.id, row.id));
    } catch {
      // last_used_at is display-grade; a failed touch never fails the request.
    }
  }

  return {
    id: row.id,
    ...(row.oauthFamilyId && { oauthFamilyId: row.oauthFamilyId }),
    userId: row.userId,
    name: row.name,
    kind: normalizeTokenKind(row.kind),
    sub: row.sub,
    scopes: row.scopes,
    expiresAt: row.expiresAt,
    audience: row.audience,
  };
}
