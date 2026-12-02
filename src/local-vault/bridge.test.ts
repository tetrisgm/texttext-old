import { afterEach, expect, it, vi } from "vitest";
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
it("a captured web requester stays with its original account transport", async () => {
  vi.resetModules(); vi.stubGlobal("window", new EventTarget());
  const { captureVaultRequest, setVaultTransport } = await import("./bridge");
  const a = vi.fn(async () => "account-a"), b = vi.fn(async () => "account-b");
  const releaseA = setVaultTransport(a), captured = captureVaultRequest();
  const releaseB = setVaultTransport(b); releaseA();
  expect(await captured("collaborationPush", { operationId: "a-op" })).toBe("account-a");
  expect(b).not.toHaveBeenCalled();
  const abort = new AbortController(); abort.abort();
  await expect(captured("collaborationPush", {}, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(a).toHaveBeenCalledTimes(1); releaseB();
});
it.each(["collaborationRead", "workspaceAccess", "collaborationPendingReplay"])("cancels a native %s request and ignores its late reply", async method => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const abort = new AbortController();
  const pending = vaultRequest(method, method === "collaborationRead" ? { itemId: "item-1", waitMs: 25000 } : {}, abort.signal);
  const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  abort.abort(); await rejected;
  expect(sent.map(value => value.method)).toEqual([method, "collaborationCancel"]);
  expect(sent[1].params.requestId).toBe(sent[0].id);
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", { detail: { id: sent[0].id, result: { update: "late" } } }));
  expect(vi.getTimerCount()).toBe(0);
});
it("ignores a late native search reply after its query is cancelled", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const abort = new AbortController();
  const pending = vaultRequest("search", { query: "old query" }, abort.signal);
  const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  abort.abort(); await rejected;
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", { detail: { id: sent[0].id, result: { items: [{ path: "stale" }] } } }));
  expect(sent.map(value => value.method)).toEqual(["search"]);
  expect(vi.getTimerCount()).toBe(0);
});
it("passes cancellation to web requests without adding native pending timers", async () => {
  vi.resetModules(); vi.useFakeTimers(); vi.stubGlobal("window", new EventTarget());
  const { vaultRequest, setVaultTransport } = await import("./bridge");
  const abort = new AbortController();
  const request = vi.fn(async () => ({ ok: true }));
  const release = setVaultTransport(request);
  expect(await vaultRequest("collaborationRead", { itemId: "item" }, abort.signal)).toEqual({ ok: true });
  expect(request).toHaveBeenCalledWith("collaborationRead", { itemId: "item" }, abort.signal);
  expect(vi.getTimerCount()).toBe(0); release();
});

it("starts an import timeout only after the user finishes the native picker", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const pending = vaultRequest("import", { folder: "Notes" });

  expect(vi.getTimerCount()).toBe(1);
  surface.dispatchEvent(new CustomEvent("texttext:vault-picker-open", { detail: { id: sent[0].id } }));
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(121_000);
  expect(vi.getTimerCount()).toBe(0);
  surface.dispatchEvent(new CustomEvent("texttext:vault-operation-start", { detail: { id: sent[0].id } }));
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(119_000);
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", {
    detail: { id: sent[0].id, result: { file: { path: "Notes/Imported.textpack" } } },
  }));
  await expect(pending).resolves.toEqual({ file: { path: "Notes/Imported.textpack" } });
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves native import-picker cancellation after an arbitrarily long wait", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const pending = vaultRequest("import", { folder: "Notes" });

  surface.dispatchEvent(new CustomEvent("texttext:vault-picker-open", { detail: { id: sent[0].id } }));
  await vi.advanceTimersByTimeAsync(10 * 60 * 60 * 1000);
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", { detail: { id: sent[0].id, result: {} } }));
  await expect(pending).resolves.toEqual({});
  expect(vi.getTimerCount()).toBe(0);
});

it("starts the open-folder operation timeout after the native folder picker returns", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const pending = vaultRequest("open");

  surface.dispatchEvent(new CustomEvent("texttext:vault-picker-open", { detail: { id: sent[0].id } }));
  await vi.advanceTimersByTimeAsync(121_000);
  expect(vi.getTimerCount()).toBe(0);
  surface.dispatchEvent(new CustomEvent("texttext:vault-operation-start", { detail: { id: sent[0].id } }));
  expect(vi.getTimerCount()).toBe(1);
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", {
    detail: { id: sent[0].id, result: { root: "/tmp/selected", items: [] } },
  }));
  await expect(pending).resolves.toEqual({ root: "/tmp/selected", items: [] });
  expect(vi.getTimerCount()).toBe(0);
});

it("reports native import errors after picker selection and retains the operation timeout", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const pending = vaultRequest("import", { folder: "Notes" });
  const rejected = expect(pending).rejects.toMatchObject({ message: "The selected file is not a valid TextPack." });

  surface.dispatchEvent(new CustomEvent("texttext:vault-picker-open", { detail: { id: sent[0].id } }));
  await vi.advanceTimersByTimeAsync(121_000);
  surface.dispatchEvent(new CustomEvent("texttext:vault-operation-start", { detail: { id: sent[0].id } }));
  expect(vi.getTimerCount()).toBe(1);
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", {
    detail: { id: sent[0].id, error: { code: "file-error", message: "The selected file is not a valid TextPack." } },
  }));
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
});

it("times out a selected import only after 120 seconds of native work", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const pending = vaultRequest("import", { folder: "Notes" });
  const rejected = expect(pending).rejects.toThrow("The file operation did not finish. Your text is still in the editor.");

  surface.dispatchEvent(new CustomEvent("texttext:vault-picker-open", { detail: { id: sent[0].id } }));
  await vi.advanceTimersByTimeAsync(121_000);
  surface.dispatchEvent(new CustomEvent("texttext:vault-operation-start", { detail: { id: sent[0].id } }));
  await vi.advanceTimersByTimeAsync(119_999);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the regular timeout on bridge calls that do not open a native picker", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const pending = vaultRequest("read", { path: "Notes/Existing.textpack" });
  const rejected = expect(pending).rejects.toThrow("The file operation did not finish. Your text is still in the editor.");

  await vi.advanceTimersByTimeAsync(120_000);
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
});

it("retains native recovery codes and HTTP status without leaking request timers", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const sent: { id: string }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: { id: string }) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest } = await import("./bridge");
  const pending = vaultRequest("collaborationPush", { itemId: "item", recoveryUpdate: "AQ==" });
  const rejected = expect(pending).rejects.toMatchObject({ code: "recovery_lifecycle", status: 409 });
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", { detail: { id: sent[0].id, error: { code: "recovery_lifecycle", status: 409, message: "Saved edits need review" } } }));
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
});
it("carries the native session's new path on a local_changed refusal", async () => {
  vi.resetModules();
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest, VaultError } = await import("./bridge");
  const pending = vaultRequest("collaborationCheckpoint", { itemId: "item-1", path: "Notes/Note.textpack" });
  const rejected = expect(pending).rejects.toSatisfy((error: unknown) =>
    error instanceof VaultError && error.code === "local_changed" && error.path === "Notes/Renamed.textpack" && !("status" in error));
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", {
    detail: { id: sent[0].id, error: { code: "local_changed", message: "The file changed outside shared editing.", path: "Notes/Renamed.textpack" } },
  }));
  await rejected;
  // A reply without a path, or with a non-string path, leaves it undefined.
  const plain = vaultRequest("collaborationCheckpoint", { itemId: "item-1", path: "Notes/Note.textpack" });
  const plainRejected = expect(plain).rejects.toSatisfy((error: unknown) => error instanceof VaultError && error.path === undefined);
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", { detail: { id: sent[1].id, error: { code: "local_changed", message: "changed", path: 7 } } }));
  await plainRejected;
});

it("carries only allowlisted native checkpoint failure classification on checkpoint replies", async () => {
  vi.resetModules();
  const sent: { id: string; method: string }[] = [];
  const surface = Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage: (body: typeof sent[number]) => sent.push(body) } } } });
  vi.stubGlobal("window", surface);
  const { vaultRequest, VaultError } = await import("./bridge");
  for (const [method, kind, expected] of [
    ["collaborationCheckpoint", "shared-generation", "shared-generation"],
    ["collaborationCheckpoint", "unknown", "unknown"],
    ["collaborationCheckpoint", "future-private-path", undefined],
    ["collaborationCheckpoint", "shared-generation\n", undefined],
    ["collaborationCheckpoint", { rawDomain: "private" }, undefined],
    ["collaborationCheckpoint", undefined, undefined],
    ["collaborationPush", "shared-generation", undefined],
    ["read", "filesystem-permission", undefined],
  ] as const) {
    const request = vaultRequest(method, {});
    const rejected = expect(request).rejects.toSatisfy((error: unknown) => error instanceof VaultError && error.code === "503" && error.checkpointFailureKind === expected && !("rawDomain" in error));
    surface.dispatchEvent(new CustomEvent("texttext:vault-reply", {detail: {id: sent.at(-1)!.id, error: {code:"503", message:"Details withheld.", checkpointFailureKind:kind, rawDomain:"private"}}}));
    await rejected;
  }
  let invoked = false;
  const request = vaultRequest("collaborationCheckpoint", {});
  const rejected = expect(request).rejects.toSatisfy((error: unknown) => error instanceof VaultError && error.checkpointFailureKind === undefined);
  const error = Object.defineProperty({code:"503",message:"Details withheld."},"checkpointFailureKind",{get(){invoked=true;throw Error("private");}});
  surface.dispatchEvent(new CustomEvent("texttext:vault-reply", {detail:{id:sent.at(-1)!.id,error}}));
  await rejected; expect(invoked).toBe(false);
});
it("sends the selected canonical identity with native file-action context", async () => {
  vi.resetModules();
  const postMessage = vi.fn();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { webkit: { messageHandlers: { localVault: { postMessage } } } }));
  const { setNativeFinderSelection } = await import("./bridge");
  setNativeFinderSelection("Notes/One.textpack", "/Fixture", "canonical-id");
  expect(postMessage.mock.calls[0][0]).toMatchObject({ method: "finderSelection", params: { path: "Notes/One.textpack", workspaceRoot: "/Fixture", itemId: "canonical-id" } });
  setNativeFinderSelection(null, null);
  expect(postMessage.mock.calls[1][0].params).toEqual({ path: null, workspaceRoot: null, itemId: null });
});
