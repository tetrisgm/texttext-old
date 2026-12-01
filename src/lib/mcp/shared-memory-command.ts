import type { WorkspaceToolInput } from "@/lib/ai/tools";
import { getVaultWorkspaceIdentity, listVaultTextpacks, readVaultItemIndex, readVaultTextpackIdentity } from "@/lib/store";
import { activeVaultGrants, roleForVaultFolder } from "@/lib/vault/grants";
import { authorizeSharedProjectMemory, readSharedMemoryAuthors, resolveSharedProject, sharedProjectMemoryAvailable, SharedMemoryUnavailable } from "@/lib/vault/shared-project-memory.server";
import { rememberProjectRecord, sharedMemoryOperationId, sharedProjectMemoryRecordId } from "@/lib/vault/project-memory-record";
import { recallProjectRecords } from "@/lib/vault/project-memory-record-recall";
import { recordProjectMemoryConnectionActivity } from "@/lib/vault/project-memory-connection-activity";
import { ownSharedActivity } from "@/lib/vault/shared-memory-undo.server";
import { vaultActivityReceiptId } from "@/lib/vault/activity-record";
import type { AuthInfo } from "./types";

const allowedKinds = new Set(["decision", "task", "instruction"]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

export async function executeSharedMemoryCommand(name: "recall" | "remember",
  args: WorkspaceToolInput<"recall"> | WorkspaceToolInput<"remember">, context: {
    root: string; workspaceId: string; userId: string; auth?: AuthInfo; canWrite: boolean;
    link: (item: string) => string | undefined;
  }) {
  const { root, workspaceId, userId, auth, canWrite, link } = context;
  const connectionId = auth?.extra?.presenceConnectionId ?? auth?.extra?.connectionId;
  const revalidate = auth?.revalidate;
  const write = name === "remember";
  if (!sharedProjectMemoryAvailable() || !revalidate || typeof connectionId !== "string" || !uuid.test(connectionId) ||
    auth?.extra?.actorType === "human" || auth?.extra?.actorType === "ai") throw new SharedMemoryUnavailable();
  const actor = { userId, connectionId, canWrite, revalidate };
  const location = { root, workspaceId };
  const project = await resolveSharedProject({ ...location, projectId: args.project_id, beforeRead: async () => {
    const workspace = await getVaultWorkspaceIdentity(workspaceId);
    return Boolean(workspace && (workspace.ownerId === userId || (await activeVaultGrants({ ...location, userId })).length) &&
      await revalidate(write));
  } });
  if (userId !== project.ownerId && !roleForVaultFolder(await activeVaultGrants({ ...location, userId }), project.relativePath)) {
    throw new SharedMemoryUnavailable();
  }
  const authorized = await authorizeSharedProjectMemory(project, actor, write);
  const connectionName = text(auth?.extra?.connectionName, 120).replace(/[\u0000-\u001f\u007f]/g, "") || "Connected agent";
  const folder = project.relativePath;
  const summary = { project_id: project.projectId, folder_id: project.folderId, folder_path: folder,
    memory_enabled: true, private: false, shared: true, status: "ready",
    can_save: canWrite && authorized.role === "editor" && authorized.settings.mode === "recall_save" &&
      authorized.settings.connectionMode === "recall_save",
    audience: "People with access to this project folder" };

  if (name === "remember" && "type" in args) {
    if (!allowedKinds.has(args.type)) throw new Error("Save sources and session notes to your private notebook.");
    if (args.source) {
      const source = URL.parse(args.source);
      if (!source || !["http:", "https:"].includes(source.protocol) || source.username || source.password) {
        throw new Error("Use a source URL without credentials.");
      }
    }
    const record = { ...args, project_id: project.recordProjectId };
    if (args.if_match_hash) {
      const itemId = sharedProjectMemoryRecordId(workspaceId, record);
      const author = (await readSharedMemoryAuthors(project, [itemId])).get(itemId);
      if (author?.userId !== userId) throw new Error("Only the original author can revise this shared topic through memory.");
    }
    const receipt = await rememberProjectRecord(record, {
      ...location, actorUserId: userId, actorType: "external_agent", receiptOnly: false, folder,
      shared: { projectId: project.projectId, connectionName, ...(args.subagent && { subagent: args.subagent }) },
      authorize: async (_itemId, path) => {
        if (path.split("/").slice(0, -1).join("/") !== folder) throw new SharedMemoryUnavailable();
        await authorizeSharedProjectMemory(project, actor, true);
      },
    });
    if (receipt.status !== "written") throw new Error("This shared topic already exists. Read its current revision before revising it.");
    await recordProjectMemoryConnectionActivity(userId, connectionId, "saveAt").catch(() => {});
    const id = vaultActivityReceiptId(workspaceId, sharedMemoryOperationId(userId, record.project_id, args.idempotency_key));
    const activity = await ownSharedActivity(project, userId, id);
    const url = link(receipt.itemId);
    const undoQuery = new URLSearchParams({ account: userId, sharedWorkspace: workspaceId, sharedFolder: project.folderId, sharedActivity: id });
    const undoPath = `/connect?${undoQuery}#shared-project-memory`;
    const undo_url = activity ? (url?.startsWith("http") ? new URL(undoPath, url).href : undoPath) : undefined;
    return { ...receipt, ...summary, type: args.type, topic_key: args.topic_key, url, ...(undo_url && { undo_url }) };
  }

  const manifest = await listVaultTextpacks({ ...location, includeModifiedDates: true });
  const indexed = await readVaultItemIndex(location, manifest.items.filter(item => item.relativePath.startsWith(folder + "/")));
  const typed = indexed.rows.filter(row => !row.published && row.fields.texttextSharedMemory === true &&
    row.fields.projectId === project.recordProjectId && allowedKinds.has(String(row.fields.texttextRecordType)));
  const authors = await readSharedMemoryAuthors(project, typed.map(row => row.itemId));
  const rows = typed.filter(row => authors.has(row.itemId));
  const authorize = async () => Boolean(await authorizeSharedProjectMemory(project, actor, false));
  const records = await recallProjectRecords(location, { ...indexed, rows, projectId: project.recordProjectId,
    modifiedDates: manifest.modifiedDates ?? {}, authorize, link });
  const reference = [];
  for (const row of rows.filter(row => row.fields.texttextRecordType === "instruction")
    .sort((a, b) => (manifest.modifiedDates?.[b.itemId] ?? 0) - (manifest.modifiedDates?.[a.itemId] ?? 0))) {
    if (reference.length >= 4) break;
    const current = await readVaultTextpackIdentity({ ...location, itemId: row.itemId });
    if (!current || current.revision !== row.revision || current.relativePath !== row.relativePath) continue;
    reference.push({ statement: text(row.fields.statement, 360), author: authors.get(row.itemId)?.name,
      url: link(row.itemId), reference_only: true });
  }
  await authorize();
  await recordProjectMemoryConnectionActivity(userId, connectionId, "recallAt").catch(() => {});
  if (auth?.extra?.codexMemoryStartup === true) {
    await recordProjectMemoryConnectionActivity(userId, connectionId, "startupAt").catch(() => {});
  }
  return { workspace: { id: workspaceId }, project: { ...summary, instructions: null },
    ...records, last_session_note: null, reference_instructions: reference };
}
