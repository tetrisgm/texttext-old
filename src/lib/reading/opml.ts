import { XMLParser } from "fast-xml-parser";

/**
 * OPML in and out. Import reads only what a subscription list carries
 * (feed address, title, site) and refuses documents with declarations, the
 * same rule the feed parser applies. Export writes the workspace's sources
 * grouped by their parent folder, so a list round-trips into the same shape.
 */

export type OpmlEntry = { xmlUrl: string; title: string | null; htmlUrl: string | null; folder: string | null };
export const MAX_OPML_BYTES = 2_000_000;
export const MAX_OPML_JSON_BYTES = 4_000_000;
export type OpmlImportResult = {
  results: Array<{ url: string; title: string | null; status: "added" | "existing" | "failed"; detail?: string; folderPath?: string }>;
  skipped: number;
};

const MAX_ENTRIES = 500;

/** Only the five XML entities; processEntities is off so nothing else expands. */
function decodeXml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, name: string) =>
    name === "amp" ? "&" : name === "lt" ? "<" : name === "gt" ? ">" : name === "quot" ? '"' : "'",
  );
}

function attribute(outline: Record<string, unknown>, name: string): string | null {
  const value = outline[`@_${name}`];
  return typeof value === "string" && value.trim() ? decodeXml(value.trim()) : null;
}

export function parseOpml(text: string): OpmlEntry[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("OPML with document type declarations is not accepted");
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    processEntities: false,
    allowBooleanAttributes: true,
    isArray: (name) => name === "outline",
  });
  let document: unknown;
  try {
    document = parser.parse(text);
  } catch {
    throw new Error("That is not readable OPML");
  }
  const body = (document as { opml?: { body?: { outline?: unknown[] } } })?.opml?.body;
  if (!body) throw new Error("That is not an OPML subscription list");
  const entries: OpmlEntry[] = [];
  const seen = new Set<string>();
  const walk = (outlines: unknown[], folder: string | null, depth: number) => {
    if (depth > 64 || (folder && folder.length > 1000)) throw new Error("OPML folder path exceeds the workspace limit");
    for (const raw of outlines) {
      if (!raw || typeof raw !== "object") continue;
      if (entries.length >= MAX_ENTRIES) return;
      const outline = raw as Record<string, unknown>;
      const xmlUrl = attribute(outline, "xmlUrl") ?? "";
      const title = attribute(outline, "title") ?? attribute(outline, "text");
      if (xmlUrl && /^https?:\/\//i.test(xmlUrl)) {
        const identity = JSON.stringify([folder, xmlUrl]);
        if (!seen.has(identity)) {
          seen.add(identity);
          entries.push({ xmlUrl, title, htmlUrl: attribute(outline, "htmlUrl"), folder });
        }
      } else if (Array.isArray(outline.outline)) {
        walk(outline.outline, [folder, title].filter(Boolean).join("/") || null, depth + 1);
      }
    }
  };
  walk(Array.isArray(body.outline) ? body.outline : [], null, 0);
  return entries;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildOpml(input: {
  title: string;
  sources: Array<{ title: string; xmlUrl: string; htmlUrl: string | null; folder: string }>;
}): string {
  type Group = { sources: typeof input.sources; folders: Map<string, Group> };
  const root: Group = { sources: [], folders: new Map() };
  for (const source of input.sources) {
    let parent = root;
    for (const part of source.folder.split("/").filter(Boolean)) {
      let group = parent.folders.get(part);
      if (!group) {
        group = { sources: [], folders: new Map() };
        parent.folders.set(part, group);
      }
      parent = group;
    }
    parent.sources.push(source);
  }
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    `  <head><title>${escapeAttribute(input.title)}</title></head>`,
    "  <body>",
  ];
  function render(group: Group, indent: string) {
    for (const source of group.sources) {
      lines.push(`${indent}<outline type="rss" text="${escapeAttribute(source.title)}" title="${escapeAttribute(source.title)}" xmlUrl="${escapeAttribute(source.xmlUrl)}"${
        source.htmlUrl ? ` htmlUrl="${escapeAttribute(source.htmlUrl)}"` : ""
      } />`);
    }
    for (const [name, child] of group.folders) {
      lines.push(`${indent}<outline text="${escapeAttribute(name)}" title="${escapeAttribute(name)}">`);
      render(child, indent + "  ");
      lines.push(`${indent}</outline>`);
    }
  }
  render(root, "    ");
  lines.push("  </body>", "</opml>", "");
  return lines.join("\n");
}
