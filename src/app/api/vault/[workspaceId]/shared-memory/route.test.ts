import { afterEach, expect, it, vi } from "vitest";
import { vaultToolDefinitions } from "@/lib/mcp/vault-contract";

const authenticate = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: authenticate }));
import { GET, PUT } from "./route";

const workspaceId = "49eac719-d5e8-4464-a496-98414e6ed379";
const project = "e88578fa-3e53-45ba-bac9-8988d454abc7";
const url = `https://texttext.test/api/vault/${workspaceId}/shared-memory?project=${project}`;
const params = { params: Promise.resolve({ workspaceId }) };
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("hides controls and tool arguments when the deployment gate is off", async () => {
  vi.stubEnv("TEXTTEXT_SHARED_PROJECT_MEMORY", undefined);
  expect((await GET(new Request(url), params)).status).toBe(404);
  expect((await PUT(new Request(url, { method: "PUT" }), params)).status).toBe(404);
  expect(authenticate).not.toHaveBeenCalled();
  for (const name of ["recall", "remember"]) {
    expect(vaultToolDefinitions().find(tool => tool.name === name)?.inputSchema.properties).not.toHaveProperty("workspace_id");
  }
});

it("requires a human session even when the deployment gate is available", async () => {
  vi.stubEnv("TEXTTEXT_SHARED_PROJECT_MEMORY", "enabled");
  expect((await PUT(new Request(url, { method: "PUT", headers: { Authorization: "Bearer fixture" } }), params)).status).toBe(404);
  expect(authenticate).not.toHaveBeenCalled();
});
