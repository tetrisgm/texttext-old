import { closeDatabaseConnections } from "../src/lib/db/client";
import { listVaultTextpacks, readVaultItemIndex } from "../src/lib/store";

async function rebuild() {
  const workspaceId = process.argv[2];
  const root = process.env.TEXTTEXT_VAULT_ROOT;
  if (!workspaceId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workspaceId) || !root) {
    throw new Error("Set TEXTTEXT_VAULT_ROOT and pass one workspace UUID");
  }
  const location = { root, workspaceId };
  const manifest = await listVaultTextpacks(location);
  let indexed = 0;
  let incomplete = manifest.problems.length > 0;
  for (let start = 0; start < manifest.items.length; start += 32) {
    const { rows, incomplete: batchIncomplete } = await readVaultItemIndex(location,
      manifest.items.slice(start, start + 32), undefined, { refresh: true });
    indexed += rows.length;
    incomplete ||= batchIncomplete;
  }
  const final = await listVaultTextpacks(location);
  incomplete ||= final.revision !== manifest.revision;
  console.log(JSON.stringify({ workspaceId, candidates: manifest.items.length, indexed, incomplete }));
  if (incomplete) process.exitCode = 1;
}

rebuild().catch(error => {
  console.error(error instanceof Error ? error.message : "Index rebuild failed");
  process.exitCode = 1;
}).finally(closeDatabaseConnections);
