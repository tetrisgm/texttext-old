import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  current: { sub: "first-user" } as { sub: string } | null,
  accountId: null as string | null,
  enabled: false,
  macRelease: null as { version: string; buildNumber: number } | null,
  provision: vi.fn(async (user: { sub: string }) => { fixture.accountId ??= user.sub + "-id"; }),
  setPreference: vi.fn(async (_id: string, enabled: boolean) => { fixture.enabled = enabled; }),
  revalidate: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: fixture.revalidate }));
vi.mock("next/navigation", async importOriginal => ({
  ...await importOriginal<typeof import("next/navigation")>(),
  redirect: (href: string) => { throw new Error(href); },
}));
vi.mock("@/lib/app-release", () => ({ getAdvertisedVersion: async () => fixture.macRelease }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => fixture.current }));
vi.mock("@/lib/store", () => ({
  AccountLinkRequiredError: class extends Error {},
  ensureOwnerBlog: fixture.provision,
  getUserIdBySub: async () => fixture.accountId,
  getAccountProjectMemory: async () => fixture.enabled,
  setAccountProjectMemory: fixture.setPreference,
}));
vi.mock("@/app/editor/token-actions", () => ({ listApiTokensAction: async () => [] }));
vi.mock("@/components/ConnectPanel", () => ({ ConnectPanel: () => null, ProjectMemoryInstruction: () => null }));

import ConnectPage, { dynamic } from "./page";
import { CodexMemorySetup } from "@/components/CodexMemorySetup";

function descendants(node: ReactNode): ReactNode[] {
  return [node, ...Children.toArray(isValidElement<{ children?: ReactNode }>(node) ? node.props.children : undefined).flatMap(descendants)];
}
async function formAndLabels() {
  const nodes = descendants(await ConnectPage());
  const form = nodes.find(node => isValidElement<{ action?: unknown }>(node)
    && node.type === "form" && typeof node.props.action === "function");
  if (!isValidElement<{ action: () => Promise<void> }>(form)) throw new Error("Project memory form is missing");
  return { action: form.props.action, labels: nodes.filter(node => typeof node === "string") };
}

describe("project memory from Connect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.current = { sub: "first-user" };
    fixture.accountId = null;
    fixture.enabled = false;
    fixture.macRelease = null;
  });

  it("renders account-specific controls at request time", () => {
    expect(dynamic).toBe("force-dynamic");
  });

  it("shows the first-run choice and provisions only when the signed-in owner enables memory", async () => {
    const page = await formAndLabels();
    expect(page.labels).toContain("Enable project memory");
    expect(fixture.provision).not.toHaveBeenCalled();
    expect(fixture.setPreference).not.toHaveBeenCalled();
    await page.action();
    expect(fixture.provision).toHaveBeenCalledExactlyOnceWith({ sub: "first-user" });
    expect(fixture.setPreference).toHaveBeenCalledExactlyOnceWith("first-user-id", true);
    expect(fixture.revalidate).toHaveBeenCalledExactlyOnceWith("/connect");
    const enabled = await formAndLabels();
    expect(enabled.labels).toContain("Turn off project memory");
    await enabled.action();
    expect(fixture.provision).toHaveBeenCalledTimes(1);
    expect(fixture.setPreference).toHaveBeenLastCalledWith("first-user-id", false);
  });

  it.each([null, { sub: "another-user" }])("refuses a first-run form after its session changes to %j", async current => {
    const { action } = await formAndLabels();
    fixture.current = current;
    await expect(action()).rejects.toThrow(/same account/);
    expect(fixture.provision).not.toHaveBeenCalled();
    expect(fixture.setPreference).not.toHaveBeenCalled();
  });

  it.each([null, { sub: "first-user" }])("explains unavailable Mac downloads with working alternatives for %j", async current => {
    fixture.current = current;
    const html = renderToStaticMarkup(await ConnectPage());
    expect(html).toContain("The public Mac download is currently unavailable.");
    expect(html).toContain('href="/start"');
    expect(html).toContain('href="/docs/ai#remote-client"');
    fixture.macRelease = { version: "0.211", buildNumber: 1345 };
    expect(renderToStaticMarkup(await ConnectPage())).not.toContain("The public Mac download is currently unavailable.");
  });

  it("keeps the combined Codex action an explicit, idempotent opt-in", async () => {
    const nodes = descendants(await ConnectPage());
    const component = nodes.find(node => isValidElement(node) && node.type === CodexMemorySetup);
    if (!isValidElement<{ enableAction: () => Promise<void>; memoryEnabled: boolean }>(component)) {
      throw new Error("Codex setup choice is missing");
    }
    expect(component.props.memoryEnabled).toBe(false);
    expect(fixture.setPreference).not.toHaveBeenCalled();
    await component.props.enableAction();
    await component.props.enableAction();
    expect(fixture.setPreference.mock.calls).toEqual([["first-user-id", true], ["first-user-id", true]]);
    fixture.current = { sub: "another-user" };
    await expect(component.props.enableAction()).rejects.toThrow(/same account/);
    expect(fixture.setPreference).toHaveBeenCalledTimes(2);
  });

  it("refuses an existing form if its subject now points to a different account", async () => {
    fixture.accountId = "original-account";
    const { action } = await formAndLabels();
    fixture.accountId = "different-account";
    await expect(action()).rejects.toThrow(/same account/);
    expect(fixture.provision).not.toHaveBeenCalled();
    expect(fixture.setPreference).not.toHaveBeenCalled();
  });
});

it("does not display account controls when opened from settings for another account", async () => {
  fixture.current = { sub: "first-user" };
  fixture.accountId = "c1123456-1234-1234-1234-123456789abc";
  const page = await ConnectPage({ searchParams: Promise.resolve({ account: "a1123456-1234-1234-1234-123456789abc" }) });
  const html = renderToStaticMarkup(page);
  expect(html).toContain("Different account");
  expect(html).not.toContain("Project memory");
});

it("preserves a shared Undo destination across sign-in", async () => {
  vi.stubEnv("TEXTTEXT_SHARED_PROJECT_MEMORY", "enabled");
  try {
    fixture.current = null;
    const scope = {
      account: "a1123456-1234-1234-1234-123456789abc",
      sharedWorkspace: "b1123456-1234-1234-1234-123456789abc",
      sharedFolder: "c1123456-1234-1234-1234-123456789abc",
      sharedActivity: "d1123456-1234-1234-1234-123456789abc",
    };
    const callback = `/connect?${new URLSearchParams(scope)}#shared-project-memory`;
    await expect(ConnectPage({ searchParams: Promise.resolve({ ...scope, extra: "unrelated" }) }))
      .rejects.toThrow(`/signin?callbackUrl=${encodeURIComponent(callback)}`);
  } finally {
    vi.unstubAllEnvs();
  }
});
