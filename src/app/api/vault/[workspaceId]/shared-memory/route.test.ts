import { afterEach, expect, it, vi } from "vitest";
import { vaultToolDefinitions } from "@/lib/mcp/vault-contract";

const { authenticate, resolve, read, preview } = vi.hoisted(() => ({ authenticate: vi.fn(), resolve: vi.fn(), read: vi.fn(), preview: vi.fn() }));
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: authenticate }));
vi.mock("@/lib/vault/shared-project-memory.server", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/vault/shared-project-memory.server")>(),
  resolveSharedProject: resolve, readSharedMemoryControls: read,
}));
vi.mock("@/lib/vault/shared-memory-undo.server", () => ({ previewOwnSharedUndo: preview }));
import { SharedMemoryUnavailable } from "@/lib/vault/shared-project-memory.server";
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


it("does not return folder settings after the folder grant is revoked during preview", async () => {
  vi.stubEnv("TEXTTEXT_SHARED_PROJECT_MEMORY", "enabled");
  authenticate.mockResolvedValue({ root: "/vault", actorUserId: "participant", canUseHumanPresence: true });
  resolve.mockResolvedValue({ root: "/vault", workspaceId, folderId: "project-folder", relativePath: "Project",
    ownerId: "owner", projectId: project });
  let revoked = false;
  read.mockImplementation(async () => {
    if (revoked) throw new SharedMemoryUnavailable();
    return { mode: "recall" };
  });
  preview.mockImplementation(async () => { revoked = true; return null; });
  const response = await GET(new Request(url + "&activity=83e24f73-8465-0ae9-4903-2cd9a70922e6"), params);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("folder_path");
});
