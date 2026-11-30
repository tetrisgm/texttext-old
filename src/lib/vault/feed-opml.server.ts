import { createHash } from "node:crypto";
import { addVaultFeed } from "@/lib/mcp/vault-feeds";
import { buildOpml, MAX_OPML_BYTES, parseOpml, type OpmlImportResult } from "@/lib/reading/opml";
import { validatePortableFolderPath } from "./portable-folder-path";
import { publicFeedURL } from "./rss";
import { listVaultOpmlSources } from "./rss-poll.server";

type Location = { root: string; workspaceId: string };
type Owner = Location & { actorUserId: string; authorize: () => Promise<void> };
export class VaultOpmlInputError extends Error {}
const IMPORT_LIMIT = 50;

export async function exportVaultFeedOpml(location: Location, title: string) {
  const opml = buildOpml({ title, sources: await listVaultOpmlSources(location) });
  if (Buffer.byteLength(opml) > MAX_OPML_BYTES) throw new VaultOpmlInputError("There are too many subscriptions for one OPML export.");
  return opml;
}

export async function importVaultFeedOpml(owner: Owner, input: { opml: string; folder: string }, requestSignal: AbortSignal): Promise<OpmlImportResult> {
  let entries, parent;
  try {
    if (!input.opml.trim() || Buffer.byteLength(input.opml) > MAX_OPML_BYTES) throw new Error("Choose an OPML file up to 2 MB.");
    entries = parseOpml(input.opml);
    parent = validatePortableFolderPath(input.folder);
  } catch (error) {
    throw new VaultOpmlInputError(error instanceof Error ? error.message : "That is not readable OPML.");
  }
  const deadline = AbortSignal.timeout(50_000);
  const signal = AbortSignal.any([requestSignal, deadline]);
  const key = (folder: string, url: string) => JSON.stringify([folder, url]);
  const known = new Set((await listVaultOpmlSources(owner)).map(source => key(source.folder, source.xmlUrl)));
  const results: OpmlImportResult["results"] = [];
  let attempts = 0;
  const authorize = async () => {
    signal.throwIfAborted();
    await owner.authorize();
  };
  for (const entry of entries) {
    requestSignal.throwIfAborted();
    if (deadline.aborted || attempts >= IMPORT_LIMIT) break;
    try {
      const folder = validatePortableFolderPath([parent, entry.folder].filter(Boolean).join("/"));
      const url = publicFeedURL(entry.xmlUrl);
      const identity = key(folder, url);
      if (known.has(identity)) {
        results.push({ url, title: entry.title, status: "existing", folderPath: folder });
        continue;
      }
      attempts++;
      const operation = createHash("sha256").update(identity).digest("hex");
      const name = (entry.title ?? new URL(url).hostname).slice(0, 120).replace(/[\uD800-\uDBFF]$/, "");
      const receipt = await addVaultFeed({ url, parent_path: folder, name, idempotency_key: `opml-${operation}` },
        { ...owner, actorType: "human", authorize }, signal);
      if (receipt.status !== "written") throw new Error("The subscription file changed. Review it before retrying.");
      known.add(identity);
      results.push({ url, title: entry.title, status: "added", folderPath: folder });
    } catch (error) {
      requestSignal.throwIfAborted();
      if (deadline.aborted) break;
      if (error instanceof Response) throw error;
      results.push({ url: entry.xmlUrl, title: entry.title, status: "failed",
        detail: error instanceof Error ? error.message : "Could not add this subscription." });
    }
  }
  await owner.authorize();
  return { results, skipped: entries.length - results.length };
}
