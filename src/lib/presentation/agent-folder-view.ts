import { compileItemTypeBlueprint, ITEM_TYPE_STARTERS } from "./item-type-blueprint";
import { selectCollectionView } from "./collection-views";
import { FIELD_PREFIX } from "@/lib/documents/collection-query";
import { FOLDER_PRESETS } from "@/local-vault/folder-presets";
import { parseFolderCollectionDesign } from "@/local-vault/folder-view";
import type { TemplateDefinition } from "./schema";

export type AgentFolderLayout = "list" | "board" | "gallery" | "reader";

const presetId: Record<Exclude<AgentFolderLayout, "board">, string> = {
  list: "texttext.folder-plain-list",
  gallery: "texttext.folder-image-library",
  reader: "texttext.folder-feed-reader",
};

export function defaultAgentFolderView(layout: AgentFolderLayout) {
  if (layout !== "board") return FOLDER_PRESETS.find(template => template.id === presetId[layout])!;
  const starter = ITEM_TYPE_STARTERS.find(item => item.id === "project-board")!;
  return compileItemTypeBlueprint(starter.blueprint, { id: "texttext.folder-project-board", version: 1 });
}

export function agentRecordBoard(template: TemplateDefinition): TemplateDefinition | null {
  const collection = template.collection.defaultView
    ? selectCollectionView(template.collection, template.collection.defaultView)
    : template.collection;
  if (collection.layout !== "board" || !collection.groupBy?.startsWith(FIELD_PREFIX)) return null;
  const field = template.fields.find(field => FIELD_PREFIX + field.id === collection.groupBy);
  if (field?.type !== "enum" || field.multiple) return null;
  return parseFolderCollectionDesign(JSON.stringify({ ...template, collection }));
}
