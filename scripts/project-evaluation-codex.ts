import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { constants } from "node:fs";
import { appendFile, chmod, copyFile, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const exec = promisify(execFile);
const timeout = 120_000;
type Trace = {
  method: string;
  params?: { thread?: { id: string }; turn?: { status?: string; error?: { message?: string } }; run?: { entries?: { kind: string; text: string }[] };
    item?: { type: string; text?: string; command?: string; tool?: string; server?: string; exitCode?: number; status?: string }; tokenUsage?: { total?: Record<string, number> } };
  id?: number; result?: unknown; error?: { message: string };
};

export function openCodex(executable: string, cwd: string, env: NodeJS.ProcessEnv, deadlineMs = timeout) {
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

export async function prepareEvaluationCodex(input: {
  directory: string; model: string; projectId?: string; pluginSource: string;
  credentials: string; cliDirectory: string; executable: string; gitCheckout: boolean; requiredSkills?: readonly string[];
}) {
  const profile = path.join(input.directory, "codex-profile");
  const checkout = path.join(input.directory, "checkout");
  await mkdir(profile, { mode: 0o700 });
  await mkdir(checkout, { mode: 0o700 });
  if (input.projectId) {
    await writeFile(path.join(checkout, ".texttext.json"), JSON.stringify({ project_id: input.projectId }), { mode: 0o600 });
  }
  if (input.gitCheckout) await exec("git", ["init", "--quiet", checkout]);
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
    for (const name of input.requiredSkills ?? ["texttext:project-memory"]) {
      assert(skills.data[0]?.skills.some(skill => skill.enabled && skill.name === name), `Installed ${name} skill is unavailable`);
    }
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
    return { client, checkout };
  } catch (cause) {
    await client.close();
    throw cause;
  }
}
