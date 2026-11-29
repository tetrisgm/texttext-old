import { decodePresenceAwareness } from "./presence-awareness";
import type { ReplayField } from "./agent-edit-replay";

export const AGENT_POINTER_TRAVEL_MS = 360;
export type AgentPointerMarker = { id: string; edge: "anchor" | "head" };
export type AgentPointerAction = "read" | "select" | "edit";
export type AgentPointerEvent = {
  actorId: string;
  eventId: string;
  workerName?: string;
  issuedAt: number;
  action: AgentPointerAction;
  field?: ReplayField;
  anchor?: string;
  head?: string;
};

export function readAgentPointer(awareness: string | null, sessionId: string): AgentPointerEvent | null {
  if (!awareness) return null;
  try {
    const state = decodePresenceAwareness(awareness).state;
    const identity = state?.user as { clientId?: unknown; participantType?: unknown } | undefined;
    if (identity?.clientId !== sessionId || identity.participantType !== "agent") return null;
    const value = state?.agentPointer as AgentPointerEvent | undefined;
    const token = (id: unknown) => typeof id === "string" && /^[\w:-]{1,128}$/.test(id);
    if (!value || !token(value.actorId) || !token(value.eventId) || !Number.isSafeInteger(value.issuedAt)) return null;
    if (value.workerName !== undefined && (typeof value.workerName !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(value.workerName))) return null;
    if (value.action === "read" && value.field === undefined && value.anchor === undefined && value.head === undefined) return value;
    const position = (anchor: unknown) => typeof anchor === "string" && anchor.length > 0 && anchor.length <= 256;
    if ((value.action === "select" || value.action === "edit") &&
      (value.field === "title" || value.field === "subtitle" || value.field === "body") &&
      position(value.anchor) && position(value.head)) return value;
  } catch { /* A malformed ephemeral peer cannot suppress other people. */ }
  return null;
}
