import { createHash } from "node:crypto";
import { getBlogEditRecord, getUserIdBySub, listVaultTextpacks, trashVaultFolder } from "@/lib/store";
import type { FrozenFolderTrashPreview } from "@/lib/ai/write-proposal-preview";

type Actor = { sub: string; userId: string | null; handle: string; receiptOnly?: boolean; actorType?: "human" | "ai" | "external_agent" };

async function commandLocation(actor: Actor) {
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  const workspace = await getBlogEditRecord(actor.handle);
  if (!root || !actor.userId || !workspace) throw new Error("File workspace storage is unavailable.");
  const authorize = async () => {
    const [userId, current] = await Promise.all([getUserIdBySub(actor.sub), getBlogEditRecord(actor.handle)]);
    if (userId !== actor.userId || current?.id !== workspace.id || current.ownerId !== userId) {
      throw new Error("Only the current workspace owner can use folder Trash.");
    }
  };
  await authorize();
  return { root, workspaceId: workspace.id, actorUserId: actor.userId, authorize };
}

export function validFolderTrashReview(preview: unknown, args: Record<string, unknown>): preview is FrozenFolderTrashPreview {
  const review = preview as Partial<FrozenFolderTrashPreview> | null | undefined;
  return review?.kind === "folder_trash" && review.tool === "trash_folder_tree" &&
    review.path === args.folder_path && review.folderId === args.folder_id && review.manifestRevision === args.base_manifest_revision &&
    Number.isSafeInteger(review.itemCount) && review.itemCount! >= 0 &&
    Number.isSafeInteger(review.folderCount) && review.folderCount! > 0;
}

export async function previewFolderTrashCommand(actor: Actor, args: Record<string, unknown>): Promise<FrozenFolderTrashPreview> {
  const location = await commandLocation(actor);
  const manifest = await listVaultTextpacks(location);
  await location.authorize();
  const folder = manifest.folderIdentities.find(entry => entry.relativePath === args.folder_path && entry.itemId === args.folder_id);
  if (!folder || manifest.revision !== args.base_manifest_revision) throw new Error("The folder changed. List folders again.");
  const inside = (candidate: string) => candidate.startsWith(`${folder.relativePath}/`);
  if (manifest.problems.some(problem => inside(problem.relativePath) || problem.relativePath === folder.relativePath)) {
    throw new Error("Resolve the folder's file conflicts before moving it to Trash.");
  }
  return {
    kind: "folder_trash", tool: "trash_folder_tree", path: folder.relativePath, folderId: folder.itemId, manifestRevision: manifest.revision,
    itemCount: manifest.items.filter(item => inside(item.relativePath)).length,
    folderCount: 1 + manifest.folders.filter(inside).length,
  };
}

export async function executeApprovedFolderTrash(actor: Actor, args: Record<string, unknown>) {
  const location = await commandLocation(actor);
  return trashVaultFolder({ ...location, relativePath: String(args.folder_path), folderId: String(args.folder_id),
    baseManifestRevision: String(args.base_manifest_revision), receiptOnly: actor.receiptOnly,
    actorType: actor.actorType === "human" ? "human" : "external_agent",
    operationId: createHash("sha256").update(JSON.stringify([actor.userId, "trash_folder_tree", args.idempotency_key])).digest("hex"),
  });
}
