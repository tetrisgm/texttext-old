export type NativeCaptureLaunch = { mode: "mixed" | "bookmark"; text: string; workspaceRoot: string };

/** A native launch is a request to open the ordinary capture form, never a save receipt. */
export class NativeCaptureHandoff {
  private claimed = false;
  private dirty = false;
  setDirty(value: boolean) { this.dirty = value; }
  mayClose() { return !this.dirty; }
  release() { this.claimed = false; this.dirty = false; }
  accept(value: unknown, state: { busy: boolean; hasDraft: boolean; root: string | undefined }, open: (launch: NativeCaptureLaunch) => void): boolean {
    if (!value || typeof value !== "object") return false;
    const launch = value as Partial<NativeCaptureLaunch>;
    if (!state.root || launch.workspaceRoot !== state.root) return false;
    if ((launch.mode !== "mixed" && launch.mode !== "bookmark") || typeof launch.text !== "string" ||
        new TextEncoder().encode(launch.text).length > 1_000_000) return false;
    if (state.hasDraft || this.claimed) return true;
    if (state.busy) return false;
    this.claimed = true;
    this.dirty = launch.text.length > 0;
    open({ mode: launch.mode, text: launch.text, workspaceRoot: launch.workspaceRoot });
    return true;
  }
}
