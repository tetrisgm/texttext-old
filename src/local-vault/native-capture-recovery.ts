export type NativeCaptureRecoverySnapshot = {
  text: string;
  title: string;
  mode: "mixed" | "bookmark";
  folder: string;
  look?: { path: string; hash: string };
};
export type NativeCaptureRecoveryRecord = {
  id: string;
  sequence: number;
  hash: string;
  windowID?: string;
  snapshot: NativeCaptureRecoverySnapshot;
  created?: { itemId: string; path: string; fileHash: string };
  recoveryOnly: true;
};
export type NativeCaptureRecoveryMethod = "captureRecoveryBegin" | "captureRecoveryCheckpoint" | "captureRecoveryRead" | "captureRecoveryDiscard";
export type NativeCaptureRecoveryTransport = (method: NativeCaptureRecoveryMethod, params: Record<string, unknown>) => Promise<unknown>;
export type NativeCaptureRecoveryStatus = {
  phase: "idle" | "checkpointing" | "recovery-copy" | "error" | "discarded";
  recoveryOnly: true;
  message: string;
};

const copy = (value: NativeCaptureRecoverySnapshot): NativeCaptureRecoverySnapshot => ({
  text: value.text, title: value.title, mode: value.mode, folder: value.folder,
  ...(value.look ? { look: { path: value.look.path, hash: value.look.hash } } : {}),
});
const same = (left: NativeCaptureRecoverySnapshot | undefined | null, right: NativeCaptureRecoverySnapshot | undefined | null) =>
  !!left && !!right && JSON.stringify(copy(left)) === JSON.stringify(copy(right));
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function snapshot(value: unknown): NativeCaptureRecoverySnapshot {
  if (!object(value) || typeof value.text !== "string" || typeof value.title !== "string" ||
      (value.mode !== "mixed" && value.mode !== "bookmark") || typeof value.folder !== "string" ||
      value.look !== undefined && (!object(value.look) || typeof value.look.path !== "string" || !hash(value.look.hash))) {
    throw new Error("The capture recovery copy is invalid. Your input is still here.");
  }
  return copy(value as NativeCaptureRecoverySnapshot);
}
export function parseNativeCaptureRecoveryRecord(value: unknown): NativeCaptureRecoveryRecord {
  if (!object(value) || value.recoveryOnly !== true || typeof value.id !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.id) ||
      !Number.isSafeInteger(value.sequence) || (value.sequence as number) < 0 || !hash(value.hash)) {
    throw new Error("The capture recovery receipt is invalid. Your input is still here.");
  }
  const result: NativeCaptureRecoveryRecord = { id: value.id, sequence: value.sequence as number, hash: value.hash,
    snapshot: snapshot(value.snapshot), recoveryOnly: true };
  if (value.windowID !== undefined) {
    if (typeof value.windowID !== "string") throw new Error("The capture recovery owner is invalid.");
    result.windowID = value.windowID;
  }
  if (value.created !== undefined) {
    if (!object(value.created) || typeof value.created.itemId !== "string" || typeof value.created.path !== "string" || !hash(value.created.fileHash)) {
      throw new Error("The capture creation receipt is invalid. Your input is still here.");
    }
    result.created = { itemId: value.created.itemId, path: value.created.path, fileHash: value.created.fileHash };
  }
  return result;
}
export async function readNativeCaptureRecovery(transport: NativeCaptureRecoveryTransport, id?: string): Promise<NativeCaptureRecoveryRecord[]> {
  const response = await transport("captureRecoveryRead", id ? { id } : {});
  if (!object(response) || !Array.isArray(response.records)) throw new Error("Capture recovery copies could not be read.");
  return response.records.map(parseNativeCaptureRecoveryRecord);
}

type PendingWrite = { method: "captureRecoveryBegin" | "captureRecoveryCheckpoint"; params: Record<string, unknown>; snapshot: NativeCaptureRecoverySnapshot; sequence: number; id?: string };

/** A clipboard replay cannot outrun the current window's retained raw draft. */
export class NativeCaptureRecoveryAdmission {
  private generation = 0;
  private root: string | null = null;
  private settled = false;
  begin(root: string) {
    this.root = root; this.settled = false;
    return { root, generation: ++this.generation };
  }
  complete(ticket: { root: string; generation: number }) {
    if (ticket.root !== this.root || ticket.generation !== this.generation) return false;
    this.settled = true; return true;
  }
  ready(root: string | undefined) { return !!root && root === this.root && this.settled; }
}

/** Recovery bytes only. This owner never acknowledges a document save or authorizes close. */
export class NativeCaptureRecoveryOwner {
  private latest: NativeCaptureRecoverySnapshot | null = null;
  private acknowledged: NativeCaptureRecoveryRecord | null = null;
  private pending: PendingWrite | null = null;
  private running: Promise<void> | null = null;
  private failure: Error | null = null;
  private discarding = false;
  private discarded = false;
  private listeners = new Set<() => void>();
  constructor(private readonly transport: NativeCaptureRecoveryTransport, options: { record?: NativeCaptureRecoveryRecord } = {}) {
    if (options.record) this.load(options.record);
  }
  get rawSnapshot() { return this.latest ? copy(this.latest) : null; }
  get record() { return this.acknowledged ? parseNativeCaptureRecoveryRecord(this.acknowledged) : null; }
  get status(): NativeCaptureRecoveryStatus {
    if (this.discarded) return { phase: "discarded", recoveryOnly: true, message: "" };
    if (this.failure) return { phase: "error", recoveryOnly: true, message: "Recovery copy unavailable. Your input is still here. Try Save again." };
    if (this.running || this.latest && !same(this.latest, this.acknowledged?.snapshot)) return { phase: "checkpointing", recoveryOnly: true, message: "Keeping a recovery copy on this Mac…" };
    if (this.acknowledged) return { phase: "recovery-copy", recoveryOnly: true, message: "Recovery copy kept on this Mac. Save to add it to the folder." };
    return { phase: "idle", recoveryOnly: true, message: "" };
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private changed() { for (const listener of this.listeners) listener(); }
  load(record: NativeCaptureRecoveryRecord) {
    if (this.running || this.discarding || this.pending) throw new Error("Wait for the current capture recovery operation.");
    this.acknowledged = parseNativeCaptureRecoveryRecord(record);
    this.latest = copy(this.acknowledged.snapshot); this.failure = null; this.discarded = false; this.changed();
  }
  update(value: NativeCaptureRecoverySnapshot) {
    // Effects queued by the form that is closing cannot resurrect its draft.
    if (this.discarded || this.discarding) return;
    const next = snapshot(value);
    if (same(next, this.latest)) return;
    this.latest = next; this.changed();
    // A failed/uncertain write is retried explicitly, retaining its exact CAS
    // request. New typing replaces only the queued snapshot, never that request.
    if (!this.failure) this.start();
  }
  async begin(value: NativeCaptureRecoverySnapshot) { this.update(value); return this.flushRaw(); }
  private start() {
    if (this.running || this.discarded || this.failure || !this.latest) return;
    this.running = this.pump().catch(reason => {
      this.failure = reason instanceof Error ? reason : new Error("Capture recovery could not finish.");
    }).finally(() => {
      this.running = null; this.changed();
      if (!this.failure && !this.discarded && this.latest && !same(this.latest, this.acknowledged?.snapshot)) this.start();
    });
    this.changed();
  }
  private async pump() {
    while (this.latest && !this.discarded) {
      if (!this.pending) {
        if (same(this.latest, this.acknowledged?.snapshot)) return;
        const raw = copy(this.latest), previous = this.acknowledged;
        this.pending = previous ? { method: "captureRecoveryCheckpoint", id: previous.id, sequence: previous.sequence + 1,
          snapshot: raw, params: { id: previous.id, sequence: previous.sequence + 1, expectedHash: previous.hash, snapshot: raw } }
          : { method: "captureRecoveryBegin", sequence: 0, snapshot: raw, params: { snapshot: raw } };
      }
      const request = this.pending;
      const receipt = parseNativeCaptureRecoveryRecord(await this.transport(request.method, request.params));
      if (receipt.sequence !== request.sequence || request.id && receipt.id !== request.id || !same(receipt.snapshot, request.snapshot)) {
        throw new Error("The capture recovery receipt does not match this input. Your input is still here.");
      }
      this.acknowledged = receipt; this.pending = null; this.changed();
    }
  }
  async flushRaw(): Promise<NativeCaptureRecoveryRecord> {
    if (this.discarded) throw new Error("This capture recovery copy has closed.");
    if (!this.latest) throw new Error("There is no capture input to preserve.");
    this.failure = null;
    try {
      while (!this.acknowledged || this.pending || !same(this.latest, this.acknowledged.snapshot)) {
        this.start();
        await this.running;
        if (this.failure) throw this.failure;
      }
      return parseNativeCaptureRecoveryRecord(this.acknowledged);
    } finally { this.changed(); }
  }
  async discard(): Promise<void> {
    if (this.discarded) return;
    if (this.discarding) throw new Error("This capture recovery copy is already closing.");
    this.discarding = true;
    try {
      const current = await this.flushRaw();
      await this.transport("captureRecoveryDiscard", { id: current.id, sequence: current.sequence, hash: current.hash });
      this.discarded = true; this.latest = null; this.acknowledged = null; this.pending = null; this.failure = null;
    } catch (reason) {
      this.failure = reason instanceof Error ? reason : new Error("The recovery copy could not be discarded.");
      throw reason;
    } finally { this.discarding = false; this.changed(); }
  }
}
