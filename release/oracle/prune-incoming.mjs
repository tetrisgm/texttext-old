import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync,
  readdirSync, readlinkSync, realpathSync, rmdirSync, unlinkSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const defaultRoot = "/home/ubuntu/texttext";
const releaseName = /^(\d{8}T\d{6}Z)-([A-Za-z0-9][A-Za-z0-9._-]{0,159})-[a-f0-9]{6}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const archive = "release.tar.gz";
const checksum = `${archive}.sha256`;
const filenames = [archive, checksum, "texttext-backup.service"];
const serialize = (value) => JSON.stringify(value);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const stat = (file) => lstatSync(file, { bigint: true });
const identity = (info) => [String(info.dev), String(info.ino)];
const stamp = (info) => [...identity(info), ...[info.mode, info.nlink, info.size, info.mtimeNs, info.ctimeNs].map(String)];
const same = (left, right) => serialize(left) === serialize(right);

function requireMatch(condition, message) {
  if (!condition) throw new Error(message);
}

function directory(file) {
  const info = stat(file);
  requireMatch(info.isDirectory(), "Expected a real directory.");
  return info;
}

function regular(file) {
  const info = stat(file);
  requireMatch(info.isFile() && info.nlink === 1n, "Expected a regular file with one link.");
  return info;
}

function exactFile(file, expected, read) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = () => stamp(fstatSync(fd, { bigint: true }));
    requireMatch(same(actual(), expected), "File changed before reading.");
    return read(fd);
  } finally { closeSync(fd); }
}

function readSmall(file, info, maxBytes) {
  requireMatch(info.size > 0n && info.size <= BigInt(maxBytes), "Invalid metadata size.");
  const bytes = Buffer.alloc(Number(info.size));
  const count = exactFile(file, stamp(info), (fd) => readSync(fd, bytes));
  requireMatch(count === bytes.length && same(stamp(stat(file)), stamp(info)), "Metadata changed.");
  return bytes;
}

function verifyArchive(file, info, expected) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = () => stamp(fstatSync(fd, { bigint: true }));
    const before = stamp(info);
    requireMatch(same(actual(), before), "Archive changed before reading.");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let count = readSync(fd, buffer);
    requireMatch(count >= 3 && buffer[0] === 0x1f && buffer[1] === 0x8b && buffer[2] === 8, "Invalid gzip archive header.");
    do { hash.update(buffer.subarray(0, count)); count = readSync(fd, buffer); } while (count > 0);
    requireMatch(hash.digest("hex") === expected, "Archive checksum mismatch.");
    requireMatch(same(actual(), before) && same(stamp(stat(file)), before), "Archive changed while reading.");
  } finally { closeSync(fd); }
}

function layout(root) {
  requireMatch(path.isAbsolute(root) && path.resolve(root) === root && root !== "/" && realpathSync(root) === root,
    "Use a normalized, non-symlinked TextText root.");
  const incoming = path.join(root, "incoming"), releases = path.join(root, "releases");
  const current = path.join(root, "current");
  const link = stat(current);
  requireMatch(link.isSymbolicLink(), "Current must be a release symlink.");
  const destination = readlinkSync(current);
  const target = path.resolve(root, destination);
  const currentName = path.basename(target);
  requireMatch(path.dirname(target) === releases && releaseName.test(currentName), "Current must point to a named TextText release.");
  requireMatch(destination === target || destination === `releases/${currentName}`, "Current must point directly to a release.");
  return { incoming, releases, currentName, fence: [identity(directory(root)), identity(directory(incoming)),
    identity(directory(releases)), stamp(link), target, identity(directory(target))] };
}

function scopedFiles(incoming, name) {
  const location = path.join(incoming, name);
  const before = stamp(directory(location));
  const entries = readdirSync(location).sort();
  requireMatch(same(entries, [...filenames].sort()), "Incoming files do not match the deployment whitelist.");
  const files = filenames.map((filename) => {
    const file = path.join(location, filename);
    return { file, info: regular(file) };
  });
  requireMatch(same(stamp(directory(location)), before), "Incoming directory changed.");
  return { location, before, files };
}

function candidate(incoming, releases, name, deploymentId) {
  const source = scopedFiles(incoming, name);
  const unpacked = path.join(releases, name);
  const unpackedIdentity = identity(directory(unpacked));
  const manifestFile = path.join(unpacked, "oracle-release.json");
  const manifestInfo = regular(manifestFile);
  const bytes = readSmall(manifestFile, manifestInfo, 64 * 1024);
  let manifest;
  try { manifest = JSON.parse(bytes); }
  catch { throw new Error("Invalid unpacked release metadata."); }
  requireMatch(manifest?.deploymentId === deploymentId && /^[a-f0-9]{40}$/.test(manifest.commit) &&
    manifest.platform === "linux" && manifest.architecture === "arm64" && manifest.nodeMajor === 22 &&
    digestPattern.test(manifest.lockfileSha256) && typeof manifest.distDirectory === "string" && manifest.distDirectory.length > 0 &&
    typeof manifest.builtAt === "string" && Number.isFinite(Date.parse(manifest.builtAt)), "Unpacked release metadata does not match the deployment.");
  const [artifact, sidecar, service] = source.files;
  const validatedChecksum = /^([a-f0-9]{64})  release\.tar\.gz\n$/.exec(readSmall(sidecar.file, sidecar.info, 128).toString());
  requireMatch(validatedChecksum, "Invalid archive checksum sidecar.");
  const serviceHash = digest(readSmall(service.file, service.info, 64 * 1024));
  verifyArchive(artifact.file, artifact.info, validatedChecksum[1]);
  return { name, incoming: source.before, files: source.files.map(({ info }) => stamp(info)),
    archiveSha256: validatedChecksum[1], serviceHash, unpackedIdentity, manifest: stamp(manifestInfo), manifestSha256: digest(bytes),
    bytes: source.files.reduce((total, { info }) => total + Number(info.size), 0) };
}

function buildPlan(root) {
  const { incoming, releases, currentName, fence } = layout(root);
  const entries = readdirSync(incoming).sort().reverse();
  const named = entries.filter((name) => releaseName.test(name));
  const newestBoundary = named[2]?.slice(0, 16);
  const newest = named.filter((name) => !newestBoundary || name.slice(0, 16) >= newestBoundary);
  const retained = [], candidates = [];
  for (const name of entries) {
    const parsed = releaseName.exec(name);
    if (!parsed || name === currentName || newest.includes(name)) {
      retained.push({ name, reason: !parsed ? "unknown name" : name === currentName ? "current" : "newest" });
      continue;
    }
    try { candidates.push(candidate(incoming, releases, name, parsed[2])); }
    catch (error) { retained.push({ name, reason: error.code ?? error.message }); }
  }
  requireMatch(same(layout(root).fence, fence) && same(readdirSync(incoming).sort().reverse(), entries),
    "Current, deployment directories, or incoming inventory changed while planning.");
  const bytes = candidates.reduce((total, item) => total + item.bytes, 0);
  return { root, currentName, fence, entries, retained, candidates, bytes };
}

function validateCandidate(plan, item) {
  const { incoming, releases, fence } = layout(plan.root);
  requireMatch(same(fence, plan.fence), "Current or deployment directories changed.");
  const source = scopedFiles(incoming, item.name);
  requireMatch(same(source.before, item.incoming) && same(source.files.map(({ info }) => stamp(info)), item.files),
    "An incoming archive changed after planning.");
  const unpacked = path.join(releases, item.name);
  requireMatch(same(identity(directory(unpacked)), item.unpackedIdentity) &&
    same(stamp(regular(path.join(unpacked, "oracle-release.json"))), item.manifest), "An unpacked release changed after planning.");
  return source.location;
}

function applyPlan(plan) {
  for (const item of plan.candidates) validateCandidate(plan, item);
  const entries = new Set(plan.entries);
  for (const item of plan.candidates) {
    requireMatch(same(readdirSync(path.join(plan.root, "incoming")).sort().reverse(), [...entries]), "Incoming inventory changed during pruning.");
    const location = validateCandidate(plan, item);
    for (const [index, filename] of filenames.entries()) {
      requireMatch(same(layout(plan.root).fence, plan.fence) && same(identity(directory(location)), item.incoming.slice(0, 2)),
        "Current or incoming directory changed during pruning.");
      const file = path.join(location, filename);
      requireMatch(same(stamp(regular(file)), item.files[index]), "An incoming file changed during pruning.");
      unlinkSync(file);
    }
    requireMatch(same(identity(directory(location)), item.incoming.slice(0, 2)), "Incoming directory was replaced during pruning.");
    rmdirSync(location);
    entries.delete(item.name);
    console.log(`Removed ${item.name} (${item.bytes} bytes).`);
  }
}

function main(argv) {
  let root, expected;
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = argv.slice(i, i + 2);
    if (flag === "--root" && !root && value) root = value;
    else if (flag === "--apply" && !expected && digestPattern.test(value ?? "")) expected = value;
    else throw new Error("Usage: prune-incoming.mjs [--root <absolute path>] [--apply <dry-run plan hash>]");
  }
  const plan = buildPlan(root ?? defaultRoot);
  const planHash = digest(serialize(plan));
  const result = { planHash, current: plan.currentName, candidates: plan.candidates.map(({ name, bytes }) => ({ name, bytes })),
    candidateCount: plan.candidates.length, bytes: plan.bytes, retained: plan.retained };
  if (expected) {
    requireMatch(planHash === expected, "Dry-run plan changed. Review a new plan before applying.");
    applyPlan(plan);
  }
  console.log(serialize({ mode: expected ? "applied" : "dry-run", ...result }));
}

if (process.argv[1] === "-" || (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
