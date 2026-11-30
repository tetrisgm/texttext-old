import { useEffect, useMemo, useState } from "react";
import { DocumentRenderer } from "@/components/document/DocumentRenderer";
import type { VaultFile, VaultItem } from "./bridge";
import { readFolderPage } from "./folder-page";
import { readDocument, readTemplate } from "./model";

function substituteAssetAddresses<T>(value: T, assets: readonly [string, string][]): T {
  if (typeof value === "string") return assets.reduce((text, [from, to]) => text.split(from).join(to), value as string) as T;
  if (Array.isArray(value)) return value.map(item => substituteAssetAddresses(item, assets)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [key, substituteAssetAddresses(item, assets)])) as T;
  return value;
}

export function FolderPageIntroduction({ page, folderTitle, busy, native, onOpen }: { page: VaultItem; folderTitle: string; busy: boolean; native: boolean; onOpen: (path: string) => void }) {
  const [file, setFile] = useState<VaultFile | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readFolderPage(page.path, native, controller.signal).then(document => {
      if (!controller.signal.aborted) setFile(document);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [native, page.path, page.metadataRevision]);
  const rendered = useMemo(() => {
    if (!file) return null;
    try {
      const document = readDocument(file);
      const addresses: [string, string][] = (file.assets ?? []).map(asset =>
        [`assets/${asset.filename}`, asset.remoteURL ?? `data:${asset.contentType};base64,${asset.data}`]);
      return { document: substituteAssetAddresses(document, addresses), template: readTemplate(file, document) };
    } catch { return null; }
  }, [file]);
  return <section aria-label="Folder page">
    {rendered ? <DocumentRenderer {...rendered}
      slots={rendered.document.content.title === folderTitle ? { bindings: { "content.title": null } } : undefined} />
      : (error || file) ? <p role="status">The folder page could not be displayed.</p> : null}
    <button type="button" disabled={busy} onClick={() => onOpen(page.path)}>Open folder page</button>
  </section>;
}
