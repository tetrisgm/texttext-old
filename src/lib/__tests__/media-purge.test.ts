import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { purgeWorkspaceBlobs } from "@/lib/blob-purge";

let fixture: string;
let media: string;
beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), "texttext-media-purge-"));
  media = join(fixture, "media");
  vi.stubEnv("MEDIA_ORIGIN", "https://texttext.example");
  vi.stubEnv("TEXTTEXT_MEDIA_ROOT", media);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(fixture, { recursive: true, force: true });
});

async function seed(relativePath: string) {
  const path = join(media, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "fixture bytes");
  return path;
}

it("erases interrupted media writes, metadata and staging files only in the exact workspace", async () => {
  const owned = await Promise.all([
    seed("objects/documents/demo/item/payload-only.png"),
    seed("metadata/documents/demo/item/metadata-only.png.json"),
    seed("objects/captures/demo/item/.texttext-interrupted.tmp"),
    seed("objects/editor/media/demo/item/unclaimed.png"),
  ]);
  const neighbor = await seed("objects/documents/demo-two/item/keep.png");
  const independent = join(fixture, "backup.png");
  await writeFile(independent, "backup bytes");
  await symlink(independent, join(media, "objects/documents/demo/item/link.png"));

  await purgeWorkspaceBlobs("demo");
  for (const path of owned) await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(neighbor, "utf8")).toBe("fixture bytes");
  expect(await readFile(independent, "utf8")).toBe("backup bytes");
});

it("refuses to descend through a symbolic link at the workspace boundary", async () => {
  const neighbor = await seed("objects/documents/demo-two/item/keep.png");
  await symlink(join(media, "objects/documents/demo-two"), join(media, "objects/documents/demo"));
  await expect(purgeWorkspaceBlobs("demo")).rejects.toThrow("Unsafe workspace media");
  expect(await readFile(neighbor, "utf8")).toBe("fixture bytes");
});
