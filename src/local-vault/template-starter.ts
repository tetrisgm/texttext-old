import { emptyDocumentSnapshot, type DocumentSnapshot } from "@/lib/documents/model";
import type { TemplateDefinition } from "@/lib/presentation/schema";
import { referencedAssets } from "@/lib/vault/publication";
import type { VaultFile } from "./bridge";
import { newItemPack } from "./new-item-pack";

/** Creation only. Examples preview a look; only an explicit starter seeds writing. */
export function templateStarterDocument(source: DocumentSnapshot, template: TemplateDefinition): DocumentSnapshot {
  return { ...source, content: { ...source.content, title: template.starter?.title ?? "", subtitle: "",
    body: template.starter?.body ?? "", fields: { ...template.starter?.fields }, tags: [], assets: [] },
    presentation: { ...source.presentation, template: { id: template.id, version: template.version } } };
}


export function customTemplateStarterPack(source: VaultFile, template: TemplateDefinition) {
  const document = templateStarterDocument(emptyDocumentSnapshot(), template);
  const references = referencedAssets(document);
  const fields = Object.values(document.content.fields);
  const assets = (source.assets ?? []).filter(asset => {
    const path = `assets/${asset.filename}`;
    return references.has(path) || fields.includes(path);
  })
    .map(asset => ({ ...asset, data: Uint8Array.from(atob(asset.data), character => character.charCodeAt(0)) }));
  return { title: document.content.title || "Untitled",
    bytes: newItemPack(document, { template, sourceJSON: source.templateAuthoringSourceJSON }, assets) };
}
