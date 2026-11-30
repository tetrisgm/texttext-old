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
  try {
    const files = unzipSync(bytes, { filter(entry) {
      const leaf = entry.name.split("/").at(-1);
      if (leaf?.startsWith("texttext-template-source.") && leaf.endsWith(".role")) marker = true;
      if (leaf !== "template.json") return false;
      if (template || entry.originalSize > 4 * 1024 * 1024) throw new Error("Invalid template archive");
      template = entry.name;
      return true;
    } });
    if (marker || !template) return false;
    validateTemplateDefinition(JSON.parse(strFromU8(files[template])));
    return true;
  } catch { return false; }
}
