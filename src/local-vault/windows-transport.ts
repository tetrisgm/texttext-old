import { folderForItem } from "./folders";
import { isLocalHandoffCapability } from "./local-handoff-capability";
import { extractFolderViewMetadata, FolderViewMetadataCache } from "./folder-view-metadata";
import { VaultError, type VaultFile, type VaultListing, type VaultTransport } from "./bridge";
import { createWebVaultTransport } from "./web-transport";
import { encodePack, openPack, type OpenPack } from "./pack";
import { readDocument } from "./model";
import { executeWindowsAgentTool, executeWindowsFolderAgentTool } from "./windows-agent-tools";

type NativeView = { postMessage(value: unknown): void; addEventListener(type: "message", listener: (event: MessageEvent) => void): void; removeEventListener(type: "message", listener: (event: MessageEvent) => void): void };
type Status = { localHandoffVersion?: number; accountId?: string; root: string; workspaceId: string; name: string; connected: boolean; available: boolean };
type Entry = { itemId: string; relativePath: string; revision: string; canEditContent?: boolean };
type Manifest = { fullAccess?: boolean; canCreateContent?: boolean; writableFolders?: string[]; root: string; name: string; items: Entry[]; folders?: string[]; revision: string };
type Read = { path: string; hash: string; data: string };
type Pending = { resolve(value: unknown): void; reject(reason: unknown): void; dispose(): void };
const documentElementCanvas = (width: number, height: number) => { const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height; return canvas; };
const bytes = (data: string) => Uint8Array.from(atob(data), c => c.charCodeAt(0));
const base64 = (data: Uint8Array) => {
  let value = "";
  for (let offset = 0; offset < data.length; offset += 8192) value += String.fromCharCode(...data.subarray(offset, offset + 8192));
  return btoa(value);
};

export function createNativeRPC(view: NativeView) {
  const pending = new Map<string, Pending>();
  const receive = (event: MessageEvent) => {
    const value = event.data;
    if (!value || typeof value !== "object") return;
    if (typeof value.event === "string" && value.event.startsWith("texttext:")) {
      window.dispatchEvent(new CustomEvent(value.event, { detail: value.detail })); return;
    }
    const entry = pending.get(value.id);
    if (!entry) return;
    pending.delete(value.id); entry.dispose();
    if (value.error) entry.reject(new VaultError(value.error.message, value.error.code));
    else entry.resolve(value.result);
  };
  view.addEventListener("message", receive);
  const request = <T>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException("Request cancelled", "AbortError")); return; }
    const id = crypto.randomUUID();
    const abort = () => {
      const entry = pending.get(id); if (!entry) return;
      pending.delete(id); entry.dispose();
      view.postMessage({ id: crypto.randomUUID(), method: "native.cancel", params: { requestId: id } });
      reject(new DOMException("Request cancelled", "AbortError"));
    };
    const timer = setTimeout(abort, 120_000);
    pending.set(id, { resolve: value => resolve(value as T), reject, dispose: () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); } });
    signal?.addEventListener("abort", abort, { once: true });
    try { view.postMessage({ id, method, params }); } catch (error) { const entry = pending.get(id); pending.delete(id); entry?.dispose(); reject(error); }
  });
  return { request, destroy() { view.removeEventListener("message", receive); for (const entry of pending.values()) { entry.dispose(); entry.reject(new Error("Workspace closed")); } pending.clear(); } };
}

export async function createWindowsVaultTransport(view: NativeView) {
  const rpc = createNativeRPC(view);
  let status: Status;
  try {
    status = await rpc.request<Status>("native.status");
    if (!status.available || !status.workspaceId) throw new Error("Sign in to open your workspace.");
  } catch (error) {
    try { await rpc.request("files.startupFailed"); }
    catch (releaseError) { throw new AggregateError([error, releaseError], "Workspace initialization failed and sync could not start. Reopen the workspace."); }
    finally { rpc.destroy(); }
    throw error;
  }
  let startupSent = false, startupFailed = false, retired = false;
  const startupComplete = () => {
    if (startupSent || retired) return;
    startupSent = true;
    void rpc.request("files.startupComplete", { root: status.root, workspaceId: status.workspaceId }).catch(() => {
      if (!retired) { startupFailed = true; window.dispatchEvent(new Event("texttext:initial-view-failed")); }
    });
  };
  const base = `/api/vault/${encodeURIComponent(status.workspaceId)}/items`;
  const folderMetadataCache = new FolderViewMetadataCache();
  const list = () => rpc.request<Manifest>("files.list");
  const recoveryScope = { workspaceRoot: status.root, workspaceId: status.workspaceId, accountId: status.accountId ?? null };
  const read = async (itemId: string, signal?: AbortSignal): Promise<OpenPack> => {
    const result = await rpc.request<Read>("files.read", { itemId }, signal);
    return openPack(bytes(result.data), result.path, result.hash, itemId);
  };
  let searchCacheBytes = 0;
  const searchCache = new Map<string, { revision: string; title: string; body: string }>();
  const metadata = async (itemId: string, kind: string, signal?: AbortSignal) => {
    const pack = await read(itemId, signal), file = pack.file, document = readDocument(file);
    const preview = { title: document.content.title, subtitle: String(document.content.fields.subtitle ?? ""), body: document.content.body, sourceUrl: String(document.content.fields.sourceUrl ?? "") };
    if (kind === "template") return { path: file.path, hash: file.hash, templateJSON: file.templateJSON, templateAuthoringSourceJSON: file.templateAuthoringSourceJSON, preview };
    const images: { data: string; contentType: string }[] = [];
    for (const asset of (file.assets ?? []).filter(asset => asset.contentType.startsWith("image/")).slice(0, 8)) {
      try {
        const bitmap = await createImageBitmap(new Blob([bytes(asset.data)], { type: asset.contentType }));
        try {
          const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
          const canvas = documentElementCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
          canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          images.push({ data: canvas.toDataURL("image/jpeg", 0.8).split(",")[1], contentType: "image/jpeg" });
        } finally { bitmap.close(); }
      } catch { /* Unsupported media does not prevent reading the document. */ }
    }
    return { title: document.content.title, excerpt: document.content.body.slice(0, 1500), cardBody: document.content.body, document, templateJSON: file.templateJSON, sourceURL: preview.sourceUrl, image: images[0], images };
  };
  const nativeFetch: typeof fetch = async (input, init) => {
    const request = new Request(new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "https://texttext.local"), init);
    const url = new URL(request.url), method = request.method, signal = request.signal;
    try {
      if (url.pathname === base) {
        const manifest = await list();
        const folder = url.searchParams.get("folderViews");
        if (folder !== null) {
          const result = [];
          for (const item of manifest.items.filter(item => item.relativePath.split("/").slice(0, -1).join("/") === folder)) {
            let metadata = folderMetadataCache.get(item.relativePath, item.revision);
            if (metadata === undefined) {
              const value = await rpc.request<Read>("files.read", { itemId: item.itemId }, signal);
              if (value.path !== item.relativePath) throw new Error("The folder changed. Try again.");
              metadata = extractFolderViewMetadata(bytes(value.data), value.path, value.hash);
              folderMetadataCache.put(value.path, value.hash, metadata);
            }
            if (metadata) {
              result.push(metadata);
              if (result.length > 16 || result.reduce((total, file) => total + (file.documentJSON?.length ?? 0) + (file.templateJSON?.length ?? 0), 0) > 2 * 1024 * 1024) throw new Error("Folder view response exceeds limits");
            }
          }
          return Response.json({ files: result });
        }
        if (url.searchParams.has("keptFeedEntries") || url.searchParams.has("readFeedEntries")) {
          // Feed-specific filtering remains the canonical server operation.
        } else return Response.json(manifest);
      }
      const suffix = url.pathname.startsWith(base + "/") ? url.pathname.slice(base.length + 1) : null;
      if (suffix && !suffix.includes("/")) {
        const itemId = decodeURIComponent(suffix);
        if (method === "GET" && url.searchParams.has("metadata")) return Response.json(await metadata(itemId, url.searchParams.get("metadata")!, signal));
        if (method === "GET" || method === "HEAD") {
          const result = await rpc.request<Read>("files.read", { itemId }, signal);
          return new Response(method === "HEAD" ? null : bytes(result.data), { status: method === "HEAD" ? 204 : 200,
            headers: { ETag: `"${result.hash}"`, "X-TextText-Path": encodeURIComponent(result.path), "Content-Type": "application/zip" } });
        }
        const expectedHash = request.headers.get("If-Match")?.replace(/^"|"$/g, "") ?? null;
        if (method === "PUT") {
          const path = decodeURIComponent(request.headers.get("X-TextText-Path") ?? "");
          const result = await rpc.request<{ path: string; hash: string }>("files.write", { itemId, path, expectedHash,
            operationId: request.headers.get("X-TextText-Operation-Id"), data: base64(new Uint8Array(await request.arrayBuffer())) }, signal);
          return Response.json({ status: "written", revision: result.hash, relativePath: result.path });
        }
        if (method === "PATCH") {
          const body = await request.json();
          const result = await rpc.request<{ path: string; hash: string }>("files.rename", { itemId, path: body.relativePath, expectedHash }, signal);
          return Response.json({ status: "moved", revision: result.hash, relativePath: result.path });
        }
        if (method === "DELETE") { await rpc.request("files.delete", { itemId, expectedHash }, signal); return Response.json({ status: "deleted" }); }
      }
      const body = ["GET", "HEAD"].includes(method) ? undefined : base64(new Uint8Array(await request.arrayBuffer()));
      const result = await rpc.request<{ status: number; headers: Record<string, string>; body: string }>("native.http", { path: url.pathname + url.search, method, headers: Object.fromEntries(request.headers), ...(body === undefined ? {} : { body }) }, signal);
      return new Response([204, 205, 304].includes(result.status) ? null : bytes(result.body), { status: result.status, headers: result.headers });
    } catch (error) {
      if (error instanceof VaultError && ["conflict", "CONFLICT", "not_found"].includes(error.code ?? "")) return Response.json({ status: "conflict", error: error.message }, { status: error.code === "not_found" ? 404 : 409 });
      throw error;
    }
  };
  const shared = createWebVaultTransport(status.workspaceId, status.name, nativeFetch, async (path, data, params, signal) => {
    const saved = await rpc.request<{ itemId: string }>("files.creationWrite", {
      path, data: base64(data), creationOperationId: params.creationOperationId,
      creationIntent: params.creationIntent, creationScope: params.creationScope,
    }, signal);
    return (await read(saved.itemId, signal)).file;
  }, status.accountId);
  const transport: VaultTransport = async (method, params, signal) => {
    if (method === "creationResume") {
      const saved = await rpc.request<{ itemId: string } | null>("files.creationResume", params, signal);
      if (!saved) return null;
      await shared.refresh();
      return (await read(saved.itemId, signal)).file;
    }
    if (method === "workspacesList" || method === "workspaceOpen") return rpc.request(`native.${method}`, params, signal);
    if (method.startsWith("agent")) return rpc.request(method, params, signal);
    if (method === "connection") {
      if (startupFailed) throw new Error("Initial sync could not start. Reopen the workspace to retry.");
      return { ...await rpc.request<Status>("native.status", {}, signal), ...await rpc.request<Record<string, unknown>>("files.connection", {}, signal) };
    }
    if (method === "trashReconcile") return rpc.request("files.restoreReconcile", params, signal);
    if (method === "recoveryList") {
      const pathCollisions = await rpc.request<unknown[]>("files.pathCollisionList", recoveryScope, signal);
      if (!Array.isArray(pathCollisions) || pathCollisions.length > 100) throw new Error("The path collision list could not be verified. Reopen Recovery.");
      const saved = await rpc.request<{entries: unknown[]; truncated: boolean}>("files.savedFileMoveList", { ...(typeof params.path === "string" ? {path:params.path} : {}), ...recoveryScope }, signal);
      if (!saved || !Array.isArray(saved.entries) || saved.entries.length > 100 || typeof saved.truncated !== "boolean") throw new Error("The saved file move list could not be verified. Reopen Recovery.");
      const savedMoves = {savedFileMoves:saved.entries,savedFileMovesTruncated:saved.truncated};
      const folderSyncMoves = await rpc.request<unknown[]>("files.folderSyncMoveList", recoveryScope, signal);
      if (folderSyncMoves.length) return {entries: [], truncated: false, replacements: [], assets: [], assetsTruncated: false, folderSyncMoves, pathCollisions, ...savedMoves,
        warning: "A saved folder change needs review. Inspect its local paths and server result before continuing."};
      const folderRenames = await rpc.request<{ resolved: boolean }[]>("files.folderRenameList", recoveryScope, signal);
      if (folderRenames.some(entry => !entry.resolved)) return { entries: [], truncated: false, replacements: [], assets: [], assetsTruncated: false, folderRenames, pathCollisions, ...savedMoves,
        warning: "A folder name change needs review. Inspect the current folder paths before continuing." };
      const replacements = await rpc.request<unknown[]>("files.replacementList", recoveryScope, signal);
      const assets = await rpc.request<{ assets: unknown[]; assetsTruncated: boolean }>("files.recoveryAssets", recoveryScope, signal);
      try {
        const page = await shared.request(method, params, signal) as Record<string, unknown>;
        return { ...page, replacements, ...assets, folderRenames, pathCollisions, ...savedMoves };
      } catch (error) {
        if (signal?.aborted || (replacements.length === 0 && assets.assets.length === 0 && folderRenames.length === 0 && pathCollisions.length === 0 && saved.entries.length === 0 && !saved.truncated)) throw error;
        return { entries: [], truncated: false, replacements, ...assets, folderRenames, pathCollisions, ...savedMoves, warning: "Saved server versions are unavailable. Local recovery is still available." };
      }
    }
    if (method === "pathCollisionInspect") return rpc.request("files.pathCollisionInspect", { ...params, ...recoveryScope }, signal);
    if (method === "pathCollisionKeepBoth") return rpc.request("files.pathCollisionKeepBoth", { ...params, ...recoveryScope }, signal);
    if (method === "replacementRead") {
      const result = await rpc.request<(Read & { itemId: string; opaque?: boolean; parseError?: string }) | { absent: true; path: string; hash: null; data: null }>("files.replacementRead", { ...params, ...recoveryScope }, signal);
      if ("absent" in result && result.absent === true && (params.version === "current" || params.version === "displaced" || params.version === "source") &&
        typeof result.path === "string" && result.hash === null && result.data === null) return result;
      if ("absent" in result) throw new Error("Invalid local recovery response.");
      if (result.opaque) return { opaque: true, path: result.path, hash: result.hash, data: result.data, parseError: result.parseError };
      const pack = await openPack(bytes(result.data), result.path, result.hash, result.itemId);
      return { ...pack.file, data: result.data };
    }
    if (["savedFileMoveRead", "retrySavedFileMove", "keepSavedFileMoveNames"].includes(method)) return rpc.request(`files.${method}`, { ...params, ...recoveryScope }, signal);
    if (method === "folderSyncMoveRead") return rpc.request("files.folderSyncMoveRead", { ...params, ...recoveryScope }, signal);
    if (method === "resolveFolderSyncMove") return rpc.request("files.resolveFolderSyncMove", { ...params, ...recoveryScope }, signal);
    if (method === "folderRenameRead") return rpc.request("files.folderRenameRead", { ...params, ...recoveryScope }, signal);
    if (method === "resolveFolderRename") return rpc.request("files.resolveFolderRename", { ...params, ...recoveryScope }, signal);
    if (method === "resolveMove") return rpc.request("files.resolveMove", { ...params, ...recoveryScope }, signal);
    if (method === "resolveReplacement") return rpc.request("files.resolveReplacement", { ...params, ...recoveryScope }, signal);
    if (method === "cancelUncapturedDeletion") return rpc.request("files.cancelUncapturedDeletion", { ...params, ...recoveryScope }, signal);
    if (method === "recoveryAssetRead") return rpc.request("files.recoveryAssetRead", { ...params, ...recoveryScope }, signal);
    if (method === "recovery") return rpc.request("native.recovery", {}, signal);
    if (["settings", "signOut", "openWeb", "openFolder"].includes(method)) return rpc.request(`native.${method}`, params, signal);
    if (method === "list" || method === "open") {
      const value = await shared.request("list", params, signal) as VaultListing;
      return { ...value, root: status.root };
    }
    if (method === "keptFeedEntries" || method === "readFeedEntries") {
      const history = method === "readFeedEntries";
      const candidates = (await list()).items.filter(item => item.relativePath.startsWith(history ? "Feeds/History/" : "Bookmarks/"));
      if (candidates.length > 2048) throw new Error("Too many saved stories to read at once.");
      const records = new Map<string, Record<string, string>>();
      let inspected = 0;
      for (const item of candidates) {
        const file = await rpc.request<VaultFile>("files.text", { itemId: item.itemId }, signal);
        inspected += (file.documentJSON?.length ?? 0) * 2;
        if (inspected > 64 * 1024 * 1024) throw new Error("Saved story metadata exceeds the read limit.");
        const document = readDocument(file), fields = document.content.fields;
        const hash = fields.feedEntryHash;
        if (fields[history ? "texttextFeedHistoryEntry" : "texttextFeedEntry"] !== "v1" || typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) continue;
        const text = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";
        const date = history ? fields.viewedAt ?? fields.readAt : fields.keptAt;
        if (history && (typeof date !== "string" || !date)) continue;
        const dateKey = history ? "viewedAt" : "keptAt";
        const entry: Record<string, string> = { hash, path: file.path, title: text(document.content.title, 300), source: text(fields.feedTitle, 160), [dateKey]: text(date, 32) };
        if (history) entry.revision = file.hash;
        const readAt = fields[history ? "readAt" : "texttextBookmarkReadAt"];
        if (typeof readAt === "string" && readAt) entry.readAt = text(readAt, 32);
        if (typeof fields.feedTopic === "string" && fields.feedTopic.trim()) entry.topic = fields.feedTopic.trim().slice(0, 100);
        const progress = fields.texttextFeedReadingProgress;
        if (typeof progress === "number" && Number.isInteger(progress) && progress >= 0 && progress <= 100) entry.progress = String(progress);
        if (!records.has(hash) || entry[dateKey] > records.get(hash)![dateKey]) records.set(hash, entry);
      }
      const dateKey = history ? "viewedAt" : "keptAt";
      const entries = [...records.values()].sort((a, b) => a[dateKey] === b[dateKey] ? a.path.localeCompare(b.path) : a[dateKey] > b[dateKey] ? -1 : 1);
      return { hashes: [...records.keys()].sort(), entries };
    }
    if (method === "search") {
      const query = String(params.query ?? "").trim().toLocaleLowerCase();
      if (query.length > 500) throw new Error("Enter a shorter search.");
      const matches = []; let skippedCount = 0;
      for (const item of query ? (await list()).items : []) {
        if (signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
        if (typeof params.folder === "string" && folderForItem(item.relativePath) !== params.folder) continue;
        try {
          let cached = searchCache.get(item.itemId);
          if (!cached || cached.revision !== item.revision) {
            const document = readDocument(await rpc.request<VaultFile>("files.text", { itemId: item.itemId }, signal));
            cached = { revision: item.revision, title: document.content.title, body: document.content.body };
            const previous = searchCache.get(item.itemId);
            if (previous) searchCacheBytes -= (previous.title.length + previous.body.length) * 2;
            searchCache.set(item.itemId, cached);
            searchCacheBytes += (cached.title.length + cached.body.length) * 2;
            while (searchCache.size > 4096 || searchCacheBytes > 16 * 1024 * 1024) {
              const oldest = searchCache.keys().next().value!;
              const removed = searchCache.get(oldest)!;
              searchCacheBytes -= (removed.title.length + removed.body.length) * 2;
              searchCache.delete(oldest);
            }
          }
          const { title, body } = cached;
          if (`${title}\n${body}\n${item.relativePath}`.toLocaleLowerCase().includes(query)) matches.push({ path: item.relativePath, itemId: item.itemId, title, snippet: body.slice(0, 240) });
        } catch (error) { if (signal?.aborted) throw error; skippedCount++; }
        if (matches.length >= 100) return { items: matches, truncated: true, skippedCount };
      }
      return { items: matches, truncated: false, skippedCount };
    }
    if (method === "collaborationConfig") {
      try {
      const config = await shared.request(method, params, signal) as { itemId: string };
      const readiness = await rpc.request<{ ready: boolean }>("files.ready", { itemId: config.itemId }, signal);
      if (!readiness.ready) return null;
      const { localHandoff: _remoteCapability, ...remoteConfig } = config as typeof config & { localHandoff?: unknown };
      const localHandoff = status.localHandoffVersion === 1 ? await rpc.request<unknown>("collaboration.localHandoffConfig", {}, signal) : null;
      return { ...remoteConfig, namespace: "https://texttext.app", localFiles: true,
        ...(isLocalHandoffCapability(localHandoff) ? { localHandoff } : {}) };
      } catch (error) { startupComplete(); throw error; }
    }
    if (method === "collaborationCheckpoint") {
      const pack = await read(String(params.itemId), signal);
      if (pack.file.hash !== params.hash) throw new VaultError("This file changed outside the editor.", "local_changed");
      const journal = JSON.parse(String(params.journal)) as { presentation?: { templateJSON: string | null; templateAuthoringSourceJSON: string | null } };
      const data = base64(encodePack(pack, { ...pack.file, ...journal.presentation, markdown: String(params.markdown), documentJSON: String(params.documentJSON) }));
      return rpc.request("collaboration.checkpoint", { ...params, data }, signal);
    }
    if (["collaborationOpen", "collaborationClose", "collaborationRecover"].includes(method)) return rpc.request(`collaboration.${method.slice("collaboration".length).toLowerCase()}`, params, signal);
    // Prefetch reads use remote revisions. A local unsent edit must never be replaced by cached server bytes.
    if (method === "read") return shared.request(method, { ...params, prefetchCollaboration: false }, signal);
    return shared.request(method, params, signal);
  };
  // Manifest hashes invalidate changed entries individually. Unrelated edits must not flush the whole index.
  const changed = () => { void shared.refresh().catch(() => {}); };
  const agentTools = new Map<string, AbortController>();
  const agentTool = (event: Event) => {
    const value = (event as CustomEvent).detail;
    if (!value || typeof value.requestId !== "string" || typeof value.selectedPath !== "string") return;
    const controller = new AbortController(); agentTools.set(value.requestId, controller);
    void (value.folderScope === true ? executeWindowsFolderAgentTool(transport, value.selectedPath, value.tool, value.arguments, controller.signal, value.operationId ?? "") : executeWindowsAgentTool(transport, value.selectedPath, value.tool, value.arguments, controller.signal))
      .then(result => rpc.request("agentToolResult", { requestId: value.requestId, result }))
      .catch(error => rpc.request("agentToolResult", { requestId: value.requestId, error: error instanceof Error ? error.message : "Tool failed" }).catch(() => {}))
      .finally(() => agentTools.delete(value.requestId));
  };
  const agentCancel = (event: Event) => { agentTools.get((event as CustomEvent).detail?.requestId)?.abort(); };
  window.addEventListener("texttext:windows-agent-tool", agentTool);
  window.addEventListener("texttext:windows-agent-cancel", agentCancel);
  window.addEventListener("texttext:vault-changed", changed);
  window.addEventListener("texttext:vault-sync-status", changed);
  window.addEventListener("texttext:initial-view-terminal", startupComplete);
  window.addEventListener("error", startupComplete);
  return { request: transport, destroy() { retired = true; window.removeEventListener("texttext:initial-view-terminal", startupComplete); window.removeEventListener("error", startupComplete); window.removeEventListener("texttext:windows-agent-tool", agentTool); window.removeEventListener("texttext:windows-agent-cancel", agentCancel); for (const controller of agentTools.values()) controller.abort(); agentTools.clear(); window.removeEventListener("texttext:vault-changed", changed); window.removeEventListener("texttext:vault-sync-status", changed); folderMetadataCache.clear(); shared.destroy(); rpc.destroy(); } };
}
