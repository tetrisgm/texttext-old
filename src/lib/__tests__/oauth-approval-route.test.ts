import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: vi.fn(), userId: vi.fn(), workspace: vi.fn(), clients: vi.fn(), issueCode: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "texttext.example" }) }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mock.user }));
vi.mock("@/lib/store", () => ({ getUserIdBySub: mock.userId }));
vi.mock("@/lib/workspace", () => ({ resolveOwnedWorkspace: mock.workspace }));
vi.mock("@/app/oauth/clients", async original => ({
  ...(await original<typeof import("@/app/oauth/clients")>()), loadOAuthClients: mock.clients,
}));
vi.mock("@/lib/oauth", async (original) => ({
  ...(await original<typeof import("@/lib/oauth")>()),
  issueOAuthAuthorizationCode: mock.issueCode,
}));

import { POST } from "@/app/oauth/authorize/approve/route";
import AuthorizePage from "@/app/oauth/authorize/page";
import { CODEX_CLIENT_ID, codexPrivateMemoryAccountBinding } from "@/app/oauth/clients";
import { pkceS256Challenge } from "@/lib/oauth";

const origin = "https://texttext.example";
const resource = `${origin}/api/mcp`;
const clientId = "https://chatgpt.com/oauth/client.json";
const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";

function approve(resourceValue = resource, originValue = origin, fields: Record<string, string> = {}) {
  return POST(new Request(`${origin}/oauth/authorize/approve`, {
    method: "POST",
    headers: { Origin: originValue, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ decision: "approve", response_type: "code",
      client_id: clientId, redirect_uri: redirectUri, scope: "sync", resource: resourceValue,
      code_challenge: pkceS256Challenge("v".repeat(43)), code_challenge_method: "S256",
      state: "opaque-state", ...fields }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TEXTTEXT_PRODUCT_ORIGIN", origin);
  mock.user.mockResolvedValue({ sub: "apple-sub" });
  mock.userId.mockResolvedValue("00000000-0000-4000-8000-000000000001");
  mock.workspace.mockResolvedValue({});
  mock.clients.mockResolvedValue([{ clientId, name: "ChatGPT", redirectUris: [redirectUri],
    defaultScope: "sync" }]);
  mock.issueCode.mockResolvedValue({ code: "woc_test", expiresAt: new Date() });
});
afterEach(() => vi.unstubAllEnvs());

describe("ChatGPT authorization approval", () => {
  it("returns code, state, and exact issuer after signed-in consent", async () => {
    const response = await approve();
    expect(response.status).toBe(303);
    const target = new URL(response.headers.get("location")!);
    expect(target.origin + target.pathname).toBe(redirectUri);
    expect(target.searchParams.get("code")).toBe("woc_test");
    expect(target.searchParams.get("state")).toBe("opaque-state");
    expect(target.searchParams.get("iss")).toBe(origin);
    expect(mock.issueCode).toHaveBeenCalledWith(expect.objectContaining({ resource,
      clientId, redirectUri, scope: "sync" }));
  });

  it("rejects a different resource with an issuer-bearing error", async () => {
    const response = await approve("https://attacker.example/api/mcp");
    expect(response.status).toBe(303);
    const target = new URL(response.headers.get("location")!);
    expect(target.searchParams.get("error")).toBe("invalid_target");
    expect(target.searchParams.get("iss")).toBe(origin);
    expect(mock.issueCode).not.toHaveBeenCalled();
  });

  it("rejects cross-origin consent posts", async () => {
    const response = await approve(resource, "https://attacker.example");
    expect(response.status).toBe(400);
    expect(mock.issueCode).not.toHaveBeenCalled();
  });
});


describe("Codex private memory authorization", () => {
  const codexRedirect = "http://127.0.0.1:51832/callback";
  const codex = { client_id: CODEX_CLIENT_ID, redirect_uri: codexRedirect };
  const consent = { ...codex, decision: "approve-private-memory",
    private_memory_account: codexPrivateMemoryAccountBinding("apple-sub") };

  beforeEach(() => {
    mock.clients.mockResolvedValue([{ clientId: CODEX_CLIENT_ID, name: "Codex",
      redirectUris: ["http://127.0.0.1/callback"], nativeLoopback: "ephemeral", defaultScope: "sync" }]);
  });

  it("renders two explicit submit choices for Codex sync and ordinary authorization for read-only", async () => {
    const query = { ...codex, response_type: "code", resource,
      code_challenge: pkceS256Challenge("v".repeat(43)), code_challenge_method: "S256" };
    const page = async (scope: "read" | "sync") =>
      renderToStaticMarkup(await AuthorizePage({ searchParams: Promise.resolve({ ...query, scope }) }));
    const writable = await page("sync");
    expect(writable).toMatch(/<button(?=[^>]*name="decision")(?=[^>]*value="approve")[^>]*>Authorize<\/button>/);
    expect(writable).toMatch(/<button(?=[^>]*name="decision")(?=[^>]*value="approve-private-memory")[^>]*>Authorize and enable private project memory<\/button>/);
    expect(writable).toContain('name="private_memory_account"');
    expect(writable).not.toContain("checkbox");
    expect(writable).toContain('>Access: Read/write</p>');
    expect(writable).toMatch(/<input(?=[^>]*name="scope")(?=[^>]*type="hidden")(?=[^>]*value="sync")[^>]*>/);
    expect(writable).not.toContain(">sync<");
    const readOnly = await page("read");
    expect(readOnly).toContain('>Access: Read-only</p>');
    expect(readOnly).not.toContain("approve-private-memory");
  });

  it("keeps ordinary authorization unchanged", async () => {
    const response = await approve(resource, origin, { ...codex, private_memory_account: consent.private_memory_account });
    expect(new URL(response.headers.get("location")!).searchParams.get("code")).toBe("woc_test");
    expect(mock.issueCode.mock.calls[0][0]).not.toHaveProperty("enablePrivateMemory");
  });

  it("records explicit private consent only after successful validation", async () => {
    const response = await approve(resource, origin, consent);
    expect(new URL(response.headers.get("location")!).searchParams.get("code")).toBe("woc_test");
    expect(mock.issueCode).toHaveBeenCalledOnce();
    expect(mock.issueCode).toHaveBeenCalledWith(expect.objectContaining({ enablePrivateMemory: true, scope: "sync" }));
  });

  it.each([
    ["deny", { decision: "deny" }],
    ["changed account", { private_memory_account: codexPrivateMemoryAccountBinding("other-sub") }],
    ["read-only grant", { scope: "read" }],
    ["malformed PKCE", { code_challenge: "bad" }],
    ["different client", { client_id: "not-codex" }],
    ["different redirect", { redirect_uri: "https://elsewhere.example/relay" }],
  ])("refuses consent for %s", async (_label, changes) => {
    await approve(resource, origin, { ...consent, ...changes });
    expect(mock.issueCode).not.toHaveBeenCalled();
    expect(mock.workspace).not.toHaveBeenCalled();
  });

  it("returns to the consent page after sign-in without retaining the choice", async () => {
    mock.user.mockResolvedValueOnce(null);
    const response = await approve(resource, origin, consent);
    const signIn = new URL(response.headers.get("location")!);
    expect(signIn.pathname).toBe("/signin");
    expect(signIn.searchParams.get("callbackUrl")).not.toMatch(/decision|private_memory_account/);
    expect(mock.issueCode).not.toHaveBeenCalled();
  });

  it("does not issue a code when the owner's workspace fails to resolve", async () => {
    mock.workspace.mockRejectedValueOnce(new Error("not owned"));
    const response = await approve(resource, origin, consent);
    expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe("server_error");
    expect(mock.issueCode).not.toHaveBeenCalled();
  });
});
