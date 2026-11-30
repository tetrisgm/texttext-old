import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import type { createVaultFolder as createFolder } from "@/sync/engine/store";
import { tmpdir } from "node:os";
import path from "node:path";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), audit: vi.fn() }));
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: mocks.authorize }));
vi.mock("@/lib/store", async () => {
  const engine = await import("@/sync/engine/store");
  return { createVaultFolder: (input: Parameters<typeof createFolder>[0] & { actorUserId: string; actorType: "human" }) =>
    engine.createVaultFolder({ ...input, audit: { actorType: input.actorType, actorUserId: input.actorUserId }, onReceipt: mocks.audit }) };
});

import { POST } from "./route";

const workspaceId = "8941cc5a-8993-478d-8068-fa0f781cfd48";
const actorUserId = "5325dc62-a5c7-4926-a028-7e2b99740e0e";
const context = { params: Promise.resolve({ workspaceId }) };

describe("first-party folder creation", () => {
  let root: string;
  const access = () => ({ root, workspaceId, actorUserId, fullAccess: true, canEditContent: true, canUseHumanPresence: true });
  const post = (relativePath: string, operationId = crypto.randomUUID()) => POST(new Request("https://texttext.test/folders", {
    method: "POST", body: JSON.stringify({ relativePath, operationId }),
  }), context);

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "texttext-folder-route-"));
    mocks.authorize.mockReset().mockImplementation(async () => access());
    mocks.audit.mockReset().mockResolvedValue(undefined);
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("creates and replays a root folder, creates a nested folder, and rejects collisions", async () => {
    const operation = crypto.randomUUID();
    const first = await post("Projects", operation);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "folder_created", relativePath: "Projects" });
    expect(await (await post("Projects", operation)).json()).toEqual({ status: "folder_created", relativePath: "Projects" });
    expect(await (await post("Projects/Ideas")).json()).toEqual({ status: "folder_created", relativePath: "Projects/Ideas" });
    expect((await post("Missing/Ideas")).status).toBe(409);
    expect((await post("projects")).status).toBe(409);
    expect((await post("../Escape")).status).toBe(400);
  });

  it("refuses a scoped editor and an editor whose permission changed under the writer lock", async () => {
    mocks.authorize.mockResolvedValueOnce({ ...access(), fullAccess: false });
    expect((await post("Denied")).status).toBe(403);
    mocks.authorize.mockResolvedValueOnce(access()).mockResolvedValueOnce({ ...access(), canEditContent: false });
    expect((await post("Revoked")).status).toBe(409);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect((await post("Revoked")).status).toBe(200);
  });
});
