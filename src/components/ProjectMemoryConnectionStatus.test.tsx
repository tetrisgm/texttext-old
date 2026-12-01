import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApiTokenSummary } from "@/lib/api-tokens";
import { ProjectMemoryConnectionStatus } from "./ProjectMemoryConnectionStatus";

const earlier = "2020-01-02T03:04:05.000Z";
const later = "2999-01-02T03:04:05.000Z";
const token: ApiTokenSummary = { id: "connection", name: "Test", kind: "mcp", createdAt: earlier, lastUsedAt: earlier, scopes: "sync" };
const events = { enabled: true, startupAt: earlier, recallAt: earlier, saveAt: earlier };
const render = (changes: Partial<ApiTokenSummary>) => renderToStaticMarkup(<ProjectMemoryConnectionStatus token={{ ...token, ...changes }} />);

describe("connection project memory status", () => {
  it("only presents dates from confirmed receipts and distinguishes tools-only use", () => {
    const toolsOnly = render({ projectMemory: { ...events, startupAt: null, saveAt: null } });
    expect(toolsOnly).toContain("Available on request");
    expect(toolsOnly).toContain(">On request<");
    expect(toolsOnly).toContain("Last confirmed recall <time");
    expect(toolsOnly).toContain("Last confirmed save none yet");
    expect(toolsOnly).not.toContain("Codex startup");
    const confirmed = render({ projectMemory: events });
    expect(confirmed).toContain("Automatic recall observed");
    expect(confirmed).toContain("Last reported Codex startup check <time");
    expect(confirmed).toContain("Last confirmed save <time");
  });

  it("keeps paused, expired and read-only connections distinct", () => {
    expect(render({ projectMemory: { ...events, enabled: false } })).toContain("Automatic saves off for this account");
    const expired = render({ expiresAt: earlier, authorizationExpired: true, projectMemory: events });
    expect(expired).toContain("Authorization expired");
    expect(expired).toContain("Needs attention");
    expect(expired).not.toContain("Automatic recall observed");
    expect(expired).toContain("Reconnect");
    expect(expired).toContain("Last reported Codex startup check <time");
    expect(expired).not.toContain("Available on request");
    expect(render({ expiresAt: earlier, authorizationExpiresAt: later, authorizationExpired: false })).not.toContain("Authorization expired");
    expect(render({ projectMemory: { ...events, enabled: false } })).not.toContain("Automatic recall observed");
    expect(render({ scopes: "", projectMemory: events })).toContain("Needs attention");
    const reader = render({ scopes: "sync workspace:read", projectMemory: events });
    expect(reader).toContain("Workspace read only");
    expect(reader).not.toContain("Last confirmed save");
  });
});
