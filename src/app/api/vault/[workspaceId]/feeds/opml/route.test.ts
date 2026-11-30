import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), list: vi.fn(), add: vi.fn() }));
vi.mock("@/app/api/vault/scoped-auth", () => ({ authorizeVaultWorkspaceOrScoped: mocks.authorize }));
vi.mock("@/lib/vault/rss-poll.server", () => ({ listVaultOpmlSources: mocks.list }));
vi.mock("@/lib/mcp/vault-feeds", () => ({ addVaultFeed: mocks.add }));

import { GET, POST } from "./route";
import { parseOpml, MAX_OPML_JSON_BYTES } from "@/lib/reading/opml";

const workspaceId = "c3f545cf-f8d5-4b7d-bf55-08fc202bf88d";
const context = { params: Promise.resolve({ workspaceId }) };
const owner = { root: "/test", name: "Research", actorUserId: "owner", fullAccess: true, canEditContent: true, canManageShares: true };
const url = "https://texttext.test/api/vault/workspace/feeds/opml";
const opml = `<opml><body><outline text="News">
  <outline text="First" xmlUrl="https://first.example/rss"/>
  <outline text="Duplicate" xmlUrl="https://first.example/rss"/>
  <outline text="Unavailable" xmlUrl="https://second.example/rss"/>
</outline></body></opml>`;
const post = (body: unknown) => POST(new Request(url, { method: "POST", body: JSON.stringify(body) }), context);

beforeEach(() => {
  mocks.authorize.mockReset().mockResolvedValue(owner);
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.add.mockReset().mockImplementation(async (args, access) => {
    await access.authorize("", args.parent_path, true);
    if (args.url.includes("second.example")) throw new Error("Publisher unavailable");
    return { status: "written" };
  });
});

test("imports canonical subscriptions into the selected folder and preserves partial results on retry", async () => {
  const first = await post({ folder: "Subscriptions", opml });
  expect(first.status).toBe(200);
  const value = await first.json();
  expect(value.results).toEqual([
    { title: "First", url: "https://first.example/rss", status: "added", folderPath: "Subscriptions/News" },
    { title: "Unavailable", url: "https://second.example/rss", status: "failed", detail: "Publisher unavailable" },
  ]);
  expect(value.skipped).toBe(0);
  expect(mocks.add).toHaveBeenCalledTimes(2);
  const [args, access, signal] = mocks.add.mock.calls[0];
  expect(args).toMatchObject({ parent_path: "Subscriptions/News", idempotency_key: /^opml-[a-f0-9]{64}$/ });
  expect(access).toMatchObject({ workspaceId, actorUserId: "owner", actorType: "human" });
  expect(signal).toBeInstanceOf(AbortSignal);

  mocks.list.mockResolvedValue([{ folder: "Subscriptions/News", xmlUrl: "https://first.example/rss" }]);
  const second = await post({ folder: "Subscriptions", opml });
  expect((await second.json()).results[0].status).toBe("existing");
  expect(mocks.add).toHaveBeenCalledTimes(3);
});

test("owner export round-trips hierarchy and checks authorization again before returning", async () => {
  mocks.list.mockResolvedValue([{ title: "First", folder: "Subscriptions/News", xmlUrl: "https://first.example/rss", htmlUrl: null }]);
  const result = await GET(new Request(url), context);
  expect(result.status).toBe(200);
  expect(parseOpml((await result.json()).opml)).toEqual([
    { title: "First", folder: "Subscriptions/News", xmlUrl: "https://first.example/rss", htmlUrl: null },
  ]);
  mocks.authorize.mockResolvedValueOnce(owner).mockResolvedValueOnce({ ...owner, canManageShares: false });
  expect((await GET(new Request(url), context)).status).toBe(403);
  mocks.authorize.mockResolvedValueOnce(owner).mockResolvedValueOnce({ ...owner, canManageShares: false });
  mocks.list.mockResolvedValue([]);
  expect((await post({ folder: "Subscriptions", opml })).status).toBe(403);
});

test("non-owners and invalid or excessive requests cannot start import", async () => {
  mocks.authorize.mockResolvedValueOnce({ ...owner, canManageShares: false });
  expect((await post({ folder: "", opml })).status).toBe(403);
  expect((await post({ folder: "../outside", opml })).status).toBe(400);
  expect((await post({ folder: "", opml: "<!DOCTYPE opml><opml/>" })).status).toBe(400);
  expect((await POST(new Request(url, { method: "POST", body: "{}", headers: { "Content-Length": String(MAX_OPML_JSON_BYTES + 1) } }), context)).status).toBe(413);
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.add).not.toHaveBeenCalled();
});
