import { createHash } from "node:crypto";
import type { WorkspaceToolInput } from "@/lib/ai/tools";
import { listVaultTextpacks, setVaultFolderTemplate } from "@/lib/store";
import { validVaultItemId } from "@/lib/vault/folder-identity";
import type { VaultTemplateContext } from "./vault-templates";

export async function makeVaultFolderView(args: WorkspaceToolInput<"make_view">, context: VaultTemplateContext & { canReadFolder: (folder: string) => Promise<boolean> }) {
  const authorizeFolder = context.authorizeFolder;
  if (!authorizeFolder) throw new Error("Folder editing is required.");
  if (args.source_record_id && !validVaultItemId(args.source_record_id)) throw new Error("Choose a valid source record.");
  const folder = args.folder_path;
  await authorizeFolder(folder);
  const location = { receiptOnly: context.receiptOnly, root: context.root, workspaceId: context.workspaceId };
  const manifest = folder || args.query?.source_folder_id ? await listVaultTextpacks(location) : null;
  const folderId = manifest?.folderIdentities.find(entry => entry.relativePath === folder)?.itemId ?? null;
  if (folder && !folderId) throw new Error("The folder was moved or is unavailable.");
  if (args.query?.source_folder_id) {
    const source = manifest?.folderIdentities.find(entry => entry.itemId === args.query?.source_folder_id);
    if (!source || !await context.canReadFolder(source.relativePath)) throw new Error("The query source folder is unavailable.");
  }
  const operationId = createHash("sha256").update(JSON.stringify([context.actorUserId, "make_view", args.idempotency_key])).digest("hex");
  const view = await setVaultFolderTemplate({ ...location, target: "collection", folder, operationId,
    expectedRevision: args.if_match_hash ?? null,
    makeView: { layout: args.layout, folderId, sourceRecordId: args.source_record_id, query: args.query },
    actorUserId: context.actorUserId, actorType: context.actorType, beforeCommit: authorizeFolder,
    beforeTemplateRead: (id, path) => context.authorize(id, path, false) });
  if (view.status === "conflict") throw new Error("The folder view changed. Read it again before replacing its design.");
  return { ...view, folder_path: folder, folder_id: folderId, layout: args.layout };
}
