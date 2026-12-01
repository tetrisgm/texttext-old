import { beforeEach, describe, expect, it, vi } from "vitest";

const release = vi.hoisted(() => ({
  url: "https://texttext.app/downloads/TextText-0.203.zip",
  present: false,
}));
vi.mock("@/lib/app-release", () => ({
  releaseZipUrl: () => release.url,
  getAdvertisedVersion: async () => release.present ? { version: "0.203", buildNumber: 1150 } : null,
}));

import { GET } from "./route";

describe("stable public Mac download", () => {
  beforeEach(() => { release.present = false; });

  it("does not redirect when the advertised archive is unavailable", async () => {
    const response = await GET();
    expect(response.status).toBe(404);
    expect(response.headers.get("Location")).toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toContain("/download");
  });

  it("redirects to the immutable archive once the release is available", async () => {
    release.present = true;
    const response = await GET();
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(release.url);
  });
});
