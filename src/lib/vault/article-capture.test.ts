import { describe, expect, it } from "vitest";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { applyArticleCapture, applyLinkedPageCapture, articleNeedsEnrichment, articleSource, linkedPageSources } from "./article-capture";
const sourceURL = "https://example.com/article";
function note(body = sourceURL) {
  const document = emptyDocumentSnapshot({ id: "texttext.bookmark", version: 1 });
  document.content.title = "My chosen title";
  document.content.body = body;
  document.content.fields = { sourceUrl: sourceURL, commentary: "My notes", custom: "Keep" };
  return document;
}
const capture = { sourceURL, markdown: "# Captured article\n\nPublisher text.", capturedAt: "2026-09-30T12:00:00Z" };
describe("file-backed article capture", () => {
  it("enriches a saved link without altering title, annotations, assets, or presentation", () => {
    const base = note(); base.content.assets = [{ id: "photo", kind: "image", src: "assets/original.png" }];
    const { document, appliedToBody } = applyArticleCapture(base, base, capture);
    expect(appliedToBody).toBe(true);
    expect(document.content.body).toBe(capture.markdown);
    expect(document.content.fields).toMatchObject({ commentary: "My notes", custom: "Keep", capturedSourceBody: capture.markdown });
    expect(document.content.title).toBe(base.content.title);
    expect(document.content.assets).toEqual(base.content.assets);
    expect(document.presentation).toEqual(base.presentation);
    expect(base.content.body).toBe(sourceURL);
  });
  it("uses pending capture state as a durable unopened-link queue", () => {
    const pending = note(); pending.content.fields.captureStatus = "pending";
    expect(articleNeedsEnrichment(pending)).toBe(true);
    const complete = applyArticleCapture(pending, pending, capture).document;
    expect(articleNeedsEnrichment(complete)).toBe(false);
    complete.content.fields.captureMediaStatus = "pending";
    expect(articleNeedsEnrichment(complete)).toBe(true);
    complete.content.fields.captureMediaStatus = "failed";
    expect(articleNeedsEnrichment(complete)).toBe(false);
  });
  it("localizes archived media while preserving exact existing assets", () => {
    const base = note();
    base.content.fields.captureStatus = "pending";
    base.content.assets = [{ id: "existing", kind: "file", src: "assets/keep.bin" }];
    const mediaCapture = { ...capture, markdown: `${capture.markdown}\n\n![Hero](https://cdn.example.com/hero.png)`, media: [{
      filename: "article-hero.png", contentType: "image/png" as const, data: "iVBORw0KGgo=", remoteURL: "https://cdn.example.com/hero.png",
    }] };
    const result = applyArticleCapture(base, base, mediaCapture, { archiveMedia: true });
    expect(result.document.content.body).toContain("![Hero](assets/article-hero.png)");
    expect(result.document.content.fields).toMatchObject({ captureStatus: "complete", captureMediaStatus: "complete" });
    expect(result.document.content.assets).toEqual([
      base.content.assets[0],
      { id: "article-hero.png", kind: "image", src: "assets/article-hero.png", contentType: "image/png" },
    ]);
    expect(applyArticleCapture(result.document, result.document, mediaCapture, { archiveMedia: true }).document.content.assets).toHaveLength(2);
  });
  it("records the source alongside prose instead of overwriting it", () => {
    const base = note("My original commentary");
    const result = applyArticleCapture(base, base, capture);
    expect(result.appliedToBody).toBe(false);
    expect(result.document.content.body).toBe(base.content.body);
    expect(result.document.content.fields.capturedSourceBody).toBe(capture.markdown);
  });
  it("preserves human edits and look changes made during extraction", () => {
    const base = note(); const current = structuredClone(base);
    current.content.body = "Human concurrent edit";
    current.presentation.template = { id: "custom.reader", version: 2 };
    const result = applyArticleCapture(current, base, capture);
    expect(result.appliedToBody).toBe(false);
    expect(result.document.content.body).toBe(current.content.body);
    expect(result.document.presentation).toEqual(current.presentation);
  });
  it("refreshes untouched captured text but preserves subsequent annotations", () => {
    const base = applyArticleCapture(note(), note(), capture).document;
    const current = structuredClone(base); current.content.fields.commentary = "New note";
    const result = applyArticleCapture(current, base, { ...capture, markdown: "New source revision" });
    expect(result.appliedToBody).toBe(true);
    expect(result.document.content.fields.commentary).toBe("New note");
    current.content.body += "\nMy addition";
    expect(applyArticleCapture(current, base, capture).document.content.body).toBe(current.content.body);
  });
  it("fences changed sources and late callbacks", () => {
    const base = note(); const changed = note(); changed.content.fields.sourceUrl = "https://other.example/";
    expect(() => applyArticleCapture(changed, base, capture)).toThrow(/source link changed/);
    const newer = applyArticleCapture(base, base, capture).document;
    expect(() => applyArticleCapture(newer, base, capture)).toThrow(/newer capture/);
  });
  it("rejects unsafe links and oversized or invalid extraction results", () => {
    for (const url of ["javascript:alert(1)", "https://user:password@example.com", "file:///tmp/private"]) {
      const base = note(); base.content.fields.sourceUrl = url;
      expect(articleSource(base)).toBeNull();
    }
    expect(() => applyArticleCapture(note(), note(), { ...capture, markdown: "x".repeat(2_000_001) })).toThrow(/invalid/);
    expect(() => applyArticleCapture(note(), note(), { ...capture, capturedAt: "bad" })).toThrow(/invalid/);
  });
  it("keeps a gallery image source out of the article capture flow", () => {
    const image = emptyDocumentSnapshot({ id: "texttext.gallery", version: 1 });
    image.content.fields.sourceUrl = sourceURL;
    expect(articleSource(image)).toBeNull();
    expect(articleNeedsEnrichment(image)).toBe(false);
  });
});

describe("capture a page linked from a note", () => {
  it("offers explicit Markdown links and bare web addresses without image, code, or credential URLs", () => {
    expect(linkedPageSources([
      "Read [report](https://example.com/article) and [the source][source].",
      "See (https://example.net/story), or <http://example.org/direct>.",
      "`https://example.com/code` ![image](https://example.com/image.png)",
      "[private](https://user:password@example.com/private) [local](./notes)",
      "Duplicate (https://example.com/article).",
      "[source]: https://example.com/reference",
    ].join("\n\n"))).toEqual([sourceURL, "https://example.com/reference", "https://example.net/story", "http://example.org/direct"]);
  });

  it("preserves the latest prose and keeps a URL-only note intact on refresh", () => {
    const base = emptyDocumentSnapshot();
    base.content.body = sourceURL;
    const current = structuredClone(base);
    current.content.title = "Edited while capturing";
    current.content.body = `New paragraph. Read [source](${sourceURL}).`;
    const saved = applyLinkedPageCapture(current, base, capture);
    expect(saved.appliedToBody).toBe(false);
    expect(saved.document.content.body).toBe(current.content.body);
    expect(saved.document.content.title).toBe(current.content.title);
    expect(saved.document.content.fields).toMatchObject({ sourceUrl: sourceURL, capturedSourceBody: capture.markdown, capturePreservesBody: true });
    const urlOnly = applyLinkedPageCapture(base, base, capture).document;
    expect(applyArticleCapture(urlOnly, urlOnly, capture).document.content.body).toBe(sourceURL);
  });

  it("refuses a removed link or competing source change", () => {
    const base = emptyDocumentSnapshot();
    base.content.body = sourceURL;
    const current = structuredClone(base);
    current.content.body = "Link removed.";
    expect(() => applyLinkedPageCapture(current, base, capture)).toThrow("selected link changed");
    current.content.body = base.content.body;
    current.content.fields.sourceUrl = "https://elsewhere.example/article";
    expect(() => applyLinkedPageCapture(current, base, capture)).toThrow("selected link changed");
  });
});
