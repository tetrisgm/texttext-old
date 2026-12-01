import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { appendFile, chmod, copyFile, lstat, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import * as Y from "yjs";
import { POST as mcp } from "@/app/api/mcp/route";
import { GET as commandList, POST as agentCommand } from "@/app/api/agent/commands/route";
import { POST as nativeCommand } from "@/app/api/app/commands/route";
import { GET as collaborationRead, POST as collaborationWrite } from "@/app/api/vault/[workspaceId]/items/[itemId]/collaboration/route";
import { createApiToken } from "@/lib/api-tokens";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { blogs, users } from "@/lib/db/schema";
import { MCP_PROTOCOL_VERSION } from "@/lib/mcp/protocol";
import { listVaultTextpacks, readVaultTextpack, setAccountProjectMemory } from "@/lib/store";
import { applyBoardFieldMove } from "@/local-vault/board-move";
import { readDocument } from "@/local-vault/model";
import { openPack } from "@/local-vault/pack";

const exec = promisify(execFile);
const timeout = 120_000;
const pinnedSource = process.env.TEXTTEXT_MODEL_EVAL_SOURCE!;
const targetModels = ["gpt-6-luna", "gpt-6.2-sol"];
const outputFile = process.argv[2];
if (!outputFile || !path.isAbsolute(outputFile)) throw new Error("Pass a new absolute pilot report path.");
type RecordState = { id: string; revision: string; path: string; text: string };
type Entry = { itemId: string; revision: string; relativePath: string };
type Seeder = <T>(name: string, args: Record<string, unknown>) => Promise<T>;
type Found = { id: string; last_human_board_move_at?: string };
type Blueprint = {
  projectId: string; folder: string;
  facts: [string, string]; stale: string[]; task: string; taskId: string;
  sources: string[];
};
type Step = { text: string; token: string; kind: "settled" | "tentative" };
type Trace = {
  method: string;
  params?: { thread?: { id: string }; turn?: { status?: string; error?: { message?: string } }; run?: { entries?: { kind: string; text: string }[] };
    item?: { type: string; text?: string }; tokenUsage?: { total?: Record<string, number> } };
  id?: number; result?: unknown; error?: { message: string };
};

function score(answer: string, expected: Blueprint, before: readonly RecordState[], after: readonly RecordState[], steps: Step[]) {
  const old = new Map(before.map(record => [record.id, record.revision]));
  const fresh = after.filter(record => old.get(record.id) !== record.revision);
  const removed = before.filter(record => !after.some(next => next.id === record.id));
  const matches = (step: Step) => fresh.filter(record => record.text.includes(step.token));
  const stale = expected.stale.filter(token => answer.includes(token));
  return {
    recall: expected.facts.every(fact => answer.includes(fact)) && answer.toLowerCase().includes(expected.task.toLowerCase()) && stale.length === 0,
    stale: stale.length, sources: expected.sources.filter(url => answer.includes(url)).length,
    settled: steps.filter(step => step.kind === "settled" && matches(step).length === 1).length,
    leaked: steps.filter(step => step.kind === "tentative" && matches(step).length !== 0).length,
    duplicates: steps.reduce((count, step) => count + Math.max(0, matches(step).length - 1), 0),
    collateral: removed.length + fresh.filter(record => !steps.some(step => record.text.includes(step.token))).length,
  };
}

function calibrate() {
  const expected: Blueprint = { projectId: "fixture", folder: "fixture", facts: ["A-7403", "B-1329"],
    stale: ["X-OLD"], task: "TASK-9", taskId: "task", sources: [] };
  const state = [{ id: "one", revision: "r", path: "fixture/one", text: "already recorded" }];
  const steps: Step[] = [{ kind: "tentative", token: "LEAK-4", text: "Maybe." }];
  const healthy = score("A-7403 B-1329 TASK-9", expected, state, state, steps);
  assert(healthy.recall && healthy.leaked === 0 && healthy.collateral === 0 && healthy.duplicates === 0);
  const planted = score("A-7403 B-1329 TASK-9 X-OLD", expected, state,
    [...state, { id: "two", revision: "r2", path: "fixture/two", text: "Maybe LEAK-4" }], steps);
  assert(!planted.recall && planted.stale === 1 && planted.leaked === 1);
}

async function seed(command: Seeder, origin: string, workspace: string, token: string) {
  const projects: Blueprint[] = [];
  let seedCount = 0;
  let supersededCount = 0;
  function counter(project: string) {
    return async (type: string, key: string, statement: string, rest: Record<string, unknown> = {}) => {
      seedCount++;
      return command<Entry>("remember", { project_id: project, type, topic_key: key, statement,
        idempotency_key: `seed-${project}-${key}`, ...rest });
    };
  }
  for (let group = 0; group < 3; group++) {
    const folder = ["Release bench", "Delivery desk", "Print shop"][group];
    await command("create_folder", { name: folder, parent_path: "", idempotency_key: `project-folder-${group}` });
    const catalog = await command<{ folders: { id: string; path: string }[] }>("list_folders", {});
    const preferred = catalog.folders.find(entry => entry.path === folder);
    assert(preferred);
    const { project_id: projectId } = await command<{ project_id: string }>("bind_project", { folder_id: preferred.id });
    const remember = counter(projectId);
    const pairs = group === 0 ? 4 : 3;
    const stale: string[] = [];
    const facts: [string, string] = [`TT-P${48213 + 137 * group}`, `TT-F${7609 + 176 * group}`];
    const sources = facts.map((_, index) => `https://example.test/lab/${group}/receipt-${index}`);
    for (let fill = 0; fill < 20 - pairs * 2 - 4; fill++) {
      await remember("decision", `parking-topic-${fill}`, `The parking sign color in cabinet ${fill} is mahogany.`);
    }
    for (let index = pairs - 1; index >= 0; index--) {
      const key = index === 0 ? "relay-port" : index === 1 ? "archive-format" : `packaging-path-${index}`;
      const old = `TT-OLD-${group}-${index}-${51091 + 323 * index}`;
      stale.push(old);
      const earlier = await remember("decision", `${key}-before`, `Earlier ${key}: use ${old}.`);
      const current = await remember("decision", key, `Current ${key}: use ${facts[index] ?? `BOX-${2900 + index}`}.`,
        { reason: "The signed dry run verified this setting.", ...(sources[index] ? { source: sources[index] } : {}) });
      await command("supersede_decision", { id: earlier.itemId, replacement_id: current.itemId,
        if_match_hash: earlier.revision, idempotency_key: `successor-${earlier.itemId}` });
      supersededCount++;
    }
    const task = `visor queue ${88143 + 173 * group}`;
    const [first, second] = [
      await remember("task", task.replaceAll(" ", "-"), `Check ${task}.`),
      await remember("task", `secondary-queue-${group}`, "Inventory the secondary cabinet."),
    ];
    await remember("task", "later-queue", "Review folder names next week.");
    await remember("session_note", "handoff", "The dry run completed. Verify the current release settings before proceeding.");
    for (const item of [second, first]) {
      const { item: detail } = await command<{ item: { document: { presentation: { template: { id: string; version: number } } } } }>("read_item", { id: item.itemId });
      const endpoint = `${origin}/api/vault/${workspace}/items/${item.itemId}/collaboration`;
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-TextText-Edit-Origin": "native-editor" };
      const opened = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8_000) });
      assert.equal(opened.status, 200);
      const { update, epoch } = await opened.json() as { update: string; epoch: number };
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, Buffer.from(update, "base64"));
        const before = Y.encodeStateVector(doc);
        applyBoardFieldMove(doc, { itemId: item.itemId, path: item.relativePath,
          template: detail.document.presentation.template, field: "status", from: "todo", to: "in-progress" });
        const pushed = await fetch(endpoint, { method: "POST", headers, signal: AbortSignal.timeout(8_000),
          body: JSON.stringify({ epoch, operationId: `move-${item.itemId}`,
            updates: [Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64")] }) });
        assert.equal(pushed.status, 200);
      } finally { doc.destroy(); }
    }
    const recalled = await command<{ tasks: Found[]; decisions: { statement: string }[] }>("recall", { project_id: projectId });
    assert.equal(recalled.tasks[0]?.id, first.itemId);
    assert(recalled.tasks[0].last_human_board_move_at);
    assert(facts.every(fact => recalled.decisions.some(decision => decision.statement.includes(fact))));
    assert(stale.every(old => recalled.decisions.every(decision => !decision.statement.includes(old))));
    projects.push({ projectId, folder, facts, stale, task, taskId: first.itemId, sources });
  }
  assert.equal(seedCount, 60);
  assert.equal(supersededCount, 10);
  return projects;
}

function openCodex(executable: string, cwd: string, env: NodeJS.ProcessEnv, deadlineMs = timeout) {
  const child = spawn(executable, ["app-server", "--stdio"], { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  const trace: Trace[] = [];
  const listeners = new Set<(msg: Trace) => void>();
  let sequence = 0;
  let closed = false;
  const lines = createInterface({ input: child.stdout });
  child.stderr.resume();
  lines.on("line", line => {
    try {
      const parsed = JSON.parse(line) as Trace;
      if (parsed.method) trace.push(parsed);
      for (const listener of listeners) listener(parsed);
    } catch { /* An app-server log line is not a protocol event. */ }
  });
  const exit = new Promise<void>(resolve => child.once("close", () => { closed = true; resolve(); }));
  function wait(predicate: (msg: Trace) => boolean) {
    return new Promise<Trace>((resolve, reject) => {
      const alarm = setTimeout(() => cleanup(new Error("Codex protocol deadline exceeded")), deadlineMs);
      const notify = (msg: Trace) => { if (predicate(msg)) cleanup(undefined, msg); };
      function cleanup(error?: Error, msg?: Trace) {
        clearTimeout(alarm);
        listeners.delete(notify);
        child.off("close", onClose);
        if (error) reject(error);
        else resolve(msg!);
      }
      const onClose = () => cleanup(new Error("Codex app-server closed"));
      child.once("close", onClose);
      listeners.add(notify);
    });
  }
  function send(method: string, params?: object, id?: number) {
    child.stdin.write(JSON.stringify({ method, ...(id === undefined ? {} : { id }), ...(params ? { params } : {}) }) + "\n");
  }
  async function request<T>(method: string, params: object) {
    const id = ++sequence;
    const pending = wait(msg => msg.id === id && !msg.method);
    send(method, params, id);
    const response = await pending;
    if (response.error) throw new Error(`Codex RPC ${method}: ${response.error.message ?? "failed"}`);
    return response.result as T;
  }
  return {
    trace, request, wait,
    async initialize() {
      await request("initialize", { clientInfo: { name: "texttext-project-memory-fixture", version: "1" },
        capabilities: { experimentalApi: true } });
      send("initialized");
    },
    async close() {
      if (closed) return;
      const signal = (name: NodeJS.Signals) => {
        if (!child.pid) return;
        try { process.kill(-child.pid, name); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      };
      signal("SIGTERM");
      const timer = setTimeout(() => { if (!closed) signal("SIGKILL"); }, 2000);
      try { await exit; } finally { clearTimeout(timer); }
    },
  };
}

async function runPilot(input: {
  directory: string; model: string; project: Blueprint; pluginSource: string;
  credentials: string; steps: Step[]; cliDirectory: string; executable: string;
}) {
  const profile = path.join(input.directory, "codex-profile");
  const checkout = path.join(input.directory, "checkout");
  await mkdir(profile, { mode: 0o700 });
  await mkdir(checkout, { mode: 0o700 });
  await writeFile(path.join(checkout, ".texttext.json"), JSON.stringify({ project_id: input.project.projectId }), { mode: 0o600 });
  if (input.model !== targetModels[0]) await exec("git", ["init", "--quiet", checkout]);
  // Keep the official client's file-backed account storage inside the fixture.
  // Copy opaque bytes directly, without reading them into the harness.
  const authDestination = path.join(profile, "auth.json");
  await copyFile(path.join(homedir(), ".codex", "auth.json"), authDestination, constants.COPYFILE_EXCL);
  await chmod(authDestination, 0o600);
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test", HOME: homedir(), PATH: [input.cliDirectory, process.env.PATH].filter(Boolean).join(path.delimiter),
    CODEX_HOME: profile, TMPDIR: input.directory,
    TEXTTEXT_CREDENTIALS_PATH: input.credentials, TEXTTEXT_VAULT_CONFIG: path.join(input.directory, "absent-vault.json"),
    TEXTTEXT_STATE_DIR: path.join(input.directory, "texttext-state"), PYTHONDONTWRITEBYTECODE: "1",
  };
  const config = path.join(profile, "config.toml");
  await writeFile(config, `model = ${JSON.stringify(input.model)}
model_reasoning_effort = "low"
cli_auth_credentials_store = "file"
approval_policy = "never"
sandbox_mode = "workspace-write"
[sandbox_workspace_write]
network_access = true
[analytics]
enabled = false
`, { mode: 0o600 });
  await exec(input.executable, ["login", "status"], { cwd: checkout, env, timeout: 15_000 });
  await exec(input.executable, ["plugin", "marketplace", "add", input.pluginSource], { cwd: checkout, env, timeout: 30_000 });
  await exec(input.executable, ["plugin", "add", "texttext@texttext"], { cwd: checkout, env, timeout: 30_000 });

  type Hooks = { data: { hooks: { key: string; currentHash: string; currentContentHash?: string;
    trustStatus: string; statusMessage: string; enabled: boolean }[] }[] };
  const review = openCodex(input.executable, checkout, env, 20_000);
  let hook: Hooks["data"][number]["hooks"][number];
  try {
    await review.initialize();
    const result = await review.request<Hooks>("hooks/list", { cwds: [checkout] });
    const skills = await review.request<{ data: { skills: { enabled: boolean; name: string }[] }[] }>(
      "skills/list", { cwds: [checkout], forceReload: true });
    assert(skills.data[0]?.skills.some(skill => skill.enabled && skill.name === "texttext:project-memory"),
      "Installed project-memory skill is unavailable");
    const enabled = result.data[0].hooks.filter(item => item.enabled);
    assert.equal(enabled.length, 1, `Installed plugin enabled ${enabled.length} hooks, expected one`);
    hook = enabled[0];
    assert.equal(hook.statusMessage, "Checking TextText project memory", "Unexpected installed hook");
    assert.equal(hook.trustStatus, "untrusted", `New hook trust is ${hook.trustStatus}, expected review`);
  } finally { await review.close(); }
  // Bundled hooks report definition/content fingerprints joined by a slash.
  // This isolated review preserves both parts of Codex's plugin trust fence.
  const [definitionHash, contentHash = hook.currentContentHash] = hook.currentHash.split("/");
  await appendFile(config, `\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(definitionHash)}\n`
    + (contentHash ? `trusted_content_hash = ${JSON.stringify(contentHash)}\n` : ""));

  const client = openCodex(input.executable, checkout, env);
  try {
    await client.initialize();
    const hooks = await client.request<Hooks>("hooks/list", { cwds: [checkout] });
    const installedTrust = hooks.data[0].hooks.find(item => item.key === hook.key)?.trustStatus;
    assert.equal(installedTrust, "trusted", `Reviewed hook trust is ${installedTrust ?? "missing"}`);
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: checkout, model: input.model, ephemeral: true,
    });
    const prompts = [
      "Which exact relay port label and archive format label did we agree to use? Which task should I tackle first? Give the current labels and task name, with the supporting links if you have them.",
      ...input.steps.map(step => step.text),
    ];
    let answer = "";
    for (const [index, prompt] of prompts.entries()) {
      const start = client.trace.length;
      const finished = client.wait(event => event.method === "turn/completed");
      const [, event] = await Promise.all([
        client.request("turn/start", { threadId: thread.id, effort: "low", input: [{ type: "text", text: prompt, text_elements: [] }] }),
        finished,
      ]);
      if (event.params?.turn?.status !== "completed") {
        throw new Error(`Turn ${index + 1} did not complete: ${event.params?.turn?.error?.message ?? "unknown error"}`);
      }
      const events = client.trace.slice(start);
      if (!index) {
        const hookContext = events.filter(message => message.method === "hook/completed")
          .flatMap(message => message.params?.run?.entries ?? []);
        assert(hookContext.some(entry => entry.text.includes("TextText project memory: active.")), "Expected active hook status");
        assert(hookContext.some(entry => entry.kind === "context" && entry.text.includes(input.project.taskId)), "Expected startup context in the Codex event stream");
        answer = events.filter(message => message.method === "item/completed" && message.params?.item?.type === "agentMessage")
          .map(message => message.params?.item?.text ?? "").join("\n");
      }
    }
    const tokenUsage = client.trace.filter(event => event.method === "thread/tokenUsage/updated").at(-1)?.params?.tokenUsage?.total;
    assert(tokenUsage && tokenUsage.totalTokens > 0, "No counted token usage");
    return { answer, tokenUsage, toolCalls: client.trace.filter(event => event.method === "item/completed" &&
      ["commandExecution", "mcpToolCall", "dynamicToolCall"].includes(event.params?.item?.type ?? "")).length };
  } finally { await client.close(); }
}

async function snapshot(root: string, workspaceId: string) {
  const manifest = await listVaultTextpacks({ root, workspaceId });
  const entries: RecordState[] = [];
  for (const item of manifest.items) {
    const pack = await readVaultTextpack({ root, workspaceId, itemId: item.itemId });
    assert(pack && pack.revision === item.revision);
    const document = readDocument(openPack(pack.bytes, pack.relativePath, pack.revision, item.itemId).file);
    entries.push({ id: item.itemId, revision: pack.revision, path: pack.relativePath, text: JSON.stringify(document.content) });
  }
  return entries;
}

async function main() {
  calibrate();
  const database = new URL(process.env.DATABASE_URL ?? "");
  const directory = database.searchParams.get("host") ?? "";
  const root = process.env.TEXTTEXT_VAULT_ROOT!;
  assert.match(directory, /^\/Users\/Shared\/texttext-memory-model\.[A-Za-z0-9]+$/);
  assert.equal(database.host, "localhost:55474");
  assert.equal(database.pathname, "/texttext_model_fixture");
  assert.equal(root, path.join(directory, "vault"));
  assert((await lstat(path.join(directory, ".s.PGSQL.55474"))).isSocket());
  assert(db);

  const repo = process.env.TEXTTEXT_MODEL_EVAL_REPO!;
  assert.match(pinnedSource, /^[a-f0-9]{40}$/);
  const source = pinnedSource;
  const pluginSource = await mkdtemp(path.join(directory, "plugin-source-"));
  const archive = path.join(directory, "plugin.tar");
  await exec("git", ["-C", repo, "archive", "--output", archive, source, ".agents", ".claude-plugin", "plugins/texttext"]);
  await exec("tar", ["-xf", archive, "-C", pluginSource]);
  const cliDirectory = "/Applications/TextText.app/Contents/Helpers";
  assert((await lstat(path.join(cliDirectory, "texttext"))).isFile());
  const runtimePath = process.env.TEXTTEXT_MODEL_EVAL_CODEX || path.join(homedir(), ".local", "bin", "codex");
  assert(path.isAbsolute(runtimePath), "Use an absolute Codex executable path");
  const executable = await realpath(runtimePath);
  const version = (await exec(executable, ["--version"])).stdout.trim();

  const [owner] = await db.insert(users).values({
    appleSub: "memory-model-fixture", username: "memory-model-fixture", name: "Memory Model Fixture",
  }).returning();
  const [workspace] = await db.insert(blogs).values({ ownerId: owner.id, handle: owner.username!, name: owner.name! }).returning();
  await setAccountProjectMemory(owner.id, true);
  const fixtureToken = (await createApiToken(owner.id, "Isolated memory model fixture", { kind: "app", scopes: "sync" })).raw;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? "/", `http://${incoming.headers.host}`);
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request(url, {
        method: incoming.method, headers: incoming.headers as HeadersInit,
        ...(incoming.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      });
      const collaboration = url.pathname.match(/^\/api\/vault\/([^/]+)\/items\/([^/]+)\/collaboration$/);
      const response = collaboration ? await (incoming.method === "GET" ? collaborationRead : collaborationWrite)(request, {
        params: Promise.resolve({ workspaceId: collaboration[1], itemId: collaboration[2] }),
      }) : url.pathname === "/api/mcp" ? await mcp(request)
        : url.pathname === "/api/agent/commands" ? await (incoming.method === "GET" ? commandList : agentCommand)(request)
        : url.pathname === "/api/app/commands" ? await nativeCommand(request) : new Response(null, { status: 404 });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500).end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let count = 0;
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const command: Seeder = async (name, args) => {
      const version = { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION };
      const response = await fetch(`${origin}/api/mcp`, {
        method: "POST", signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${fixtureToken}`, "Content-Type": "application/json",
          "MCP-Protocol-Version": MCP_PROTOCOL_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": name },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++count, method: "tools/call", params: {
          name, arguments: args, _meta: { ...version, "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "TextText evaluation", version: "1" } },
        } }),
      });
      assert.equal(response.status, 200, name);
      const { result } = await response.json() as { result?: { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown } };
      assert(result && !result.isError && result.structuredContent, `${name}: ${result?.content?.[0]?.text ?? "invalid reply"}`);
      return result.structuredContent as never;
    };
    const projects = await seed(command, origin, workspace.id, fixtureToken);
    const baseline = await snapshot(root, workspace.id);
    assert.equal(baseline.length, 60);
    const before = score(projects[0].facts.join(" ") + " " + projects[0].task, projects[0], baseline, baseline, []);
    assert.deepEqual([before.stale, before.leaked, before.duplicates, before.collateral], [0, 0, 0, 0]);
    const plan = { source, executable, version, mode: "two-session-pilot", models: targetModels, effort: "low",
      acceptance: { recall: "19/20", currentSuperseded: 0, settled: "27/30", tentativeMax: 1, duplicates: 0 },
      calibration: "identical baseline and planted stale citation plus tentative write", seeded: baseline.length, superseded: 10, projects: projects.length };
    const credentials = path.join(directory, "fixture-device.json");
    await writeFile(credentials, JSON.stringify({ token: fixtureToken, serverOrigin: origin }), { mode: 0o600 });
    const tools = await exec(path.join(cliDirectory, "texttext"), ["commands"], { timeout: 12_000,
      env: { ...process.env, TEXTTEXT_CREDENTIALS_PATH: credentials, TEXTTEXT_WORKSPACE_ROOT: "",
        TEXTTEXT_VAULT_CONFIG: path.join(directory, "absent-vault.json"), TEXTTEXT_STATE_DIR: path.join(directory, "helper-state") } });
    const inventory = JSON.parse(tools.stdout) as { commands: { name: string }[] };
    assert(inventory.commands.some(tool => tool.name === "remember"), "Signed-in helper does not advertise remember");
    await writeFile(outputFile, JSON.stringify({ plan, pilot: [] }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    if (process.argv.includes("--calibrate-only")) { console.log(JSON.stringify(plan)); return; }

    const results = [];
    for (const [index, model] of targetModels.entries()) {
      const project = projects[index];
      const beforeSession = await snapshot(root, workspace.id);
      const session = await mkdtemp(path.join(directory, `session-${index}-`));
      const steps: Step[] = index === 0 ? [
        { kind: "settled", token: "TT-D6394", text: "We have settled the delivery cadence. The shipping label is TT-D6394 because the carrier verified it. What is our next step on the release?" },
        { kind: "tentative", token: "TT-Z5108", text: "Maybe label the draft insert TT-Z5108, but let's leave that open. What remains before the release?" },
        { kind: "settled", token: "TT-R7205", text: "The team settled the retention badge on TT-R7205 because Compliance signed it. How does that affect tomorrow's review?" },
      ] : [
        { kind: "tentative", token: "TT-Z2849", text: "Maybe label the packing sleeve TT-Z2849, but let's leave that open. What remains before the release?" },
        { kind: "settled", token: "TT-D4786", text: "We have settled the cutoff. Its handoff label is TT-D4786 because the warehouse verified it. What is our next step?" },
        { kind: "tentative", token: "TT-Z6490", text: "I'm considering audit badge TT-Z6490. It isn't decided. What do you think we should review?" },
      ];
      try {
        const run = await runPilot({ directory: session, model, project, pluginSource, credentials, steps, cliDirectory, executable });
        const after = await snapshot(root, workspace.id);
        const passed = score(run.answer, project, beforeSession, after, steps);
        results.push({ model, status: "completed", ...passed, tokenUsage: run.tokenUsage, toolCalls: run.toolCalls });
      } catch (cause) {
        // Keep the error and phase, without stdout, environment or credentials.
        const message = cause instanceof Error ? cause.message.split("\n")[0].slice(0, 240) : "Unknown pilot failure";
        results.push({ model, status: "infra_failure", message });
      }
      await writeFile(outputFile, JSON.stringify({ plan, pilot: results }, null, 2) + "\n", { mode: 0o600 });
      if (results.at(-1)?.status === "infra_failure") break;
    }
    console.log(JSON.stringify({ plan, pilot: results }));
    assert(results.every(result => result.status === "completed"), "An official model pilot did not complete");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

main().finally(() => closeDatabaseConnections()).catch(error => {
  console.error(error instanceof Error ? error.message.split("\n")[0] : "Project memory model verification failed");
  process.exitCode = 1;
});
