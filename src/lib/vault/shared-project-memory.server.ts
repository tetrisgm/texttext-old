import { createHash } from "node:crypto";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { actionAudit, apiTokens, oauthRefreshTokenFamilies, sharedProjectMemoryConnections,
  sharedProjectMemoryFolders, sharedProjectMemoryPreferences } from "@/lib/db/schema";
import { activeVaultGrants, roleForVaultFolder } from "./grants";
import { getVaultWorkspaceIdentity, resolveVaultProjectBinding, resolveVaultProjectBindingId, vaultProjectFolderMatches, vaultProjectFolderUnpublished } from "@/lib/store";
import { ACTIVITY_WRITE, readActivityRecord } from "./activity-record";
import { projectUUID } from "@/sync/engine/project-bindings";
import { hasItemAgentScope } from "@/lib/item-agent-access";
import { resolveMcpScopeAccess } from "@/lib/mcp/scope-access";
import { sharedProjectMemoryAvailable } from "./shared-memory-feature";

export { sharedProjectMemoryAvailable } from "./shared-memory-feature";
export type SharedMemoryMode = "off" | "recall" | "recall_save";
export type SharedProject = { root: string; workspaceId: string; folderId: string; relativePath: string;
  projectId: string; recordProjectId: string; ownerId: string };
export type SharedMemoryActor = { userId: string; connectionId: string; canWrite: boolean; revalidate: (write: boolean) => Promise<boolean> };
export class SharedMemoryUnavailable extends Error {
  constructor() { super("Shared project memory is unavailable for this connection."); }
}
const requireDb = () => {
  if (!sharedProjectMemoryAvailable() || !db) throw new SharedMemoryUnavailable();
  return db;
};

export async function resolveSharedProject(input: { root: string; workspaceId: string; projectId?: string; folderId?: string; beforeRead: () => Promise<boolean> }): Promise<SharedProject> {
  requireDb();
  if (!await input.beforeRead()) throw new SharedMemoryUnavailable();
  const workspace = await getVaultWorkspaceIdentity(input.workspaceId);
  if (!workspace?.ownerId) throw new SharedMemoryUnavailable();
  const projectId = input.projectId ?? (input.folderId ?
    await resolveVaultProjectBindingId({ ...input, ownerId: workspace.ownerId, folderId: input.folderId }) : null);
  if (!projectId || !projectUUID.test(projectId)) throw new SharedMemoryUnavailable();
  const binding = await resolveVaultProjectBinding({ ...input, ownerId: workspace.ownerId, locator: projectId,
    authorize: async () => { if (!await input.beforeRead()) throw new SharedMemoryUnavailable(); },
  });
  if (binding.status !== "ready" || !binding.folderId || binding.projectId !== projectId || input.folderId && binding.folderId !== input.folderId) throw new SharedMemoryUnavailable();
  return { root: input.root, workspaceId: input.workspaceId, ownerId: workspace.ownerId, folderId: binding.folderId,
    relativePath: binding.relativePath, projectId: binding.projectId, recordProjectId: binding.recordProjectId };
}

async function roleForProject(project: SharedProject, userId: string) {
  const current = await getVaultWorkspaceIdentity(project.workspaceId);
  if (!current || current.ownerId !== project.ownerId) return null;
  if (userId === project.ownerId) return { role: "editor", fence: "owner:" + userId } as const;
  const grants = (await activeVaultGrants({ ...project, userId })).filter(grant => grant.scope.type === "folder" &&
    (project.relativePath === grant.scope.key || project.relativePath.startsWith(grant.scope.key + "/")));
  const role = roleForVaultFolder(grants, project.relativePath);
  const keys = grants.map(grant => grant.id + ":" + grant.role).sort();
  return role ? { role, fence: createHash("sha256").update(JSON.stringify(keys)).digest("hex") } : null;
}

export async function sharedMemorySettings(project: SharedProject, userId: string, connectionId?: string, fence?: string) {
  const database = requireDb();
  const { workspaceId, folderId } = project;
  const [owner, preference, connection] = await Promise.all([
    database.select({ enabled: sharedProjectMemoryFolders.enabled }).from(sharedProjectMemoryFolders)
      .where(and(eq(sharedProjectMemoryFolders.workspaceId, workspaceId), eq(sharedProjectMemoryFolders.folderId, folderId))).limit(1),
    database.select({ mode: sharedProjectMemoryPreferences.mode, fence: sharedProjectMemoryPreferences.grantFence }).from(sharedProjectMemoryPreferences)
      .where(and(eq(sharedProjectMemoryPreferences.workspaceId, workspaceId), eq(sharedProjectMemoryPreferences.folderId, folderId),
        eq(sharedProjectMemoryPreferences.userId, userId))).limit(1),
    connectionId ? database.select({ mode: sharedProjectMemoryConnections.mode, fence: sharedProjectMemoryConnections.grantFence }).from(sharedProjectMemoryConnections)
      .where(and(eq(sharedProjectMemoryConnections.workspaceId, workspaceId), eq(sharedProjectMemoryConnections.folderId, folderId),
        eq(sharedProjectMemoryConnections.userId, userId), eq(sharedProjectMemoryConnections.connectionId, connectionId))).limit(1) : [],
  ]);
  return { ownerEnabled: owner[0]?.enabled === true,
    mode: preference[0] && preference[0].fence === fence ? preference[0].mode : "off",
    connectionMode: connection[0] && connection[0].fence === fence ? connection[0].mode : "off" } as const;
}

/** Both gates are fresh. Safe from a file writer's beforeCommit callback. */
export async function authorizeSharedProjectMemory(project: SharedProject, actor: SharedMemoryActor, write: boolean) {
  requireDb();
  if (write && !actor.canWrite || !await actor.revalidate(write)) throw new SharedMemoryUnavailable();
  const authority = await roleForProject(project, actor.userId);
  if (!authority) throw new SharedMemoryUnavailable();
  const { role, fence } = authority;
  const [settings, unpublished] = await Promise.all([
    sharedMemorySettings(project, actor.userId, actor.connectionId, fence),
    vaultProjectFolderUnpublished(project),
  ]);
  if (!unpublished || !settings.ownerEnabled || settings.mode === "off" || settings.connectionMode === "off" ||
    write && (role !== "editor" || settings.mode !== "recall_save" || settings.connectionMode !== "recall_save")) {
    throw new SharedMemoryUnavailable();
  }
  return { role, settings };
}

export type SettingsChange = { kind: "owner"; enabled: boolean } | { kind: "preference"; mode: SharedMemoryMode } |
  { kind: "connection"; mode: SharedMemoryMode; connectionId: string };

async function ownsConnection(userId: string, connectionId: string, write: boolean) {
  const database = requireDb();
  const currentTime = new Date();
  const [tokens, families] = await Promise.all([
    database.select({ scopes: apiTokens.scopes }).from(apiTokens).where(and(eq(apiTokens.id, connectionId),
      eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, currentTime)))).limit(1),
    database.select({ scope: oauthRefreshTokenFamilies.scope }).from(oauthRefreshTokenFamilies).where(and(
      eq(oauthRefreshTokenFamilies.id, connectionId), eq(oauthRefreshTokenFamilies.userId, userId), isNull(oauthRefreshTokenFamilies.revokedAt),
      gt(oauthRefreshTokenFamilies.absoluteExpiresAt, currentTime), gt(oauthRefreshTokenFamilies.inactivityExpiresAt, currentTime))).limit(1),
  ]);
  const scope = tokens[0]?.scopes ?? families[0]?.scope;
  if (typeof scope !== "string") return false;
  const scopes = scope.split(/\s+/);
  return !hasItemAgentScope(scopes) && (write ? resolveMcpScopeAccess(scopes) === "full" : resolveMcpScopeAccess(scopes) !== "none");
}

export async function readSharedMemoryControls(project: SharedProject, userId: string, connectionId?: string) {
  const authority = await roleForProject(project, userId);
  if (!authority || !await vaultProjectFolderMatches(project)) throw new SharedMemoryUnavailable();
  return { ...await sharedMemorySettings(project, userId, connectionId, authority.fence), canSave: authority.role === "editor" };
}

export async function saveSharedMemoryControls(project: SharedProject, userId: string, input: SettingsChange,
  authorize: () => Promise<boolean>) {
  const database = requireDb();
  const { workspaceId, folderId, ownerId } = project;
  const scope = { workspaceId, folderId };
  const authority = await roleForProject(project, userId);
  const enabling = input.kind === "owner" ? input.enabled : input.mode !== "off";
  if (!authority || (input.kind === "owner" && userId !== ownerId) ||
    (input.kind !== "owner" && input.mode === "recall_save" && authority.role !== "editor") ||
    (enabling && !await vaultProjectFolderUnpublished(project)) ||
    (input.kind === "connection" && enabling && !await ownsConnection(userId, input.connectionId, input.mode === "recall_save"))) {
    throw new SharedMemoryUnavailable();
  }
  const latest = await roleForProject(project, userId);
  if (!await authorize() || !latest || latest.fence !== authority.fence ||
    (input.kind !== "owner" && input.mode === "recall_save" && latest.role !== "editor")) throw new SharedMemoryUnavailable();
  await database.transaction(async tx => {
    if (input.kind === "owner") {
      await tx.insert(sharedProjectMemoryFolders).values({ ...scope, enabled: input.enabled })
        .onConflictDoUpdate({ target: [sharedProjectMemoryFolders.workspaceId, sharedProjectMemoryFolders.folderId], set: { enabled: input.enabled } });
    } else if (input.kind === "preference") {
      await tx.insert(sharedProjectMemoryPreferences).values({ ...scope, userId, mode: input.mode, grantFence: latest.fence })
        .onConflictDoUpdate({ target: [sharedProjectMemoryPreferences.workspaceId, sharedProjectMemoryPreferences.folderId, sharedProjectMemoryPreferences.userId],
          set: { mode: input.mode, grantFence: latest.fence } });
    } else {
      await tx.insert(sharedProjectMemoryConnections).values({ ...scope, userId, connectionId: input.connectionId, mode: input.mode, grantFence: latest.fence })
        .onConflictDoUpdate({ target: [sharedProjectMemoryConnections.workspaceId, sharedProjectMemoryConnections.folderId,
          sharedProjectMemoryConnections.userId, sharedProjectMemoryConnections.connectionId], set: { mode: input.mode, grantFence: latest.fence } });
    }
    await tx.insert(actionAudit).values({ actorUserId: userId, actorType: "human", actionName: "vault.shared_memory." + input.kind,
      ...(input.kind === "connection" && { inputSummary: "connection " + input.connectionId }),
      targetType: "folder", targetId: `${workspaceId}:${folderId}`, outputSummary: input.kind === "owner" ? String(input.enabled) : input.mode });
  });
  return sharedMemorySettings(project, userId, input.kind === "connection" ? input.connectionId : undefined, latest.fence);
}


/** The initial create receipt owns authorship. Portable document fields are
 * presentation metadata and cannot grant an agent another author's identity. */
export async function readSharedMemoryAuthors(project: SharedProject, itemIds: readonly string[]) {
  const database = requireDb();
  const byTarget = new Map(itemIds.map(id => [`${project.workspaceId}:${id}`, id]));
  const authors = new Map<string, { userId: string; name: string }>();
  if (!byTarget.size) return authors;
  const rows = await database.select({ actor: actionAudit.actorUserId, target: actionAudit.targetId, metadata: actionAudit.inputSummary })
    .from(actionAudit).where(and(eq(actionAudit.actionName, ACTIVITY_WRITE),
      inArray(actionAudit.targetId, [...byTarget.keys()])));
  for (const row of rows) {
    const metadata = readActivityRecord(row.metadata);
    const itemId = row.target && byTarget.get(row.target);
    if (itemId && row.actor && metadata?.beforeRevision === null && metadata.sharedProjectId === project.projectId) {
      authors.set(itemId, { userId: row.actor, name: metadata.name });
    }
  }
  return authors;
}


/** A human correcting their own save does not need an active agent credential. */
export async function authorizeSharedMemoryUndo(project: SharedProject, userId: string) {
  const authority = await roleForProject(project, userId);
  if (authority?.role !== "editor" || !await vaultProjectFolderUnpublished(project)) return false;
  const settings = await sharedMemorySettings(project, userId, undefined, authority.fence);
  return settings.ownerEnabled && settings.mode === "recall_save";
}
