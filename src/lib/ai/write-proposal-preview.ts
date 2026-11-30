import type { WorkspaceToolName } from "@/lib/ai/tools";
import type { planFolderMove } from "@/sync/engine/folder-move-plan";

export type FrozenFolderMovePreview = {
  kind: "folder_move";
  tool: "move_folder_tree";
  plan: ReturnType<typeof planFolderMove>;
  reviewedPlanHash: string;
};
export type FrozenFolderTrashPreview = {
  kind: "folder_trash"; tool: "trash_folder_tree"; path: string; folderId: string; manifestRevision: string;
  itemCount: number; folderCount: number;
};

/**
 * What a destructive proposal will actually do, frozen when it is staged.
 *
 * A proposal is only a confirmation if the owner is shown something they can
 * recognise. Ids are not that: "delete 8e185487-8ac0-47de-90d5-3e9d84817fb8"
 * asks a person to approve a string. Titles, folders and whether a thing is
 * public are what someone can actually judge.
 *
 * Frozen, not recomputed at approval, for two reasons. It is what the person
 * saw and agreed to, so it is the honest record of what they consented to. And
 * each entry carries the revision the item was at, so approval can ask whether
 * the world still matches what was shown and refuse the ones that moved.
 */
export type FrozenItemPreview = {
  id: string;
  title: string;
  folderPath: string;
  /** "public" matters: approving the deletion of something people can see is
   *  a different decision from approving a draft. */
  visibility: "public" | "private";
  /** The optimistic-lock token at staging time. Drift means refuse. */
  revision: string | number | null;
  desiredStatus?: "draft" | "published";
  restore?: true;
  asset?: { id: string; label: string; src: string };
  imageImport?: { sourceUrl: string; placement: string };
  /** Set when the item could not be resolved at staging at all. */
  missing?: true;
};

export type FrozenProposalPreview = { kind: "feed"; tool: "add_feed"; sourceUrl: string; folderPath: string; name: string | null } | FrozenFolderMovePreview | FrozenFolderTrashPreview | {
  kind: "items";
  tool: WorkspaceToolName;
  items: FrozenItemPreview[];
} | {
  kind: "trash";
  tool: WorkspaceToolName;
  trashCount: number;
} | {
  kind: "access";
  tool: WorkspaceToolName;
  scopeType: string;
  scopeId: string;
  email?: string;
  role?: string;
  accessId?: string;
  currentRole?: string;
  /** Fingerprint of the access list at staging time. */
  fingerprint: string;
};

/** The sentence the owner is shown, built from the frozen preview. */
export function describeFrozenPreview(preview: FrozenProposalPreview): string {
  if (preview.kind === "feed") return `Fetch ${preview.sourceUrl} and save a private feed subscription${preview.name ? ` named "${preview.name}"` : ""} in "${preview.folderPath}". The publisher will receive this request after approval. Articles are not imported automatically.`;
  if (preview.kind === "folder_move") {
    const { plan } = preview;
    const added = plan.addedAccess.map(access => `${access.email} (${access.role})`).join(", ");
    return `Move "${plan.source}" to "${plan.destination}", including ${plan.items.length} file${plan.items.length === 1 ? "" : "s"} and ${plan.folders.length} folder${plan.folders.length === 1 ? "" : "s"}. File contents and existing access stay intact.${added ? ` Additional access from the destination: ${added}.` : " No additional access is granted."}`;
  }
  if (preview.kind === "folder_trash") {
    return `Move "${preview.path}" to Trash with ${preview.itemCount} file${preview.itemCount === 1 ? "" : "s"} in ${preview.folderCount} folder${preview.folderCount === 1 ? "" : "s"}. You can restore the whole folder tree from Trash.`;
  }
  if (preview.kind === "trash") return `Permanently delete all ${preview.trashCount ?? 0} items and folders in Trash. This cannot be undone.`;
  if (preview.kind === "access") {
    const target = `${preview.scopeType} ${preview.scopeId}`;
    if (preview.tool === "revoke_access") return `Remove ${preview.email ? `"${preview.email}"` : "this person's"} access to ${target}. The change takes effect immediately.`;
    return `Give ${preview.email ? `"${preview.email}"` : "this person"} ${preview.role} access to ${target}. The change takes effect immediately.`;
  }
  const present = preview.items.filter((item) => !item.missing);
  const missing = preview.items.filter((item) => item.missing);
  if (preview.tool === "add_item_asset") return present.length === 1 && present[0].imageImport ? `Fetch an image from ${present[0].imageImport.sourceUrl} and add it to "${present[0].title}" as ${present[0].imageImport.placement === "body_end" ? "a body image" : present[0].imageImport.placement === "cover" ? "the cover" : "a gallery image"}. The source website will receive this request after approval.` : "The image destination could not be found. This change cannot be approved.";
  if (preview.tool === "remove_item_asset") return present.length === 1 && present[0].asset ? `Remove "${present[0].asset.label}" from "${present[0].title}". The image will no longer appear in this item; its file is retained for recovery.` : "The asset could not be found. This change cannot be approved.";
  if (preview.tool === "retire_document_template") {
    return present.length === 1
      ? `Retire "${present[0].title}" from template choices. Existing items keep their appearance and content.`
      : "The template source could not be found. This change cannot be approved.";
  }
  const publicOnes = present.filter((item) => item.visibility === "public");
  const status = present[0]?.desiredStatus;
  const lines = [
    !status && present[0]?.restore
      ? (present.length === 1 ? `Restore "${present[0].title}" from Trash. It will be restored privately.` : `Restore ${present.length} items from Trash.`)
      : null,
    status
      ? `${present.length === 1 ? "Change" : "Change the status of "}${present.length === 1 ? `\"${present[0].title}\"` : `${present.length} items`} to ${status === "published" ? "published" : "draft"}.`
      : null,
    !status && !present[0]?.restore && present.length === 1
      ? `Move "${present[0].title}" to Trash, from ${present[0].folderPath}.`
      : !status && !present[0]?.restore
      ? `Move ${present.length} items to Trash: ${present
          .map((item) => `"${item.title}"`)
          .join(", ")}.`
      : null,
    !status && publicOnes.length
      ? `${publicOnes.length} of them ${publicOnes.length === 1 ? "is" : "are"} published and will stop being visible.`
      : "",
    missing.length
      ? `${missing.length} could not be found and will be skipped.`
      : "",
    !status && !present[0]?.restore ? "Everything moved to Trash stays restorable." : "The owner can review this audience change before it runs.",
  ];
  return lines.filter(Boolean).join(" ");
}

/**
 * Whether the world still matches what the owner was shown.
 *
 * Approving a preview of five drafts must not delete five things that are now
 * published, or five things someone else has since edited. Any drift on an
 * item removes that item from the approval rather than failing the whole
 * thing: the other four are still what the person agreed to.
 */
export function driftedItems(
  frozen: FrozenProposalPreview,
  now: Map<
    string,
    { title: string; folderPath: string; visibility: string; revision: string | number | null }
  >,
): string[] {
  if (frozen.kind !== "items") return [];
  const drifted: string[] = [];
  for (const item of frozen.items) {
    if (item.missing) continue;
    const current = now.get(item.id);
    if (!current) {
      // Gone since staging. Not drift to refuse over: the outcome the person
      // wanted has already happened.
      continue;
    }
    if (
      current.revision !== item.revision ||
      current.visibility !== item.visibility ||
      current.title !== item.title ||
      // The folder was shown and so was approved. A rename or a move changes
      // what "from notes" meant when the person read it.
      current.folderPath !== item.folderPath
    ) {
      drifted.push(item.id);
    }
  }
  return drifted;
}
