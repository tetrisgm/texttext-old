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
  getAccountDeletionSummary, hashAccountSub, listWorkspaceAssetUrls, lockAccountSubject,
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
    const vaultRoot = await configuredVaultRoot();
    const identities = await tx.select({ sub: userIdentities.subject }).from(userIdentities)
      .where(eq(userIdentities.userId, owner.id)).orderBy(asc(userIdentities.createdAt));
    const subject = owner.appleSub ?? identities[0]?.sub;
    if (!subject || subject !== summary.sub) throw new Error("Account identity changed");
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
    const now = new Date();
    const primary = workspaces[0];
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
    if (workspaces.length) {
      await tx.insert(deletedAccountWorkspaces).values(workspaces.map(workspace => ({
        ...workspace, userId: owner.id, vaultRoot,
      })));
    }
    const subjects = new Set([subject, ...identities.map(identity => identity.sub)]);
    const deletion = {
      subHash: hashAccountSub(subject), userId: owner.id,
      blogId: primary?.workspaceId ?? null, handle: primary?.handle ?? null,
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
        set: { userId: owner.id, requestedAt: now, completedAt: null, reopenedAt: null,
          username: identity === subject ? sql`coalesce(${deletedAccounts.username}, ${owner.username})` : null,
          blogId: identity === subject ? deletion.blogId : null,
          handle: identity === subject ? sql`coalesce(${deletedAccounts.handle}, ${deletion.handle})` : null },
        setWhere: isNotNull(deletedAccounts.reopenedAt),
      });
      const recorded = await findAccountTombstone(identity, tx);
      if (recorded?.userId !== owner.id) throw new Error("Account identity is already closed");
    }
    await auditInsertQuery({
      actorUserId: summary.userId, actorType: "human", actionName: "delete_account",
      targetType: "workspace", targetId: deletion.blogId,
      inputSummary: `workspaces=${workspaces.length} documents=${summary.documents} published=${summary.publishedDocuments} collaborators=${summary.collaborators} tokens=${summary.apiTokens}`,
    }, tx);
    return deletion;
  });
}

async function recordedWorkspaces(tx: Database, deletion: DeletionKey, userId: string) {
  const targets = await tx.select().from(deletedAccountWorkspaces).where(eq(deletedAccountWorkspaces.userId, userId))
    .orderBy(asc(deletedAccountWorkspaces.workspaceId));
  if (targets.length || !deletion.blogId || !deletion.handle) return targets;
  // Older tombstones captured just one workspace. Its exact stored UUID and
  // handle are usable only while the same closed owner row still confirms them.
  const [legacy] = await tx.select({ workspaceId: blogs.id, handle: blogs.handle }).from(blogs)
    .where(and(eq(blogs.id, deletion.blogId), eq(blogs.ownerId, userId),
      eq(blogs.handle, deletion.handle), isNotNull(blogs.deletedAt))).limit(1);
  return legacy ? [{ ...legacy, userId, vaultRoot: await configuredVaultRoot() }] : [];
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
  return db.transaction(async tx => {
    const lock = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${userId}, 451302)) as acquired`);
    if (!lock.rows[0]?.acquired) return false;
    const pending = await tx.select({ subHash: deletedAccounts.subHash }).from(deletedAccounts)
      .where(and(eq(deletedAccounts.userId, userId), isNull(deletedAccounts.completedAt)))
      .orderBy(asc(deletedAccounts.subHash));
    if (!pending.length) return true;
    for (const { subHash } of pending) await lockAccountSubject(tx, subHash);

    const targets = await recordedWorkspaces(tx, deletion, userId);
    const vaultRoot = targets.some(target => target.vaultRoot) ? await configuredVaultRoot() : null;
    for (const target of targets) {
      const [row] = await tx.select({ ownerId: blogs.ownerId, deletedAt: blogs.deletedAt })
        .from(blogs).where(eq(blogs.id, target.workspaceId)).limit(1);
      if (row && (row.ownerId !== userId || !row.deletedAt)) throw new Error("Deletion workspace no longer matches its closed owner");
      if (target.vaultRoot) {
        if (vaultRoot !== target.vaultRoot) throw new Error("The recorded hosted vault root changed");
        await purgeClosedVaultWorkspace(target.vaultRoot, target.workspaceId);
      }
      const blobs = await purgeWorkspaceBlobs({
        handle: target.handle, urls: await listWorkspaceAssetUrls(target.workspaceId, tx),
      });
      if (blobs.failed) throw new Error("Legacy media purge is incomplete");
      await purgeWorkspaceContent(target.workspaceId, tx);
      await deleteWorkspaceRow(target.workspaceId, userId, tx);
    }
    // Support SQL-only deletions recorded before users had a closed state.
    await tx.update(users).set({ deletedAt: new Date() })
      .where(and(eq(users.id, userId), isNull(users.deletedAt)));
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
