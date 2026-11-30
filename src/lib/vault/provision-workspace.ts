import { ensureVaultFolders, type VaultLocation } from "./server-store";

/** Initialize storage without choosing an organization or creating sample documents. */
export async function provisionFileWorkspace(location: VaultLocation) {
  await ensureVaultFolders(location, []);
}
