import { describe, expect, it } from "vitest";
import { legacyRecoveryText, withCapturedDrafts, type LegacyRecoveryBundle, type LegacyRecoveryRecord } from "./legacy-recovery";
const empty = (): LegacyRecoveryBundle => ({ version: 1, createdAt: "fixture", records: [] });
const capture = (raw: string): LegacyRecoveryRecord => ({ storage: "captureOutbox", database: "Saved captures 1", store: "rejected", key: "same.json", raw });

describe("read-only native capture recovery", () => {
  it("exports historical receipt arrays exactly without replaying or inventing a draft", () => {
    const raw = '[{"itemId":"saved-id","workspaceHandle":"original-workspace","hash":"revision","savedAt":1700000000456}]\n';
    const record: LegacyRecoveryRecord = { ...capture(raw), store: "receipts", key: "recent-receipts.json" };
    const result = withCapturedDrafts(empty(), { records: [record] });
    expect(result.records).toEqual([record]);
    expect(JSON.parse(JSON.stringify(result)).records[0].raw).toBe(raw);
    expect(legacyRecoveryText(record)).toBeNull();
  });
  it("retains divergent raw copies and unfamiliar fields in the same download", () => {
    const browser: LegacyRecoveryRecord = { storage: "localStorage", key: "retained", raw: '{"draft":{"title":"Browser","body":"kept"}}' };
    const bundle = { ...empty(), records: [browser] };
    const raw = '{"title":"café <img src=x>","body":"offline text","workspaceHandle":"old-account","future":{"unchanged":true}}\n';
    const result = withCapturedDrafts(bundle, { records: [capture(raw), { ...capture(raw), store: "pending" }] });
    expect(result.records.map(record => record.raw)).toEqual([browser.raw, raw, raw]);
    expect(bundle.records).toEqual([browser]);
    expect(JSON.parse(JSON.stringify(result)).records[1].raw).toBe(raw);
    expect(legacyRecoveryText(result.records[1])).toEqual({ title: "café <img src=x>", body: "offline text" });
  });
  it("keeps original link input and unknown records without pretending to preview them", () => {
    expect(legacyRecoveryText(capture('{"title":"Link","body":"","raw":"https://example.test/original"}')))
      .toEqual({ title: "Link", body: "https://example.test/original" });
    const raw = '{"futureVersion":999,"unknown":[1,2,3]}';
    const result = withCapturedDrafts(empty(), { records: [capture(raw)], warnings: ["Original unreadable copy remains on this Mac."] });
    expect(legacyRecoveryText(result.records[0])).toBeNull();
    expect(result.records[0].raw).toBe(raw);
    expect(result.warnings).toEqual(["Original unreadable copy remains on this Mac."]);
  });
  it("rejects a foreign source or oversized input without modifying its input", () => {
    expect(() => withCapturedDrafts(empty(), { records: [{ ...capture("{}"), storage: "localStorage" }] })).toThrow("unfamiliar recovery format");
    const record = capture("é".repeat(4 * 1024 * 1024 + 1));
    expect(() => withCapturedDrafts(empty(), { records: [record] })).toThrow("limit");
    expect(record.raw.length).toBe(4 * 1024 * 1024 + 1);
  });
});
