import { lstat, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { and, asc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { auditInsertQuery } from "@/lib/audit";
import { purgeWorkspaceBlobs } from "@/lib/blob-purge";
import { db, type Database } from "@/lib/db/client";
import {
  actionAudit, apiTokens, blogs, collaborators, deletedAccounts, deletedAccountWorkspaces,
  oauthAuthorizationCodes, oauthRefreshTokenFamilies, userIdentities, users, vaultGrants, vaultItemIndex,
} from "@/lib/db/schema";
import {
  anonymizeAuditActor, deleteUserRow, deleteWorkspaceRow, findAccountTombstone,
  getAccountDeletionSummary, hashAccountSub, lockAccountSubject,
  purgeUserIdentityRows, purgeWorkspaceContent, type AccountDeletionSummary, type AccountTombstone,
} from "@/lib/store";
import { purgeClosedVaultWorkspace } from "@/lib/vault/server-store";

type DeletionKey = Pick<AccountTombstone, "subHash" | "userId" | "blogId" | "handle">;

async function configuredVaultRoot(): Promise<string | null> {
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root) return null;
  if (!isAbsolute(root)) throw new Error("The hosted vault root must be absolute");
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("The hosted vault root must be a directory");
  return realpath(root);
}

export function accountDeletionPlan() {
  return [
    { step: "close", because: "Fence the account and its workspaces in one transaction before cleanup." },
    { step: "blobs", because: "Remove file data and scoped legacy assets while the recorded addresses are still held." },
    { step: "content", because: "Remove legacy work before its workspace rows because documents and folders reference them." },
    { step: "workspace", because: "Remove workspace metadata, including file grants and search projections." },
    { step: "identity", because: "Remove account-level references before removing the identity they reference." },
    { step: "audit", because: "Detach the leaving user from the retained audit history before removing the user." },
    { step: "finish", because: "Remove the user and mark all of its tombstones complete together." },
  ];
}

/** Close re-enumerates owned workspaces and identities while holding the account
 * lock. The ownership trigger takes the same lock before a workspace can join
 * this set. OAuth issuance serializes on the account; rotation on the family. */
export async function closeAccount(summary: AccountDeletionSummary): Promise<DeletionKey> {
  if (!db) throw new Error("Account deletion requires DATABASE_URL");
  return db.transaction(async tx => {
    const [owner] = await tx.select().from(users).where(eq(users.id, summary.userId)).for("no key update");
    if (!owner || owner.deletedAt) {
      const tombstone = await findAccountTombstone(summary.sub, tx);
      if (tombstone?.userId !== summary.userId) throw new Error("Account is unavailable");
      return tombstone;
    }
    const { deletion, workspaceCount } = await fenceAccount(tx, owner, hashAccountSub(summary.sub));
    await auditInsertQuery({
      actorUserId: summary.userId, actorType: "human", actionName: "delete_account",
      targetType: "workspace", targetId: deletion.blogId,
      inputSummary: `workspaces=${workspaceCount} documents=${summary.documents} published=${summary.publishedDocuments} collaborators=${summary.collaborators} tokens=${summary.apiTokens}`,
    }, tx);
    return deletion;
  });
}

async function fenceAccount(
  tx: Database,
  owner: typeof users.$inferSelect,
  expectedSubjectHash: string,
  legacy?: DeletionKey,
) {
  const now = new Date();
  const vaultRoot = await configuredVaultRoot();
  const identities = await tx.select({ sub: userIdentities.subject }).from(userIdentities)
    .where(eq(userIdentities.userId, owner.id)).orderBy(asc(userIdentities.createdAt));
  const subject = owner.appleSub ?? identities[0]?.sub;
  if (!subject || hashAccountSub(subject) !== expectedSubjectHash) throw new Error("Account identity changed");
  const workspaces = await tx.select({ workspaceId: blogs.id, handle: blogs.handle }).from(blogs)
    .where(eq(blogs.ownerId, owner.id)).orderBy(asc(blogs.createdAt), asc(blogs.id)).for("no key update");
  if (!vaultRoot) {
    const fileHistory = await tx.execute<{ exists: boolean }>(sql`
      select exists (select 1 from ${blogs}
        where ${blogs.ownerId} = ${owner.id} and (
          exists (select 1 from ${vaultItemIndex} where ${vaultItemIndex.workspaceId} = ${blogs.id}) or
          exists (select 1 from ${actionAudit} where ${actionAudit.targetId} = ${blogs.id}::text
            and ${actionAudit.actionName} = 'provision_file_workspace_v1_complete')
        ))`);
    if (fileHistory.rows[0]?.exists) throw new Error("The hosted vault root is unavailable");
  }
  const primary = legacy ?? { blogId: workspaces[0]?.workspaceId ?? null, handle: workspaces[0]?.handle ?? null };
  await tx.update(users).set({ deletedAt: now }).where(eq(users.id, owner.id));
  await tx.update(blogs).set({ deletedAt: now }).where(and(eq(blogs.ownerId, owner.id), isNull(blogs.deletedAt)));
  await tx.update(oauthAuthorizationCodes).set({ consumedAt: now })
    .where(and(eq(oauthAuthorizationCodes.userId, owner.id), isNull(oauthAuthorizationCodes.consumedAt)));
  await tx.update(oauthRefreshTokenFamilies).set({ revokedAt: now })
    .where(and(eq(oauthRefreshTokenFamilies.userId, owner.id), isNull(oauthRefreshTokenFamilies.revokedAt)));
  await tx.update(apiTokens).set({ revokedAt: now }).where(and(eq(apiTokens.userId, owner.id), isNull(apiTokens.revokedAt)));
  // Revoke incoming grants too. Some legacy authorization paths can match
  // an unbound invitation by the session's address.
  const { email } = owner;
  await tx.update(collaborators).set({ revokedAt: now }).where(and(isNull(collaborators.revokedAt), or(
    eq(collaborators.userId, owner.id),
    email ? and(isNull(collaborators.userId), sql`lower(${collaborators.invitedEmail}) = lower(${email})`) : undefined,
  )));
  await tx.update(vaultGrants).set({ revokedAt: now }).where(and(isNull(vaultGrants.revokedAt), or(
    eq(vaultGrants.userId, owner.id),
    email ? and(isNull(vaultGrants.userId), sql`lower(${vaultGrants.invitedEmail}) = lower(${email})`) : undefined,
  )));
  if (legacy?.blogId && legacy.handle && !workspaces.some(workspace => workspace.workspaceId === legacy.blogId)) {
    // A legacy run may already have removed the primary workspace row.
    // Keep its recorded UUID only if the old handle and ID remain unclaimed.
    const [claimed] = await tx.select({ id: blogs.id }).from(blogs)
      .where(or(eq(blogs.id, legacy.blogId), eq(blogs.handle, legacy.handle))).limit(1);
    if (claimed) throw new Error("The legacy deletion workspace has been reassigned");
    workspaces.push({ workspaceId: legacy.blogId, handle: legacy.handle });
  }
  if (workspaces.length) {
    await tx.insert(deletedAccountWorkspaces).values(workspaces.map(workspace => ({
      ...workspace, userId: owner.id, vaultRoot,
    })));
  }
  const subjects = new Set([subject, ...identities.map(identity => identity.sub)]);
  const deletion = {
    subHash: hashAccountSub(subject), userId: owner.id,
    blogId: primary.blogId, handle: primary.handle,
  };
  for (const identity of subjects) {
    const subHash = hashAccountSub(identity);
    await tx.insert(deletedAccounts).values({
      subHash, userId: owner.id, requestedAt: now,
      blogId: identity === subject ? deletion.blogId : null,
      username: identity === subject ? owner.username : null,
      handle: identity === subject ? deletion.handle : null,
    }).onConflictDoUpdate({
      target: deletedAccounts.subHash,
      set: { userId: owner.id, requestedAt: sql`case when ${deletedAccounts.userId} = ${owner.id}
          and ${deletedAccounts.completedAt} is null then ${deletedAccounts.requestedAt} else excluded.requested_at end`,
        completedAt: null, reopenedAt: null,
        username: identity === subject ? sql`coalesce(${deletedAccounts.username}, ${owner.username})` : null,
        blogId: identity === subject ? deletion.blogId : null,
        handle: identity === subject ? sql`coalesce(${deletedAccounts.handle}, ${deletion.handle})` : null },
      setWhere: or(isNotNull(deletedAccounts.reopenedAt),
        and(eq(deletedAccounts.userId, owner.id), isNull(deletedAccounts.completedAt))),
    });
    const recorded = await findAccountTombstone(identity, tx);
    if (recorded?.userId !== owner.id) throw new Error("Account identity is already closed");
  }
  return { deletion, workspaceCount: workspaces.length };
}

/** Upgrade an older pending deletion before attempting any physical cleanup.
 * Its existing owner and primary subject authorize a fresh inventory. */
async function upgradePendingLegacyDeletion(database: Database, deletion: DeletionKey, userId: string) {
  await database.transaction(async tx => {
    const [owner] = await tx.select().from(users).where(eq(users.id, userId)).for("no key update");
    if (!owner || owner.deletedAt) return;
    const [legacy] = await tx.select({
      subHash: deletedAccounts.subHash, userId: deletedAccounts.userId,
      blogId: deletedAccounts.blogId, handle: deletedAccounts.handle,
    }).from(deletedAccounts).where(and(
      eq(deletedAccounts.subHash, deletion.subHash),
      eq(deletedAccounts.userId, userId),
      isNull(deletedAccounts.completedAt),
    )).limit(1);
    if (!legacy) return;
    await fenceAccount(tx, owner, legacy.subHash, legacy);
  });
}

/** Files are removed before the SQL purge commits. A failed wipe rolls back
 * cleanup, so the committed fence and exact target list remain retryable. */
export async function purgeAccount(deletion: DeletionKey): Promise<boolean> {
  if (!db) throw new Error("Account deletion requires DATABASE_URL");
  const userId = deletion.userId;
  if (!userId) {
    await db.update(deletedAccounts).set({ completedAt: new Date() })
      .where(and(eq(deletedAccounts.subHash, deletion.subHash), isNull(deletedAccounts.completedAt)));
    return true;
  }
  await upgradePendingLegacyDeletion(db, deletion, userId);
  return db.transaction(async tx => {
    const lock = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${userId}, 451302)) as acquired`);
    if (!lock.rows[0]?.acquired) return false;
    const pending = await tx.select({ subHash: deletedAccounts.subHash }).from(deletedAccounts)
      .where(and(eq(deletedAccounts.userId, userId), isNull(deletedAccounts.completedAt)))
      .orderBy(asc(deletedAccounts.subHash));
    if (!pending.length) return true;
    for (const { subHash } of pending) await lockAccountSubject(tx, subHash);

    const targets = await tx.select().from(deletedAccountWorkspaces)
      .where(eq(deletedAccountWorkspaces.userId, userId)).orderBy(asc(deletedAccountWorkspaces.workspaceId));
    const vaultRoot = targets.some(target => target.vaultRoot) ? await configuredVaultRoot() : null;
    for (const target of targets) {
      const rows = await tx.select({ id: blogs.id, ownerId: blogs.ownerId, deletedAt: blogs.deletedAt })
        .from(blogs).where(or(eq(blogs.id, target.workspaceId), eq(blogs.handle, target.handle))).for("no key update");
      if (rows.some(row => row.id !== target.workspaceId || row.ownerId !== userId || !row.deletedAt)) {
        throw new Error("Deletion workspace no longer matches its closed owner");
      }
      if (target.vaultRoot) {
        if (vaultRoot !== target.vaultRoot) throw new Error("The recorded hosted vault root changed");
        await purgeClosedVaultWorkspace(target.vaultRoot, target.workspaceId);
      }
      await purgeWorkspaceBlobs(target.handle);
      await purgeWorkspaceContent(target.workspaceId, tx);
      await deleteWorkspaceRow(target.workspaceId, userId, tx);
    }
    await purgeUserIdentityRows(userId, tx);
    await anonymizeAuditActor(userId, tx);
    await deleteUserRow(userId, tx);
    await tx.update(deletedAccountWorkspaces).set({ vaultRoot: null }).where(eq(deletedAccountWorkspaces.userId, userId));
    await tx.update(deletedAccounts).set({ completedAt: new Date() })
      .where(and(eq(deletedAccounts.userId, userId), isNull(deletedAccounts.completedAt)));
    return true;
  });
}

export async function executeAccountDeletion(summary: AccountDeletionSummary): Promise<{ closed: true; complete: boolean }> {
  const deletion = await closeAccount(summary);
  try {
    return { closed: true, complete: await purgeAccount(deletion) };
  } catch (error) {
    console.error("Account purge remains pending", error instanceof Error ? error.name : "Unknown error");
    return { closed: true, complete: false };
  }
}

export async function resumeAccountDeletion(sub: string): Promise<boolean> {
  if (!db) return false;
  const tombstone = await findAccountTombstone(sub);
  if (!tombstone || tombstone.completedAt) return true;
  try {
    return await purgeAccount(tombstone);
  } catch (error) {
    console.error("Account purge remains pending", error instanceof Error ? error.name : "Unknown error");
    return false;
  }
}

export { getAccountDeletionSummary };
