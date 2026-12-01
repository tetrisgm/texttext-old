import { beforeEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  currentUser: vi.fn(),
  userId: vi.fn(),
  summary: vi.fn(),
  identities: vi.fn(),
  deleteAccount: vi.fn(),
}));

vi.mock("@/auth", () => ({ isAuthConfigured: true }));
vi.mock("@/lib/session", () => ({ getCurrentUser: fixture.currentUser }));
vi.mock("@/lib/store", () => ({ getUserIdBySub: fixture.userId, listUserIdentities: fixture.identities }));
vi.mock("@/lib/account-deletion", () => ({
  getAccountDeletionSummary: fixture.summary,
  executeAccountDeletion: fixture.deleteAccount,
}));

import { GET, POST } from "./route";

const account = "a1123456-1234-1234-1234-123456789abc";
const otherAccount = "b1123456-1234-1234-1234-123456789abc";
const endpoint = "https://texttext.test/api/account";
const summary = { userId: account, sub: "canonical:provider", email: "owner@example.test", workspaceCount: 2, documents: 5 };
const read = (id: string) => GET(new Request(`${endpoint}?account=${id}`));
const confirm = (id: string | undefined, confirmation: string) => POST(new Request(endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ operation: "delete-account", confirmation, account: id }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.currentUser.mockResolvedValue({ sub: "linked:provider" });
  fixture.userId.mockResolvedValue(account);
  fixture.summary.mockResolvedValue(summary);
  fixture.identities.mockResolvedValue([{ provider: "google" }]);
  fixture.deleteAccount.mockResolvedValue({ complete: true });
});

it("uses the linked session's mapped account ID for the private overview", async () => {
  const response = await read(account);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toMatchObject({ identities: ["google"], confirmationPhrase: summary.email, workspaceCount: 2, documents: 5 });
  expect(fixture.userId).toHaveBeenCalledExactlyOnceWith("linked:provider");
  expect(fixture.summary).toHaveBeenCalledExactlyOnceWith(account);
});

it("denies a stale page before reading the deletion summary or mutating", async () => {
  fixture.userId.mockResolvedValue(otherAccount);
  expect((await read(account)).status).toBe(404);
  expect((await confirm(account, summary.email)).status).toBe(404);
  expect(fixture.summary).not.toHaveBeenCalled();
  expect(fixture.deleteAccount).not.toHaveBeenCalled();
});

it("requires an account binding and a matching confirmation phrase", async () => {
  expect((await confirm(undefined, summary.email)).status).toBe(404);
  expect((await confirm(account, "wrong password")).status).toBe(400);
  expect(fixture.deleteAccount).not.toHaveBeenCalled();
});

it.each([true, false])("runs the confirmed deletion and clears sessions (complete: %s)", async complete => {
  fixture.deleteAccount.mockResolvedValue({ complete });
  const response = await confirm(account, " OWNER@EXAMPLE.TEST ");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, complete });
  expect(response.cookies.getAll()).toHaveLength(2);
  expect(response.cookies.getAll().every(cookie => cookie.value === "")).toBe(true);
  expect(fixture.summary).toHaveBeenCalledExactlyOnceWith(account);
  expect(fixture.deleteAccount).toHaveBeenCalledExactlyOnceWith(summary);
});

it("rejects form-compatible POST bodies before looking up or deleting an account", async () => {
  const response = await POST(new Request(endpoint, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ operation: "delete-account", account, confirmation: summary.email }),
  }));
  expect(response.status).toBe(415);
  expect(fixture.currentUser).not.toHaveBeenCalled();
  expect(fixture.deleteAccount).not.toHaveBeenCalled();
});

it("fails closed on a summary that does not match the verified account", async () => {
  fixture.summary.mockResolvedValue({ ...summary, userId: otherAccount });
  expect((await read(account)).status).toBe(404);
  expect((await confirm(account, summary.email)).status).toBe(404);
  expect(fixture.deleteAccount).not.toHaveBeenCalled();
});
