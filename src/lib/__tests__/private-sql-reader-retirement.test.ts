import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
    expect(source("api/workspace/reading/tick/route.ts")).not.toMatch(/STARTER_FEEDS|starterTopics|starter\.server/);
    expect(source("../lib/reading/client.ts")).not.toMatch(/readingHome|readingPreferences|readingStarter/);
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
      "api/workspace/reading/bookmarks-html/route.ts",
      "api/workspace/reading/opml/route.ts",
      "api/workspace/reading/feeds/route.ts",
    ]) {
      expect(existsSync(new URL(path, routes))).toBe(true);
    }
  });
});
