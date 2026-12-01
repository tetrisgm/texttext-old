/** Browser OAuth uses the native account's server and explicitly names that account. */
export function accountManagementURL(site: string, accountId: string, destination: "sign-in-methods" | "settings" = "sign-in-methods"): string | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) return null;
  try {
    const url = new URL(site);
    if (url.username || url.password || !(url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) return null;
    const query = new URLSearchParams({ account: accountId });
    const workspace = /^\/vault\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/?$/i.exec(url.pathname)?.[1];
    if (destination === "settings" && workspace) query.set("workspace", workspace);
    url.pathname = `/account/${destination}`;
    url.search = query.toString();
    url.hash = "";
    return url.href;
  } catch { return null; }
}
