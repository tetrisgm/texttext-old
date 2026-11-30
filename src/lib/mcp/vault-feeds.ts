import { validatePortableFolderPath } from "@/lib/vault/portable-folder-path";
import { publicFeedURL } from "@/lib/vault/rss";
import { readVaultFeed } from "@/lib/vault/rss-feed.server";
import { mutateVaultTool, type VaultMutationContext } from "./vault-mutations";

/** Reuse the ordinary marked bookmark and durable write used by the file UI. */
export async function addVaultFeed(args: Record<string, unknown>, context: VaultMutationContext, signal?: AbortSignal) {
  if (Object.keys(args).some(key => !["url", "parent_path", "name", "idempotency_key"].includes(key))) throw new Error("Unsupported file feed fields.");
  const url = publicFeedURL(String(args.url ?? ""));
  if (typeof args.parent_path !== "string") throw new Error("Choose a feed folder or pass an empty string for the workspace root.");
  const folder = validatePortableFolderPath(args.parent_path);
  const authorizationPath = folder ? `${folder}/Feed subscription.textpack` : "Feed subscription.textpack";
  if (typeof args.idempotency_key !== "string" || !args.idempotency_key.trim()) throw new Error("A stable idempotency_key is required.");
  if (args.name !== undefined && (typeof args.name !== "string" || !args.name.trim() || args.name.length > 120)) throw new Error("Choose a feed name up to 120 characters.");
  const title = typeof args.name === "string" ? args.name.trim() : new URL(url).hostname;
  // Dynamic publisher metadata cannot change the reviewed retry fingerprint.
  const creation = { title, body: "", kind: "bookmark", folder_path: folder,
    fields: { texttextFeedSubscription: "v1", feedUrl: url },
    idempotency_key: `feed:${args.idempotency_key}` };
  await context.authorize("", authorizationPath, true);
  try {
    const receipt = await mutateVaultTool("create_item", creation, { ...context, receiptOnly: true });
    return context.receiptOnly ? receipt : await mutateVaultTool("create_item", creation, context);
  } catch (error) {
    if (context.receiptOnly || !(error instanceof Error) || error.message !== "No completed receipt exists for this approved operation.") throw error;
  }
  // Existing SSRF-safe UI service; never called during proposal staging.
  if (signal) await readVaultFeed(url, signal);
  else await readVaultFeed(url);
  await context.authorize("", authorizationPath, true);
  return mutateVaultTool("create_item", creation, context);
}
