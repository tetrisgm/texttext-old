import { hasItemAgentScope, itemAgentAccess, itemAgentAllows } from "@/lib/item-agent-access";
import { agentChangeContext } from "@/lib/agent-change-context.server";
import type { AuditActorType } from "@/lib/audit";
import { WORKSPACE_SCOPE_CAPABILITIES, WORKSPACE_TOOL_DEFINITIONS, parseWorkspaceToolInput, type WorkspaceToolInput, type WorkspaceToolName } from "@/lib/ai/tools";
import type { AuthInfo, CallToolResult } from "./types";
import { resolveMcpScopeAccess } from "./scope-access";

export { resolveMcpScopeAccess } from "./scope-access";
export type ToolContext = { authInfo?: AuthInfo; signal?: AbortSignal };

function errorResult(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

const ASSISTANT_CONNECTION_NAME = "Assistant";

/** An MCP caller is a person or an agent; the server never acts as itself here. */
function mcpActorType(extra: ToolContext): Exclude<AuditActorType, "system"> {
  const value = extra.authInfo?.extra?.actorType;
  return value === "ai" || value === "human" ? value : "external_agent";
}

function scopeError(
  name: WorkspaceToolName,
  extra: ToolContext,
): CallToolResult | null {
  const definition = WORKSPACE_TOOL_DEFINITIONS[name];
  const scopes = extra.authInfo?.scopes ?? [];
  const item = itemAgentAccess(scopes);
  const scope = item ? item.role === "edit" ? "full" : "read-only" : resolveMcpScopeAccess(scopes);
  if (scope === "none") {
    return errorResult("This token has no supported workspace scope.");
  }
  if (definition.requiredScope === "sync" && scope !== "full") {
    return errorResult(
      `This connection is read-only and cannot invoke ${name}.`,
    );
  }
  return null;
}

export async function executeMcpTool(
  name: WorkspaceToolName,
  rawArgs: Record<string, unknown>,
  extra: ToolContext,
): Promise<CallToolResult> {
  const scopes = extra.authInfo?.scopes ?? [];
  if (hasItemAgentScope(scopes) && !itemAgentAllows(scopes, name, rawArgs)) {
    return errorResult("This connection only permits reading or editing its item.");
  }
  const denied = scopeError(name, extra);
  if (denied) return denied;
  const userId = extra.authInfo?.extra?.userId;
  const connectionId = extra.authInfo?.extra?.connectionId;
  const actorType = mcpActorType(extra);
  if (actorType === "human" || WORKSPACE_TOOL_DEFINITIONS[name].mutability === "read") {
    return executeWorkspaceCommand(name, rawArgs, extra);
  }
  if (typeof userId !== "string" || !userId || typeof connectionId !== "string" || !connectionId) {
    return errorResult("An authenticated agent connection is required to change an item.");
  }
  const runId = extra.authInfo?.extra?.runId;
  const connectionName = extra.authInfo?.extra?.connectionName;
  return agentChangeContext.run({ userId, connectionId, actorType,
    connectionName: typeof connectionName === "string" ? connectionName.slice(0, 120) : undefined,
    runId: typeof runId === "string" && runId ? runId : crypto.randomUUID(),
  }, () => executeWorkspaceCommand(name, rawArgs, extra));
}

async function executeWorkspaceCommand(
  name: WorkspaceToolName,
  rawArgs: Record<string, unknown>,
  extra: ToolContext,
): Promise<CallToolResult> {
  const denied = scopeError(name, extra);
  if (denied) return denied;

  let args: WorkspaceToolInput<typeof name>;
  try {
    args = parseWorkspaceToolInput(name, rawArgs);
  } catch (error) {
    return errorResult(
      `Invalid arguments for ${name}: ${error instanceof Error ? error.message : "invalid input"}`,
    );
  }

  const { executeVaultReadTool } = await import("./vault-tools");
  return executeVaultReadTool(name, args as Record<string, unknown>, extra.authInfo, extra.signal);
}

export async function runWorkspaceToolForSession(
  name: WorkspaceToolName,
  args: Record<string, unknown>,
  actor: { revalidate?: AuthInfo["revalidate"]; folderAgentPath?: string; receiptOnly?: boolean; sub: string; userId: string | null; handle: string; email?: string | null; name?: string | null; connectionId?: string; runId?: string; actorType?: "human" | "ai" | "external_agent" },
): Promise<CallToolResult> {
  const extra: ToolContext = {
    authInfo: {
      token: "session",
      revalidate: actor.revalidate,
      clientId: "in-app-assistant",
      scopes: [WORKSPACE_SCOPE_CAPABILITIES.fullAccess],
      extra: {
        sub: actor.sub,
        userId: actor.userId,
        email: actor.email,
        name: actor.name,
        actorType: actor.actorType ?? "ai",
        connectionId: actor.connectionId ?? `assistant:${actor.userId}`,
        runId: actor.runId,
        receiptOnly: actor.receiptOnly,
        folderAgentPath: actor.folderAgentPath,
        workspaceHandle: actor.handle,
        // The name the assistant renders under in the presence row. It is the
        // workspace's own assistant, not a connected outside client, so it is
        // deliberately not named after whichever provider is configured.
        connectionName: ASSISTANT_CONNECTION_NAME,
      },
    },
  };
  return executeMcpTool(name, args, extra);
}

export async function runWorkspaceToolForAuth(
  name: WorkspaceToolName,
  args: Record<string, unknown>,
  extra: ToolContext,
): Promise<CallToolResult> {
  return executeMcpTool(name, args, extra);
}
