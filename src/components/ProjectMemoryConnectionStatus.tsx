import type { ApiTokenSummary } from "@/lib/api-tokens";
import { itemAgentAccess } from "@/lib/item-agent-access";
import { resolveMcpScopeAccess } from "@/lib/mcp/scope-access";

const formatter = new Intl.DateTimeFormat("en", {
  dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
});

function ReceiptTime({ timestamp }: { timestamp?: string | null }) {
  if (!timestamp) return <>none yet</>;
  return <time dateTime={timestamp}>{formatter.format(new Date(timestamp))} UTC</time>;
}

export function ProjectMemoryConnectionStatus({ token, className, memoryEnabled, showIssued }: {
  token: ApiTokenSummary;
  className?: string;
  memoryEnabled?: boolean;
  showIssued?: boolean;
}) {
  const scopes = token.scopes?.split(/\s+/).filter(Boolean) ?? [];
  const access = resolveMcpScopeAccess(scopes);
  const item = itemAgentAccess(scopes);
  const expired = token.authorizationExpired;
  const memory = token.projectMemory;
  const enabled = memoryEnabled ?? memory?.enabled;
  const accessLabel = access === "full" ? "Workspace read and write"
    : access === "read-only" ? "Workspace read only"
    : item ? item.role === "edit" ? "One item, read and edit" : "One item, read only"
    : "Workspace access unavailable";

  return <div className={className}>
    <div>{expired || access === "none" ? "Needs attention"
      : enabled === false ? "Automatic memory off"
      : memory?.startupAt ? "Automatic recall observed" : "On request"}</div>
    {showIssued && <div>Authorization issued <ReceiptTime timestamp={token.createdAt} /></div>}
    <div>{accessLabel} · {expired
      ? <>Authorization expired <ReceiptTime timestamp={token.authorizationExpiresAt ?? token.expiresAt} />. <a href="/connect#connect-native-cli">Reconnect</a></>
      : "Authorized"}</div>
    {access !== "none" && <>
      {!expired && access === "full" && enabled === false && <div>Automatic saves off for this account</div>}
      {!expired && enabled !== false && !memory?.startupAt && <div>Available on request</div>}
      {memory?.startupAt && <div>Last reported Codex startup check <ReceiptTime timestamp={memory.startupAt} /></div>}
      <div>Last confirmed recall <ReceiptTime timestamp={memory?.recallAt} /></div>
      {access === "full" && <div>Last confirmed save <ReceiptTime timestamp={memory?.saveAt} /></div>}
    </>}
  </div>;
}
