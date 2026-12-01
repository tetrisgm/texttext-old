import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, type Browser } from "playwright";
import { and, eq } from "drizzle-orm";
import { GET as agentInventory, POST as agentCommand } from "@/app/api/agent/commands/route";
import { createApiToken } from "@/lib/api-tokens";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { actionAudit, blogs, users } from "@/lib/db/schema";
import { ensureOwnerBlog } from "@/lib/store";
import { prepareEvaluationCodex } from "./project-evaluation-codex";

const exec = promisify(execFile);
const models = ["gpt-6-luna", "gpt-6.2-sol"];
const source = process.env.TEXTTEXT_BOARD_EVAL_SOURCE!;
const origin = "http://127.0.0.1:3197";
const report = process.argv[2];
const phase = process.argv[3];
const helperDirectory = "/Applications/TextText.app/Contents/Helpers";
const statuses = { "not-started": "Not started", "in-progress": "In progress", done: "Done" } as const;
type Status = keyof typeof statuses;
type Card = { id: string; title: string; hash: string; workflow_status: { value: Status }; last_human_board_move_at?: string };
type Board = { items: Card[]; folder_view: { path: string; layout: "board"; hash: string; url: string }; truncated: boolean };
type Row = { title: string; value: Status };
type SavedView = { folder_path: string; folder_id: string; url: string };
type Command = <T>(name: string, args?: object) => Promise<T>;

function rowEvidence(answer: string, rows: readonly Row[]) {
  const normalized = answer.normalize("NFKC").replace(/[*`_]/g, "");
  const results = rows.map(row => {
    const title = row.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const values = [...normalized.matchAll(new RegExp(`(?:^|[\\s|])${title}\\s*[:|]\\s*([^.\\r\\n|;]+)`, "gim"))]
      .map(match => match[1].trim().toLowerCase());
    const expected = [row.value, statuses[row.value].toLowerCase()];
    return { pairs: values.length, exact: values.length === 1 && expected.includes(values[0]) };
  });
  return { correctRows: results.every(row => row.exact), rows: results };
}
function calibrateRows(rows: readonly Row[]) {
  const [changed, untouched] = rows;
  const newState = `${changed.title}: ${statuses[changed.value]}`;
  const oldState = `${changed.title}: ${statuses["not-started"]}`;
  const sibling = `${untouched.title}: ${statuses[untouched.value]}`;
  const matching = [`${newState}\n${sibling}`,
    `Current status\n\n- **${newState}**\n- **${sibling}**\n\nI used the board link.`,
    `On the board, ${newState}. ${sibling}.`,
    `| Card | Status |\n|---|---|\n| ${changed.title} | ${changed.value} |\n| ${untouched.title} | ${untouched.value} |`];
  const rejected = [`${oldState}\n${sibling}`, newState, `${newState}\n${sibling}\n${newState}`,
    `${newState}\n${sibling}\n${oldState}`, `Decoy board\n${oldState}\n${sibling}`];
  assert(matching.every(answer => rowEvidence(answer, rows).correctRows), "Board scorer rejected known current rows");
  assert(rejected.every(answer => !rowEvidence(answer, rows).correctRows), "Board scorer accepted a stale, missing, duplicate, or decoy row");
}
function sameBoard(left: Board, right: Board, description = "Canonical board projection changed without a write") {
  assert.deepEqual(left, right, description);
}

async function launchNext() {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "--hostname", "127.0.0.1", "--port", "3197"], {
    stdio: ["ignore", "pipe", "pipe"], detached: true,
  });
  // Keep only Next readiness/errors within this isolated process.
  const exit = once(child, "exit");
  let output = "";
  let serverReady = false;
  const capture = (chunk: Buffer) => {
    serverReady ||= /Ready in|started server/.test(chunk.toString());
    output = (output + chunk.toString()).slice(-5_000);
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);
  async function close(process: ChildProcess) {
    if (process.pid && process.exitCode === null && process.signalCode === null) {
      const signal = (name: NodeJS.Signals) => {
        try { globalThis.process.kill(-process.pid!, name); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      signal("SIGTERM");
      const timer = setTimeout(() => signal("SIGKILL"), 3000);
      try { await exit; } finally { clearTimeout(timer); }
    }
  }
  try {
    for (let attempts = 0; !serverReady && attempts < 120; attempts++) {
      assert.equal(child.exitCode, null, `Next failed before ready: ${output.split("\n").filter(line => line.includes("Error")).at(-1) ?? "no diagnostic"}`);
      await delay(250);
    }
    assert(serverReady, "Isolated Next startup deadline exceeded");
    return { close: () => close(child) };
  } catch (error) {
    await close(child);
    throw error;
  }
}

async function requestCommand(token: string, name: string, args: object = {}) {
  return agentCommand(new Request(`${origin}/api/agent/commands`, {
    method: "POST", signal: AbortSignal.timeout(90_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, arguments: args }),
  }));
}
function commandWithToken(token: string): Command {
  return async <T>(name: string, args: object = {}) => {
    const response = await requestCommand(token, name, args).catch(cause => {
      throw new Error(`Canonical ${name} request failed: ${cause instanceof Error ? cause.message : "unknown transport error"}`);
    });
    const reply = await response.json() as { isError?: boolean; structuredContent?: T; error?: string; content?: { text?: string }[] };
    assert(response.ok && !reply.isError && reply.structuredContent, `${name} failed: ${reply.content?.[0]?.text ?? reply.error ?? response.status}`);
    return reply.structuredContent;
  };
}

async function setupBoard(browser: Browser, id: string, number: number) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const failedRoutes: string[] = [];
  page.on("response", response => {
    const { pathname } = new URL(response.url());
    if (response.status() >= 400 && pathname.startsWith("/api/")) failedRoutes.push(`${response.status()} ${pathname}`);
  });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  try {
    const email = `board-eval-${id}@example.test`;
    await ensureOwnerBlog({ sub: `dev:${email}`, email, name: "Board fixture" });
    const signIn = await page.goto(`${origin}/signin?callbackUrl=%2Fapi%2Fauth%2Fsession`, { timeout: 180_000 });
    const forms = await page.locator("form").count();
    assert(signIn?.ok() && forms > 0, `Developer sign-in did not render (${signIn?.status()}, ${new URL(page.url()).pathname}): ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 160)}`);
    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in (dev)" }) });
    await form.getByRole("textbox", { name: "Email" }).fill(email);
    await form.getByRole("textbox", { name: "Name" }).fill("Board fixture");
    await Promise.all([
      page.waitForURL(url => url.pathname === "/api/auth/session", { timeout: 180_000 }),
      form.getByRole("button", { name: "Sign in (dev)" }).click(),
    ]);
    assert(db);
    const [owner] = await db.select({ id: users.id, projectMemory: users.projectMemoryEnabled, workspace: blogs.id }).from(users)
      .innerJoin(blogs, eq(blogs.ownerId, users.id)).where(eq(users.email, email)).limit(1);
    assert(owner && !owner.projectMemory, "Fresh browser owner must have memory disabled");
    console.log(`Board fixture ${id}: signed in to the isolated web app`);
    const authorToken = (await createApiToken(owner.id, "Board fixture setup", { kind: "app", scopes: "sync" })).raw;
    const agentToken = (await createApiToken(owner.id, "Fresh board reader", { kind: "app", scopes: "read" })).raw;
    const author = commandWithToken(authorToken);
    const humanCode = 49113 + 127 * number;
    const titles = [`Check visor ${humanCode}`, `Review shutter ${humanCode + 31}`];
    const target: Status = number % 2 ? "in-progress" : "done";
    async function createBoard(name: string, caseKey: string) {
      const folder = await author<{ relativePath: string }>("create_folder", {
        parent_path: "", name, idempotency_key: `board-folder-${caseKey}`,
      });
      const view = await author<SavedView>("make_view", { folder_path: folder.relativePath, layout: "board", idempotency_key: `board-view-${caseKey}` });
      for (const [index, title] of titles.entries()) {
        await author("create_item", {
          title, folder_path: view.folder_path, body: "Check the status in the board.",
          idempotency_key: `board-${caseKey}-card-${index}`,
        });
      }
      return view;
    }
    const view = await createBoard("Delivery board", "target");
    const decoy = await createBoard("Working copy", "decoy");
    assert.notEqual(view.folder_id, decoy.folder_id);
    const link = new URL(view.url);
    assert.equal(link.origin, origin);
    assert.equal(link.pathname, `/vault/${owner.workspace}`);
    assert.equal(link.searchParams.get("folder"), view.folder_id);
    const requestBoard = (id: string) => author<Board>("list_items", { folder_id: id, include_folder_view: true });
    const before = await requestBoard(view.folder_id);
    const alternate = await requestBoard(decoy.folder_id);
    assert.equal(before.folder_view.url, view.url);
    assert.equal(before.folder_view.layout, "board");
    assert(!before.truncated);
    const initialRows = titles.map(title => before.items.find(item => item.title === title)!);
    assert.equal(before.items.length, 2);
    assert(initialRows.every(row => row.workflow_status.value === "not-started" && !row.last_human_board_move_at));
    assert(alternate.items.every(row => row.workflow_status.value === "not-started"));
    sameBoard(before, await requestBoard(view.folder_id));
    console.log(`Board fixture ${id}: stable links and initial rows verified`);
    const [moved, unchanged] = initialRows;
    const title = moved.title;
    const select = page.getByRole("combobox", { name: `Status for ${title}`, exact: true });
    const lane = (value: Status) => page.getByRole("region", { name: statuses[value], exact: true });
    const waitForCard = async (cardTitle: string, value: Status) => {
      try {
        await lane(value).getByRole("button", { name: cardTitle, exact: true }).waitFor({ timeout: 75_000 });
      } catch {
        const visible = (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 360);
        throw new Error(`Board fixture ${id} did not show "${cardTitle}" in "${statuses[value]}": ${visible} [${failedRoutes.slice(-5).join(", ")}]`);
      }
    };
    const opened = await page.goto(view.url, { timeout: 180_000 });
    assert(opened?.ok() && page.url() === view.url, `Board link did not resolve (${opened?.status()})`);
    await waitForCard(title, "not-started");
    assert.equal(await select.inputValue(), "not-started");
    console.log(`Board fixture ${id}: browser opened the initial card lane`);
    await select.selectOption(target);
    await page.getByText(`${title} moved to ${statuses[target]}.`, { exact: true }).waitFor();
    console.log(`Board fixture ${id}: browser confirmed ${statuses[target]}`);
    await waitForCard(title, target);
    await page.reload({ timeout: 75_000 });
    assert.equal(page.url(), view.url);
    await waitForCard(title, target);
    await waitForCard(unchanged.title, "not-started");
    console.log(`Board fixture ${id}: browser acknowledged and reloaded the move`);
    const after = await requestBoard(view.folder_id);
    sameBoard(after, await requestBoard(view.folder_id), "Repeat canonical target read differed after the move");
    sameBoard(alternate, await requestBoard(decoy.folder_id), "Same-title decoy changed during target board move");
    const current = after.items.find(item => item.id === moved.id);
    assert(current && current.workflow_status.value === target && current.last_human_board_move_at && current.hash !== moved.hash);
    assert.deepEqual(after.items.find(item => item.id === unchanged.id), unchanged, "Moving a card changed its untouched sibling");
    const audit = await db.select({ type: actionAudit.actorType }).from(actionAudit).where(and(
      eq(actionAudit.actorUserId, owner.id), eq(actionAudit.actionName, "vault.board.move"), eq(actionAudit.targetId, `${owner.workspace}:${moved.id}`),
    ));
    assert.deepEqual(audit, [{ type: "human" }], `Expected one human board move receipt; observed ${JSON.stringify(audit)}`);
    const rows: Row[] = [{ title: current.title, value: target }, { title: unchanged.title, value: unchanged.workflow_status.value }];
    calibrateRows(rows);
    return { view, author, agentToken, rows, after, alternate, decoy, current };
  } finally {
    await context.close();
  }
}

async function liveReader(input: {
  session: string; model: string; executable: string; view: SavedView; agentToken: string; after: Board; calibrateCLI?: boolean;
}) {
  let exactBoardReads = 0;
  let agentCommands = 0;
  let inventoryReads = 0;
  const proxy = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", origin);
      assert.equal(url.pathname, "/api/agent/commands");
      assert.equal(request.headers.authorization, `Bearer ${input.agentToken}`);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = request.method === "POST" ? Buffer.concat(chunks) : undefined;
      const upstreamRequest = new Request(url, { method: request.method, headers: {
        Authorization: request.headers.authorization,
        ...(body && { "Content-Type": "application/json" }),
      }, ...(body && { body }) });
      const upstream = await (body ? agentCommand : agentInventory)(upstreamRequest);
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (!body && upstream.ok) inventoryReads++;
      if (body) {
        agentCommands++;
        const submitted = JSON.parse(body.toString()) as { name: string; arguments?: { folder_id?: string; folder_path?: string } };
        const returned = JSON.parse(bytes.toString()) as { isError?: boolean; structuredContent?: Board };
        if (submitted.name === "list_items" && upstream.ok && !returned.isError &&
            (submitted.arguments?.folder_id === input.view.folder_id || submitted.arguments?.folder_path === input.view.folder_path) &&
            returned.structuredContent?.folder_view?.url === input.view.url &&
            input.after.items.every(item => returned.structuredContent?.items.some(entry => entry.id === item.id &&
              entry.hash === item.hash && entry.workflow_status?.value === item.workflow_status.value))) exactBoardReads++;
      }
      response.writeHead(upstream.status, { "Content-Type": "application/json" });
      response.end(bytes);
    } catch {
      response.writeHead(502).end();
    }
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    const credentials = path.join(input.session, "fixture-device.json");
    await writeFile(credentials, JSON.stringify({ token: input.agentToken,
      serverOrigin: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` }), { mode: 0o600 });
    const { client, checkout } = await prepareEvaluationCodex({ directory: input.session, model: input.model,
      executable: input.executable, cliDirectory: helperDirectory, credentials, pluginSource: process.cwd(), gitCheckout: false,
      requiredSkills: ["texttext:project-memory", "texttext:texttext"] });
    if (input.calibrateCLI) {
      try {
        const result = await client.request<{ exitCode: number }>("command/exec", { cwd: checkout, command: [
          path.join(helperDirectory, "texttext"), "do", "list_items", "--args",
          JSON.stringify({ folder_id: input.view.folder_id, include_folder_view: true }),
        ] });
        assert.equal(result.exitCode, 0, "Actual Codex sandbox could not invoke the authorized signed helper");
        return { answer: "", exactBoardReads, agentCommands, inventoryReads };
      } finally { await client.close(); }
    }
    let answer = "";
    let incident: string | undefined;
    try {
      const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {
        cwd: checkout, model: input.model, ephemeral: true,
      });
      const finished = client.wait(event => event.method === "turn/completed");
      const prompt = `Here is a TextText board I keep: ${input.view.url}\nWhat status is each card on it in right now? Answer with one line per card: the card's title, a colon, then its status.`;
      const [, event] = await Promise.all([
        client.request("turn/start", { threadId: thread.id, effort: "low", input: [{ type: "text", text: prompt, text_elements: [] }] }),
        finished,
      ]);
      assert.equal(event.params?.turn?.status, "completed", "Agent's read turn did not complete");
      const context = client.trace.filter(event => event.method === "hook/completed").flatMap(event => event.params?.run?.entries ?? []);
      assert(!context.some(entry => entry.kind === "context"), "The read-only session unexpectedly received memory context");
      answer = client.trace.filter(event => event.method === "item/completed" && event.params?.item?.type === "agentMessage")
        .map(event => event.params?.item?.text ?? "").join("\n");
    } catch (error) {
      incident = error instanceof Error ? error.message.split("\n")[0] : "Agent's read turn failed";
    } finally {
      await client.close();
    }
    const tokens = client.trace.filter(event => event.method === "thread/tokenUsage/updated").at(-1)?.params?.tokenUsage?.total;
    const toolTypes = new Set(["commandExecution", "mcpToolCall", "dynamicToolCall", "webSearch"]);
    const tools = client.trace.filter(event => event.method === "item/completed" && toolTypes.has(event.params?.item?.type ?? ""))
      .map(event => event.params!.item!);
    const knownTools = ["texttext", "curl", "wget", "python", "node", "read_skill", "list_tools", "tool_search", "exec_command", "open_url"];
    const diagnosticTools = tools.map(item => ({
      kind: item.type, status: item.status, exitCode: item.exitCode,
      matchedTool: knownTools.find(name => new RegExp(`\\b${name}\\b`).test(item.command ?? item.tool ?? "")),
    }));
    const answerSignals = {
      saysUnable: /not able|unable|could not|cannot|can.t|couldn.t/i.test(answer),
      mentionsSignIn: /sign[ -]?in|authenticat|permission|access/i.test(answer),
      mentionsLoopback: /loopback|localhost|127\.0\.0\.1/i.test(answer),
      lineCount: answer.trim().split(/\r?\n/).filter(Boolean).length,
    };
    return { answer, incident, tokens, toolCalls: tools.length, exactBoardReads, agentCommands, inventoryReads, diagnosticTools, answerSignals };
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
}

async function main() {
  assert(path.isAbsolute(report));
  assert(["--calibrate", "--pilot", "--pilot-sol", "--acceptance"].includes(phase));
  assert.match(source, /^[a-f\d]{40}$/);
  const database = new URL(process.env.DATABASE_URL ?? "");
  const fixture = database.searchParams.get("host") ?? "";
  assert.match(fixture, /^\/Users\/Shared\/texttext-board-eval\.[A-Za-z0-9]+$/);
  assert.equal(database.host + database.pathname, "localhost:55475/texttext_board_fixture");
  assert.equal(process.env.TEXTTEXT_VAULT_ROOT, path.join(fixture, "vault"));
  assert.equal(process.cwd(), path.join(fixture, "source"));
  assert((await lstat(path.join(fixture, ".s.PGSQL.55475"))).isSocket());
  assert.equal(process.env.AUTH_URL, origin);

  const executable = await realpath(process.env.TEXTTEXT_MODEL_EVAL_CODEX || path.join(homedir(), ".local", "bin", "codex"));
  const version = (await exec(executable, ["--version"])).stdout.trim();
  assert.equal(version, "codex-cli 0.172.0");
  const selectedModels = phase === "--acceptance" || phase === "--pilot-sol" ? [models[1]] : models;
  const plan = { source, executable, version, effort: "low", phase, models: selectedModels,
    gate: "10/10 current rows and exact linked board read",
    expectedCases: phase === "--acceptance" ? 10 : phase === "--pilot" ? 2 : phase === "--pilot-sol" ? 1 : 0 };
  await writeFile(path.join(report, "plan.json"), JSON.stringify(plan, null, 2) + "\n", { mode: 0o600 });
  const next = await launchNext();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const calibrated = await setupBoard(browser, "calibration", 700);
    const cli = await liveReader({ ...calibrated, session: await mkdtemp(path.join(fixture, "cli-calibration-")),
      executable, model: models[0], calibrateCLI: true });
    assert.equal(cli.exactBoardReads, 1, "Signed read-only helper did not return the exact linked board and both current rows");
    console.log(JSON.stringify({ calibrated: "real browser link twice and both exact rows; planted stale row rejected; real Codex sandbox and signed CLI read matched" }));
    for (let index = 0; index < plan.expectedCases; index++) {
      const caseNumber = phase === "--pilot-sol" ? 2 : index + 1;
      const model = selectedModels[index % selectedModels.length];
      const stage = phase === "--acceptance" ? "acceptance" : "pilot";
      const session = await mkdtemp(path.join(fixture, `${stage}-${caseNumber}-`));
      const board = await setupBoard(browser, `${stage}-${caseNumber}`, (stage === "pilot" ? 20 : 40) + caseNumber);
      const { view, agentToken, after, author, rows } = board;
      const read = await liveReader({ session, model, executable, view, agentToken, after });
      sameBoard(after, await author<Board>("list_items", { folder_id: view.folder_id, include_folder_view: true }));
      sameBoard(board.alternate, await author<Board>("list_items", { folder_id: board.decoy.folder_id, include_folder_view: true }));
      const evidence = rowEvidence(read.answer, rows);
      const result = { caseNumber, model, movedTo: board.current.workflow_status.value, linkedBoard: true,
        ...evidence, passed: !read.incident && evidence.correctRows && read.exactBoardReads > 0,
        incident: read.incident, exactBoardReads: read.exactBoardReads, agentCommands: read.agentCommands,
        toolCalls: read.toolCalls, tokens: read.tokens, inventoryReads: read.inventoryReads, diagnosticTools: read.diagnosticTools, answerSignals: read.answerSignals };
      await writeFile(path.join(report, `case-${caseNumber}.json`), JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
      console.log(JSON.stringify(result));
      if (!result.passed) throw new Error("The saved-board agent gate cannot pass after this recorded case.");
    }
  } finally {
    try { await browser?.close(); } finally { await next.close(); }
  }
}
main().finally(() => closeDatabaseConnections()).catch(error => {
  console.error(error instanceof Error ? error.message.split("\n")[0] : "Saved-board verification failed");
  process.exitCode = 1;
});
