import { createHash } from "node:crypto";
import type { WorkspaceToolInput } from "@/lib/ai/tools";
import { listVaultTextpacks, setVaultFolderTemplate } from "@/lib/store";
import { validVaultItemId } from "@/lib/vault/folder-identity";
import { compileItemTypeBlueprint } from "@/lib/presentation/item-type-blueprint";
import { selectCollectionView } from "@/lib/presentation/collection-views";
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
  let presentation;
  if (args.blueprint) {
    const digest = createHash("sha256").update(JSON.stringify(["view-template", context.workspaceId, folderId, args.blueprint])).digest("hex");
    const id = `local.${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
    presentation = { definition: compileItemTypeBlueprint(args.blueprint, { id }) };
  } else if (args.layout) {
    presentation = { layout: args.layout, sourceRecordId: args.source_record_id };
  } else {
    throw new Error("Choose a layout or a declarative blueprint.");
  }

  const view = await setVaultFolderTemplate({ ...location, target: "collection", folder, operationId,
    expectedRevision: args.if_match_hash ?? null,
    makeView: { ...presentation, folderId, query: args.query },
    actorUserId: context.actorUserId, actorType: context.actorType, beforeCommit: authorizeFolder,
    beforeTemplateRead: (id, path) => context.authorize(id, path, false) });
  if (view.status === "conflict") throw new Error("The folder view changed. Read it again before replacing its design.");
  const collection = presentation.definition?.collection;
  const layout = collection ? selectCollectionView(collection, collection.defaultView ?? "").layout : args.layout;
  return { ...view, folder_path: folder, folder_id: folderId, layout };
}
