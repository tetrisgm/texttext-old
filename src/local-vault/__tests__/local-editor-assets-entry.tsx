import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { OpenVaultEditor } from "../VaultApp";
import { setVaultTransport, type VaultFile } from "../bridge";
import { readDocument, writePayload } from "../model";
import { emptyPack, encodePack, openPack, type OpenPack } from "../pack";
import { VaultGalleryLightbox } from "../VaultGalleryLightbox";

const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const original = Uint8Array.from(atob(image), character => character.charCodeAt(0));
const gallery = "Gallery/Single.textpack";
const story = "Blog/Attachment.textpack";
const paths = [gallery, story] as const;
type FixturePath = (typeof paths)[number];

const files = new Map<FixturePath, OpenPack>();
function seed(path: FixturePath, id: string, type: "gallery" | "article", filename: string, alt: string, title: string, body = "") {
  const document = emptyDocumentSnapshot({ id: `texttext.${type}`, version: 1 });
  document.content = { ...document.content, title, body, tags: ["fieldwork"],
    assets: [{ id: "photo", kind: "image", src: `assets/${filename}`, alt }] };
  const file: VaultFile = {
    path, hash: "initial",
    markdown: `---\ntextTextId: "${id}"\n---\n\n${body}`,
    documentJSON: JSON.stringify(document),
  };
  const bytes = encodePack(emptyPack(), writePayload(file, document), [{ filename, data: original, contentType: "image/png" }]);
  files.set(path, openPack(bytes, path, file.hash));
}
seed(gallery, "fixture-gallery", "gallery", "third.png", "Third photograph", "One photograph");
seed(story, "fixture-story", "article", "story.png", "Attached scene", "A story",
  "A story with an attachment.\n\n![Attached scene](assets/story.png)");

function fileAt(path: FixturePath) {
  const pack = files.get(path);
  if (!pack) throw Error("Fixture file not found");
  return pack;
}

let revision = 0;
setVaultTransport(async (method, params) => {
  if (method === "collaborationConfig") return null;
  if (method === "read") return fileAt(params.path as FixturePath).file;
  if (method === "write") {
    const path = params.path as FixturePath;
    const pack = fileAt(path);
    if (params.hash !== pack.file.hash) throw Error("Unexpected fixture revision");
    const bytes = encodePack(pack, { ...pack.file, ...params });
    const next = openPack(bytes, path, String(++revision), pack.itemId);
    files.set(path, next);
    return next.file;
  }
  return null;
});

declare global {
  interface Window {
    readEditorAssetFixture(path: FixturePath): { source: string; sourceUrl?: string; tags?: string[]; bytes: number[]; body: string; title: string };
  }
}
window.readEditorAssetFixture = path => {
  const { file, prefix, entries } = fileAt(path);
  const { content } = readDocument(file);
  const [asset] = content.assets;
  const embedded = file.assets?.[0];
  return { source: asset.src, sourceUrl: asset.sourceUrl, tags: asset.tags,
    bytes: embedded ? [...entries[`${prefix}assets/${embedded.filename}`]] : [],
    body: content.body, title: content.title };
};

function Harness() {
  const [selection, select] = useState<{ path: FixturePath; mode: "read" | "edit" } | null>(null);
  const flush = useRef<(() => Promise<boolean>) | null>(null);
  return <div className="vault-app">
    {!selection && <>
      <button onClick={() => select({ path: gallery, mode: "read" })}>Open gallery fixture</button>
      <button onClick={() => select({ path: story, mode: "edit" })}>Edit story fixture</button>
      <button onClick={() => select({ path: story, mode: "read" })}>Read story fixture</button>
    </>}
    {selection?.mode === "read" && selection.path === gallery
      ? <VaultGalleryLightbox entries={[{ path: gallery, index: 0 }]} initialSelection={0}
        onClose={() => select(null)} onEdit={() => select({ path: gallery, mode: "edit" })} />
      : selection && <>
        {selection.mode === "edit" && <button onClick={async () => {
          if (await flush.current?.()) select(null);
        }}>Save and close fixture</button>}
        <OpenVaultEditor key={`${selection.path}-${selection.mode}`} initial={fileAt(selection.path).file}
          root="isolated-editor-assets" startEditing={selection.mode === "edit"} onChanged={() => {}}
          onRemoved={() => {}} registerFlush={save => { flush.current = save; }} />
      </>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
