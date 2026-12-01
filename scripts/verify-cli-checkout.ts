import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { unzipSync } from "fflate";
import { GET as directory } from "@/app/api/vault/route";
import { GET as inventory } from "@/app/api/vault/[workspaceId]/items/route";
import { GET as download } from "@/app/api/vault/[workspaceId]/items/[itemId]/route";
import { POST as command } from "@/app/api/agent/commands/route";
import { decideAssistantProposal } from "@/lib/ai/assistant-proposal-decisions.server";
import { createApiToken } from "@/lib/api-tokens";
import { closeDatabaseConnections, db } from "@/lib/db/client";
import { blogs, users } from "@/lib/db/schema";
import { emptyDocumentSnapshot } from "@/lib/documents/model";
import { buildTextpack } from "@/lib/github/textpack";
import { requireBuiltinTemplate } from "@/lib/presentation/templates";
import { createVaultFolder, listVaultTextpacks, listVaultTrash, readVaultTextpack, writeVaultTextpack } from "@/lib/store";
import { readDocument } from "@/local-vault/model";
import { openPack } from "@/local-vault/pack";

const runProcess = promisify(execFile);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  const scratch = database.searchParams.get("host") ?? "";
  assert.match(scratch, /^\/Users\/Shared\/texttext-checkout\.[A-Za-z0-9]+$/);
  assert.equal(database.host, "localhost:55478");
  assert.equal(database.pathname, "/texttext_fixture");
  assert((await lstat(path.join(scratch, ".s.PGSQL.55478"))).isSocket());
  const root = path.join(scratch, "vault");
  assert.equal(process.env.TEXTTEXT_VAULT_ROOT, root);
  assert(db);
  const accounts = await db.insert(users).values(["checkout-owner", "checkout-other"].map(username => ({ username, name: username, appleSub: username }))).returning();
  const [owner] = accounts;
  assert(owner.appleSub);
  const [workspace] = await db.insert(blogs).values(accounts.map(account => ({ handle: account.username!, name: account.name!, ownerId: account.id }))).returning();
  const location = { root, workspaceId: workspace.id };
  const tokens = await Promise.all(accounts.map(account => createApiToken(account.id, "Checkout fixture", { kind: "app", scopes: "sync" })));
  for (const relativePath of ["Work", "Work/Nested"]) {
    await createVaultFolder({ ...location, relativePath, operationId: randomUUID(), actorUserId: owner.id, actorType: "human", beforeCommit: async () => {} });
  }
  const assets = new Uint8Array([1, 92, 255, 15, 0, 20]);
  const alpha = randomUUID(), beta = randomUUID(), template = requireBuiltinTemplate("texttext.note");
  async function seed(itemId: string, relativePath: string, title: string, body: string, image = false) {
    const document = emptyDocumentSnapshot({ id: template.id, version: template.version });
    document.content = { ...document.content, title, body, ...(image ? { assets: [{ id: "picture", kind: "image", src: "assets/fixture.png", caption: "Keep caption" }] } : {}) };
    const markdown = `---\ntextTextId: ${itemId}\ntitle: "${title}"\n---\n\n${body}`;
    return writeVaultTextpack({ ...location, itemId, relativePath, operationId: randomUUID(), baseRevision: null,
      bytes: buildTextpack("Note", { document, template, markdown, ...(image ? { files: { "assets/fixture.png": assets } } : {}) }),
      actorUserId: owner.id, actorType: "human" });
  }
  await seed(alpha, "Work/Alpha.textpack", "Alpha", "Original text\n\n![photo](assets/fixture.png)", true);
  await seed(beta, "Work/Nested/Beta.textpack", "Beta", "Nested original");
  let dropNext: string | undefined;
  const commands: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
      const target = url.pathname.match(/^\/api\/vault\/([^/]+)\/items(?:\/([^/]+))?$/);
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
        method: incoming.method, headers: incoming.headers as HeadersInit,
        ...(incoming.method === "POST" ? { body } : {}),
      });
      const response = url.pathname === "/api/vault" ? await directory(request)
        : target?.[2] ? await download(request, { params: Promise.resolve({ workspaceId: target[1], itemId: target[2] }) })
        : target ? await inventory(request, { params: Promise.resolve({ workspaceId: target[1] }) })
        : url.pathname === "/api/agent/commands" ? await command(request) : new Response(null, { status: 404 });
      if (url.pathname === "/api/agent/commands") {
        const input = JSON.parse(body.toString()) as (typeof commands)[number];
        commands.push(input);
        if (input.name === dropNext) {
          const reply = await response.clone().json();
          assert(response.ok && !reply.error && !reply.isError);
          dropNext = undefined;
          outgoing.destroy();
          return;
        }
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Fixture handler failed");
      if (!outgoing.headersSent) outgoing.writeHead(500).end();
      else outgoing.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const credentialFiles = await Promise.all(tokens.map(async (token, index) => {
      const file = path.join(scratch, `credential-${index}.json`);
      await writeFile(file, JSON.stringify({ token: token.raw, serverOrigin: origin }), { mode: 0o600 });
      return file;
    }));
    // Proposals from a loopback test have the configured product review origin.
    // The CLI also rejects unrelated links before displaying them.
    process.env.NEXT_PUBLIC_ROOT_DOMAIN = new URL(origin).host;
    const executable = process.argv[2];
    assert(executable && path.isAbsolute(executable));
    const destination = path.join(scratch, "working");
    const execute = async (args: string[], account = 0) => {
      const result = await runProcess(executable, args, { cwd: scratch, timeout: 25_000, env: {
        ...process.env, TEXTTEXT_WORKSPACE_ROOT: "", TEXTTEXT_CREDENTIALS_PATH: credentialFiles[account],
        TEXTTEXT_VAULT_CONFIG: path.join(scratch, "no-user-config.json"),
      } });
      return JSON.parse(result.stdout);
    };
    const apply = (...args: string[]) => execute(["apply", destination, ...args]);
    const read = async (id: string) => {
      const pack = await readVaultTextpack({ ...location, itemId: id });
      assert(pack);
      return { pack, document: readDocument(openPack(pack.bytes, pack.relativePath, pack.revision).file) };
    };
    const opened = await execute(["checkout", "Work", destination]);
    assert.equal(opened.items, 2);
    assert.equal((await apply()).receipts.length, 0);
    assert.equal(commands.length, 0);
    await assert.rejects(execute(["apply", destination], 1), /different TextText account/);
    const alphaFile = path.join(destination, "Alpha.md");
    const betaFile = path.join(destination, "Nested/Beta.md");
    const asset = path.join(destination, ".texttext-assets", alpha, "fixture.png");
    assert.equal(digest(await readFile(asset)), digest(assets));
    const checkoutState = async () => JSON.parse(await readFile(path.join(destination, ".texttext-checkout.json"), "utf8")) as {
      entries: { id: string; revision: string; localHash: string }[];
    };
    const original = await readFile(alphaFile, "utf8");
    const checkedOut = (await checkoutState()).entries.find(entry => entry.id === alpha);
    const originalPackHash = digest((await read(alpha)).pack.bytes);
    assert.equal(checkedOut?.revision, originalPackHash);
    assert.equal(checkedOut?.localHash, digest(Buffer.from(original)));
    assert.match(original, /\.texttext-assets/);
    const missingPath = path.join(scratch, "Missing.md");
    await rename(betaFile, missingPath);
    assert.deepEqual((await apply()).missing, ["Nested/Beta.md"]);
    assert((await listVaultTextpacks(location)).items.some(item => item.itemId === beta));
    await rename(missingPath, betaFile);
    await rename(betaFile, path.join(destination, "Nested/Rename.md"));
    await assert.rejects(apply(), /original filename|renamed file/);
    await rename(path.join(destination, "Nested/Rename.md"), betaFile);

    await writeFile(alphaFile, original.replace("Original text", "First accepted edit"));
    await writeFile(path.join(destination, "Nested/New checkout note.md"), "A plain Markdown create.");
    dropNext = "create_item";
    await assert.rejects(apply(), /after 1 confirmed changes.*retained for retry/);
    assert.equal((await read(alpha)).document.content.body, "First accepted edit\n\n![photo](assets/fixture.png)");
    const originalAsset = Object.entries(unzipSync((await read(alpha)).pack.bytes)).find(([name]) => name.endsWith("/assets/fixture.png"))?.[1];
    assert(originalAsset);
    assert.equal(digest(originalAsset), digest(assets));
    assert.equal((await read(alpha)).document.content.assets[0].caption, "Keep caption");
    const replayed = await apply();
    assert.equal(replayed.resumed, true);
    assert.equal(replayed.receipts.length, 1);
    assert.equal(replayed.receipts[0].action, "create");
    const created = await read(replayed.receipts[0].id);
    assert.equal(replayed.receipts[0].revision, digest(created.pack.bytes));
    assert.equal(created.document.content.title, "New checkout note");
    assert.equal(created.document.content.body, "A plain Markdown create.");
    assert.deepEqual(commands.filter(input => input.name === "create_item").map(input => input.arguments),
      Array(2).fill(commands.find(input => input.name === "create_item")!.arguments));
    assert.equal((await listVaultTextpacks(location)).items.length, 3);
    assert.equal((await apply()).receipts.length, 0);

    dropNext = "update_item";
    await writeFile(alphaFile, original.replace("Original text", "Lost reply edit"));
    await assert.rejects(apply(), /retained for retry/);
    await writeFile(alphaFile, original.replace("Original text", "A newer local edit"));
    assert.equal((await apply()).resumed, true);
    assert.match((await read(alpha)).document.content.body, /Lost reply edit/);
    const applied = await apply();
    assert.equal(applied.receipts.length, 1);
    assert.equal(applied.receipts[0].id, alpha);
    const readback = await read(alpha);
    const readbackHash = digest(readback.pack.bytes);
    assert.equal(applied.receipts[0].revision, readbackHash);
    const updatedCheckout = (await checkoutState()).entries.find(entry => entry.id === alpha);
    assert.equal(updatedCheckout?.revision, readbackHash);
    assert.equal(updatedCheckout?.localHash, digest(await readFile(alphaFile)));
    assert.match(readback.document.content.body, /A newer local edit/);
    const readbackAsset = Object.entries(unzipSync(readback.pack.bytes)).find(([name]) => name.endsWith("/assets/fixture.png"))?.[1];
    assert(readbackAsset);
    assert.equal(digest(readbackAsset), digest(assets));
    const updates = commands.filter(input => input.name === "update_item").map(input => input.arguments);
    assert.deepEqual(updates[1], updates[2]);

    const trashArgs = ["--trash", "Nested/Beta.md"];
    dropNext = "proposal:delete_item";
    await assert.rejects(apply(...trashArgs), /retained for retry/);
    const proposal = (await apply(...trashArgs)).review;
    assert(proposal?.proposalId);
    assert.equal((await apply(...trashArgs)).review.proposalId, proposal.proposalId);
    assert((await listVaultTextpacks(location)).items.some(item => item.itemId === beta));
    const decision = await decideAssistantProposal({ actor: { sub: owner.appleSub, userId: owner.id, handle: workspace.handle },
      proposalId: proposal.proposalId, decision: "approve" });
    assert.equal(decision.status, "completed");
    assert.equal((await apply(...trashArgs)).receipts[0]?.id, beta);
    assert((await listVaultTrash(location)).items.some(item => item.itemId === beta));
    const deniedArgs = ["--trash", "Nested/New checkout note.md"];
    const deniedReview = (await apply(...deniedArgs)).review;
    const denied = await decideAssistantProposal({ actor: { sub: owner.appleSub, userId: owner.id, handle: workspace.handle },
      proposalId: deniedReview.proposalId, decision: "deny" });
    assert.equal(denied.status, "denied");
    await assert.rejects(apply(...deniedArgs), /closed without a matching deletion/);
    assert((await listVaultTextpacks(location)).items.some(item => item.itemId === replayed.receipts[0].id));
    assert.equal((await apply()).receipts.length, 0);

    const retiredFolders = ["Notes", "Bookmarks", "Blog"];
    for (const relativePath of retiredFolders) {
      await createVaultFolder({ ...location, relativePath, operationId: randomUUID(), actorUserId: owner.id, actorType: "human", beforeCommit: async () => {} });
    }
    const beforeConvenience = await listVaultTextpacks(location);
    assert(retiredFolders.every(folder => beforeConvenience.folders.includes(folder)));
    const newBody = "A convenience command preserves **Markdown**.";
    const bodyFile = path.join(scratch, "convenience.md");
    await writeFile(bodyFile, newBody);
    const newItems = new Map<string, string>();
    for (const folder of ["Work/Nested", ""]) {
      const placement = folder ? "Nested" : "Root";
      const captureTitle = `${placement} captured thought`;
      const captureBody = `Keep this ${placement.toLowerCase()} paragraph.\n\nIts second paragraph stays.`;
      const sourceUrl = `https://example.com/${placement.toLowerCase()}-saved-link`;
      const cases = [
        { args: ["capture", `${captureTitle}\n\n${captureBody}`], title: captureTitle, body: captureBody, kind: "note" },
        { args: ["capture", sourceUrl], title: "example.com", body: `[example.com](${sourceUrl})`, kind: "bookmark", sourceUrl },
        { args: ["new", `${placement} convenience draft`, "--from", bodyFile], title: `${placement} convenience draft`, body: newBody, kind: "note" },
      ];
      for (const entry of cases) {
        const [verb] = entry.args;
        const label = `${verb} ${entry.kind} in ${folder || "workspace root"}`;
        const args = [...entry.args, ...(folder ? ["--folder", folder] : []), "--idempotency-key", `convenience-${placement}-${verb}-${entry.kind}`, "--json"];
        const receipt = await execute(args);
        assert.equal(receipt.ok, true, label);
        assert.equal(typeof receipt.document, "string", label);
        const item = (await listVaultTextpacks(location)).items.find(candidate => candidate.relativePath === receipt.document);
        assert(item, `${label}: receipt path missing from the canonical inventory`);
        assert.match(item.itemId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
        const filename = `${entry.title}-${item.itemId.slice(0, 8)}.textpack`;
        assert.equal(item.relativePath, folder ? `${folder}/${filename}` : filename, label);
        if (verb === "capture") {
          assert.deepEqual(receipt, { ok: true, document: item.relativePath, item_id: item.itemId, kind: entry.kind, saved_to: folder, title: entry.title }, label);
        }
        const stored = await read(item.itemId);
        assert.equal(stored.document.presentation.template.id, `texttext.${entry.kind}`, label);
        assert.equal(stored.document.content.title, entry.title, label);
        assert.equal(stored.document.content.body, entry.body, label);
        assert.equal(stored.document.content.fields.sourceUrl, entry.sourceUrl, label);
        assert.equal(digest(stored.pack.bytes), item.revision, label);

        assert.deepEqual(await execute(args), receipt, `${label}: changed retry receipt`);
        const retried = (await listVaultTextpacks(location)).items.filter(candidate => candidate.relativePath === item.relativePath);
        assert.deepEqual(retried, [item], `${label}: changed retry identity or canonical revision`);
        assert(!newItems.has(item.itemId), `${label}: identity reused for a different create`);
        newItems.set(item.itemId, item.relativePath);
      }
    }
    const previousIds = new Set(beforeConvenience.items.map(item => item.itemId));
    const added = (await listVaultTextpacks(location)).items.filter(item => !previousIds.has(item.itemId));
    assert.deepEqual(new Map(added.map(item => [item.itemId, item.relativePath])), newItems, "A retry added an unexpected document");

    // The old CLI sent Notes as an explicit destination even with no --folder.
    const historicalArgs = ["new", "Earlier unqualified draft", "--from", bodyFile, "--idempotency-key", "historical-cli-new", "--json"];
    const historicalReceipt = await execute([...historicalArgs, "--folder", "Notes"]);
    assert.match(historicalReceipt.document, /^Notes\/Earlier unqualified draft-/);
    const beforeUpgradeRetry = (await listVaultTextpacks(location)).items;
    assert.deepEqual(await execute(historicalArgs), historicalReceipt);
    assert.deepEqual((await listVaultTextpacks(location)).items, beforeUpgradeRetry);

    console.log(JSON.stringify({ documents: 3, richAsset: true, missingNoDelete: true, unchangedOperations: 0,
      lostCreateReplies: 1, lostReplaceReplies: 1, lostProposalReplies: 1, approvedRecoverableTrash: true, deniedTrashRetained: true, isolatedAccountDenied: true,
      convenienceCreates: added.length, stableConvenienceRetries: newItems.size, historicalConvenienceRetry: true }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : "Checkout verification failed"); process.exitCode = 1; })
  .finally(closeDatabaseConnections);
