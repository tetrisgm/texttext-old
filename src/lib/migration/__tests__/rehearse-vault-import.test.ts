import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { documentText } from "@/lib/collab/document";
import type { Blog, Post } from "@/lib/content";
import { documentFromLegacyPost } from "@/lib/documents/legacy";
import { sha256Hex } from "@/lib/github/textpack";
import { getBuiltinTemplate } from "@/lib/presentation/templates";
import { readDocument } from "@/local-vault/model";
import { openPack } from "@/local-vault/pack";
import type { FileCollaborationJournal } from "@/sync/engine/client";
import { seedVaultCollaboration } from "@/sync/engine/collaboration";
import { prepareLegacyTextpack } from "../prepare-legacy-textpack";

const execute = promisify(execFile);
const blog: Blog = { handle: "demo", name: "Demo", author: "Author", homeLayout: "list" };
const base: Post = { id: "0b4f6a52-8c1d-4e3a-9b7f-2d5e8a1c3f60", type: "note", slug: "hello", title: "Hello", body: "Keep note", date: "2026-07-01", status: "draft", revision: 7 };
function record(post: Post, folderPath: string) {
  const document = documentFromLegacyPost(post);
  const reference = document.presentation.template;
  return { post: { ...post, document }, folderPath, path: folderPath + "/" + post.title + ".textpack",
    template: getBuiltinTemplate(reference.id, reference.version)!, comments: [] };
}

it("previews, imports, reads, replays and rolls back copied records without touching the sources", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "texttext-migration-rehearsal-"));
  try {
    const source = path.join(root, "copy");
    const output = path.join(root, "output");
    await mkdir(source);
    const note = record(base, "Notes");
    const photo = record({ ...base, id: "f18c230e-4b6a-4c29-a23a-7a91def53487", title: "Rich", slug: "rich", body: "Rich pack" }, "Gallery");
    const originalAsset = Uint8Array.from([13, 8, 7, 11]);
    const asset = { source: "https://example.test/asset.png", file: "asset.png", path: "assets/asset.png", contentType: "image/png" };
    photo.post.document.content.assets = [{ id: "photo", kind: "image", src: asset.source, caption: "Caption" }];
    await writeFile(path.join(source, asset.file), originalAsset);

    const prepared = prepareLegacyTextpack({ ...note, blog, assets: [] });
    const seeded = seedVaultCollaboration(prepared.bytes, base.id!, 1);
    const doc = new Y.Doc();
    let journal: FileCollaborationJournal;
    try {
      Y.applyUpdate(doc, Buffer.from(seeded.update, "base64"));
      const initial = Y.encodeStateVector(doc);
      const body = documentText(doc, "body");
      body.insert(body.length, " then pending text");
      journal = { ...seeded, version: 1, relativePath: note.path,
        batch: null, pending: [Buffer.from(Y.encodeStateAsUpdate(doc, initial)).toString("base64")] };
    } finally { doc.destroy(); }
    const journalBytes = Buffer.from(JSON.stringify(journal));
    await writeFile(path.join(source, "copy.journal"), journalBytes);
    const manifest = path.join(source, "manifest.json");
    await writeFile(manifest, JSON.stringify({ version: 1, blog, commentsAndGrantsInventoried: true, grants: [],
      records: [{ ...note, assets: [] }, { ...photo, assets: [asset] }],
      pending: [{ itemId: base.id, file: "copy.journal" }] }));
    const sourceCopy = await Promise.all([manifest, path.join(source, asset.file), path.join(source, "copy.journal")].map(file => readFile(file)));
    const run = async (...flags: string[]) => {
      const result = await execute(process.execPath, ["--import", "tsx", "scripts/rehearse-vault-import.ts",
        "--manifest", manifest, "--output", output, ...flags], { timeout: 8_000 });
      return JSON.parse(result.stdout);
    };

    const preview = await run();
    expect(preview.mode).toBe("dry-run");
    await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
    const applied = await run("--apply");
    expect(applied).toEqual({ ...preview, mode: "applied" });
    expect(await run("--apply")).toEqual({ ...preview, mode: "verified-replay" });
    expect(await readdir(path.join(output, "vault", "Notes"))).toEqual(["Hello.textpack"]);
    expect(await readdir(path.join(output, "vault", "Gallery"))).toEqual(["Rich.textpack"]);

    for (const [index, item] of [note, photo].entries()) {
      const receipt = applied.records[index];
      const bytes = await readFile(path.join(output, "vault", item.path));
      expect(sha256Hex(bytes)).toBe(receipt.hash);
      const parsed = openPack(bytes, item.path, receipt.hash, item.post.id);
      expect(parsed.itemId).toBe(item.post.id);
      expect(receipt.sourceRevision).toBe(7);
      expect(readDocument(parsed.file)).toEqual(item.post.document);
      if (index === 1) expect(parsed.file.assets?.map(entry => ({ url: entry.remoteURL, bytes: Buffer.from(entry.data, "base64") })))
        .toEqual([{ url: asset.source, bytes: Buffer.from(originalAsset) }]);
    }
    const pending = applied.pending[0];
    expect(pending.status).toBe("retained_for_review");
    const retained = await readFile(path.join(output, pending.path));
    expect(retained).toEqual(journalBytes);
    const recovered = new Y.Doc();
    try {
      Y.applyUpdate(recovered, Buffer.from(journal.update, "base64"));
      for (const update of JSON.parse(retained.toString()).pending) Y.applyUpdate(recovered, Buffer.from(update, "base64"));
      expect(documentText(recovered, "body").toString()).toBe("Keep note then pending text");
    } finally { recovered.destroy(); }

    const unexpected = path.join(output, "vault", "unaccounted.txt");
    await writeFile(unexpected, "keep me");
    await expect(run("--apply")).rejects.toMatchObject({ stderr: expect.stringContaining("unexpected files") });
    expect(await readFile(unexpected, "utf8")).toBe("keep me");
    await rm(output, { recursive: true });
    expect(await run()).toEqual(preview);
    expect(await run("--apply")).toEqual(applied);
    expect(await Promise.all([manifest, path.join(source, asset.file), path.join(source, "copy.journal")].map(file => readFile(file)))).toEqual(sourceCopy);
  } finally { await rm(root, { recursive: true }); }
}, 30_000);
