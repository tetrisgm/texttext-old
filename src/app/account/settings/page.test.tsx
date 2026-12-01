import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  accountId: vi.fn(),
  profile: vi.fn(),
  workspace: vi.fn(),
  redirect: vi.fn((url: string) => { throw new Error(url); }),
  notFound: vi.fn(() => { throw new Error("Not found"); }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/lib/store", () => ({
  getUserIdBySub: mocks.accountId,
  getVaultAccountProfile: mocks.profile,
  getVaultWorkspaceIdentity: mocks.workspace,
}));
vi.mock("@/lib/permissions", async importOriginal => {
  const { isUuid } = await importOriginal<typeof import("@/lib/permissions")>();
  return { isUuid };
});
vi.mock("@/app/editor/actions", () => ({ updateBlogNameAction: vi.fn() }));
vi.mock("@/components/workspace/AgentInstructionsSettings", () => ({
  AgentInstructionsSettings: ({ accountId, workspaceId }: { accountId: string; workspaceId: string }) =>
    <div data-account={accountId} data-workspace={workspaceId}>Agent instructions</div>,
}));

import Page from "./page";

const account = "a1123456-1234-1234-1234-123456789abc";
const workspace = "b1123456-1234-1234-1234-123456789abc";
const otherAccount = "c1123456-1234-1234-1234-123456789abc";
const props = { searchParams: Promise.resolve({ account, workspace }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ sub: "linked:provider" });
  mocks.accountId.mockResolvedValue(account);
  mocks.profile.mockResolvedValue({ email: "owner@example.test", name: "Account owner" });
  mocks.workspace.mockResolvedValue({ id: workspace, handle: "writer", name: "Writer's workspace", ownerId: account });
});

it("preserves the exact return target when sign-in is needed", async () => {
  mocks.user.mockResolvedValue(null);
  await expect(Page(props)).rejects.toThrow(`/signin?callbackUrl=${encodeURIComponent(`/account/settings?account=${account}&workspace=${workspace}`)}`);
  expect(mocks.profile).not.toHaveBeenCalled();
  expect(mocks.workspace).not.toHaveBeenCalled();
});

it("checks the mapped account before reading profile and workspace details", async () => {
  mocks.accountId.mockResolvedValue(otherAccount);
  const html = renderToStaticMarkup(await Page(props));
  expect(html).toContain("Different account");
  expect(html).not.toContain("Ways to sign in");
  expect(html).not.toContain("Delete account");
  expect(mocks.profile).not.toHaveBeenCalled();
  expect(mocks.workspace).not.toHaveBeenCalled();
});

it("shows account links and binds owner controls to the specified IDs", async () => {
  const html = renderToStaticMarkup(await Page(props));
  expect(html).toContain("owner@example.test");
  expect(html).toContain(`href="/account/sign-in-methods?account=${account}"`);
  expect(html).toContain(`href="/connect?account=${account}"`);
  expect(html).toContain("Workspace name");
  expect(html).toContain(`data-account="${account}" data-workspace="${workspace}"`);
  expect(mocks.workspace).toHaveBeenCalledExactlyOnceWith(workspace);
});

it("retains account controls without disclosing or editing a shared workspace", async () => {
  mocks.workspace.mockResolvedValue({ id: workspace, name: "Someone else's workspace", ownerId: otherAccount });
  const html = renderToStaticMarkup(await Page(props));
  expect(html).toContain("Ways to sign in");
  expect(html).toContain("Delete account");
  expect(html).not.toContain("Workspace name");
  expect(html).not.toContain("Agent instructions");
  expect(html).not.toContain("Someone else");
});

it("does not guess an owned workspace without a valid exact ID", async () => {
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ account, workspace: "Writer's workspace" }) }));
  expect(html).toContain("Ways to sign in");
  expect(html).not.toContain("Workspace name");
  expect(mocks.workspace).not.toHaveBeenCalled();
});
