import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const enabled = process.env.TEXTTEXT_READING_DB_TEST === "1" && !!process.env.DATABASE_URL;
it.skipIf(!enabled)("suspends folder grants in Trash and restores only the surviving grants to the same folder IDs", async () => {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Local PostgreSQL only");
  const { db } = await import("@/lib/db/client");
  if (!db) throw new Error("Missing database");
  const { users, blogs, vaultGrants, actionAudit } = await import("@/lib/db/schema");
  const { listVaultTextpacks, listVaultFolderTrash, trashVaultFolder, restoreVaultFolder } = await import("@/lib/store");
  const { activeVaultGrants, changeVaultGrant } = await import("./grants");
  const { vaultFolderSignature } = await import("./folder-identity");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "texttext-folder-trash-grants-"));
  const workspaceId = crypto.randomUUID(), actorUserId = crypto.randomUUID(), reader = crypto.randomUUID();
  const retainedId = crypto.randomUUID(), revokedId = crypto.randomUUID();
  const relativePath = "Parent/Folder";
  const location = { root, workspaceId };
  try {
    await db.insert(users).values([{ id: actorUserId, name: "Folder Trash owner" }, { id: reader, name: "Folder Trash reader" }]);
    await db.insert(blogs).values({ id: workspaceId, ownerId: actorUserId, handle: `folder-trash-${workspaceId}`, name: "Trash fixture" });
    const child = `${relativePath}/Child`;
    await fs.mkdir(path.join(root, workspaceId, child), { recursive: true });
    const childSignature = (await vaultFolderSignature(root, workspaceId, child))!;
    const signature = (await vaultFolderSignature(root, workspaceId, relativePath))!;
    await db.insert(vaultGrants).values([
      { id: retainedId, workspaceId, scopeType: "folder", scopeKey: child, folderSignature: childSignature, invitedEmail: "reader@example.test", userId: reader, role: "editor", invitedById: actorUserId },
      { id: revokedId, workspaceId, scopeType: "folder", scopeKey: relativePath, folderSignature: signature, invitedEmail: "reader@example.test", userId: reader, role: "viewer", invitedById: actorUserId },
    ]);
    const readGrants = () => activeVaultGrants({ ...location, userId: reader });
    expect((await readGrants()).map(grant => grant.id).sort()).toEqual([retainedId, revokedId].sort());
    const manifest = await listVaultTextpacks(location);
    const folderId = manifest.folderIdentities.find(folder => folder.relativePath === relativePath)!.itemId;
    const trash = { ...location, actorType: "human" as const, actorUserId, folderId, relativePath, baseManifestRevision: manifest.revision, operationId: "trash" };
    await expect(trashVaultFolder({ ...trash, actorUserId: reader })).rejects.toThrow("workspace owner");
    const removed = await trashVaultFolder(trash);
    expect((await listVaultFolderTrash(trash)).folders).toMatchObject([{ folderId, trashId: removed.trashId }]);
    expect(await readGrants()).toEqual([]);
    expect(await changeVaultGrant({ ...location, actorUserId, grantId: revokedId, scope: { type: "folder", key: relativePath }, revoke: true })).toBe(true);
    const restore = { ...location, actorType: "human" as const, actorUserId, folderId, relativePath, trashId: removed.trashId, operationId: "restore" };
    expect((await restoreVaultFolder(restore)).status).toBe("folder_restored");
    expect((await restoreVaultFolder(restore)).status).toBe("folder_restored");
    expect((await listVaultTextpacks(location)).folderIdentities).toEqual(manifest.folderIdentities);
    expect(await readGrants()).toMatchObject([{ id: retainedId, role: "editor", folderSignature: childSignature }]);
    const audit = (await db.select().from(actionAudit).where(eq(actionAudit.actorUserId, actorUserId))).filter(row => row.actionName.startsWith("vault.folder."));
    expect(audit.map(row => row.actionName).sort()).toEqual(["vault.folder.restore", "vault.folder.trash"]);
    expect(audit.every(row => row.targetId === `${workspaceId}:${folderId}`)).toBe(true);
  } finally {
    await db.delete(vaultGrants).where(eq(vaultGrants.workspaceId, workspaceId));
    await db.delete(actionAudit).where(eq(actionAudit.actorUserId, actorUserId));
    await db.delete(blogs).where(eq(blogs.id, workspaceId));
    await db.delete(users).where(eq(users.id, reader));
    await db.delete(users).where(eq(users.id, actorUserId));
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30_000);
