/** Server lifecycle only: ordinary CLI/file-engine imports retain Node's default signal behavior. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installReadDrain } = await import("./sync/engine/read-drain");
    installReadDrain();
    const root = process.env.TEXTTEXT_VAULT_ROOT;
    if (process.env.TEXTTEXT_ORACLE_FEED_POLL === "1" && root) {
      const { installVaultFeedPoller } = await import("./lib/vault/rss-poll.server");
      installVaultFeedPoller(root);
    }
  }
}
