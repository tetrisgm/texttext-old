import { unzipSync } from "fflate";

/** A role belongs to this exact source item. Copying its archive into a new
 * document with a fresh ID cannot register the copy as a template. */
export function sourceRoleLeaf(itemId: string) {
  return `texttext-template-source.${itemId}.role`;
}

export function hasSourceRole(bytes: Uint8Array, itemId: string) {
  const leaf = sourceRoleLeaf(itemId);
  let template: string | undefined;
  let marker: string | undefined;
  unzipSync(bytes, { filter(entry) {
    if (entry.name.split("/").at(-1) === "template.json") template = entry.name;
    if (entry.name.split("/").at(-1) === leaf && entry.originalSize === 0) marker = entry.name;
    return false;
  } });
  return Boolean(template && marker === template.slice(0, -"template.json".length) + leaf);
}
