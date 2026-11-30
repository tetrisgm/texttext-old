import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const studioSource = readFileSync(
  new URL("../ItemTypeStudio.tsx", import.meta.url),
  "utf8",
);
const canonicalOverview = readFileSync(new URL("../../../local-vault/WorkspaceOverview.tsx", import.meta.url), "utf8");
const folderPresentation = readFileSync(new URL("../../../local-vault/FolderPresentation.tsx", import.meta.url), "utf8");
const studioStyles = readFileSync(
  new URL("../ItemTypeStudio.module.css", import.meta.url),
  "utf8",
);

describe("item type studio experience", () => {
  it("keeps AI refinement conversational and reversible", () => {
    expect(studioSource).toContain('aria-label="Design conversation"');
    expect(studioSource).toContain('placeholder="Tell the agent what to change..."');
    expect(studioSource).toContain('aria-label="Design version"');
    expect(studioSource).toContain("moveStudioTimeline(current, current.index - 1)");
    expect(studioSource).toContain("moveStudioTimeline(current, current.index + 1)");
  });

  it("offers before and after, device, and content-state previews", () => {
    expect(studioSource).toContain('aria-label="Preview content"');
    expect(studioSource).toContain('<option value="empty">Empty state</option>');
    expect(studioSource).toContain('<option value="stress">Stress test</option>');
    expect(studioSource).toContain('aria-label="Preview device"');
    expect(studioSource).toContain('aria-pressed={isComparing}');
    expect(studioSource).toContain('<span>Before</span>');
    expect(studioSource).toContain('<span>Current</span>');
  });

  it("surfaces quality findings and blocks only important failures", () => {
    expect(studioSource).toContain("assessItemTypeQuality(design.blueprint)");
    expect(studioSource).toContain('finding.severity === "important"');
    expect(studioSource).toContain('className={styles.preflight}');
    expect(studioSource).toContain(
      "disabled={!saved && (Boolean(busy) || setupOpen || importantQualityFindings.length > 0)}",
    );
  });

  it("requests the optional folder sample only when that preview is selected", () => {
    expect(studioSource).toContain('previewContentMode !== "folder"');
    expect(studioSource).toContain('const previewFolderPath = folderPath || initialFolderPath || ""');
    expect(studioSource).toContain("loadPreviewDocuments(previewFolderPath, initialTargetPostId)");
  });

  it("uses one scrolling surface at phone width", () => {
    const phoneRules = studioStyles.slice(
      studioStyles.indexOf("@media (max-width: 700px)"),
    );
    expect(phoneRules).toContain("grid-template-rows: auto auto;");
    expect(phoneRules).toContain("overflow: visible;");
  });
});

it("previews a canonical folder design on its current children before saving the design file", () => {
  expect(canonicalOverview).toContain("folders?.filter(path => folderForItem(path) === folder)");
  expect(canonicalOverview).toMatch(/<FolderPresentation[\s\S]*?listing=\{childrenListing\}[\s\S]*?childFolders=\{children\}/);
  expect(folderPresentation).toContain("editable ? draft ?? savedTemplate : savedTemplate");
  expect(folderPresentation).toMatch(/<VaultDocumentGrid[\s\S]*?folderTemplate=\{displayTemplate\}/);
  expect(folderPresentation).toContain('onMoveBoardCard={draft ? undefined : onMoveBoardCard}');
  expect(folderPresentation).toContain('onClick={() => setDraft(null)}>Cancel preview');
  expect(folderPresentation).toContain("resolveFolderView(fresh.files, folder)");
  expect(folderPresentation).toContain("current?.hash !== base?.hash");
});
