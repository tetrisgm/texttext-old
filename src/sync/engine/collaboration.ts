import { createHash } from "node:crypto";
import * as Y from "yjs";
import { applyDocumentSnapshot, encodeDocumentBaseline, documentSnapshotFromYDoc, documentFields, documentTags, documentText, type DocumentMutation } from "@/lib/collab/document";
import { MAX_UPDATE_CHARS } from "@/lib/collab/limits";
import { documentAssetSchema, validateDocumentSnapshot } from "@/lib/documents/model";
import { validateTemplateDefinition } from "@/lib/presentation/schema";
import { authoringSourceSchema } from "@/lib/presentation/authoring-source";
import { openPack, encodePack } from "@/local-vault/pack";
import { coherentProjection, parseProjectionMarkdown, PROJECTION_BASELINE_ENTRY } from "@/lib/documents/projection-baseline";
import { readDocument, readTemplate, writePayload } from "@/local-vault/model";
import { reconcileDocumentSnapshots } from "./reconcile";
import { normalizeTags } from "@/lib/tags";
import type { VaultFile } from "@/local-vault/bridge";
import { BoardStatusChangedError, verifyBoardIntents, type BoardIntent } from "@/lib/collab/board-intent";

export type VaultCollaborationState = { epoch: number; seq: number; revision: string; update: string };
export const MAX_VAULT_COLLABORATION_BYTES = 4 * 1024 * 1024;
export type RetainedCollaborationEpoch = { version: 1; state: VaultCollaborationState; deleted: boolean };
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function canonicalJSON(value: unknown): string {
  return JSON.stringify(value, (_key, entry) => entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) : entry);
}
function canonicalDocument(snapshot: ReturnType<typeof validateDocumentSnapshot>): string {
  return canonicalJSON({ ...snapshot, content: { ...snapshot.content, subtitle: snapshot.content.subtitle || undefined } });
}
/** Legacy singleton URL projection emitted a labeled link in text.md even
 * when the Yjs snapshot had only sourceUrl. Fill those derived keys only if
 * the full resulting document equals the authoritative file projection. */
function alignSingletonSource(doc: Y.Doc, source: ReturnType<typeof checkedSnapshot>, projected: typeof source): boolean {
  const fields = source.content.fields;
  const expected = projected.content.fields;
  const href = fields.sourceUrl;
  if (typeof href !== "string" || !href || expected.sourceUrl !== href ||
      (fields.sourceLabel !== undefined && fields.links !== undefined)) return false;
  const label = fields.sourceLabel ?? href;
  if (typeof label !== "string" || expected.sourceLabel !== label ||
      !Array.isArray(expected.links) || expected.links.length !== 1 ||
      canonicalJSON(expected.links[0]) !== canonicalJSON({ label, href })) return false;
  const additions = {
    ...(fields.sourceLabel === undefined ? { sourceLabel: label } : {}),
    ...(fields.links === undefined ? { links: expected.links } : {}),
  };
  const aligned = { ...source, content: { ...source.content, fields: { ...fields, ...additions } } };
  if (canonicalDocument(aligned) !== canonicalDocument(projected)) return false;
  doc.transact(() => {
    const map = documentFields(doc);
    for (const [key, value] of Object.entries(additions)) map.set(key, value);
  }, "canonical-singleton-source");
  return true;
}

function fail(): never { throw new Error("Invalid or incomplete file collaboration state."); }
function decode(value: string, maximumChars: number): Uint8Array {
  if (typeof value !== "string" || !value.length || value.length > maximumChars || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) fail();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) fail();
  return bytes;
}
function boundedState(doc: Y.Doc): string {
  const bytes = Y.encodeStateAsUpdate(doc);
  if (bytes.byteLength > MAX_VAULT_COLLABORATION_BYTES) fail();
  return Buffer.from(bytes).toString("base64");
}
function jsonValue(value: unknown, depth = 0): void {
  if (depth > 32) fail();
  if (value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return;
  if (Array.isArray(value)) { for (const entry of value) jsonValue(entry, depth + 1); return; }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, entry] of Object.entries(value)) { if (["__proto__", "constructor", "prototype"].includes(key)) fail(); jsonValue(entry, depth + 1); }
    return;
  }
  fail();
}
function checkedSnapshot(doc: Y.Doc) {
  if (doc.store.pendingStructs || doc.store.pendingDs) fail();
  if ([...doc.share.keys()].some(key => key !== "document" && key !== "agentOperations")) fail();
  const root = doc.getMap("document");
  const allowed = ["schemaVersion", "title", "subtitle", "body", "fields", "tags", "assets", "presentation"];
  if (root._start !== null || root.size !== allowed.length || [...root.keys()].some(key => !allowed.includes(key)) || root.get("schemaVersion") !== 1) fail();
  for (const key of ["title", "subtitle", "body"]) {
    const text = root.get(key);
    if (!(text instanceof Y.Text) || text._map.size !== 0 || text.toDelta().some((part: { insert?: unknown; attributes?: unknown }) => typeof part.insert !== "string" || part.attributes)) fail();
  }
  const fields = root.get("fields"), tags = root.get("tags"), assets = root.get("assets"), presentation = root.get("presentation");
  if (!(fields instanceof Y.Map) || fields._start !== null || !(tags instanceof Y.Array) || tags._map.size !== 0 || !(assets instanceof Y.Array) || assets._map.size !== 0 || !(presentation instanceof Y.Map) || presentation._start !== null) fail();
  if (presentation.size !== 3 || [...presentation.keys()].some(key => !["templateId", "templateVersion", "theme"].includes(key))) fail();
  const theme = presentation.get("theme");
  if (!(theme instanceof Y.Map) || theme._start !== null) fail();
  for (const value of [...fields.values(), ...tags.toArray(), ...theme.values()]) jsonValue(value);
  for (const value of assets.toArray()) {
    // Older valid baselines encoded absent optional asset properties as
    // undefined. Strict schema validation makes omission safe only here:
    // unknown properties, required omissions and non-JSON values still fail.
    documentAssetSchema.parse(value);
    jsonValue(Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, entry]) => entry !== undefined)));
  }
  if (doc.share.has("agentOperations")) {
    const operations = doc.getMap("agentOperations");
    if (operations._start !== null || operations.size > 256 || [...operations.values()].some(value => typeof value !== "number" || !Number.isFinite(value))) fail();
  }
  // Validate raw fields before the shared projection, which intentionally cleans
  // malformed fields for legacy callers. Collaboration must reject them instead.
  const snapshot = validateDocumentSnapshot({ schemaVersion: root.get("schemaVersion"), content: {
    title: (root.get("title") as Y.Text).toString(), subtitle: (root.get("subtitle") as Y.Text).toString() || undefined,
    body: (root.get("body") as Y.Text).toString(), fields: fields.toJSON(), tags: tags.toArray(), assets: assets.toArray(),
  }, presentation: { template: { id: presentation.get("templateId"), version: presentation.get("templateVersion") }, theme: theme.toJSON() } });
  if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_VAULT_COLLABORATION_BYTES) fail();
  return validateDocumentSnapshot(JSON.parse(canonicalJSON(documentSnapshotFromYDoc(doc))));
}

export function seedVaultCollaboration(bytes: Uint8Array, itemId: string, epoch: number): VaultCollaborationState {
  if (!Number.isSafeInteger(epoch) || epoch < 1 || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(itemId)) fail();
  const revision = hash(bytes);
  const pack = openPack(bytes, "Document.textpack", revision, itemId);
  const snapshot = readDocument(pack.file);
  readTemplate(pack.file, snapshot);
  if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_VAULT_COLLABORATION_BYTES) fail();
  const update = encodeDocumentBaseline(snapshot, `vault:${itemId}:${epoch}:${revision}`);
  if (update.byteLength > MAX_VAULT_COLLABORATION_BYTES) fail();
  return { epoch, seq: 0, revision, update: Buffer.from(update).toString("base64") };
}

/** Project a causally based local file edit into the current Yjs epoch.
 * Assets and validated template sidecars belong to the pack, not the Yjs text
 * identity. Unknown opaque metadata keeps its existing fence. */
export function projectVaultFileEdit(state: VaultCollaborationState, currentBytes: Uint8Array,
  nextBytes: Uint8Array, itemId: string): VaultCollaborationState | null {
  if (state.revision !== hash(currentBytes) || !Number.isSafeInteger(state.seq) || state.seq >= Number.MAX_SAFE_INTEGER) return null;
  const beforePack = openPack(currentBytes, "Document.textpack", state.revision, itemId);
  const afterPack = openPack(nextBytes, "Document.textpack", hash(nextBytes), itemId);
  if (beforePack.prefix !== afterPack.prefix) return null;
  // The projection sidecar is derived from the two content entries and moves with them.
  const contentNames = new Set([beforePack.prefix + "text.md", beforePack.prefix + "document.json", beforePack.prefix + PROJECTION_BASELINE_ENTRY]);
  const opaqueNames = new Set([...Object.keys(beforePack.entries), ...Object.keys(afterPack.entries)]);
  for (const name of opaqueNames) {
    if (contentNames.has(name) || name.startsWith(beforePack.prefix + "assets/")) continue;
    const before = beforePack.entries[name], after = afterPack.entries[name];
    if (before && after && before.length === after.length && before.every((byte, index) => byte === after[index])) continue;
    const relative = name.slice(beforePack.prefix.length);
    if (relative === "template.json" || relative === "template-source.json") {
      if (after) {
        if (after.byteLength > 1024 * 1024) return null;
        const value = JSON.parse(new TextDecoder().decode(after));
        if (relative === "template.json") validateTemplateDefinition(value);
        else authoringSourceSchema.parse(value);
      }
      // readTemplate below also requires the resulting document to resolve to
      // an available definition. Pending text updates retain the new sidecars.
      continue;
    }
    // The native CLI adds an immutable retry receipt with each file mutation.
    // It is not document content and must not invalidate concurrent Yjs edits.
    if (!before && after && after.length <= 1024 && /^net\.texttext\.mutations\/[a-f0-9]{64}\.json$/.test(relative)) {
      try {
        const receipt = JSON.parse(new TextDecoder().decode(after));
        if (receipt && typeof receipt.fingerprint === "string" && /^[a-f0-9]{64}$/.test(receipt.fingerprint)) continue;
      } catch { /* Unknown metadata retains the epoch fence. */ }
    }
    return null;
  }
  const doc = new Y.Doc();
  try {
    doc.getMap("document");
    Y.applyUpdate(doc, decode(state.update, Math.ceil(MAX_VAULT_COLLABORATION_BYTES / 3) * 4));
    const before = checkedSnapshot(doc);
    if (canonicalDocument(before) !== canonicalDocument(readDocument(beforePack.file))) return null;
    const after = readDocument(afterPack.file, beforePack.file, before);
    readTemplate(afterPack.file, after);
    applyDocumentSnapshot(doc, after, "local-file-edit");
    if (canonicalDocument(checkedSnapshot(doc)) !== canonicalDocument(after)) return null;
    return { epoch: state.epoch, seq: state.seq + 1, revision: hash(nextBytes), update: boundedState(doc) };
  } finally { doc.destroy(); }
}

/** Order the raw file's full body against the last accepted shared state. */
export function replaceVaultCollaborationBody(state: VaultCollaborationState,
  currentPackBytes: Uint8Array, body: string, relativePath: string) {
  const doc = new Y.Doc();
  try {
    doc.getMap("document");
    Y.applyUpdate(doc, decode(state.update, Math.ceil(MAX_VAULT_COLLABORATION_BYTES / 3) * 4));
    const vector = Y.encodeStateVector(doc);
    const text = documentText(doc, "body");
    if (text.toString() !== body) {
      doc.transact(() => { text.delete(0, text.length); text.insert(0, body); }, "observed-file-replacement");
    }
    return applyVaultCollaboration(state, currentPackBytes, [Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64")], relativePath);
  } finally { doc.destroy(); }
}

const markdownHeader = /^---(\r?\n)((?:[^\n]*\n)*?)---([ \t]*)(\r?\n|$)/;
const editableMarkdownKeys = new Set(["title", "excerpt", "tags"]);

export function prepareVaultMarkdownReplacement(file: VaultFile, input: string): { markdown: string; mutation: DocumentMutation } {
  const originalHeader = markdownHeader.exec(file.markdown);
  if (!originalHeader) throw new Error("TextPack frontmatter is missing.");
  const source = input.replace(/^\uFEFF/, "");
  const incomingHeader = markdownHeader.exec(source);
  const existing = new Map<string, string>();
  const originalLines = originalHeader[2].split(/(?<=\n)/).filter(Boolean);
  for (const line of originalLines) {
    const key = line.match(/^([A-Za-z][A-Za-z0-9_-]*):/)?.[1];
    if (key) existing.set(key, line.replace(/\r?\n$/, ""));
  }
  const changes = new Map<string, string>();
  if (incomingHeader) {
    parseProjectionMarkdown(source);
    for (const line of incomingHeader[2].split(/\r?\n/)) {
      const key = line.match(/^([A-Za-z][A-Za-z0-9_-]*):/)?.[1];
      if (!key) continue;
      if (!editableMarkdownKeys.has(key)) {
        if (line !== existing.get(key)) throw new Error(`Markdown replacement cannot change frontmatter key ${key}.`);
        continue;
      }
      if (changes.has(key)) throw new Error(`Markdown replacement repeats frontmatter key ${key}.`);
      changes.set(key, line);
    }
  }
  const newline = originalHeader[1];
  const lines = originalLines.map(line => {
    const key = line.match(/^([A-Za-z][A-Za-z0-9_-]*):/)?.[1];
    const replacement = key ? changes.get(key) : undefined;
    return replacement === undefined ? line : replacement + (line.endsWith("\r\n") ? "\r\n" : "\n");
  });
  for (const [key, line] of changes) if (!existing.has(key)) lines.push(line + newline);
  const inputBody = incomingHeader ? source.slice(incomingHeader[0].length) : newline + source;
  const markdown = `---${newline}${lines.join("")}---${originalHeader[3]}${originalHeader[4] || newline}${inputBody}`;
  const parsed = parseProjectionMarkdown(markdown);
  return { markdown, mutation: {
    body: parsed.body,
    ...(parsed.fields.title !== undefined && { title: parsed.fields.title }),
    ...(parsed.fields.excerpt !== undefined && { subtitle: parsed.fields.excerpt }),
    ...(parsed.fields.tags !== undefined && { tags: parsed.fields.tags }),
  } };
}

export function applyVaultCollaboration(state: VaultCollaborationState, currentPackBytes: Uint8Array, updates: string[], relativePath = "Document.textpack", authoredMarkdown?: string): { state: VaultCollaborationState; bytes: Uint8Array; boardMoves: BoardIntent[]; repairedBaseline?: true } {
  if (!Number.isSafeInteger(state.epoch) || state.epoch < 1 || !Number.isSafeInteger(state.seq) || state.seq < 0 || state.seq >= Number.MAX_SAFE_INTEGER || state.revision !== hash(currentPackBytes)) fail();
  if (!Array.isArray(updates) || updates.length < 1 || updates.length > 64) fail();
  const baseline = decode(state.update, Math.ceil(MAX_VAULT_COLLABORATION_BYTES / 3) * 4);
  if (baseline.byteLength > MAX_VAULT_COLLABORATION_BYTES) fail();
  const decoded = updates.map(update => decode(update, MAX_UPDATE_CHARS));
  if (decoded.reduce((sum, bytes) => sum + bytes.byteLength, 0) > MAX_VAULT_COLLABORATION_BYTES) fail();
  const pack = openPack(currentPackBytes, relativePath, state.revision);
  const before = readDocument(pack.file);
  const doc = new Y.Doc();
  try {
    doc.getMap("document");
    Y.applyUpdate(doc, baseline);
    const previous = checkedSnapshot(doc);
    const repairedBaseline = canonicalDocument(previous) !== canonicalDocument(before);
    if (repairedBaseline && !alignSingletonSource(doc, previous, before)) fail();
    for (const update of decoded) Y.applyUpdate(doc, update);
    let snapshot = checkedSnapshot(doc);
    const boardMoves = verifyBoardIntents(doc, before, snapshot, relativePath);
    // An authored pack and its acknowledged Yjs state must share the canonical
    // tags written by writePayload. Record normalization in this same epoch so
    // clients receive it causally; never rewrite an unchanged baseline on read.
    const tags = normalizeTags(snapshot.content.tags);
    if (canonicalDocument(before) !== canonicalDocument(snapshot) && JSON.stringify(tags) !== JSON.stringify(snapshot.content.tags)) {
      doc.transact(() => {
        const values = documentTags(doc);
        if (values.length) values.delete(0, values.length);
        if (tags.length) values.insert(0, tags);
      }, "canonical-authored-tags");
      snapshot = checkedSnapshot(doc);
    }
    const changedReference = JSON.stringify(before.presentation.template) !== JSON.stringify(snapshot.presentation.template);
    if (changedReference) {
      if (!pack.file.templateJSON) fail();
      const embedded = validateTemplateDefinition(JSON.parse(pack.file.templateJSON));
      if (embedded.id !== snapshot.presentation.template.id || embedded.version !== snapshot.presentation.template.version) fail();
    }
    readTemplate(pack.file, snapshot);
    let bytes = currentPackBytes;
    if (authoredMarkdown !== undefined) {
      const documentJSON = JSON.stringify(snapshot);
      if (!coherentProjection(authoredMarkdown, documentJSON)) fail();
      if (authoredMarkdown !== pack.file.markdown || canonicalDocument(before) !== canonicalDocument(snapshot)) {
        bytes = encodePack(pack, { ...pack.file, markdown: authoredMarkdown, documentJSON });
      }
    } else if (canonicalDocument(before) !== canonicalDocument(snapshot)) {
      let payload = writePayload(pack.file, snapshot);
      const fields = snapshot.content.fields;
      if (typeof fields.sourceUrl === "string" && (fields.sourceLabel === undefined || fields.links === undefined)) {
        const projected = readDocument({ ...pack.file, ...payload, projectionJSON: null });
        if (canonicalDocument(snapshot) !== canonicalDocument(projected) && alignSingletonSource(doc, snapshot, projected)) {
          payload = writePayload(pack.file, checkedSnapshot(doc));
        }
      }
      // Keep the original template bytes and opaque authoring metadata intact.
      bytes = encodePack(pack, { ...payload, templateJSON: pack.file.templateJSON, templateAuthoringSourceJSON: pack.file.templateAuthoringSourceJSON });
    }
    return { state: { epoch: state.epoch, seq: state.seq + 1, revision: hash(bytes), update: boundedState(doc) }, bytes, boardMoves,
      ...(repairedBaseline ? { repairedBaseline: true as const } : {}) };
  } finally { doc.destroy(); }
}

/** Recover against the last authoritative binary state of the old epoch.
 * Merging Yjs first deduplicates lost acknowledgements and includes server edits
 * the offline writer never saw. This is a pure preparation step; callers must
 * authorize and commit under the normal store lock and preserve the old journal.
 * Cross exactly one boundary; skipping epochs could skip a deletion barrier.
 */
export function reconcileVaultCollaborationEpoch(retained: RetainedCollaborationEpoch,
  pendingState: string, current: VaultCollaborationState, currentBytes: Uint8Array,
  relativePath = "Document.textpack") {
  if (retained.version !== 1 || retained.deleted !== false || !Number.isSafeInteger(retained.state.epoch) ||
      retained.state.epoch < 1 || retained.state.epoch + 1 !== current.epoch || !/^[a-f0-9]{64}$/.test(retained.state.revision)) {
    throw new Error("This collaboration lifecycle cannot be recovered automatically.");
  }
  const previous = new Y.Doc(), local = new Y.Doc(), remote = new Y.Doc();
  try {
    const limit = Math.ceil(MAX_VAULT_COLLABORATION_BYTES / 3) * 4;
    const oldBytes = decode(retained.state.update, limit);
    Y.applyUpdate(previous, oldBytes);
    const base = checkedSnapshot(previous);
    Y.applyUpdate(local, oldBytes);
    Y.applyUpdate(local, decode(pendingState, limit));
    const recovered = checkedSnapshot(local);
    // Also attest the current binary state against its actual TextPack bytes.
    applyVaultCollaboration(current, currentBytes, ["AAA="], relativePath);
    Y.applyUpdate(remote, decode(current.update, limit));
    const authoritative = checkedSnapshot(remote);
    let boardMoves: BoardIntent[];
    try { boardMoves = verifyBoardIntents(local, authoritative, recovered, relativePath, true); }
    catch (error) {
      if (error instanceof BoardStatusChangedError) return { status: "conflict" as const, paths: ["content.fields"] };
      throw error;
    }
    const merged = reconcileDocumentSnapshots(base, recovered, authoritative, { concurrentInsertions: "remote-first" });
    if (merged.status === "conflict") return { status: "conflict" as const, paths: merged.paths };
    const vector = Y.encodeStateVector(remote);
    applyDocumentSnapshot(remote, merged.document, "retained-epoch-recovery");
    const update = Buffer.from(Y.encodeStateAsUpdate(remote, vector)).toString("base64");
    const result = applyVaultCollaboration(current, currentBytes, [update], relativePath);
    return { status: "merged" as const, ...result, boardMoves };
  } finally { previous.destroy(); local.destroy(); remote.destroy(); }
}
