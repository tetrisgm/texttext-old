import { isDecisionTemplate } from "@/lib/documents/decision-supersession";
import { validVaultItemId } from "@/lib/vault/folder-identity";
import { folderAgentAllowsTool, insideAgentFolder, validFolderAgentPath } from "@/lib/ai/folder-agent-boundary";
import { createHash, randomUUID } from "node:crypto";
import type { AuthInfo, CallToolResult } from "./types";
import { hasItemAgentScope, itemAgentAccess, itemAgentAllows } from "@/lib/item-agent-access";
import { bindVaultProject, resolveVaultProjectBinding, vaultProjectFolderMatches, createVaultFolder, getOwnedBlog, getBlog, getBlogEditRecord, getUserIdBySub, getVaultWorkspaceIdentity, listVaultTextpacks, listVaultFolderViews, readNotebookInstructions, readProjectMemoryPreference, readVaultProjectFolder, readVaultItemIndex, readVaultTextpack, readVaultTextpackIdentity, readVaultPreview, readVaultTemplate, readVaultHumanBoardMoveTimes, searchVaultTextpacks, listVaultTrash } from "@/lib/store";
import { resolveWorkspaceAccess, type ItemShareRole } from "@/lib/permissions";
import { activeVaultGrants, isVaultMemoryPrivate, roleForVaultItem, roleForVaultFolder } from "@/lib/vault/grants";
import { openPack } from "@/local-vault/pack";
import { readVaultPublicationFromPack } from "@/lib/vault/publication";
import type { DocumentSnapshot } from "@/lib/documents/model";
import { readDocument, readTemplate } from "@/local-vault/model";
import { FOLDER_VIEW_FIELD, FOLDER_VIEW_FILENAME, folderCollectionTemplate, isPortableFolderDesign, matchesPortableFolderDesign, readFolderView, resolveFolderView } from "@/local-vault/folder-view";
import { isFolderPage } from "@/local-vault/folder-page";
import { sharedFileHref, sharedFolderHref, sharedFolderIdHref, sharedWorkspaceHref } from "@/local-vault/shared-vaults";
import { rootDomainUrl } from "@/lib/site-url";
import { FIELD_PREFIX } from "@/lib/documents/collection-query";
import { FOLDER_RECORD_QUERY_FIELD, readFolderRecordQuery, type FolderRecordQuery } from "@/lib/documents/folder-record-query";
import { isReservedProjectMemoryFolder, PROJECT_MEMORY_INBOX, projectMemoryFolderOperationId } from "@/lib/vault/project-memory-folder";
import { recordProjectMemoryConnectionActivity, recordProjectMemoryNotebookRecall } from "@/lib/vault/project-memory-connection-activity";
import { getBuiltinTemplate } from "@/lib/presentation/templates";
import { selectCollectionView } from "@/lib/presentation/collection-views";
import { ADOPTED_BOARD_NOTE_ID, isStandardAgentBoard } from "@/lib/presentation/agent-folder-view";
import type { TemplateDefinition } from "@/lib/presentation/schema";

import { validatePortableFolderPath } from "@/lib/vault/portable-folder-path";
import { VAULT_TOOL_NAMES } from "./vault-contract";
import type { WorkspaceToolInput } from "@/lib/ai/tools";
import { isReadOnlyScope } from "./scope-access";
const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
function summary(id: string, path: string, hash: string, title: string, document: DocumentSnapshot, published = false) {
  const template = document.presentation.template.id;
  const kind = template === "texttext.article" ? "article" : template === "texttext.bookmark" ? "bookmark" : template === "texttext.gallery" ? "media_post" : template === "texttext.talk" ? "talk" : "note";
  const sourceUrl = document.content.fields.sourceUrl;
  return { id, path, slug: id, hash, title, kind, status: published ? "published" : "draft", folder_path: parentPath(path),
    ...(kind === "bookmark" && typeof sourceUrl === "string" && { source_url: sourceUrl }) };
}
const reads = ["get_workspace", "list_folders", "list_items", "read_item", "search", "list_comments", "list_trash", "list_document_templates"] as const;
const json = (value: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });
const error = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });
function publicationLink(workspaceId: string, itemId: string) {
  try { return new URL(`/v/${encodeURIComponent(workspaceId)}/${encodeURIComponent(itemId)}`, rootDomainUrl()).href; }
  catch { return undefined; }
}
function workspaceLink(workspaceId: string, target: { item: string } | { folder: string; folderId?: string }): string | undefined {
  try {
    const path = "item" in target ? sharedFileHref(workspaceId, target.item)
      : target.folderId ? sharedFolderIdHref(workspaceId, target.folderId)
      : target.folder ? sharedFolderHref(workspaceId, target.folder) : sharedWorkspaceHref(workspaceId);
    return new URL(path, rootDomainUrl()).href;
  } catch { return undefined; }
}

function statusField(template: TemplateDefinition, boardOnly = false) {
  const group = template.collection.layout === "board" ? template.collection.groupBy : undefined;
  return template.fields.find((field): field is Extract<typeof field, { type: "enum" }> =>
    field.type === "enum" && !field.multiple && (group ? group === FIELD_PREFIX + field.id : !boardOnly && field.semantic === "status"));
}

function workflowStatus(document: DocumentSnapshot, field: ReturnType<typeof statusField>) {
  if (!field) return undefined;
  const value = document.content.fields[field.id];
  return { field: field.id, value: typeof value === "string" ? value : null,
    label: typeof value === "string" ? field.options.find(option => option.value === value)?.label ?? value : null };
}

/** File-only backend. Never returns null to request a legacy SQL fallback.
 * Call after tool schema/scope validation. Identity and file grants are checked
 * again here so this adapter cannot inherit legacy collaborator authority.
 */
export async function executeVaultReadTool(name: string, args: Record<string, unknown>, auth: AuthInfo | undefined, signal?: AbortSignal): Promise<CallToolResult> {
  const folderBoundary = auth?.extra?.folderAgentPath;
  const folderScoped = folderBoundary !== undefined;
  if (folderScoped && !folderAgentAllowsTool(folderBoundary, name)) return error("This task can only work in its selected folder.");
  const withinFolder = (path: string) => !folderScoped || insideAgentFolder(folderBoundary as string, path);
  const searchFolder = name === "search" ? args.folder_path : undefined;
  if (searchFolder !== undefined && (!searchFolder || !validFolderAgentPath(searchFolder))) return error("Use a workspace-relative folder path.");
  const sub = auth?.extra?.sub;
  if (typeof sub !== "string" || !sub) return error("Sign in required.");
  const scopes = auth?.scopes ?? [];
  const itemScope = itemAgentAccess(scopes);
  if (hasItemAgentScope(scopes) && !itemAgentAllows(scopes, name, args)) return error("This connection can only access its granted item.");
  const readOnly = scopes.some(isReadOnlyScope);
  if (!itemScope && !scopes.includes("sync") && !readOnly) return error("This token has no supported workspace scope.");
  if (!(VAULT_TOOL_NAMES as readonly string[]).includes(name)) return error(`The file workspace does not support ${name} through this connection yet.`);
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!root) return error("File workspace storage is not configured.");
  const userId = await getUserIdBySub(sub);
  if (!userId) return error("Account not found.");
  const requestedHandle = auth?.extra?.workspaceHandle;
  const workspaceId = typeof args.workspace_id === "string" ? args.workspace_id : undefined;
  if (workspaceId && (name === "recall" || name === "remember")) {
    if (itemScope || folderScoped || requestedHandle || auth?.extra?.receiptOnly === true) return error("Shared project memory is unavailable for this connection.");
    try {
      const { executeSharedMemoryCommand } = await import("./shared-memory-command");
      return json(await executeSharedMemoryCommand(name, args as WorkspaceToolInput<"recall"> | WorkspaceToolInput<"remember">,
        { root, workspaceId, userId, auth, canWrite: !readOnly && scopes.includes("sync"), link: item => workspaceLink(workspaceId, { item }) }));
    } catch (cause) {
      return error(cause instanceof Error ? cause.message : "Shared project memory is unavailable for this connection.");
    }
  }
  if (workspaceId && (itemScope || folderScoped || requestedHandle || (name !== "read_item" && name !== "update_item" && name !== "write_passage"))) {
    return error("This connection cannot choose another workspace.");
  }
  const selectedWorkspace = workspaceId ? await getVaultWorkspaceIdentity(workspaceId) : null;
  if (workspaceId && !selectedWorkspace) return error("Workspace not found.");
  const blog = selectedWorkspace ?? (typeof requestedHandle === "string" && requestedHandle ? await getBlog(requestedHandle) : await getOwnedBlog(sub));
  if (!blog) return error("Workspace not found.");
  const identity = selectedWorkspace ?? await getBlogEditRecord(blog.handle);
  if (!identity) return error("Workspace not found.");
  const location = { root, workspaceId: identity.id, receiptOnly: auth?.extra?.receiptOnly === true };
  const workspaceSelection = selectedWorkspace ? { workspace_id: identity.id } : {};
  const owner = identity.ownerId === userId;
  async function workspaceRole(snapshot: { id: string; ownerId: string | null }): Promise<ItemShareRole | null> {
    if (snapshot.ownerId === userId) return "editor";
    if (!selectedWorkspace) return null;
    const membership = await resolveWorkspaceAccess({
      handle: selectedWorkspace.handle, user: { sub: String(sub), userId }, fresh: true, workspaceSnapshot: snapshot,
    });
    if (membership.userId !== userId || membership.blogId !== snapshot.id || !membership.canView) return null;
    return membership.canEditContent ? "editor" : membership.canComment ? "commenter" : "viewer";
  }
  const member = await workspaceRole(identity);
  const grants = member ? [] : await activeVaultGrants({ ...location, userId });
  const allowed = (item: { itemId: string; relativePath: string }) =>
    withinFolder(item.relativePath) && (!itemScope || itemScope.itemId === item.itemId) && (member || roleForVaultItem(grants, item.itemId, item.relativePath));
  async function itemRoleNow(item: { itemId: string; relativePath: string }) {
    if (!withinFolder(item.relativePath) || itemScope && itemScope.itemId !== item.itemId) return null;
    const currentUser = await getUserIdBySub(sub as string);
    if (!currentUser || currentUser !== userId) return null;
    const currentWorkspace = await getBlogEditRecord(blog!.handle);
    if (!currentWorkspace || currentWorkspace.id !== location.workspaceId) return null;
    return await workspaceRole(currentWorkspace) ?? roleForVaultItem(await activeVaultGrants({ ...location, userId: currentUser }), item.itemId, item.relativePath);
  }
  const allowedNow = async (item: { itemId: string; relativePath: string }) => Boolean(await itemRoleNow(item));
  async function canReadFolder(folder: string) {
    if (itemScope || !withinFolder(folder)) return false;
    const currentUser = await getUserIdBySub(sub as string);
    const currentWorkspace = await getBlogEditRecord(blog!.handle);
    if (!currentUser || currentUser !== userId || currentWorkspace?.id !== location.workspaceId) return false;
    return Boolean(await workspaceRole(currentWorkspace)) || Boolean(roleForVaultFolder(await activeVaultGrants({ ...location, userId: currentUser }), folder));
  }
  if (!member && !grants.length) return error("Workspace not found.");
  const actorType = auth?.extra?.actorType === "human" ? "human" as const : "external_agent" as const;
  const connectionName = typeof auth?.extra?.connectionName === "string" ? auth.extra.connectionName : "Connected agent";
  const connectionId = typeof auth?.extra?.presenceConnectionId === "string" ? auth.extra.presenceConnectionId
    : typeof auth?.extra?.connectionId === "string" ? auth.extra.connectionId : undefined;
  const memoryConnection = owner && !itemScope && !folderScoped && actorType === "external_agent" && !location.receiptOnly
    ? connectionId : undefined;
  const recordMemoryActivity = (field: Parameters<typeof recordProjectMemoryConnectionActivity>[2]) =>
    memoryConnection && recordProjectMemoryConnectionActivity(userId, memoryConnection, field).catch(() => {});
  const subagent = typeof args.subagent === "string" && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(args.subagent) ? args.subagent : undefined;
  const canWrite = !readOnly && (itemScope?.role === "edit" || scopes.includes("sync"));
  if (name === "write_passage") {
    if (!canWrite || !connectionId || auth?.token === "session" || actorType !== "external_agent" || location.receiptOnly) {
      return error("Progressive passage edits require an authenticated external editing connection.");
    }
    const input = args as WorkspaceToolInput<"write_passage">;
    try {
      const { executeVaultPassageCommand } = await import("./vault-passage-command");
      const { VaultAgentPresenceAuthorizationError } = await import("./vault-agent-presence");
      return json(await executeVaultPassageCommand(input, { ...location, actorUserId: userId, connectionId,
        connectionName, subagent, signal,
        authorize: async (path) => {
          const authorized = itemScope ? await auth?.revalidateItem?.(input.id, true) : await auth?.revalidate?.(true);
          if (!authorized) throw new VaultAgentPresenceAuthorizationError("Item editing access changed.");
          const currentPath = path || (await readVaultTextpackIdentity({ ...location, itemId: input.id }))?.relativePath;
          if (input.expected_path !== undefined && currentPath !== input.expected_path) {
            throw new VaultAgentPresenceAuthorizationError("The passage file moved. Open it at its current location.");
          }
          if (!currentPath || await itemRoleNow({ itemId: input.id, relativePath: currentPath }) !== "editor") {
            throw new VaultAgentPresenceAuthorizationError("Item editing access changed.");
          }
        },
      }));
    } catch (cause) { return error(cause instanceof Error ? cause.message : "The passage edit failed."); }
  }
  const decisionAllowed = async (itemId: string, relativePath: string) => {
    const folder = relativePath.slice(0, Math.max(0, relativePath.lastIndexOf("/")));
    return owner && !itemScope && Boolean(folder) && await allowedNow({ itemId, relativePath })
      && await isVaultMemoryPrivate(location.workspaceId, userId, folder, itemId);
  };
  if (name === "supersede_decision") {
    if (!canWrite || !owner || itemScope) return error("Supersession requires owner editing access to both private decisions.");
    if (typeof args.id !== "string" || !validVaultItemId(args.id) || typeof args.replacement_id !== "string" || !validVaultItemId(args.replacement_id) || typeof args.if_match_hash !== "string" ||
        typeof args.idempotency_key !== "string") return error("Provide the earlier record, replacement, current hash and retry key.");
    try {
      const { supersedeVaultDecision } = await import("@/lib/store");
      const receipt = await supersedeVaultDecision({ ...location, itemId: args.id,
        operationId: createHash("sha256").update(JSON.stringify([userId, name, args.idempotency_key])).digest("hex"),
        expectedRevision: args.if_match_hash, actorUserId: userId, actorType,
        decisionReplacement: { itemId: args.replacement_id, allowed: decisionAllowed },
      });
      return json(receipt);
    } catch (cause) { return error(cause instanceof Error ? cause.message : "Decision could not be superseded."); }
  }
  const authorizeProject = async (write = false) => {
    if (itemScope || folderScoped || !owner) throw new Error("Project memory is available to the workspace owner.");
    const currentUser = await getUserIdBySub(sub);
    const workspace = await getBlogEditRecord(blog.handle);
    if (currentUser !== userId || workspace?.id !== location.workspaceId || workspace.ownerId !== userId ||
        auth?.revalidate && !await auth.revalidate(write)) throw new Error("Workspace access changed.");
  };
  const authorizeMemoryWrite = async (folder: string, itemId?: string) => {
    await authorizeProject(true);
    if (!await isVaultMemoryPrivate(location.workspaceId, userId, folder, itemId)) throw new Error("Automatic project memory requires a private workspace, folder, and note.");
    const memory = await readProjectMemoryPreference({ ...location, ownerId: userId, folderPath: folder });
    if (!memory.accountEnabled) throw new Error("Automatic project memory is disabled for this account.");
    if (memory.paused) throw new Error("Automatic project memory is paused for this notebook.");
  };
  const projectId = typeof args.project_id === "string" ? args.project_id : undefined;
  const projectInbox = args.project_inbox === true;
  const projectName = typeof args.project_name === "string" ? args.project_name : undefined;
  if ((name === "recall" || name === "remember") && !projectId) return error("A verified project ID is required.");
  if (name === "bind_project" || (name === "get_workspace" || name === "create_folder" || name === "recall" || name === "remember") && (projectId || projectInbox)) {
    try {
      await authorizeProject(name === "bind_project" || name === "remember" || name === "create_folder");
      if (projectName) {
        validatePortableFolderPath(projectName);
        if (projectName.includes("/") || isReservedProjectMemoryFolder(projectName)) throw new Error("Choose an ordinary folder name.");
      }
      const operationId = projectMemoryFolderOperationId(location.workspaceId, userId);
      const bindingInput = { ...location, ownerId: userId, actorType };
      const authorizeBinding = (folder: string) => authorizeMemoryWrite(folder);
      if (name === "bind_project") {
        if (!canWrite || typeof args.folder_id !== "string") return error("Choose a private folder with owner editing access.");
        const binding = await bindVaultProject({ ...bindingInput, locator: projectId ?? `folder/${args.folder_id}`, folderId: args.folder_id,
          authorize: async folder => {
            await authorizeProject(true);
            if (!await isVaultMemoryPrivate(location.workspaceId, userId, folder)) throw new Error("Choose a private project folder.");
          } });
        return json({ status: "project_bound", project_id: binding.projectId, folder_id: binding.folderId,
          folder_path: binding.relativePath, url: workspaceLink(location.workspaceId, { folder: binding.relativePath, folderId: binding.folderId }) });
      }
      const binding = projectId ? await resolveVaultProjectBinding({ ...bindingInput, locator: projectId, name: projectName, authorize: authorizeProject }) : null;
      const relativePath = binding?.relativePath ?? PROJECT_MEMORY_INBOX;
      const requireBinding = async (folder: string, folderId?: string) => {
        if (folderId && !await vaultProjectFolderMatches({ ...location, relativePath: folder, folderId })) {
          throw new Error("Project folder moved or changed. Retry the lookup.");
        }
      };
      if (name === "remember" && projectId && binding) {
        if (!canWrite) throw new Error("This connection is read-only.");
        const input = args as WorkspaceToolInput<"remember">;
        const { rememberProjectRecord, validateProjectMemoryRecord } = await import("@/lib/vault/project-memory-record");
        validateProjectMemoryRecord(input);
        if (binding.status !== "ready" && (binding.status !== "missing" || input.if_match_hash)) return error("The project notebook is unavailable.");
        const destination = binding.status === "ready" ? binding
          : await bindVaultProject({ ...bindingInput, locator: projectId, name: projectName, authorize: authorizeBinding });
        const { relativePath: folder, recordProjectId, folderId } = destination;
        const receipt = await rememberProjectRecord({ ...input, project_id: recordProjectId }, {
          ...location, actorUserId: userId, actorType, folder,
          authorize: async (itemId, path) => {
            if (parentPath(path) !== folder) throw new Error("The record left the project notebook.");
            await requireBinding(folder, folderId);
            await authorizeMemoryWrite(folder, itemId);
          },
        });
        if (receipt.status !== "written") throw new Error("This project topic already exists or was removed. Read the current record before revising it.");
        await recordMemoryActivity("saveAt");
        return json({ ...receipt, project_id: projectId, canonical_project_id: destination.projectId, type: input.type, topic_key: input.topic_key,
          url: workspaceLink(location.workspaceId, { item: receipt.itemId }) });
      }
      if (name === "get_workspace" || name === "recall") {
        const [status, memory, isPrivate] = await Promise.all([
          binding ? binding.status : readVaultProjectFolder({ ...location, relativePath, operationId, authorize: authorizeProject }),
          readProjectMemoryPreference({ ...location, ownerId: userId, folderPath: relativePath }),
          isVaultMemoryPrivate(location.workspaceId, userId, relativePath),
        ]);
        const memory_enabled = memory.accountEnabled && !memory.paused;
        let instructions = projectId && status === "ready" && memory_enabled && isPrivate
          ? (await readNotebookInstructions({ root, workspaceId: identity.id, ownerId: userId, folderPath: relativePath },
            { requireMemoryOptIn: true }))?.effective ?? null : null;
        if (instructions && !await isVaultMemoryPrivate(location.workspaceId, userId, relativePath)) instructions = null;
        if (auth?.extra?.codexMemoryStartup === true && memory_enabled && isPrivate && (status === "ready" || status === "missing")) {
          await recordMemoryActivity("startupAt");
        }
        const folderId = binding?.folderId;
        if (status === "ready") await requireBinding(relativePath, folderId);
        const folder = { folder_path: relativePath, status, memory_enabled, private: isPrivate,
          ...(binding && { instructions, canonical_project_id: binding.projectId, folder_id: folderId }),
          ...(memory.paused && { memory_paused: true }),
          ...(status === "ready" && { url: workspaceLink(identity.id, { folder: relativePath, folderId }) }) };
        const workspace = { id: identity.id, handle: blog.handle, name: blog.name };
        if (name === "recall" && binding) {
          const empty = { decisions: [], tasks: [], last_session_note: null, incomplete: false };
          const recallStatus = !isPrivate ? "unavailable" : memory.paused ? "paused" : !memory.accountEnabled ? "disabled" : status;
          const project = { ...folder, status: recallStatus, project_id: projectId };
          if (recallStatus !== "ready") return json({ workspace, project, ...empty });
          const { recallProjectRecords } = await import("@/lib/vault/project-memory-record-recall");
          const manifest = await listVaultTextpacks({ ...location, includeModifiedDates: true });
          const candidates = manifest.items.filter(item => item.relativePath.startsWith(relativePath + "/"));
          const indexed = await readVaultItemIndex(location, candidates);
          const records = await recallProjectRecords(location, {
            rows: indexed.rows, projectId: binding.recordProjectId,
            modifiedDates: manifest.modifiedDates ?? {},
            incomplete: indexed.incomplete || manifest.problems.some(item => item.relativePath.startsWith(relativePath + "/")),
            authorize: (id, path) => isVaultMemoryPrivate(location.workspaceId, userId, parentPath(path), id),
            link: item => workspaceLink(location.workspaceId, { item }),
          });
          await authorizeProject();
          const latest = await readProjectMemoryPreference({ ...location, ownerId: userId, folderPath: relativePath });
          const stillPrivate = await isVaultMemoryPrivate(location.workspaceId, userId, relativePath);
          await requireBinding(relativePath, folderId);
          if (!stillPrivate || !latest.accountEnabled || latest.paused) {
            return json({ workspace, project: { ...project, instructions: null, private: stillPrivate,
              memory_enabled: latest.accountEnabled && !latest.paused,
              status: !stillPrivate ? "unavailable" : latest.paused ? "paused" : "disabled" }, ...empty });
          }
          if (project.instructions && Buffer.byteLength(JSON.stringify(project.instructions)) > 4096) {
            project.instructions = null;
            records.incomplete = true;
          }
          await recordMemoryActivity("recallAt");
          if (!records.incomplete && folderId) {
            await authorizeProject();
            await requireBinding(relativePath, folderId);
            await recordProjectMemoryNotebookRecall({ workspaceId: location.workspaceId, ownerId: userId, folderId }).catch(() => {});
          }
          return json({ workspace, project, ...records });
        }
        return json({ workspace,
          ...(projectInbox ? { project_inbox: folder } : { project: { ...folder, project_id: projectId } }) });
      }
      if (!canWrite) throw new Error("This connection is read-only.");
      if (projectId && binding) {
        const destination = await bindVaultProject({ ...bindingInput, locator: projectId, name: projectName, authorize: authorizeBinding });
        return json({ status: "folder_created", relativePath: destination.relativePath, project_id: projectId });
      }
      const authorizeCreation = () => authorizeMemoryWrite(relativePath);
      await authorizeCreation();
      const receipt = await createVaultFolder({ ...location, relativePath, operationId, project: true, actorUserId: userId, actorType, beforeCommit: authorizeCreation });
      return json({ ...receipt, ...(projectInbox ? { project_inbox: true } : { project_id: projectId }) });
    } catch (cause) {
      return error(cause instanceof Error ? cause.message : "Project memory folder is unavailable.");
    }
  }
  if (name === "move_folder_tree") return error("Folder moves require a stored owner-approved review. Stage this command through the proposal entry point.");
  if (name === "trash_folder_tree") return error("Moving a folder to Trash requires stored owner approval.");
  const authorizeTreeOwner = async () => {
    const currentUser = await getUserIdBySub(sub as string);
    const workspace = await getBlogEditRecord(blog.handle);
    if (itemScope || folderScoped || currentUser !== userId || workspace?.id !== location.workspaceId || workspace.ownerId !== userId) {
      throw new Error("Workspace owner permission is required.");
    }
  };
  if (name === "restore_folder_tree" || name === "promote_page") {
    if (!canWrite) return error("This connection is read-only.");
    try {
      await authorizeTreeOwner();
      const operationId = createHash("sha256").update(JSON.stringify([userId, name, args.idempotency_key])).digest("hex");
      const { promoteVaultPage, restoreVaultFolder } = await import("@/lib/store");
      const input = { ...location, actorUserId: userId, actorType, operationId };
      if (name === "restore_folder_tree") {
        return json(await restoreVaultFolder({ ...input, relativePath: String(args.folder_path), folderId: String(args.folder_id),
          trashId: String(args.trash_id), authorize: authorizeTreeOwner }));
      }
      const receipt = await promoteVaultPage({ ...input, itemId: String(args.id), basePath: String(args.path),
        baseRevision: String(args.if_match_hash), folder: String(args.folder_path), beforeCommit: authorizeTreeOwner });
      if (receipt.status === "conflict") return error("The page changed or the sibling folder is occupied. Read the current page and choose an available folder.");
      return json({ ...receipt, folder_path: args.folder_path, url: workspaceLink(location.workspaceId, { item: receipt.itemId }) });
    } catch (cause) { return error(cause instanceof Error ? cause.message : "The folder command could not finish."); }
  }
  if (["list_document_templates", "set_item_template", "create_item_type", "save_item_as_look", "update_item_type", "remix_item_type", "retire_document_template", "set_folder_template", "make_view"].includes(name)) {
    if (name !== "list_document_templates" && !canWrite) return error("This connection is read-only.");
    const authorize = async (itemId: string, path: string, write: boolean) => {
      const currentPath = path || (await readVaultTextpackIdentity({ ...location, itemId }))?.relativePath;
      if (!currentPath || !await allowedNow({ itemId, relativePath: currentPath })) throw new Error("Item not found.");
      if (write) {
        const currentWorkspace = await getBlogEditRecord(blog.handle);
        if (currentWorkspace?.id !== location.workspaceId || currentWorkspace.ownerId !== userId && roleForVaultItem(await activeVaultGrants({ ...location, userId }), itemId, currentPath) !== "editor") throw new Error("Item editing is not allowed.");
      }
    };
    try {
      const { executeVaultTemplateTool } = await import("./vault-templates");
      const authorizeCreation = async (path: string) => {
        const currentUser = await getUserIdBySub(sub as string), workspace = await getBlogEditRecord(blog.handle);
        if (itemScope || currentUser !== userId || workspace?.id !== location.workspaceId || !path.startsWith("Templates/")) throw new Error("Template library access changed.");
        if (workspace.ownerId !== userId && roleForVaultFolder(await activeVaultGrants({ ...location, userId }), "Templates") !== "editor") throw new Error("Template library editing is not allowed.");
      };
      const authorizeFolder = async (folder: string) => {
        const currentUser = await getUserIdBySub(sub as string), workspace = await getBlogEditRecord(blog.handle);
        if (itemScope || !withinFolder(folder) || !validFolderAgentPath(folder) || currentUser !== userId || workspace?.id !== location.workspaceId || workspace.ownerId !== userId && roleForVaultFolder(await activeVaultGrants({ ...location, userId }), folder) !== "editor") throw new Error("Folder editing is not allowed.");
      };
      const context = { ...location, actorUserId: userId, actorType, canList: (item: Parameters<typeof allowed>[0]) => Boolean(allowed(item)), authorize, authorizeCreation, authorizeFolder };
      if (name === "make_view") {
        const { makeVaultFolderView } = await import("./vault-views");
        const result = await makeVaultFolderView(args as WorkspaceToolInput<"make_view">, {
          ...context, canReadFolder, authorizeFolder: async folder => {
            if (auth?.revalidate && !await auth.revalidate(true)) throw new Error("Folder editing is not allowed.");
            await authorizeFolder(folder);
          },
        });
        return json({ ...result, url: workspaceLink(identity.id, { folder: result.folder_path, folderId: result.folder_id ?? undefined }) });
      }
      const action = () => executeVaultTemplateTool(name, args, context);
      if (name === "set_folder_template" && args.target === "collection" && typeof args.folder_path === "string") {
        const result = await action();
        return json({ ...result, folder_path: args.folder_path, url: workspaceLink(identity.id, { folder: args.folder_path }) });
      }
      if (name === "list_document_templates" || name === "create_item_type" || name === "save_item_as_look" || name === "update_item_type" || name === "remix_item_type" || name === "set_folder_template" || name === "retire_document_template" || actorType === "human" || location.receiptOnly) return json(await action());
      const { withVaultAgentPresence } = await import("./vault-agent-presence");
      return json(await withVaultAgentPresence({ ...location, itemId: String(args.id), actorUserId: userId,
        connectionName: typeof auth?.extra?.connectionName === "string" ? auth.extra.connectionName : "Connected agent",
        connectionId: typeof auth?.extra?.connectionId === "string" ? auth.extra.connectionId : undefined,
        authorize: path => authorize(String(args.id), path, true) }, action));
    } catch (cause) { return error(cause instanceof Error ? cause.message : "Template command failed."); }
  }
  if (["list_comments", "add_comment", "set_comment_resolved"].includes(name)) {
    if (name !== "list_comments" && !canWrite) return error("This connection is read-only.");
    const authorize = async (itemId: string, path: string, write: boolean) => {
      const currentPath = path || (await readVaultTextpackIdentity({ ...location, itemId }))?.relativePath;
      if (!currentPath || !await allowedNow({ itemId, relativePath: currentPath })) throw new Error("Item not found.");
      if (write) {
        const currentWorkspace = await getBlogEditRecord(blog.handle);
        if (currentWorkspace?.id !== location.workspaceId) throw new Error("Item access changed.");
        if (currentWorkspace.ownerId !== userId && roleForVaultItem(await activeVaultGrants({ ...location, userId }), itemId, currentPath) !== "editor") throw new Error("Item editing is not allowed.");
      }
    };
    try {
      const { executeVaultCommentTool } = await import("./vault-comments");
      const connectionName = actorType === "human"
        ? (typeof auth?.extra?.name === "string" ? auth.extra.name : typeof auth?.extra?.email === "string" ? auth.extra.email : "TextText user")
        : typeof auth?.extra?.connectionName === "string" ? auth.extra.connectionName : "Connected agent";
      const action = () => executeVaultCommentTool(name, args, { ...location, actorUserId: userId, actorType, actorName: connectionName, operationId: randomUUID(), authorize });
      if (name === "list_comments" || actorType === "human" || location.receiptOnly) return json(await action());
      const { withVaultAgentPresence } = await import("./vault-agent-presence");
      return json(await withVaultAgentPresence({ ...location, itemId: String(args.id), actorUserId: userId, connectionName,
        connectionId: typeof auth?.extra?.connectionId === "string" ? auth.extra.connectionId : undefined,
        authorize: (path) => authorize(String(args.id), path, true) }, action));
    } catch (cause) { return error(cause instanceof Error ? cause.message : "The comment command failed."); }
  }
  if (!(reads as readonly string[]).includes(name)) {
    if (!canWrite) return error("This connection is read-only.");
    const projectMemory = args.project_memory === true;
    const fileArgs = { ...args };
    delete fileArgs.project_memory;
    delete fileArgs.workspace_id;
    if (fileArgs.fields && typeof fileArgs.fields === "object" && "supersededBy" in fileArgs.fields) {
      return error("Use supersede_decision to link decision records.");
    }
    delete fileArgs.subagent;
    const { mutateVaultTool } = await import("./vault-mutations");
    const authorize = async (itemId: string, path: string, creating: boolean) => {
      const currentUser = await getUserIdBySub(sub as string);
      const currentWorkspace = await getBlogEditRecord(blog.handle);
      if (currentUser !== userId || currentWorkspace?.id !== location.workspaceId || (itemScope && itemScope.itemId !== itemId)) throw new Error("Item access changed.");
      const currentPath = path || (await readVaultTextpackIdentity({ ...location, itemId }))?.relativePath;
      if (!currentPath || !withinFolder(currentPath)) throw new Error("This task can only work in its selected folder.");
      const slash = currentPath.lastIndexOf("/");
      if (projectMemory) await authorizeMemoryWrite(slash < 0 ? "" : currentPath.slice(0, slash), itemId);
      const member = await workspaceRole(currentWorkspace);
      if (member === "editor") return;
      if (member) throw new Error("Item editing is not allowed.");
      const currentGrants = await activeVaultGrants({ ...location, userId });
      const role = creating ? roleForVaultFolder(currentGrants, slash < 0 ? "" : currentPath.slice(0, slash)) : roleForVaultItem(currentGrants, itemId, currentPath);
      if (role !== "editor") throw new Error("Item editing is not allowed.");
    };
    try {
      if (projectMemory) {
        await authorizeProject();
        if (name === "create_item") {
          if (typeof args.folder_path !== "string" || !args.folder_path) throw new Error("Choose an explicit folder for project memory.");
        } else {
          const item = typeof args.id === "string" ? await readVaultTextpack({ ...location, itemId: args.id }) : null;
          if (!item || readVaultPublicationFromPack(item.bytes)) throw new Error("Automatic project memory requires a private note.");
          const folder = item.relativePath.slice(0, Math.max(0, item.relativePath.lastIndexOf("/")));
          await authorizeMemoryWrite(folder, String(args.id));
        }
      }
      if (name === "create_folder") {
        const parent = typeof args.parent_path === "string" ? args.parent_path : "";
        const name = typeof args.name === "string" ? args.name : "";
        if (!name || /[\\/\x00-\x1f:*?"<>|]/.test(name) || name.startsWith(".") || name.endsWith(".") || name.endsWith(" ") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error("Invalid folder name.");
        if (typeof args.idempotency_key !== "string" || !args.idempotency_key) throw new Error("A stable idempotency_key is required.");
        const relativePath = parent ? `${parent}/${name}` : name;
        const authorizeFolder = async () => {
          if (!withinFolder(relativePath)) throw new Error("This task can only work in its selected folder.");
          if (itemScope) throw new Error("This connection can only access its granted item.");
          const currentUser = await getUserIdBySub(sub as string);
          const workspace = await getBlogEditRecord(blog.handle);
          if (currentUser !== userId || workspace?.id !== location.workspaceId) throw new Error("Workspace access changed.");
          if (workspace.ownerId !== currentUser && roleForVaultFolder(await activeVaultGrants({ ...location, userId }), parent) !== "editor") throw new Error("Folder editing is not allowed.");
        };
        await authorizeFolder();
        return json(await createVaultFolder({ ...location, relativePath,
          operationId: createHash("sha256").update(`${userId}:create_folder:${args.idempotency_key}`).digest("hex"),
          actorUserId: userId, actorType, beforeCommit: authorizeFolder }));
      }
      if (name === "move_item" || name === "delete_item" || name === "restore_item") {
        const { organizeVaultItem } = await import("./vault-organization");
        return json(await organizeVaultItem(name, fileArgs, { ...location, actorUserId: userId, actorType, authorize }));
      }
      const action = async () => {
        const receipt = await (name === "add_feed" ? (await import("./vault-feeds")).addVaultFeed : (args: Record<string, unknown>, context: import("./vault-mutations").VaultMutationContext) => mutateVaultTool(name, args, context))(fileArgs, { ...location, actorUserId: userId, actorType, authorize, projectMemoryCreation: projectMemory && name === "create_item", authorizeTemplate: async (itemId, relativePath) => {
          if (!await allowedNow({ itemId, relativePath })) throw new Error("Template source is unavailable");
        } });
        if (receipt.status === "conflict") throw new Error("The item changed. Read it again before editing.");
        if (location.receiptOnly) return receipt;
        const current = await readVaultTextpack({ ...location, itemId: receipt.itemId });
        if (!current || !await allowedNow({ itemId: receipt.itemId, relativePath: current.relativePath })) throw new Error("Item not found.");
        const document = readDocument(openPack(current.bytes, current.relativePath, current.revision, receipt.itemId).file);
        if (!await allowedNow({ itemId: receipt.itemId, relativePath: current.relativePath })) throw new Error("Item not found.");
        if (projectMemory) await recordMemoryActivity("saveAt");
        const item = { ...summary(receipt.itemId, current.relativePath, current.revision, document.content.title, document, Boolean(readVaultPublicationFromPack(current.bytes))), ...workspaceSelection,
          url: workspaceLink(identity.id, { item: receipt.itemId }) };
        return { ...receipt, item, ...((name === "create_item" || name === "add_feed") ? { receipt: { item_id: item.id, kind: item.kind, saved_to: item.folder_path, title: item.title, path: item.path, url: item.url } } : {}) };
      };
      if (name === "create_item" || name === "add_feed" || actorType === "human" || location.receiptOnly) return json(await action());
      const agentPresence = await import("./vault-agent-presence");
      const edit = args.text_edit as import("./vault-mutations").VaultTextEdit | undefined;
      let replayBaseline: string | undefined;
      const presence = { ...location, itemId: String(args.id), actorUserId: userId,
        connectionName, connectionId, subagent,
        authorize: (path: string) => authorize(String(args.id), path, false),
        target: edit && typeof args.if_match_hash === "string" ? { edit, revision: args.if_match_hash, onBaseline: (value: string) => { replayBaseline = value; } } : undefined };
      const before = edit ? await readVaultTextpackIdentity(presence) : null;
      const result = await agentPresence.withVaultAgentPresence(presence, action);
      if (edit && before && before.revision === args.if_match_hash && typeof result.revision === "string" && result.revision !== before.revision) {
        await agentPresence.recordRecentVaultAgentActivity({ ...presence, edit, revision: result.revision, baseline: replayBaseline }).catch(() => {});
      }
      return json(result);
    }
    catch (cause) { return error(cause instanceof Error ? cause.message : "The file command failed."); }
  }
  if (name === "get_workspace") return json({ workspace: { id: identity.id, handle: blog.handle, name: blog.name }, access: { owner, canEdit: owner && canWrite }, capabilities: { tools: VAULT_TOOL_NAMES, fileBased: true, writes: canWrite, publication: false, memberManagement: false, agentChangeRevert: false } });
  if (name === "list_trash") {
    try {
      const trash = await listVaultTrash(location);
      const items = [];
      for (const item of trash.items) if (await allowedNow(item)) items.push({ id: item.itemId, path: item.relativePath, hash: item.revision });
      if (!owner || itemScope || folderScoped) return json({ items, truncated: trash.truncated });
      const { listVaultFolderTrash } = await import("@/lib/store");
      const folderTrash = await listVaultFolderTrash({ ...location, actorUserId: userId, authorize: authorizeTreeOwner });
      return json({ items, folders: folderTrash.folders.map(folder => ({ id: folder.folderId, path: folder.relativePath,
        trash_id: folder.trashId, deleted_at: folder.deletedAt, item_count: folder.itemCount })), truncated: trash.truncated || folderTrash.truncated });
    } catch (cause) { return error(cause instanceof Error ? cause.message : "Could not read Trash."); }
  }
  let bytesRead = 0;
  async function read(item: { itemId: string; relativePath: string }) {
    // Check current identity/path again: a folder move can revoke a folder grant.
    const current = await readVaultTextpackIdentity({ ...location, itemId: item.itemId });
    if (!current || !await allowedNow(current)) return null;
    const pack = await readVaultTextpack({ ...location, itemId: item.itemId });
    if (!pack || !allowed({ itemId: item.itemId, relativePath: pack.relativePath })) return null;
    bytesRead += pack.bytes.byteLength;
    if (bytesRead > 64 * 1024 * 1024) throw new Error("File read budget exceeded; narrow the folder or query.");
    const opened = openPack(pack.bytes, pack.relativePath, pack.revision, item.itemId);
    const document = readDocument(opened.file);
    if (!await allowedNow({ itemId: item.itemId, relativePath: pack.relativePath })) return null;
    const reference = document.presentation.template;
    const template = opened.file.templateJSON ? readTemplate(opened.file, document) : getBuiltinTemplate(reference.id, reference.version);
    const workflow = template ? workflowStatus(document, statusField(template)) : undefined;
    const published = Boolean(readVaultPublicationFromPack(pack.bytes));
    return { ...summary(item.itemId, pack.relativePath, pack.revision, document.content.title, document, published),
      ...(published && { published_url: publicationLink(location.workspaceId, item.itemId) }),
      url: workspaceLink(location.workspaceId, { item: item.itemId }),
      ...(workflow && { workflow_status: workflow }),
      body: document.content.body, document, decisionTemplate: isDecisionTemplate(document.presentation.template.id, opened.file.templateJSON ? template ?? undefined : undefined), markdown: opened.file.markdown };
  }
  // A promoted page retains its document ID and the complete document read
  // contract. Bare folder IDs use the same nesting and grant checks as browsing.
  const documentIdentity = name === "read_item" && typeof args.id === "string" && validVaultItemId(args.id)
    ? await readVaultTextpackIdentity({ ...location, itemId: args.id }) : null;
  const readingFolder = name === "read_item" && !documentIdentity && typeof args.id === "string" && args.id.startsWith("folder_");
  if (readingFolder && (itemScope || args.agent_target)) return error("Item not found.");
  if (name === "read_item" && !readingFolder) {
    const identity = documentIdentity;
    if (!identity || !allowed(identity)) return error("Item not found.");
    const item = await read(identity);
    if (!item) return error("Item not found.");
    const { decisionTemplate, ...readItem } = item;
    const decisionHistory = decisionTemplate
      ? await import("@/lib/store").then(({ readVaultDecisionHistory }) => readVaultDecisionHistory({
        ...location, itemId: item.id, allowed: decisionAllowed, mayWrite: false,
      })).catch(() => null) : null;
    if (decisionTemplate && (decisionHistory?.hash !== item.hash || decisionHistory.next?.id !== item.document.content.fields.supersededBy)) {
      delete item.document.content.fields.supersededBy;
    }
    if (memoryConnection && item.status === "draft" && isReservedProjectMemoryFolder(item.folder_path.split("/")[0])
      && await isVaultMemoryPrivate(location.workspaceId, userId, item.folder_path, item.id).catch(() => false)) {
      await recordMemoryActivity("recallAt");
    }
    if (actorType === "external_agent" && connectionId && !location.receiptOnly) {
      await import("./vault-agent-presence").then(({ recordRecentVaultAgentActivity }) => recordRecentVaultAgentActivity({
        ...location, itemId: item.id, actorUserId: userId, connectionId, revision: item.hash,
        connectionName, subagent, readTarget: args.agent_target as import("./vault-agent-presence").VaultAgentReadTarget | undefined,
        authorize: async relativePath => {
          if (!await allowedNow({ itemId: item.id, relativePath })) throw new Error("Item not found.");
        },
      })).catch(() => {});
    }
    const currentRole = await itemRoleNow({ itemId: item.id, relativePath: item.path });
    if (!currentRole) return error("Item not found.");
    const canEdit = canWrite && currentRole === "editor";
    return json({ item: { ...readItem, ...workspaceSelection, can_edit: canEdit }, markdown: item.markdown, assets: item.document.content.assets,
      ...(decisionHistory?.hash === item.hash && { decision_history: { previous: decisionHistory.previous, next: decisionHistory.next, current: decisionHistory.current } }) });
  }
  const recent = name === "list_items" && args.sort === "modified";
  const manifest = await listVaultTextpacks(recent || args.include_folder_view === true ? { ...location, includeModifiedDates: true } : location);
  const visible = manifest.items.filter(allowed);
  const modifiedDates = manifest.modifiedDates;
  if (recent && modifiedDates) visible.sort((left, right) => (modifiedDates[right.itemId] ?? 0) - (modifiedDates[left.itemId] ?? 0));
  const folderIdentities = manifest.folderIdentities ?? [];
  const idsByPath = new Map(folderIdentities.map(entry => [entry.relativePath, entry.itemId]));
  let folder = typeof args.folder_path === "string" ? args.folder_path.replace(/\/$/, "") : null;
  const folderSelectionId = readingFolder ? args.id : name === "list_items" ? args.folder_id : undefined;
  if (folderSelectionId !== undefined) {
    if (folder !== null || typeof folderSelectionId !== "string" || !validVaultItemId(folderSelectionId)) {
      return error("Provide a folder ID or a folder path.");
    }
    const candidates = folderIdentities.filter(entry => entry.itemId === folderSelectionId);
    if (candidates.length !== 1 || !await canReadFolder(candidates[0].relativePath)) return error("Folder not found.");
    folder = candidates[0].relativePath;
  }
  const recursive = args.recursive === true;
  const includeView = args.include_folder_view === true;
  const includeFolders = readingFolder || args.include_folders === true;
  if (name === "list_items" && includeView && recursive) return error("Read a folder view without recursive listing.");
  const matchesParent = (path: string) => folder === null || parentPath(path) === folder ||
    recursive && (folder === "" || path.startsWith(`${folder}/`));
  const folders = [];
  let landingPage: string | null = null;
  const folderPageIds = new Set<string>();
  async function folderAccess() {
    const currentUser = await getUserIdBySub(sub as string);
    const currentWorkspace = await getBlogEditRecord(blog!.handle);
    if (!currentUser || currentUser !== userId || currentWorkspace?.id !== location.workspaceId) return null;
    const currentMember = await workspaceRole(currentWorkspace);
    const currentGrants = currentMember ? [] : await activeVaultGrants({ ...location, userId: currentUser });
    return { currentMember, currentGrants, canBrowse: (path: string) => withinFolder(path) &&
      Boolean(currentMember || roleForVaultFolder(currentGrants, path)) };
  }
  if (name === "list_folders" || includeFolders) {
    if (folder !== null && !validFolderAgentPath(folder)) return error("Use a workspace-relative folder path.");
    const pages = new Map<string, typeof visible[number] | null>();
    for (const entry of visible) {
      if (!isFolderPage({ path: entry.relativePath, itemId: entry.itemId })) continue;
      const path = parentPath(entry.relativePath);
      pages.set(path, pages.has(path) ? null : entry);
    }
    const candidates = manifest.folders.filter(path => withinFolder(path) && (member || roleForVaultFolder(grants, path)) &&
      (name === "list_folders" || path === folder || matchesParent(path)));
    const entries = [];
    for (const path of candidates) {
      const page = pages.get(path);
      const current = page && await readVaultTextpackIdentity({ ...location, itemId: page.itemId });
      entries.push({ path, page: current && current.relativePath === page?.relativePath ? current : null });
    }
    const access = await folderAccess();
    if (!access) return error("Workspace access changed.");
    const { currentMember, currentGrants, canBrowse } = access;
    for (const { path, page } of entries) {
      if (!canBrowse(path)) continue;
      const authorizedPage = page && (currentMember || roleForVaultItem(currentGrants, page.itemId, page.relativePath)) ? page : null;
      const folderId = idsByPath.get(path);
      const id = folderId ?? authorizedPage?.itemId ?? null;
      const parent = parentPath(path);
      if (authorizedPage) folderPageIds.add(authorizedPage.itemId);
      if (name !== "list_folders" && path === folder) {
        landingPage = authorizedPage?.itemId ?? null;
        continue;
      }
      const title = path.split("/").at(-1)!;
      folders.push({ id, kind: "folder", path, name: title, title, parent_path: canBrowse(parent) ? parent : null,
        page_id: authorizedPage?.itemId ?? null, hash: authorizedPage?.revision ?? null,
        url: workspaceLink(location.workspaceId, { folder: path, folderId }) });
    }
    if (name === "list_folders") return json({ folders, ...(currentMember === "editor" && owner && !folderScoped && { base_manifest_revision: manifest.revision }) });
  }
  const limit = Math.min(name === "search" ? 50 : 100, Math.max(1, typeof args.limit === "number" ? args.limit : name === "search" ? 25 : 50));
  const terms = typeof args.query === "string" ? args.query.toLocaleLowerCase().split(/\s+/).filter(Boolean) : [];
  if (name === "search" && !terms.length) return error("Enter a search query.");
  const items = [];
  if (name === "search") {
    const ranked = args.mode === "ranked";
    const candidates = searchFolder === undefined ? visible : visible.filter((item) => item.relativePath.startsWith(searchFolder + "/"));
    const query = String(args.query);
    const found = ranked ? await searchVaultTextpacks(location, candidates, query, undefined, "ranked")
      : await searchVaultTextpacks(location, candidates, query);
    let remainingPreviewBytes = 64 * 1024 * 1024;
    let previewSkipped = false;
    for (const hit of found.items) {
      const entry = candidates.find((item) => item.relativePath === hit.path);
      if (!entry) continue;
      const current = await readVaultTextpackIdentity({ ...location, itemId: entry.itemId });
      if (!current || current.relativePath !== hit.path || current.revision !== entry.revision) {
        previewSkipped ||= ranked;
        continue;
      }
      if (!await allowedNow(current)) continue;
      const preview = await readVaultPreview({ ...location, itemId: entry.itemId, metadataOnly: true, maxBytes: remainingPreviewBytes });
      if (preview) remainingPreviewBytes -= preview.sourceBytes;
      else previewSkipped = true;
      const after = await readVaultTextpackIdentity({ ...location, itemId: entry.itemId });
      if (!preview || !after || after.revision !== current.revision || after.relativePath !== current.relativePath) {
        previewSkipped ||= ranked;
        continue;
      }
      if (!await allowedNow(after)) continue;
      items.push({ ...hit, ...summary(entry.itemId, after.relativePath, after.revision, preview.title, preview.document, Boolean(preview.publishedAt)),
        url: workspaceLink(location.workspaceId, { item: entry.itemId }),
        ...(preview.publishedAt && { published_url: publicationLink(location.workspaceId, entry.itemId) }) });
      if (items.length >= limit) break;
    }
    return json({ query: args.query, results: items, items, truncated: previewSkipped || found.truncated || found.items.length > limit });
  }
  let design: ReturnType<typeof resolveFolderView> = null;
  let query: FolderRecordQuery | null = null;
  if (includeView) {
    if (folder === null || !validFolderAgentPath(folder)) return error("Provide a folder ID or an exact folder path to read its view.");
    if (!await canReadFolder(folder) || !manifest.folders.includes(folder) && folder !== "") return error("Folder not found.");
    try {
      design = resolveFolderView((await listVaultFolderViews({ ...location, folder })).files, folder);
      query = readFolderRecordQuery(design?.document.content.fields[FOLDER_RECORD_QUERY_FIELD]);
    }
    catch (cause) { return error(cause instanceof Error ? cause.message : "The folder view could not be read."); }
  }
  const layout = folderCollectionTemplate(design);
  const collection = layout ? selectCollectionView(layout.collection, layout.collection.defaultView ?? "") : undefined;
  const group = layout && collection ? statusField({ ...layout, collection }, true) : undefined;
  const boardItems: { id: string; field: string; value: string; path: string }[] = [];
  const queried = query ? await import("@/lib/vault/folder-record-query.server").then(({ queryVaultFolderRecords }) =>
    queryVaultFolderRecords(location, query!, manifest, { allows: entry => Boolean(allowed(entry)), allowsFolder: canReadFolder })) : null;
  let scanned = 0;
  for (const entry of queried?.items ?? visible) {
    if ((!queried && !matchesParent(entry.relativePath)) || entry.relativePath === design?.path || folderPageIds.has(entry.itemId)) continue;
    if (++scanned > 500) break;
    if (!await allowedNow(entry)) continue;
    const preview = await readVaultPreview({ ...location, itemId: entry.itemId, metadataOnly: true });
    const current = await readVaultTextpackIdentity({ ...location, itemId: entry.itemId });
    if (!preview || !current || current.relativePath !== entry.relativePath || current.revision !== entry.revision || !await allowedNow(current)) continue;
    const reference = preview.document.presentation.template;
    if (includeFolders && entry.relativePath.split("/").at(-1) === FOLDER_VIEW_FILENAME &&
      preview.document.content.fields[FOLDER_VIEW_FIELD] === "v1") {
      try {
        const pinned = await readVaultTemplate({ ...location, itemId: entry.itemId });
        if (!await allowedNow(current)) continue;
        if (pinned?.path === current.relativePath && pinned.hash === current.revision &&
          readFolderView({ ...pinned, documentJSON: JSON.stringify(preview.document) })) continue;
      } catch { /* Keep an ordinary or malformed file visible. */ }
    }
    if (recent && (Object.hasOwn(preview.document.content.fields, FOLDER_VIEW_FIELD) ||
      preview.document.content.fields.texttextRecordType === "template-retirement")) continue;
    let workflow: ReturnType<typeof workflowStatus>;
    if (group && layout && !preview.incompleteFields?.includes("*") && !preview.incompleteFields?.includes(FIELD_PREFIX + group.id)) {
      if (reference.id === layout.id && reference.version === layout.version ||
          reference.id === ADOPTED_BOARD_NOTE_ID && group.id === "status" && isStandardAgentBoard(layout)) {
        workflow = workflowStatus(preview.document, group);
      } else if (isPortableFolderDesign(layout.id)) {
        const pinned = await readVaultTemplate({ ...location, itemId: entry.itemId }).catch(() => null);
        if (!await allowedNow(current)) continue;
        if (pinned?.hash === current.revision && pinned.path === current.relativePath
          && matchesPortableFolderDesign(layout, reference, pinned.templateJSON)) {
          workflow = workflowStatus(preview.document, group);
        }
      }
    }
    const stage = workflow?.value && group?.workflow && group.options.some(option => option.value === workflow.value)
      ? group.workflow.completed.includes(workflow.value) ? "completed"
        : group.workflow.initial === workflow.value ? "initial" : "active"
      : undefined;
    if (workflow?.value) boardItems.push({ id: entry.itemId, field: workflow.field, value: workflow.value, path: current.relativePath });
    items.push({ id: entry.itemId, path: current.relativePath, hash: current.revision, title: preview.title, excerpt: preview.excerpt,
      url: workspaceLink(location.workspaceId, { item: entry.itemId }),
      ...(includeFolders && { kind: "document" }),
      ...(recent && { ...summary(entry.itemId, current.relativePath, current.revision, preview.title, preview.document, Boolean(preview.publishedAt)),
        updated_at: preview.updatedAt, ...(preview.publishedAt && { published_url: publicationLink(location.workspaceId, entry.itemId) }) }),
      ...(includeView && { status: preview.publishedAt ? "published" : "draft", template_id: reference.id, template_version: reference.version,
        ...(workflow && { workflow_status: workflow }), ...(stage && { workflow_stage: stage }) }) });
    if (items.length >= limit) break;
  }
  const moveTimes = boardItems.length ? await readVaultHumanBoardMoveTimes(location.workspaceId, boardItems) : new Map<string, string>();
  for (const { id, path } of boardItems) {
    if (moveTimes.has(id) && !await allowedNow({ itemId: id, relativePath: path })) return error("Item access changed.");
  }
  if (includeView && folder !== null && !await canReadFolder(folder)) return error("Folder not found.");
  if (folderSelectionId && folder !== null && !await canReadFolder(folder)) return error("Folder not found.");
  const access = includeFolders ? await folderAccess() : null;
  if (includeFolders && !access) return error("Workspace access changed.");
  const browsableParent = (path: string) => access?.canBrowse(parentPath(path)) ? parentPath(path) : null;
  const visibleFolders = access ? folders.filter(entry => access.canBrowse(entry.path))
    .map(entry => ({ ...entry, parent_path: browsableParent(entry.path) })) : folders;
  const visibleItems = access && !access.currentMember ? items.filter(item => roleForVaultItem(access.currentGrants, item.id, item.path)) : items;
  if (folderSelectionId && folder !== null) {
    const latest = await listVaultTextpacks(location);
    if (!latest.folderIdentities?.some(entry => entry.relativePath === folder && entry.itemId === folderSelectionId) || !await canReadFolder(folder)) return error("Folder not found.");
  }
  const container = readingFolder && folder !== null && typeof folderSelectionId === "string" ? {
    id: folderSelectionId, kind: "folder", path: folder, title: folder.split("/").at(-1),
    parent_path: browsableParent(folder), page_id: landingPage, url: workspaceLink(location.workspaceId, { folder, folderId: folderSelectionId }),
  } : null;
  return json({ ...(container && { item: container }), items: [...visibleItems.map(item => {
    const time = moveTimes.get(item.id);
    return { ...item, ...(time && { last_human_board_move_at: time }), ...(access && { parent_path: browsableParent(item.path) }) };
  }), ...visibleFolders.slice(0, Math.max(0, limit - visibleItems.length))], truncated: Boolean(queried?.incomplete) || scanned > 500 || items.length >= limit || visibleItems.length + visibleFolders.length > limit,
    ...(includeView && folder !== null && { folder_view: {
      path: folder, hash: design?.hash ?? null, url: workspaceLink(location.workspaceId, { folder, folderId: idsByPath.get(folder) }),
      layout: collection?.layout ?? "standard",
      ...(queried && { scope: "query", query_incomplete: queried.incomplete }),
      ...(layout && { template_id: layout.id, template_version: layout.version }),
      ...(group && { group_by: group.id, columns: group.options }),
    } }) });
}
