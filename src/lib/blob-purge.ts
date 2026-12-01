import { deleteMediaPrefix, isMediaStorageConfigured } from "@/lib/media-storage";

/** The closed workspace's handle is reserved while this removes only its own
 * legacy media. Canonical assets stay inside their TextPacks. */
export async function purgeWorkspaceBlobs(handle: string): Promise<void> {
  if (!isMediaStorageConfigured()) return;
  for (const area of ["documents", "captures", "editor/media"]) {
    await deleteMediaPrefix(`${area}/${handle}/`);
  }
}
