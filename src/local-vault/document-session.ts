import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { FilePresenceClient } from "./presence-client";
import type { PresencePeer } from "@/lib/collab/provider";
import { FileCollaborationClient, type FileCollaborationStatus } from "./collaboration-client";
import { SessionOwner, type SessionHandle } from "@/sync/session-owner";
import { VaultError, captureVaultRequest, vaultRequest, type VaultFile } from "./bridge";
import { externalFileReconciliationBase, readDocument, writePayload } from "./model";
import { refreshBinaryOnlyFile } from "./binary-refresh";
import { packIdentity } from "./pack";
import { currentVaultWindowActive } from "./window-activity";
import { HandoffNotOpenedError, openLocalSharedSession, type NativeSharedSession } from "./shared-open";
import type { DocumentSnapshot } from "@/lib/documents/model";

const DETACHED_UPLOAD_MS = 5_000;

export type VaultSessionIdentity = { backgroundReplay?: boolean; requireLocalHandoff?: boolean; assertHandoffCurrent?: () => void; namespace: string; workspaceId: string; itemId: string; accountId?: string; localFiles?: boolean };
export type VaultSessionView = {
  changed(session: VaultDocumentSession): void;
  replaced(next: Y.Doc, previous: Y.Doc, awareness: Awareness): Promise<void>;
};
/** Owns persistence, transport and projection refresh independently of React. */
export class VaultDocumentSession {
  private shared: FileCollaborationClient | null = null;
  private nativeCheckpoint: Promise<unknown> | null = null;
  private observedReplacement: { hash: string; pending: Promise<boolean> } | null = null;
  private unpublishedOpen: HandoffNotOpenedError | null = null;
  get canRetryUnpublishedOpen() {
    if (!this.identity.requireLocalHandoff || this.closed || this.native || this.shared || !this.unpublishedOpen?.matches(this.identity.itemId, this.file)) return false;
    try { this.identity.assertHandoffCurrent?.(); return true; } catch { return false; }
  }
  native: NativeSharedSession | null = null;
  awareness: Awareness | null = null;
  peers: PresencePeer[] = [];
  private presence: FilePresenceClient | null = null;
  private presencePaused = false;
  private rebinding = false;
  private recoverySaved = false;
  get hasClient() { return this.shared !== null; }
  get client() { if (!this.shared) throw new Error("The shared document is still opening."); return this.shared; }
  file: VaultFile;
  snapshot: DocumentSnapshot;
  status: FileCollaborationStatus = "reconnecting";
  detail = "";
  private readonly request: typeof vaultRequest;
  private reading = false;
  private queued = false;
  private attached = false;
  private closed = false;
  private views = new Set<VaultSessionView>();
  private assetGeneration = 0;
  private assetRetry: ReturnType<typeof setTimeout> | null = null;
  constructor(readonly identity: VaultSessionIdentity, initial: VaultFile, request?: typeof vaultRequest) {
    this.request = request ?? (identity.localFiles ? vaultRequest : captureVaultRequest());
    this.file = initial; this.snapshot = readDocument(initial);
  }
  private async reconcileObservedFile(before: VaultFile, fresh: VaultFile): Promise<boolean> {
    if (!this.shared || packIdentity(fresh.markdown) !== this.identity.itemId ||
        fresh.templateJSON !== before.templateJSON ||
        fresh.templateAuthoringSourceJSON !== before.templateAuthoringSourceJSON) return false;
    const baseline = externalFileReconciliationBase(before, fresh, this.identity.itemId);
    const external = readDocument(fresh);
    if (this.native?.capabilities?.includes("external-body-replacement") && baseline.content.body !== external.content.body) {
      if (this.observedReplacement) return this.observedReplacement.hash === fresh.hash && this.observedReplacement.pending;
      if (this.shared.hasPendingChanges) {
        return this.shared.confirmHostedProjection(fresh.path, fresh.hash, () => {
          if (this.closed || !this.native || this.file !== before) return false;
          this.replaceFile(fresh);
          return true;
        });
      }
      if (JSON.stringify({ ...baseline, content: { ...baseline.content, body: external.content.body } }) !== JSON.stringify(external)) return false;
      const operationId = crypto.randomUUID();
      const pending = this.shared.replaceObservedBody(operationId, external.content.body, fresh.path, fresh.hash, () => this.replaceFile(fresh));
      this.observedReplacement = { hash: fresh.hash, pending };
      try { return await pending; } finally { this.observedReplacement = null; }
    }
    if (!this.shared.reconcileExternalDocument(baseline, external)) return false;
    this.replaceFile(fresh);
    return true;
  }
  private createClient() {
    const identity = this.identity, native = this.native;
    this.shared = new FileCollaborationClient({
      server: identity.namespace, workspaceId: identity.workspaceId, itemId: identity.itemId, accountId: identity.accountId,
      active: false,
      supportsEpochRecovery: native ? Boolean(native.capabilities?.includes("epoch-adoption")) : true,
      retainedJournal: native?.journal, retainedJournalPath: native?.path, localRevision: native?.acknowledgedRevision,
      initialRetirement: native?.retiredReason ?? undefined,
      localProjectionMatchesCheckpoint: Boolean(native?.projectedHash && native.projectedHash === this.file.hash),
      initialFileChange: native?.journal && native.projectedHash && native.projectedHash !== this.file.hash ? {
        journal: native.journal, document: readDocument(this.file), preserveBodyChange: native.capabilities?.includes("external-body-replacement"),
        presentation: { templateJSON: this.file.templateJSON ?? null, templateAuthoringSourceJSON: this.file.templateAuthoringSourceJSON ?? null },
      } : undefined,
      reconcileCheckpoint: native ? async error => {
        const before = this.file;
        const moved = error instanceof VaultError && error.path && error.path !== before.path ? error.path : undefined;
        const fresh = await this.request<VaultFile>("read", { path: moved ?? before.path });
        if (this.closed || !this.native) return false;
        if (this.file !== before) return true;
        if (fresh.hash === before.hash) return false;
        const reconciled = await this.reconcileObservedFile(before, fresh);
        // The watcher can accept a revision while the hosted read is pending.
        // Retry against the latest native hash through the normal checkpoint CAS.
        return !this.closed && Boolean(this.native) &&
          (reconciled || this.file.hash !== before.hash || this.file.path !== before.path);
      } : undefined,
      checkpoint: native ? async ({ journal, document }) => {
        const active = this.native;
        if (!active) throw new Error("The local shared file session has closed. Your journal is kept.");
        const payload = writePayload({ ...this.file, ...journal.presentation }, document);
        const checkpoint = this.request<{ path: string; hash: string }>("collaborationCheckpoint", {
          itemId: identity.itemId, sessionToken: active.sessionToken, hash: this.file.hash,
          epoch: journal.epoch, seq: journal.seq, revision: journal.revision,
          journalGeneration: journal.journalGeneration, journal: JSON.stringify(journal),
          pending: Boolean(journal.batch || journal.pending.length || journal.unqueuedDirty),
          markdown: payload.markdown, documentJSON: payload.documentJSON,
        });
        this.nativeCheckpoint = checkpoint;
        try {
          const saved = await checkpoint;
          this.replaceFile({ ...this.file, ...journal.presentation, ...saved, markdown: payload.markdown, documentJSON: payload.documentJSON });
        } finally {
          this.nativeCheckpoint = null;
        }
      } : undefined,
      request: async (method, params, signal) => {
        try { return await this.request(method === "read" ? "collaborationRead" : "collaborationPush", { ...params, itemId: identity.itemId }, signal); }
        catch (error) {
          if (error instanceof VaultError && !("status" in error)) Object.assign(error, { status: error.code === "unauthorized" ? 401 : Number(error.code) || undefined });
          throw error;
        }
      },
      onChange: (next, presentation) => {
        if (this.closed) return;
        if (presentation) this.file = { ...this.file, ...presentation };
        if (JSON.stringify(this.snapshot.content.assets) !== JSON.stringify(next.content.assets)) this.refreshAssets();
        this.snapshot = next; this.emit();
      },
      onRemoteNonTextRevision: () => this.refreshAssets(),
      onStatus: (status, detail) => { if (!this.closed) { this.status = status; this.detail = detail ?? ""; this.updatePresence(); this.emit(); } },
      onDocumentReplaced: async (next, previous) => {
        // All still-bound views must release the old Y.Doc before the client
        // destroys it. No view is a valid state while a local save drains.
        const oldAwareness = this.awareness;
        this.rebinding = true;
        try {
          this.configurePresence(next);
          await Promise.all([...this.views].map(view => view.replaced(next, previous, this.awareness!)));
        } finally { this.rebinding = false; this.emit(); oldAwareness?.destroy(); }
      },
    });
    this.configurePresence(this.shared.doc);
  }
  get connected() { return this.status === "ready" || this.status === "saving"; }
  subscribe(view: VaultSessionView) { this.views.add(view); view.changed(this); return () => this.views.delete(view); }
  private emit() { if (!this.closed && !this.rebinding) for (const view of this.views) view.changed(this); }
  replaceFile(file: VaultFile) { this.file = file; this.emit(); }
  private visibility = () => {
    // Keep pending uploads active while the last view closes and the owner saves.
    // Presence still follows the attached editor.
    const drainingEdits = this.identity.backgroundReplay && this.native ||
      this.shared?.hasPendingChanges && (!this.identity.localFiles || this.native);
    this.shared?.setActive((this.attached || Boolean(drainingEdits)) && currentVaultWindowActive(), navigator.onLine ? "paused" : "offline");
    this.updatePresence();
  };
  private configurePresence(doc: Y.Doc) {
    this.presence?.destroy();
    this.awareness = new Awareness(doc);
    this.presence = new FilePresenceClient({ itemId: this.identity.itemId, awareness: this.awareness,
      request: (method, params, signal) => this.request(method, params, signal),
      onPresence: peers => { this.peers = peers; this.emit(); },
    });
    this.updatePresence();
  }
  private updatePresence() { this.presence?.setActive(this.attached && !this.presencePaused && this.connected && Boolean(this.shared?.hasBaseline) && currentVaultWindowActive()); }
  pausePresence(paused: boolean) { this.presencePaused = paused; this.updatePresence(); }
  setAttached(attached: boolean) { this.attached = attached; this.visibility(); }
  async start() {
    document.addEventListener("visibilitychange", this.visibility);
    for (const name of ["online", "offline", "focus", "blur"]) window.addEventListener(name, this.visibility);
    if (this.identity.localFiles) window.addEventListener("texttext:vault-changed", this.changed);
    try {
      if (this.identity.localFiles) {
        const opened = await openLocalSharedSession(this.identity.itemId, this.file, this.request, 20_000, this.identity.requireLocalHandoff ? { version: 1, profileVersion: 4 } : undefined,
          1_000, this.identity.assertHandoffCurrent, this.identity.backgroundReplay);
        this.native = opened.native; this.replaceFile(opened.file);
        if (this.native.hash !== this.file.hash || this.native.path !== this.file.path)
          this.replaceFile(await this.request<VaultFile>("read", { path: this.native.path }));
      }
      this.createClient(); this.visibility(); this.emit(); await this.client.start();
    } catch (error) {
      if (error instanceof HandoffNotOpenedError && this.identity.requireLocalHandoff && error.matches(this.identity.itemId, this.file)) this.unpublishedOpen = error;
      this.status = "error"; this.detail = error instanceof Error ? error.message : "Could not open the shared file."; this.emit(); throw error;
    }
  }
  get canCloseWhileOpening() { return this.shared?.canCloseCleanNativeOpen === true; }
  async save() {
    if (this.recoverySaved) return true;
    if (!this.shared) return true;
    if (!this.client.hasBaseline && !this.client.hasPendingChanges && !this.client.hasUnreadableJournal) return true;
    // Retry recoverable browser storage failures. Native checkpoint failures
    // keep their existing fence until explicit durable-copy recovery.
    if (await this.client.flushLocal()) {
      if (!this.attached && (!this.identity.localFiles || this.native) && this.client.hasPendingChanges && currentVaultWindowActive()) {
        this.visibility();
        const controller = new AbortController();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            this.uploadOnDetach(controller.signal),
            new Promise<void>(resolve => { timeout = setTimeout(resolve, DETACHED_UPLOAD_MS); }),
          ]);
        } catch { /* The local journal already covered the edit. */ }
        finally {
          clearTimeout(timeout);
          controller.abort();
        }
      }
      return true;
    }
    return Boolean(this.identity.localFiles && ["stale-file", "stale-session"].includes(this.client.status) &&
      !this.client.hasPendingChanges && !this.client.hasUnreadableJournal);
  }
  private async uploadOnDetach(signal: AbortSignal) {
    if (!await this.client.flush() && this.status === "reconnecting") {
      // Reactivation starts an authoritative read. A flush attempted before
      // that read settles cannot upload and should not release the session.
      const connected = await new Promise<boolean>(resolve => {
        const finish = (ready: boolean) => {
          this.views.delete(view);
          signal.removeEventListener("abort", abort);
          resolve(ready);
        };
        const abort = () => finish(false);
        const view: VaultSessionView = {
          changed: () => {
            if (this.status !== "reconnecting") finish(this.connected);
          },
          replaced: async () => {},
        };
        if (signal.aborted) { resolve(false); return; }
        signal.addEventListener("abort", abort, { once: true });
        this.views.add(view);
        view.changed(this);
      });
      if (connected && !signal.aborted) await this.client.flush();
    }
  }
  async closeNative() {
    const native = this.native;
    if (!native) return;
    await this.request("collaborationClose", { itemId: this.identity.itemId, sessionToken: native.sessionToken });
    if (this.native === native) this.native = null;
    this.emit();
  }
  async recoverTo(recovered: VaultFile) {
    if (!recovered.hash || recovered.path === this.file.path ||
        JSON.stringify(readDocument(recovered)) !== JSON.stringify(this.snapshot)) {
      throw new Error("The recovery copy did not preserve this document. The original session remains open.");
    }
    if (this.native) {
      const native = this.native;
      await this.client.flushLocal();
      await this.request("collaborationRecover", { itemId: this.identity.itemId, sessionToken: native.sessionToken,
        recoveryPath: recovered.path, recoveryHash: recovered.hash });
      // Native recovery validates the durable copy and releases this lease.
      if (this.native === native) this.native = null;
    }
    this.recoverySaved = true; this.emit();
  }
  async close() {
    await this.closeNative();
    this.closed = true; this.assetGeneration++;
    if (this.assetRetry) clearTimeout(this.assetRetry);
    document.removeEventListener("visibilitychange", this.visibility);
    for (const name of ["online", "offline", "focus", "blur"]) window.removeEventListener(name, this.visibility);
    window.removeEventListener("texttext:vault-changed", this.changed);
    this.presence?.destroy(); this.presence = null; this.awareness?.destroy(); this.awareness = null;
    this.shared?.destroy(); this.views.clear();
  }
  private changed = () => { if (this.attached) { this.queued = true; void this.checkFile(); } };
  private async checkFile() {
    if (this.reading) return;
    this.reading = true;
    try {
      while (this.queued && !this.closed && this.attached) {
        this.queued = false;
        if (!this.shared?.hasBaseline || this.shared.status === "stale-file") return;
        try {
          const before = this.file;
          const latest = await this.request<VaultFile>("read", { path: before.path });
          if (this.closed || !this.attached) return;
          // A concurrent checkpoint may have saved newer bytes during the read.
          if (this.file !== before) { this.queued = true; continue; }
          if (latest.hash !== before.hash) {
            const checkpoint = this.nativeCheckpoint;
            if (checkpoint) {
              // The watcher can see our saved projection before the native bridge
              // returns its hash. Compare the file again after the write settles.
              try { await checkpoint; } catch { /* The merge path can still see a real external write. */ }
              this.queued = true;
              continue;
            }
            const refreshed = refreshBinaryOnlyFile(before, latest, this.identity.itemId, true);
            if (refreshed) this.replaceFile(refreshed);
            else {
              let joined = false;
              try { joined = await this.reconcileObservedFile(before, latest); }
              catch { /* Invalid or conflicting bytes retain the checkpoint recovery path. */ }
              if (!joined) this.shared.notifyExternalFileChange();
            }
          }
        } catch { /* Unavailable bytes keep the existing recovery path. */ }
      }
    } finally { this.reading = false; }
  }
  private refreshAssets(attempt = 0) {
    if (this.closed || this.identity.localFiles) return;
    if (this.assetRetry) { clearTimeout(this.assetRetry); this.assetRetry = null; }
    const generation = ++this.assetGeneration, path = this.file.path;
    void this.request<VaultFile>("read", { path }).then(fresh => {
      if (this.closed || generation !== this.assetGeneration || fresh.path !== this.file.path || packIdentity(fresh.markdown) !== this.identity.itemId) return;
      const refreshed = refreshBinaryOnlyFile(this.file, fresh, this.identity.itemId, false);
      if (refreshed) this.replaceFile(refreshed);
    }).catch(() => {
      if (!this.closed && generation === this.assetGeneration && attempt < 5)
        this.assetRetry = setTimeout(() => this.refreshAssets(attempt + 1), Math.min(1000 * 2 ** attempt, 8000));
    });
  }
}
const owner = new SessionOwner<VaultDocumentSession>();
export const flushDocumentSessions = () => owner.flushAll();
export type VaultDocumentHandle = SessionHandle<VaultDocumentSession>;
export function acquireVaultDocument(identity: VaultSessionIdentity, initial: VaultFile, root = "", request?: typeof vaultRequest): VaultDocumentHandle {
  const key = JSON.stringify([identity.namespace.replace(/\/$/, ""), identity.accountId ?? null, identity.workspaceId, identity.itemId, identity.localFiles ? root : null]);
  return owner.acquire(key, () => new VaultDocumentSession(identity, initial, request), identity.backgroundReplay);
}
