import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemShareRole } from "@/lib/permissions";
import type { ActiveVaultGrant } from "@/lib/vault/grants";
import { buildTextpack } from "@/lib/github/textpack";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { writeVaultTextpack } from "@/sync/engine/store";

const fixture = vi.hoisted(() => ({
  owner: "11111111-1111-4111-8111-111111111111",
  viewer: "22222222-2222-4222-8222-222222222222",
  shared: "33333333-3333-4333-8333-333333333333",
  personal: "44444444-4444-4444-8444-444444444444",
  target: "55555555-5555-4555-8555-555555555555",
  sibling: "66666666-6666-4666-8666-666666666666",
  grant: null as ItemShareRole | null,
  membership: null as ItemShareRole | null,
  revokeBeforeCommit: false,
}));
const shared = () => ({ id: fixture.shared, handle: "release", name: "Release", ownerId: fixture.owner });
const personal = () => ({ id: fixture.personal, handle: "personal", name: "Personal", ownerId: fixture.viewer });

vi.mock("@/lib/store", async () => {
  const store = await import("@/sync/engine/store");
  return {
    getUserIdBySub: async () => fixture.viewer,
    getOwnedBlog: async () => personal(),
    getVaultWorkspaceIdentity: async (id: string) => id === fixture.shared ? shared() : id === fixture.personal ? personal() : null,
    getBlogEditRecord: async (handle: string) => handle === "release" ? shared() : personal(),
    readVaultTextpack: store.readVaultTextpack,
    readVaultTextpackIdentity: store.readVaultTextpackIdentity,
    mutateVaultDocument: (input: Parameters<typeof store.mutateVaultDocument>[0] & {actorUserId: string; actorType: "external_agent"}) =>
      store.mutateVaultDocument({ ...input,
        audit: { actorUserId: input.actorUserId, actorType: input.actorType },
        onReceipt: async () => {},
        beforeCommit: async path => {
          if (fixture.revokeBeforeCommit) fixture.grant = null;
          await input.beforeCommit?.(path);
        },
      }),
  };
});
vi.mock("@/lib/permissions", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/permissions")>(),
  resolveWorkspaceAccess: async () => ({
    blogId: fixture.shared, userId: fixture.viewer, canView: Boolean(fixture.membership),
    canEditContent: fixture.membership === "editor", canComment: fixture.membership === "commenter",
  }),
}));
vi.mock("@/lib/vault/grants", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/vault/grants")>(),
  activeVaultGrants: async ({ workspaceId }: { workspaceId: string }): Promise<ActiveVaultGrant[]> => fixture.grant && workspaceId === fixture.shared
    ? [{ id: "fixture-share", scope: { type: "item", key: fixture.target }, role: fixture.grant, folderSignature: null }] : [],
}));
vi.mock("../vault-agent-presence", () => ({
  recordRecentVaultAgentActivity: async () => {},
  withVaultAgentPresence: async (_presence: unknown, execute: () => Promise<unknown>) => execute(),
}));
vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: () => false }));

let root: string;
const viewer = (scopes = ["sync"]) => ({
  authInfo: { token: "fixture", clientId: fixture.viewer, scopes, extra: { sub: "viewer", userId: fixture.viewer, connectionId: "viewer" } },
});

beforeEach(async () => {
  Object.assign(fixture, { grant: null, membership: null, revokeBeforeCommit: false });
  root = await mkdtemp(join(tmpdir(), "texttext-shared-document-"));
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", root);
  const seed = (workspaceId: string, itemId: string, label: string) => {
    const document = emptyDocumentSnapshot();
    document.content.title = label;
    document.content.body = label + " body";
    return writeVaultTextpack({ root, workspaceId, itemId, relativePath: label + ".textpack",
      operationId: itemId, baseRevision: null, bytes: buildTextpack(label, { document,
        markdown: `---\ntextTextId: ${itemId}\n---\n\n${label} body` }),
      audit: { actorUserId: fixture.owner, actorType: "human" }, onReceipt: async () => {},
    });
  };
  await seed(fixture.shared, fixture.target, "Shared document");
  await seed(fixture.shared, fixture.sibling, "Unrelated document");
  await seed(fixture.personal, fixture.target, "Same ID in own workspace");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("explicit shared MCP documents", () => {
  it("requires the exact workspace and a live membership or item grant", async () => {
    const { callTool, listTools } = await import("../registry");
    const id = fixture.target, selected = { id, workspace_id: fixture.shared };
    const item = async (args: Record<string, unknown>, scopes?: string[]) => (await callTool("read_item", args, viewer(scopes)));
    expect((await item({ id })).structuredContent?.item).toMatchObject({ body: "Same ID in own workspace body" });
    expect((await item(selected)).isError).toBe(true);
    fixture.grant = "viewer";
    expect((await item(selected)).structuredContent?.item).toMatchObject({ ...selected, body: "Shared document body", can_edit: false });
    expect((await item({ ...selected, id: fixture.sibling })).isError).toBe(true);
    expect((await item(selected, [`item:${id}:edit`])).isError).toBe(true);
    expect((await callTool("search", { query: "Shared", workspace_id: fixture.shared }, viewer())).isError).toBe(true);
    expect((await item({ ...selected, workspace_id: fixture.sibling })).isError).toBe(true);
    fixture.grant = "editor";
    expect((await item(selected, ["read"])).structuredContent?.item).toMatchObject({ can_edit: false });
    fixture.membership = "viewer";
    expect((await item(selected)).structuredContent?.item).toMatchObject({ can_edit: false });
    fixture.grant = null;
    expect((await item({ ...selected, id: fixture.sibling })).structuredContent?.item).toMatchObject({ can_edit: false });
    fixture.membership = null;
    expect((await item(selected)).isError).toBe(true);
    for (const name of ["read_item", "update_item"]) {
      expect(listTools().find(tool => tool.name === name)?.inputSchema.properties?.workspace_id).toMatchObject({ format: "uuid" });
    }
  });

  it("rechecks permission for a guarded edit, its exact retry and its commit", async () => {
    const { callTool } = await import("../registry");
    const selected = { id: fixture.target, workspace_id: fixture.shared };
    const read = async () => (await callTool("read_item", selected, viewer())).structuredContent!.item as { hash: string; body: string };
    fixture.grant = "viewer";
    const initial = await read();
    const edit = { ...selected, body: "Accepted viewer test edit", if_match_hash: initial.hash, idempotency_key: "one-shared-edit" };
    const update = (args = edit) => callTool("update_item", args, viewer());
    expect((await update()).isError).toBe(true);
    fixture.grant = "editor";
    const saved = await update();
    expect(saved.isError).toBeUndefined();
    const accepted = await read();
    expect(accepted.body).toBe(edit.body);
    expect(accepted.hash).not.toBe(initial.hash);
    expect((await update()).structuredContent?.revision).toBe(accepted.hash);
    fixture.revokeBeforeCommit = true;
    expect((await update({ ...edit, body: "Racing revoke", if_match_hash: accepted.hash, idempotency_key: "revoked-during-write" })).isError).toBe(true);
    expect((await update()).isError).toBe(true);
    expect((await callTool("read_item", selected, viewer())).isError).toBe(true);
    fixture.grant = "viewer";
    expect(await read()).toMatchObject({ body: accepted.body, hash: accepted.hash, can_edit: false });
    expect((await update()).isError).toBe(true);
  });
});
