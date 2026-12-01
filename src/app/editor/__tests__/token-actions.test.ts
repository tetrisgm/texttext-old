import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  userId: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  revoke: vi.fn(),
}));

vi.mock("@/auth", () => ({ isAuthConfigured: true }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.currentUser }));
vi.mock("@/lib/store", () => ({ getUserIdBySub: mocks.userId }));
vi.mock("@/lib/api-tokens", () => ({
  createApiToken: mocks.create,
  listApiTokens: mocks.list,
  revokeApiToken: mocks.revoke,
}));

import { createApiTokenAction, listApiTokensAction, revokeApiTokenAction } from "@/app/editor/token-actions";

const accountId = "a1123456-1234-1234-1234-123456789abc";
const tokenId = "b1123456-1234-1234-1234-123456789abc";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentUser.mockResolvedValue({ sub: "linked:provider" });
  mocks.userId.mockResolvedValue(accountId);
  mocks.create.mockResolvedValue({ record: { id: tokenId }, raw: "test-token" });
  mocks.list.mockResolvedValue([{ id: tokenId }]);
  mocks.revoke.mockResolvedValue(true);
});

it("refuses to create, read or revoke tokens after a pinned session changes accounts", async () => {
  mocks.userId.mockResolvedValue("another-account");
  await expect(createApiTokenAction("Drafting", "mcp", accountId)).rejects.toThrow(/account/);
  await expect(listApiTokensAction(accountId)).rejects.toThrow(/account/);
  await expect(revokeApiTokenAction(tokenId, accountId)).rejects.toThrow(/account/);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("runs ordinary token management for the verified account", async () => {
  await expect(createApiTokenAction("Drafting", "mcp", accountId)).resolves.toMatchObject({ id: tokenId });
  await expect(listApiTokensAction(accountId)).resolves.toEqual([{ id: tokenId }]);
  await expect(revokeApiTokenAction(tokenId, accountId)).resolves.toBeUndefined();
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(accountId, "Drafting", { kind: "mcp" });
  expect(mocks.list).toHaveBeenCalledExactlyOnceWith(accountId);
  expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(accountId, tokenId);
});
