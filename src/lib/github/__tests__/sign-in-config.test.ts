import { afterEach, describe, expect, it, vi } from "vitest";

const authConfig = vi.hoisted(() => ({ providerIds: [] as string[] }));
vi.mock("next-auth", () => ({ default: (getConfig: () => { providers: Array<{ id: string }> }) => {
  authConfig.providerIds = getConfig().providers.map(provider => provider.id);
  return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
} }));
vi.mock("next-auth/providers/apple", () => ({ default: () => ({ id: "apple" }) }));
vi.mock("next-auth/providers/credentials", () => ({ default: () => ({ id: "credentials" }) }));
vi.mock("next-auth/providers/github", () => ({ default: () => ({ id: "github" }) }));
vi.mock("next-auth/providers/google", () => ({ default: () => ({ id: "google" }) }));
vi.mock("next-auth/providers/nodemailer", () => ({ default: () => ({ id: "nodemailer" }) }));
import { githubSignInConfig } from "../app.server";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("GitHub sign-in configuration", () => {
  it("is enabled by the OAuth client credentials alone", () => {
    expect(githubSignInConfig({})).toBeNull();
    expect(githubSignInConfig({ AUTH_GITHUB_ID: " client ", AUTH_GITHUB_SECRET: " secret " })).toEqual({ clientId: "client", clientSecret: "secret" });
  });

  it("registers GitHub as an Auth.js provider without repository-installation secrets", async () => {
    vi.stubEnv("AUTH_GITHUB_ID", "client");
    vi.stubEnv("AUTH_GITHUB_SECRET", "secret");
    vi.stubEnv("GITHUB_APP_ID", "");
    vi.stubEnv("GITHUB_APP_SLUG", "");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
    const auth = await import("../../../auth");
    expect(auth.hasGithubProvider).toBe(true);
    expect(authConfig.providerIds).toContain("github");
    expect(authConfig.providerIds).toHaveLength(1);
  });
});
