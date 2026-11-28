import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Blog, Post } from "@/lib/content";
import type { AuthoringSource } from "@/lib/presentation/authoring-source";
import type { TemplateDefinition } from "@/lib/presentation/schema";
import { prepareLegacyTextpack } from "@/lib/migration/prepare-legacy-textpack";

type Asset = { source: string; path: string; file: string; contentType: string };
type Entry = {
  post: Post; path: string; folderPath: string; template?: TemplateDefinition;
  templateAuthoringSource?: AuthoringSource; assets: Asset[]; comments: unknown[];
};
type Manifest = {
  version: 1; blog: Blog; records: Entry[]; pending: { itemId: string; file: string }[];
  commentsAndGrantsInventoried: true; grants: unknown[];
};
const maxFileBytes = 64 * 1024 * 1024;
const maxTotalBytes = 256 * 1024 * 1024;
const receiptPath = "receipt.json";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const contains = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);

async function boundedRead(file: string) {
  const handle = await open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    assert(stat.isFile() && stat.size <= maxFileBytes, "Expected a bounded regular file");
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    assert.equal(count, stat.size, "File changed during read");
    const after = await handle.stat();
    assert(after.mtimeMs === stat.mtimeMs && after.ctimeMs === stat.ctimeMs, "File changed during read");
    return bytes.subarray(0, count);
  } finally { await handle.close(); }
}

async function exists(file: string) {
  try { await lstat(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function main() {
  const [sourceOption, manifestArgument, outputOption, outputArgument, apply, ...extra] = process.argv.slice(2);
  assert(sourceOption === "--manifest" && manifestArgument && outputOption === "--output" && outputArgument &&
    (apply === undefined || apply === "--apply") && !extra.length,
  "Usage: tsx scripts/rehearse-vault-import.ts --manifest FILE --output NEW-DIRECTORY [--apply]");
  const sourceRoot = await realpath(path.dirname(path.resolve(manifestArgument)));
  const outputRoot = path.join(await realpath(path.dirname(path.resolve(outputArgument))), path.basename(path.resolve(outputArgument)));
  assert(!contains(sourceRoot, outputRoot) && !contains(outputRoot, sourceRoot), "Source and output must be separate folders");

  let total = 0;
  async function source(file: string) {
    assert(typeof file === "string" && file.split("/").every(part => part && part !== "." && part !== "..") &&
      !file.includes("\\") && !file.includes("\0"), "Expected a safe manifest-relative file path");
    const target = path.resolve(sourceRoot, file);
    assert.equal(await realpath(target), target, "Source paths must not use symlinks");
    const bytes = await boundedRead(target);
    total += bytes.length;
    assert(total <= maxTotalBytes, "Source exceeds the rehearsal byte budget");
    return bytes;
  }
  const manifestBytes = await source(path.basename(manifestArgument));
  assert(manifestBytes.length <= 1024 * 1024, "Manifest too large");
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as Manifest;
  assert(manifest.version === 1 && manifest.commentsAndGrantsInventoried === true &&
    Array.isArray(manifest.grants) && !manifest.grants.length, "Grants require separate migration and must be inventoried");
  assert(Array.isArray(manifest.records) && manifest.records.length > 0 && manifest.records.length <= 200 &&
    Array.isArray(manifest.pending) && manifest.pending.length <= 200, "Expected bounded record and pending inventories");
  const files = new Map<string, Uint8Array>();
  const occupied = new Set<string>();
  const folderSpellings = new Map<string, string>();
  let outputBytes = 0;
  function include(file: string, bytes: Uint8Array) {
    const parts = file.split("/");
    let folder = "";
    for (const part of parts.slice(0, -1)) {
      folder = folder ? folder + "/" + part : part;
      const folderKey = folder.normalize("NFC").toLowerCase();
      assert(!folderSpellings.has(folderKey) || folderSpellings.get(folderKey) === folder, "Output folder spellings collide");
      folderSpellings.set(folderKey, folder);
    }
    const key = file.normalize("NFC").toLowerCase();
    assert(!occupied.has(key), "Output paths collide");
    for (const entry of occupied) {
      assert(!entry.startsWith(key + "/") && !key.startsWith(entry + "/"), "Output folder and file paths collide");
    }
    outputBytes += bytes.length;
    assert(bytes.length <= maxFileBytes && outputBytes <= maxTotalBytes, "Prepared output exceeds the rehearsal byte budget");
    occupied.add(key);
    files.set(file, bytes);
  }
  const ids = new Set<string>();
  const records = [];
  for (const entry of manifest.records) {
    assert(Array.isArray(entry.assets) && entry.assets.length <= 100, "Expected bounded asset inventory");
    assert.equal(path.posix.dirname(entry.path), entry.folderPath, "Folder and record path disagree");
    assert(entry.path.split("/").every(part => !part.startsWith(".")), "Hidden vault paths are reserved");
    const assets = [];
    for (const asset of entry.assets) assets.push({ ...asset, bytes: await source(asset.file) });
    const prepared = prepareLegacyTextpack({ ...entry, blog: manifest.blog, assets });
    assert(!ids.has(prepared.itemId.toLowerCase()), "Record identity appears more than once");
    ids.add(prepared.itemId.toLowerCase());
    include(`vault/${prepared.path}`, prepared.bytes);
    records.push({ itemId: prepared.itemId, path: prepared.path, hash: prepared.hash,
      sourceRevision: prepared.sourceRevision, assets: assets.length });
  }
  const pending = [];
  for (const [index, entry] of manifest.pending.entries()) {
    assert(typeof entry.itemId === "string" && ids.has(entry.itemId.toLowerCase()), "Pending work requires its source record");
    const bytes = await source(entry.file);
    assert(bytes.length > 0, "Pending work file is empty");
    const file = `pending/${entry.itemId}-${index + 1}.journal`;
    include(file, bytes);
    pending.push({ itemId: entry.itemId, path: file, hash: hash(bytes), status: "retained_for_review" });
  }
  const receipt = { version: 1, sourceManifestHash: hash(manifestBytes), records, pending };
  include(receiptPath, Buffer.from(JSON.stringify(receipt, null, 2) + "\n"));
  if (!apply) { console.log(JSON.stringify({ mode: "dry-run", ...receipt })); return; }

  if (await exists(outputRoot)) {
    const actual = new Set<string>();
    async function inventory(directory: string) {
      for (const entry of await readdir(path.join(outputRoot, directory), { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          assert([...files.keys()].some(expected => expected.startsWith(file + "/")), "Existing rehearsal has unexpected folders");
          await inventory(file);
        } else {
          assert(entry.isFile() && files.has(file), "Existing rehearsal has unexpected files");
          actual.add(file);
          assert.equal(hash(await boundedRead(path.join(outputRoot, file))), hash(files.get(file)!), "Existing rehearsal differs from the source");
        }
      }
    }
    assert((await lstat(outputRoot)).isDirectory(), "Output must be a plain directory");
    await inventory("");
    assert.equal(actual.size, files.size, "Existing rehearsal is incomplete. Choose a new output folder.");
    console.log(JSON.stringify({ mode: "verified-replay", ...receipt }));
    return;
  }

  await mkdir(outputRoot, { mode: 0o700 });
  for (const [file, bytes] of files) {
    const target = path.join(outputRoot, file);
    await mkdir(path.dirname(target), { mode: 0o700, recursive: true });
    await writeFile(target, bytes, { flag: "wx", mode: 0o600, flush: true });
  }
  console.log(JSON.stringify({ mode: "applied", ...receipt }));
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : "Vault import rehearsal failed");
  process.exitCode = 1;
});
