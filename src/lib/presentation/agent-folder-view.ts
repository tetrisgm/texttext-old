import { compileItemTypeBlueprint, ITEM_TYPE_STARTERS } from "./item-type-blueprint";
import { selectCollectionView } from "./collection-views";
import { FIELD_PREFIX } from "@/lib/documents/collection-query";
import { FOLDER_PRESETS } from "@/local-vault/folder-presets";
import { parseFolderCollectionDesign } from "@/local-vault/folder-view";
import { validateTemplateDefinition, type TemplateDefinition } from "./schema";

export type AgentFolderLayout = "list" | "board" | "gallery" | "reader";

const presetId: Record<Exclude<AgentFolderLayout, "board">, string> = {
  list: "texttext.folder-plain-list",
  gallery: "texttext.folder-image-library",
  reader: "texttext.folder-feed-reader",
};

export function defaultAgentFolderView(layout: AgentFolderLayout) {
  if (layout !== "board") return FOLDER_PRESETS.find(template => template.id === presetId[layout])!;
  const starter = ITEM_TYPE_STARTERS.find(item => item.id === "project-board")!;
  return compileItemTypeBlueprint(starter.blueprint, { id: STANDARD_BOARD_ID, version: 1 });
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

export const STANDARD_BOARD_ID = "texttext.folder-project-board";
export const ADOPTED_BOARD_NOTE_ID = "texttext.note-with-board-status";
export const STANDARD_BOARD_STATUSES = ["not-started", "in-progress", "done"] as const;

let standardBoardDesign: string | undefined;
export function isStandardAgentBoard(template: TemplateDefinition | undefined) {
  if (template?.id !== STANDARD_BOARD_ID) return false;
  standardBoardDesign ??= JSON.stringify(parseFolderCollectionDesign(JSON.stringify(defaultAgentFolderView("board"))));
  return JSON.stringify(template) === standardBoardDesign;
}

export function adoptStandardBoardNote(note: TemplateDefinition, board: TemplateDefinition) {
  const field = board.fields.find(field => field.id === "status" && field.type === "enum" && !field.multiple);
  if (!field || note.id !== "texttext.note" || note.fields.some(field => field.id === "status")) {
    throw new Error("This note already has its own workflow.");
  }
  return validateTemplateDefinition({ ...note, id: ADOPTED_BOARD_NOTE_ID, fields: [...note.fields, field] });
}
