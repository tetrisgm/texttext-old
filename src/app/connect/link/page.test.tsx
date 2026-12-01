import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(), memory: vi.fn(), approve: vi.fn(), pending: vi.fn(),
  resolve: vi.fn(), audit: vi.fn(), redirect: vi.fn(),
}));
vi.mock("@/auth", () => ({ isAuthConfigured: true }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/lib/workspace", () => ({ resolveOwnedWorkspace: mocks.resolve }));
vi.mock("@/lib/audit", () => ({ recordAction: mocks.audit }));
vi.mock("@/lib/store", () => ({ getUserIdBySub: async () => "user-1", getAccountProjectMemory: mocks.memory }));
vi.mock("@/lib/device-link", () => ({
  cleanDeviceLinkCode: (code: string) => code === "BCDF-GHJK" ? code : null,
  getPendingDeviceLink: mocks.pending,
  approveDeviceLink: mocks.approve,
}));

const { default: DeviceLinkPage } = await import("./page");
const { approveDeviceLinkFormAction } = await import("./actions");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ sub: "signed-in-test-user" });
  mocks.memory.mockResolvedValue(false);
  mocks.pending.mockResolvedValue({ appName: "TextText for Mac" });
  mocks.approve.mockResolvedValue(true);
});

it("offers two distinct server-rendered choices with explicit account scope", async () => {
  const page = await DeviceLinkPage({ searchParams: Promise.resolve({ code: "BCDF-GHJK" }) });
  const html = renderToStaticMarkup(page);
  expect(html).toContain("Link this app");
  expect(html).toMatch(/<button(?=[^>]*name="memory")(?=[^>]*value="enable")[^>]*>Link and enable project memory/);
  expect(html).toContain("across this TextText account");
  expect(html).not.toContain('type="checkbox"');
});

it("keeps the existing link-only action and sends consent only for the explicit option", async () => {
  const form = new FormData();
  form.set("code", "BCDF-GHJK");
  await approveDeviceLinkFormAction(form);
  expect(mocks.approve).toHaveBeenLastCalledWith("BCDF-GHJK", "user-1");
  form.set("memory", "enable");
  await approveDeviceLinkFormAction(form);
  expect(mocks.approve).toHaveBeenLastCalledWith("BCDF-GHJK", "user-1", { enableProjectMemory: true });
});

it("offers no device or memory authorization to a signed-out visitor", async () => {
  mocks.user.mockResolvedValue(null);
  const page = await DeviceLinkPage({ searchParams: Promise.resolve({ code: "BCDF-GHJK" }) });
  const html = renderToStaticMarkup(page);
  expect(html).toContain("Sign in");
  expect(html).not.toContain("Link and enable project memory");
  expect(mocks.memory).not.toHaveBeenCalled();
});
