import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { compileItemTypeBlueprint, ITEM_TYPE_STARTERS } from "@/lib/presentation/item-type-blueprint";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { mutateVaultDocument, readVaultDecisionHistory, writeVaultTextpack } from "@/lib/vault/server-store";

const review = compileItemTypeBlueprint(
  ITEM_TYPE_STARTERS.find(starter => starter.id === "decision-review")!.blueprint,
  { id: "custom.decision-review" },
);
const builtin = requireBuiltinTemplate("texttext.decision");
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "texttext-decision-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const location = () => ({ root, workspaceId: "workspace" });
const authorized: (id: string, path: string) => Promise<boolean> = async () => true;
async function create(id: string, template = builtin, options: { folder?: string; status?: string; next?: string } = {}) {
  const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
  document.content.title = id;
  document.content.body = id + " reason stays in its own record.";
  document.content.fields = {
    status: options.status ?? (template.id === builtin.id ? "accepted" : "adopted"),
    ...(options.next && { supersededBy: options.next }),
  };
  return writeVaultTextpack({
    ...location(), itemId: id, operationId: "create-" + id, relativePath: (options.folder ?? "Projects/Notebook") + "/" + id + ".textpack",
    baseRevision: null, bytes: buildTextpack(id, { document, template, markdown: "---\ntextTextId: " + id + "\n---\n\n" + document.content.body }),
  });
}
function link(itemId: string, itemRevision: string, replacementId: string, operationId = "supersede", allowed = authorized) {
  return mutateVaultDocument({
    ...location(), itemId, expectedRevision: itemRevision, operationId, mutation: {},
    audit: { actorUserId: "owner", actorType: "external_agent" }, onReceipt: async () => {},
    decisionReplacement: { itemId: replacementId, allowed },
  });
}
const history = (itemId: string, allowed = authorized, mayWrite = false) =>
  readVaultDecisionHistory({ ...location(), itemId, allowed, mayWrite });

it("uses the stable same-notebook identities and resolves links starting from the replacement", async () => {
  const old = await create("earlier", review);
  await create("replacement", review);
  expect((await history("replacement", authorized, true))?.candidates).toEqual([
    expect.objectContaining({ id: "earlier", hash: old.revision }),
  ]);
  const saved = await link("earlier", old.revision!, "replacement");
  expect(await link("earlier", old.revision!, "replacement")).toEqual(saved);
  expect(await history("earlier")).toMatchObject({ next: { id: "replacement" }, current: { id: "replacement" }, previous: [] });
  expect(await history("replacement")).toMatchObject({ next: null, current: { id: "replacement" }, previous: [{ id: "earlier" }] });
  const scoped = vi.fn(async (id: string) => id !== "earlier");
  expect(await history("replacement", scoped)).toMatchObject({ previous: [], next: null });
  await expect(link("earlier", old.revision!, "replacement", "supersede", scoped)).rejects.toThrow();
});

it("fences stale, missing, wrong, conflicting and cyclic links", async () => {
  const old = await create("old");
  const next = await create("next");
  await create("elsewhere", builtin, { folder: "Projects/Different" });
  await create("proposed", builtin, { status: "proposed" });
  await create("status-only", builtin, { status: "superseded" });
  for (const target of ["old", "missing", "elsewhere", "proposed"]) {
    await expect(link("old", old.revision!, target, target)).rejects.toThrow();
  }
  await expect(link("old", "f".repeat(64), "next", "stale")).rejects.toThrow(/changed/);
  const result = await link("old", old.revision!, "next");
  await expect(link("next", next.revision!, "old", "cycle")).rejects.toThrow();
  await expect(link("old", result.revision!, "status-only", "branch")).rejects.toThrow();
  expect(await history("status-only")).toMatchObject({ next: null, current: null });
  const last = await create("current");
  await link("next", next.revision!, "current", "chain");
  expect(await history("old")).toMatchObject({ next: { id: "next" }, current: { id: "current", hash: last.revision } });
  expect(await history("current")).toMatchObject({ previous: [{ id: "next" }] });
});
