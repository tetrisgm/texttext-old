import { createHash } from "node:crypto";
import { OAUTH_SCOPE, type OAuthAuthorizationRequest, type OAuthClient } from "@/lib/oauth";

// ChatGPT identifies itself with this fixed HTTPS metadata document. Fetching
// only this pinned URL avoids dynamic client registration and SSRF.
const CHATGPT_CLIENT_ID = "https://chatgpt.com/oauth/client.json";
const CHATGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
export const CODEX_CLIENT_ID = "https://chatgpt.com/oauth/codex/client.json";
export function canApproveCodexPrivateMemory(request: OAuthAuthorizationRequest): boolean {
  return request.clientId === CODEX_CLIENT_ID && request.scope === OAUTH_SCOPE;
}

export function codexPrivateMemoryAccountBinding(subject: string): string {
  return createHash("sha256").update("codex-private-memory:").update(subject).digest("hex");
}

const CODEX_REDIRECT = "http://127.0.0.1/callback";
const NATIVE_CLIENT: OAuthClient = {
  clientId: "texttext-native-cli",
  name: "TextText native CLI",
  redirectUris: ["http://localhost:42675/callback"],
  nativeLoopback: "fixed",
  defaultScope: "sync",
};
const cached = new Map<string, { client: OAuthClient; until: number }>();

export async function loadOAuthClients(clientId: string | null = CHATGPT_CLIENT_ID): Promise<OAuthClient[]> {
  if (clientId === NATIVE_CLIENT.clientId) return [NATIVE_CLIENT];
  if (clientId !== CHATGPT_CLIENT_ID && clientId !== CODEX_CLIENT_ID) return [];
  const codex = clientId === CODEX_CLIENT_ID;
  const redirectUri = codex ? CODEX_REDIRECT : CHATGPT_REDIRECT;
  const current = cached.get(clientId);
  if (current && current.until > Date.now()) return [current.client];
  const response = await fetch(clientId, {
    cache: "no-store",
    redirect: "error",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("OAuth client metadata is unavailable");
  const metadata: unknown = await response.json();
  if (!metadata || typeof metadata !== "object") throw new Error("Invalid OAuth client metadata");
  const client = metadata as Record<string, unknown>;
  if (
    client.client_id !== clientId ||
    !Array.isArray(client.redirect_uris) ||
    !client.redirect_uris.includes(redirectUri) ||
    (codex && (client.application_type !== "native" || client.token_endpoint_auth_method !== "none")) ||
    !Array.isArray(client.token_endpoint_auth_methods_supported) ||
    !client.token_endpoint_auth_methods_supported.includes("none") ||
    !Array.isArray(client.grant_types) ||
    !client.grant_types.includes("authorization_code") ||
    !Array.isArray(client.response_types) ||
    !client.response_types.includes("code")
  ) {
    throw new Error("OAuth client metadata does not match the supported flow");
  }
  const verified: OAuthClient = {
    clientId,
    name: codex ? "Codex" : "ChatGPT",
    redirectUris: [redirectUri],
    ...(codex ? { nativeLoopback: "ephemeral" as const } : {}),
    defaultScope: "sync",
  };
  cached.set(clientId, { client: verified, until: Date.now() + 10 * 60_000 });
  return [verified];
}
