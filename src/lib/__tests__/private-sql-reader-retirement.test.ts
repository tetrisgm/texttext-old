import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as feedInventory from "@/app/api/workspace/reading/feeds/route";

const mocks = vi.hoisted(() => ({ listConnections: vi.fn(), workspaceAccess: vi.fn() }));
vi.mock("@/lib/reading/connections.server", () => ({ listFeedConnections: mocks.listConnections }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => null }));
vi.mock("@/lib/permissions", () => ({ resolveWorkspaceAccess: mocks.workspaceAccess }));

const routes = new URL("../../app/", import.meta.url);
const source = (path: string) => readFileSync(new URL(path, routes), "utf8");

describe("private SQL reader retirement", () => {
  it("removes the retired personalized endpoints and shell entry points", () => {
    for (const path of [
      "api/workspace/reading/home/route.ts",
      "api/workspace/reading/preferences/route.ts",
      "api/workspace/reading/starter/route.ts",
      "../components/PostWorkspaceShell.tsx",
      "../components/FolderPage.tsx",
      "../components/workspace/WorkspaceRootPages.tsx",
    ]) {
      expect(existsSync(new URL(path, routes))).toBe(false);
    }
    expect(source("t/[handle]/page.tsx")).not.toMatch(/PostWorkspaceShell|WorkspaceRootPages|FolderPage|readingHome|HomeNews/);
    expect(source("t/[handle]/[slug]/page.tsx")).not.toMatch(/PostWorkspaceShell|WorkspaceRootPages|FolderPage|getWorkspacePoolPosts/);
    expect(source("../lib/reading/client.ts")).not.toMatch(/readingHome|readingPreferences|readingStarter/);
  });

  it("retires the SQL feed controls and keeps authenticated historical inventory", async () => {
    for (const path of ["discover", "feeds/[id]", "tick"]) {
      expect(existsSync(new URL(`api/workspace/reading/${path}/route.ts`, routes))).toBe(false);
    }
    expect(feedInventory).not.toHaveProperty("POST");
    expect(source("../lib/reading/client.ts")).not.toMatch(/\b(?:discoverFeeds|addFeed|manageFeed|tickReading)\b/);

    const request = new Request("https://texttext.test/api/workspace/reading/feeds?handle=workspace");
    mocks.workspaceAccess.mockResolvedValueOnce({ role: null });
    expect((await feedInventory.GET(request)).status).toBe(404);
    expect(mocks.listConnections).not.toHaveBeenCalled();

    mocks.workspaceAccess.mockResolvedValueOnce({ role: "viewer" });
    const connections = [{ id: "historical-feed", folderName: "Research" }];
    mocks.listConnections.mockResolvedValueOnce(connections);
    const response = await feedInventory.GET(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ connections });
    expect(mocks.listConnections).toHaveBeenCalledExactlyOnceWith("workspace");
  });

  it("keeps the published reader and exact capability editor paths", () => {
    const itemRoute = source("t/[handle]/[slug]/page.tsx");
    expect(itemRoute).toContain("resolveDocumentCapability");
    expect(itemRoute).toContain("capabilityAccess?.role === \"editor\"");
    expect(itemRoute).toContain("<StandaloneUnifiedDocumentEditor");
    expect(itemRoute).toContain("<PostActionBar");
    expect(itemRoute).toContain("<UnifiedDocumentReader");
    expect(itemRoute).toContain("platformReportUrl");
  });

  it("keeps canonical feed, bookmark HTML, OPML, and viewer read-state endpoints", () => {
    for (const path of [
      "api/vault/[workspaceId]/personal-reading/route.ts",
      "api/vault/[workspaceId]/feeds/route.ts",
      "api/vault/[workspaceId]/feeds/opml/route.ts",
      "api/workspace/reading/bookmarks-html/route.ts",
      "api/workspace/reading/export/route.ts",
      "api/workspace/reading/opml/route.ts",
      "api/workspace/reading/feeds/route.ts",
      "api/workspace/reading/digest/route.ts",
      "api/workspace/pool/route.ts",
      "t/[handle]/atom.xml/route.ts",
      "t/[handle]/feed.json/route.ts",
      "t/[handle]/feed.xml/route.ts",
    ]) {
      expect(existsSync(new URL(path, routes))).toBe(true);
    }
  });
});
