import { afterEach, expect, it, vi } from "vitest";
import { resolveSyncWorkspace } from "./auth";

vi.mock("@/lib/api-tokens", () => ({
  resolveApiToken: async (auth: string) => auth === "Bearer test" ? { sub: "owner", scopes: "sync" } : null,
}));
vi.mock("@/lib/store", () => ({ getOwnedBlog: async () => ({ handle: "example" }) }));
afterEach(() => vi.unstubAllEnvs());

it("retains archive reads and workspace settings while declining legacy file, folder and capture writes", async () => {
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", "/test/vault");
  const request = (method: string, path: string, authorized = true) => new Request("http://localhost/api/sync/v1/" + path, {
    method, headers: authorized ? { authorization: "Bearer test" } : {},
  });
  for (const [method, path] of [["POST", "files"], ["PUT", "files/id"], ["PATCH", "folders/id"], ["DELETE", "files/id"], ["POST", "captures/id"], ["POST", "files/id/assets"]]) {
    expect(await resolveSyncWorkspace(request(method, path))).toHaveProperty("status", 410);
  }
  expect(await resolveSyncWorkspace(request("POST", "files", false))).toHaveProperty("status", 401);
  expect(await resolveSyncWorkspace(request("GET", "files/id"))).toHaveProperty("blog.handle", "example");
  expect(await resolveSyncWorkspace(request("PATCH", "workspace"))).toHaveProperty("blog.handle", "example");
});
