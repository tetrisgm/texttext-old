import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clientId = "https://chatgpt.com/oauth/client.json";
const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const metadata = { client_id: clientId, redirect_uris: [redirect],
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] };

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe("pinned ChatGPT client metadata", () => {
  it("fetches only the fixed document and accepts its stable callback", async () => {
    const fetcher = vi.fn(async (url: string) => {
      expect(url).toBe(clientId);
      return Response.json(metadata);
    });
    vi.stubGlobal("fetch", fetcher);
    const { loadOAuthClients } = await import("@/app/oauth/clients");
    expect(await loadOAuthClients()).toMatchObject([{ clientId, redirectUris: [redirect],
      defaultScope: "sync" }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe(clientId);
  });

  it("fails closed when the published redirect or public-client method changes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...metadata,
      redirect_uris: ["https://attacker.example/callback"] })));
    const { loadOAuthClients } = await import("@/app/oauth/clients");
    await expect(loadOAuthClients()).rejects.toThrow("does not match");
  });

  it("registers a narrowly pinned Codex loopback and a distinct TextText native client", async () => {
    const codex = "https://chatgpt.com/oauth/codex/client.json";
    const fetcher = vi.fn(async () => Response.json({ ...metadata, client_id: codex,
      application_type: "native", token_endpoint_auth_method: "none", redirect_uris: ["http://127.0.0.1/callback"] }));
    vi.stubGlobal("fetch", fetcher);
    vi.stubEnv("NODE_ENV", "production");
    try {
      const { loadOAuthClients } = await import("@/app/oauth/clients");
      const { validateOAuthRedirectUri } = await import("@/lib/oauth");
      const [codexClient] = await loadOAuthClients(codex);
      expect(fetcher).toHaveBeenCalledWith(codex, expect.objectContaining({ redirect: "error" }));
      for (const port of [10372, 43812]) expect(validateOAuthRedirectUri(codexClient, `http://127.0.0.1:${port}/callback`).ok).toBe(true);
      for (const uri of ["http://127.0.0.1:0/callback", "http://127.0.0.1:65536/callback",
        "http://127.0.0.1/callback", "http://127.0.0.1:1265/callback?to=other", "http://127.0.0.1:1265/callback/other",
        "http://localhost:1265/callback", "http://127.0.0.1.example.test:1265/callback", "http://127.1:1265/callback"]) {
        expect(validateOAuthRedirectUri(codexClient, uri).ok).toBe(false);
      }
      const [native] = await loadOAuthClients("texttext-native-cli");
      expect(native.name).toBe("TextText native CLI");
      expect(validateOAuthRedirectUri(native, "http://localhost:42675/callback").ok).toBe(true);
      expect(validateOAuthRedirectUri(native, "http://localhost:42676/callback").ok).toBe(false);
      expect(await loadOAuthClients("https://claude.ai/oauth/claude-code-client-metadata")).toEqual([]);
      expect(await loadOAuthClients("https://example.test/claimed-client.json")).toEqual([]);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllEnvs(); }
  });
});
