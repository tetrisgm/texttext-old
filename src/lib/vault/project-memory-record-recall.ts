import { readVaultHumanBoardMoveTimes, readVaultTextpackIdentity } from "@/lib/store";
import type { VaultIndexedItem } from "./item-index.server";

type RecallRecord = {
  id: string;
  path: string;
  hash: string;
  title: string;
  statement: string;
  modified_at: string | null;
  topic_key?: string;
  reason?: string;
  source?: string;
  status?: string;
  url?: string;
  last_human_board_move_at?: string;
};

const activeTasks = new Set(["todo", "not-started", "open", "in-progress", "active", "blocked", "doing"]);
const currentDecisions = new Set(["accepted", "adopted"]);

function field(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function line(body: string, key: string) {
  return field(body.match(new RegExp(`^\\s*(?:\\*\\*)?(?:${key})\\s*:\\s*(?:\\*\\*)?([^\\r\\n]+)`, "im"))?.[1]);
}

function currentSection(body: string) {
  return field(body.match(/^## Current state\s*\r?\n([\s\S]*?)(?=^#{1,2} |$(?![\s\S]))/im)?.[1]);
}

function classify(row: VaultIndexedItem, projectId: string) {
  const { fields, body, workflowStatusField: workflowField, workflowCompleted } = row;
  const typed = field(fields.texttextRecordType);
  const project = field(fields.projectId);
  if (project && project !== projectId || typed && project !== projectId || row.published || fields.texttextDecisionCorrection === true) return null;
  const declaredStatus = field(fields[workflowField ?? "status"]);
  const legacyStatus = line(body, "Status")?.toLowerCase();
  const status = declaredStatus ?? legacyStatus;
  if (fields.supersededBy || status === "superseded") return null;
  const legacyDecision = !typed && !status && !project && !workflowField &&
    line(body, "Project") === projectId && Boolean(currentSection(body)) &&
    (Boolean(line(body, "Topic|Decision topic")) || /\bproject memory\s*:/i.test(row.title));
  const decision = typed === "decision" || !typed && (row.decisionTemplate || legacyDecision);
  const task = typed === "task" || !typed && !decision && Boolean(workflowField);
  const session = typed === "session_note";
  if (!decision && !task && !session) return null;
  const activeTask = status && (typed ? activeTasks.has(status) :
    workflowCompleted && !workflowCompleted.includes(status) && status !== "archived");
  if (decision && !legacyDecision && !currentDecisions.has(status ?? "") ||
      task && !activeTask || session && status !== "active") return null;
  const statement = field(fields.statement) ?? field(fields.outcome) ?? currentSection(body) ?? field(body) ?? row.title;
  const reason = field(fields.reason) ?? line(body, "Reason|Rationale|Why");
  const source = field(fields.source) ?? field(fields.sourceUrl) ?? line(body, "Source");
  const topic = field(fields.topicKey) ?? line(body, "Topic|Decision topic");
  return { kind: decision ? "decision" as const : task ? "task" as const : "session" as const,
    statement, reason, source, topic, status, workflowField };
}

const OUTPUT_BUDGET = { decision: 4096, task: 4096, session: 2048 };
const LIMITS = { decision: 8, task: 8, session: 1 } as const;
const outputLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export async function recallProjectRecords(location: { root: string; workspaceId: string }, input: {
  rows: VaultIndexedItem[];
  projectId: string;
  modifiedDates: Record<string, number>;
  incomplete: boolean;
  authorize: (id: string, path: string) => Promise<boolean>;
  link: (id: string) => string | undefined;
}) {
  const eligible = input.rows.flatMap(row => {
    const record = classify(row, input.projectId);
    return record ? [{ row, ...record, modified: input.modifiedDates[row.itemId] ?? 0 }] : [];
  });
  const moves = await readVaultHumanBoardMoveTimes(location.workspaceId, eligible.flatMap(record =>
    record.kind === "task" && record.workflowField && record.status
      ? [{ id: record.row.itemId, field: record.workflowField, value: record.status }] : []));
  const latestMove = (id: string) => moves.get(id) ?? "";
  eligible.sort((a, b) => Number(b.kind === "task") - Number(a.kind === "task") ||
    (a.kind === "task" && b.kind === "task" ? latestMove(b.row.itemId).localeCompare(latestMove(a.row.itemId)) : 0) ||
    b.modified - a.modified || a.row.itemId.localeCompare(b.row.itemId));
  const chosen: Record<keyof typeof LIMITS, RecallRecord[]> = { decision: [], task: [], session: [] };
  let incomplete = input.incomplete;
  const bytes = { ...OUTPUT_BUDGET };
  for (const item of eligible) {
    const { row, kind, reason, source, topic, status } = item;
    if (chosen[kind].length === LIMITS[kind]) { incomplete = true; continue; }
    const current = await readVaultTextpackIdentity({ ...location, itemId: row.itemId });
    if (current?.revision !== row.revision || current.relativePath !== row.relativePath ||
        !await input.authorize(row.itemId, row.relativePath)) {
      incomplete = true;
      continue;
    }
    const statement = item.statement.slice(0, 1200);
    const move = moves.get(row.itemId);
    const record: RecallRecord = {
      id: row.itemId, path: row.relativePath, hash: row.revision, title: row.title, statement,
      modified_at: item.modified ? new Date(item.modified).toISOString() : null,
      ...(topic && { topic_key: topic.slice(0, 120) }), ...(status && { status }),
      ...(reason && { reason: reason.slice(0, 800) }), ...(source && { source: source.slice(0, 2048) }),
      url: input.link(row.itemId), ...(move && { last_human_board_move_at: move }),
    };
    const size = outputLength(record) + 1;
    if (size > bytes[kind]) { incomplete = true; continue; }
    bytes[kind] -= size;
    incomplete ||= row.truncated || statement !== item.statement || Boolean(reason && reason.length > 800 || source && source.length > 2048);
    chosen[kind].push(record);
  }
  const corrections = [];
  for (const row of input.rows.filter(candidate => candidate.fields.texttextDecisionCorrection === true &&
    candidate.fields.projectId === input.projectId && !candidate.published)
    .sort((a, b) => (input.modifiedDates[b.itemId] ?? 0) - (input.modifiedDates[a.itemId] ?? 0))) {
    if (corrections.length === 3) break;
    const current = await readVaultTextpackIdentity({ ...location, itemId: row.itemId });
    if (current?.revision !== row.revision || current.relativePath !== row.relativePath ||
        !await input.authorize(row.itemId, row.relativePath)) continue;
    const statement = field(row.fields.statement) ?? field(row.body) ?? row.title;
    corrections.push({ statement: statement.slice(0, 320), url: input.link(row.itemId) });
  }
  return { decisions: chosen.decision, tasks: chosen.task, corrections, last_session_note: chosen.session[0] ?? null, incomplete };
}
