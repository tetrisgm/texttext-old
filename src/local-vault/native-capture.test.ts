import { describe, it, expect } from "vitest";
import { NativeCaptureHandoff, type NativeCaptureLaunch } from "./native-capture";

describe("native capture handoff", () => {
  const launch: NativeCaptureLaunch = { mode: "mixed", text: "Exact café\nSecond line", workspaceRoot: "/Fixture" };
  const idle = { busy: false, hasDraft: false, root: "/Fixture" };
  it("retains exact text, coalesces repeated launches and preserves an existing draft", () => {
    const handoff = new NativeCaptureHandoff(), opened: NativeCaptureLaunch[] = [];
    expect(handoff.accept(launch, idle, value => opened.push(value))).toBe(true);
    expect(opened).toEqual([launch]);
    expect(handoff.accept({ ...launch, text: "Replacement" }, idle, value => opened.push(value))).toBe(true);
    expect(opened).toEqual([launch]);
    handoff.release();
    expect(handoff.accept(launch, { ...idle, hasDraft: true }, value => opened.push(value))).toBe(true);
    expect(opened).toEqual([launch]);
    expect(handoff.accept({ ...launch, mode: "bookmark" }, idle, value => opened.push(value))).toBe(true);
    expect(opened[1]).toEqual({ ...launch, mode: "bookmark" });
  });
  it("does not acknowledge a busy or changed workspace and can admit the same request after settling", () => {
    const handoff = new NativeCaptureHandoff(), opened: NativeCaptureLaunch[] = [];
    expect(handoff.accept(launch, { ...idle, busy: true }, value => opened.push(value))).toBe(false);
    expect(handoff.accept(launch, { ...idle, root: "/Other" }, value => opened.push(value))).toBe(false);
    expect(handoff.accept(launch, idle, value => opened.push(value))).toBe(true);
    expect(opened).toEqual([launch]);
  });
  it("refuses native close for prefilled or typed input until saved, cleared or explicitly canceled", () => {
    const handoff = new NativeCaptureHandoff();
    expect(handoff.mayClose()).toBe(true);
    handoff.accept(launch, idle, () => {});
    expect(handoff.mayClose()).toBe(false);
    handoff.setDirty(false);
    expect(handoff.mayClose()).toBe(true);
    handoff.setDirty(true);
    expect(handoff.mayClose()).toBe(false);
    handoff.release();
    expect(handoff.mayClose()).toBe(true);
  });
  it("rejects invalid modes and oversized UTF8 without truncating", () => {
    const handoff = new NativeCaptureHandoff();
    for (const value of [null, {}, { ...launch, mode: "notes" }, { ...launch, text: 1 }, { ...launch, text: "é".repeat(500001) }])
      expect(handoff.accept(value, idle, () => { throw Error("Invalid launch admitted"); })).toBe(false);
  });
});
