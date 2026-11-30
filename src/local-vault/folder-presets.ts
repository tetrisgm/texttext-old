import { BUILTIN_TEMPLATES } from "@/lib/presentation/templates";
import { validateTemplateDefinition } from "@/lib/presentation/schema";

import productionBoard from "../../presets/folder-designs/media-production-task-board.folder-design.json";
import decisionReview from "../../presets/folder-designs/media-production-decision-review.folder-design.json";

const libraryDesigns = [
  { id: "plain-list", name: "Plain list", source: "texttext.note", layout: "list", columns: 1 },
  { id: "note-cards", name: "Note cards", source: "texttext.note", layout: "cards", columns: 3, surface: "notes" },
  { id: "bookmark-library", name: "Bookmark library", source: "texttext.bookmark", layout: "list", columns: 1, surface: "bookmarks" },
  { id: "image-library", name: "Image library", source: "texttext.gallery", layout: "cards", columns: 4, surface: "gallery" },
  { id: "publication", name: "Publication", source: "texttext.article", layout: "list", columns: 1, surface: "publication" },
  { id: "feed-reader", name: "Feed reader", source: "texttext.article", layout: "list", columns: 1 },
  { id: "reading", name: "Reading list", source: "texttext.note", layout: "list", columns: 1 },
  { id: "contact", name: "Contact sheet", source: "texttext.gallery", layout: "cards", columns: 4 },
  { id: "reference", name: "Reference index", source: "texttext.note", layout: "index", columns: 1 },
].map((preset) => {
  const base = BUILTIN_TEMPLATES.find((template) => template.id === preset.source)!;
  return validateTemplateDefinition({ ...base, id: `texttext.folder-${preset.id}`, name: preset.name,
    description: `A ${preset.name.toLowerCase()} over the files in this folder.`,
    collection: { ...base.collection, layout: preset.layout, columns: preset.columns, surface: preset.surface, sort: [], filters: [], views: [], defaultView: undefined },
  });
});

export const FOLDER_PRESETS = [validateTemplateDefinition(productionBoard), validateTemplateDefinition(decisionReview), ...libraryDesigns];
