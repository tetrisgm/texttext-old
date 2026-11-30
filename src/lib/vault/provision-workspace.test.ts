import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { parseTextpack, buildTextpack } from "@/lib/github/textpack";
import { replacePackIdentity } from "@/local-vault/pack";
import { provisionFileWorkspace } from "./provision-workspace";
import { ensureVaultFolders, listVaultTextpacks, writeVaultTextpack } from "./server-store";

it("starts empty and preserves existing user content when setup resumes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "texttext-provision-"));
  const location = { root, workspaceId: "fresh-workspace" };
  try {
    await provisionFileWorkspace(location);
    expect(await listVaultTextpacks(location)).toMatchObject({ folders: [], items: [] });

    await ensureVaultFolders(location, ["Blog"]);
    const itemId = "63567e01-12a7-4683-8610-6c4450b7cd3a";
    const pack = parseTextpack(await readFile(path.resolve("presets/builtin/note.textpack")));
    const bytes = buildTextpack("note", { ...pack, markdown: replacePackIdentity(pack.markdown, itemId) });
    const result = await writeVaultTextpack({
      ...location, itemId,
      relativePath: "Blog/Research.textpack", operationId: "create-research",
      baseRevision: null, bytes,
    });
    expect(result.status).toBe("written");
    const before = await listVaultTextpacks(location);
    await provisionFileWorkspace(location);
    expect(await listVaultTextpacks(location)).toEqual(before);
    expect(await readFile(path.join(root, location.workspaceId, "Blog/Research.textpack"))).toEqual(Buffer.from(bytes));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
