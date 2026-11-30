import { strFromU8, unzipSync } from "fflate";
import { validateTemplateDefinition } from "@/lib/presentation/schema";
import { isTemplateRetirementPath } from "@/lib/presentation/template-retirement";

export function isLegacyTemplateLibraryPath(relativePath: string): boolean {
  return relativePath.startsWith("Templates/") && !isTemplateRetirementPath(relativePath);
}

/** The old library used the reserved root path and a validated definition.
 * A newer role marker still needs to match its own pack identity. */
export function hasLegacyTemplateDefinition(bytes: Uint8Array): boolean {
  let marker = false;
  let template: string | undefined;
  let document: string | undefined;
  try {
    const files = unzipSync(bytes, { filter(entry) {
      const leaf = entry.name.split("/").at(-1);
      if (leaf?.startsWith("texttext-template-source.") && leaf.endsWith(".role")) marker = true;
      if (leaf === "template.json") {
        if (template || entry.originalSize > 4 * 1024 * 1024) throw new Error("Invalid template archive");
        template = entry.name;
      } else if (leaf === "document.json") {
        if (document || entry.originalSize > 4 * 1024 * 1024) throw new Error("Invalid document archive");
        document = entry.name;
      } else return false;
      return true;
    } });
    if (marker || !template || !document ||
        JSON.parse(strFromU8(files[document]))?.content?.fields?.texttextRecordType === "template-retirement") return false;
    validateTemplateDefinition(JSON.parse(strFromU8(files[template])));
    return true;
  } catch { return false; }
}
