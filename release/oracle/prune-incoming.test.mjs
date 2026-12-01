import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { test } from "node:test";

const script = fileURLToPath(new URL("./prune-incoming.mjs", import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture(t, count = 5) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "texttext-prune-incoming-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const directory of ["incoming", "releases", "backups", "state"]) mkdirSync(path.join(root, directory));
  const names = Array.from({ length: count }, (_, index) => {
    const day = String(index + 1).padStart(2, "0");
    const deploymentId = `texttext-oracle-202611${day}T123000Z-abcd1234`;
    const name = `202611${day}T123100Z-${deploymentId}-aabbcc`;
    const unpacked = path.join(root, "releases", name), incoming = path.join(root, "incoming", name);
    mkdirSync(unpacked);
    mkdirSync(incoming);
    writeFileSync(path.join(unpacked, "oracle-release.json"), JSON.stringify({ deploymentId,
      commit: "a".repeat(40), platform: "linux", architecture: "arm64", nodeMajor: 22,
      distDirectory: ".texttext/oracle-build", lockfileSha256: "b".repeat(64), builtAt: "2026-11-01T12:30:00Z" }));
    const bytes = gzipSync(`fixture archive ${name}`);
    writeFileSync(path.join(incoming, "release.tar.gz"), bytes);
    writeFileSync(path.join(incoming, "release.tar.gz.sha256"), `${hash(bytes)}  release.tar.gz\n`);
    writeFileSync(path.join(incoming, "texttext-backup.service"), "[Service]\n");
    return name;
  });
  const current = (name) => {
    const link = path.join(root, "current");
    if (existsSync(link)) unlinkSync(link);
    symlinkSync(`releases/${name}`, link);
  };
  current(names.at(-1));
  const run = (...args) => spawnSync(process.execPath, [script, "--root", root, ...args], { encoding: "utf8" });
  const plan = () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { root, names, run, plan, current, exists: (name) => existsSync(path.join(root, "incoming", name)) };
}

test("dry run has a stable counted plan and stdin apply keeps releases, state, backups, newest and current", (t) => {
  const f = fixture(t, 6);
  f.current(f.names[0]);
  for (const directory of ["backups", "state"]) writeFileSync(path.join(f.root, directory, "keep"), directory);
  const plan = f.plan();
  assert.deepEqual(f.plan(), plan);
  assert.equal(plan.mode, "dry-run");
  assert.deepEqual(plan.candidates.map(({ name }) => name), [f.names[2], f.names[1]]);
  assert.equal(plan.bytes, plan.candidates.reduce((bytes, candidate) => bytes + candidate.bytes, 0));
  assert(plan.bytes > 0);
  assert(f.names.every(f.exists));
  const applied = spawnSync(process.execPath, ["--input-type=module", "-", "--root", f.root, "--apply", plan.planHash], {
    input: readFileSync(script), encoding: "utf8",
  });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout.trim().split("\n").at(-1)).mode, "applied");
  assert.deepEqual(f.names.filter(f.exists), [f.names[0], ...f.names.slice(-3)]);
  assert(f.names.every((name) => existsSync(path.join(f.root, "releases", name, "oracle-release.json"))));
  for (const directory of ["backups", "state"]) assert.equal(readFileSync(path.join(f.root, directory, "keep"), "utf8"), directory);
});

test("retains a missing release, malformed metadata, bad checksum, unknown files, and symlinks", (t) => {
  const f = fixture(t, 10);
  const incoming = (index, filename) => path.join(f.root, "incoming", f.names[index], filename);
  const release = (index) => path.join(f.root, "releases", f.names[index]);
  rmSync(release(0), { recursive: true });
  writeFileSync(path.join(release(1), "oracle-release.json"), "{}");
  writeFileSync(incoming(2, "release.tar.gz.sha256"), `${"e".repeat(64)}  release.tar.gz\n`);
  writeFileSync(incoming(3, "unexpected.backup"), "keep");
  unlinkSync(incoming(4, "release.tar.gz"));
  symlinkSync(incoming(5, "release.tar.gz"), incoming(4, "release.tar.gz"));
  mkdirSync(path.join(f.root, "incoming", "unknown"));
  const plan = f.plan();
  assert.deepEqual(plan.candidates.map(({ name }) => name), [f.names[6], f.names[5]]);
  assert.equal(f.run("--apply", plan.planHash).status, 0);
  assert.deepEqual(f.names.filter(f.exists), [...f.names.slice(0, 5), ...f.names.slice(-3)]);
  assert(existsSync(path.join(f.root, "incoming", "unknown")));
  assert.equal(readFileSync(incoming(3, "unexpected.backup"), "utf8"), "keep");
});

test("fails closed when current or a verified entry changes after dry run", (t) => {
  const f = fixture(t, 6);
  const original = f.plan();
  f.current(f.names[0]);
  const rejected = f.run("--apply", original.planHash);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /plan changed/);
  assert(f.names.every(f.exists));
  const next = f.plan();
  writeFileSync(path.join(f.root, "incoming", f.names[1], "texttext-backup.service"), "[Unit]\n");
  assert.notEqual(f.run("--apply", next.planHash).status, 0);
  assert(f.names.every(f.exists));
});

test("refuses a symlinked incoming root, current traversal and non-normalized roots", (t) => {
  const f = fixture(t);
  const traversed = spawnSync(process.execPath, [script, "--root", `${f.root}/state/..`], { encoding: "utf8" });
  assert.notEqual(traversed.status, 0);
  assert.match(traversed.stderr, /normalized/);
  const current = path.join(f.root, "current");
  unlinkSync(current);
  symlinkSync(`releases/../releases/${f.names.at(-1)}`, current);
  assert.match(f.run().stderr, /point directly/);
  f.current(f.names.at(-1));
  rmSync(path.join(f.root, "incoming"), { recursive: true });
  symlinkSync(path.join(f.root, "state"), path.join(f.root, "incoming"));
  assert.match(f.run().stderr, /real directory/);
});
