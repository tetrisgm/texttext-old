import { hasItemAgentScope } from "../item-agent-access";

export function isReadOnlyScope(scope: string): boolean {
  const value = scope.trim().toLowerCase();
  return /^(read|readonly|read-only)$/.test(value) || /(?:^|[:./_-])read(?:[-_]?only)?$/.test(value);
}

export function resolveMcpScopeAccess(scopes: readonly string[] = []): "full" | "read-only" | "none" {
  // An item grant must never become workspace authority.
  if (hasItemAgentScope(scopes)) return "none";
  if (scopes.some(isReadOnlyScope)) return "read-only";
  return scopes.includes("sync") ? "full" : "none";
}
