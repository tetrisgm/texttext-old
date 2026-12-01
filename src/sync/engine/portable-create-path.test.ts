import { afterEach, expect, test } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { buildTextpack } from '@/lib/github/textpack';
import { emptyDocumentSnapshot } from '@/lib/documents/model';
import { deleteVaultTextpack, listVaultTextpacks, readVaultTextpack, restoreVaultTextpack, writeVaultTextpack } from './store';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mirrorTombstone } from './mirror-tombstone';
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),'texttext-portable-create-'));roots.push(root);return root;}
function input(root:string,itemId:string,relativePath:string,operationId=itemId){const document=emptyDocumentSnapshot();document.content.body='Preserved fixture';return {root,workspaceId:'workspace',itemId,relativePath,operationId,baseRevision:null,bytes:buildTextpack('Document',{document,markdown:`---\ntextTextId: ${itemId}\n---\n\nPreserved fixture`})};}

test('new pack refuses a case alias before creating any child or publishing a receipt',async()=>{
 const root=await fixture(),seed=input(root,'seed','Notes/Existing.textpack');await writeVaultTextpack(seed);
 const before=(await readVaultTextpack(seed))!.bytes;
 await expect(writeVaultTextpack(input(root,'new-item','notes/New child/New.textpack'))).rejects.toThrow(/portable folder spelling/i);
 expect(await fs.readFile(path.join(root,'workspace','Notes','Existing.textpack'))).toEqual(before);
 expect(await fs.readdir(path.join(root,'workspace','Notes'))).toEqual(['Existing.textpack']);
 await expect(fs.stat(path.join(root,'workspace','.texttext','receipts','new-item.json'))).rejects.toMatchObject({code:'ENOENT'});
});
test('nested alias refuses and exact spelling remains writable and replayable',async()=>{
 const root=await fixture();await writeVaultTextpack(input(root,'seed','Projects/Notes/Existing.textpack'));
 await expect(writeVaultTextpack(input(root,'bad','Projects/notes/New.textpack'))).rejects.toThrow(/portable folder spelling/i);
 const good=input(root,'good','Projects/Notes/New.textpack');const first=await writeVaultTextpack(good);expect(await writeVaultTextpack(good)).toEqual(first);
 expect((await readVaultTextpack(good))?.relativePath).toBe(good.relativePath);
});
test('a gallery look does not redirect filing into a similarly named folder',async()=>{
 const root=await fixture();await writeVaultTextpack(input(root,'seed','gallery/Existing.textpack'));
 const result=await writeVaultTextpack({...input(root,'template-new','Safe/New.textpack'),templateCreation:{id:'texttext.gallery',folderDefault:true,titleDefault:false,bodyDefault:false,fieldsDefault:false},beforeTemplateRead:async()=>{}});
 expect(result.relativePath).toBe('Safe/Untitled-template.textpack');
 expect(await fs.readdir(path.join(root,'workspace','gallery'))).toEqual(['Existing.textpack']);
});

test('completed creation replay keeps its identity even if a later alias exists',async()=>{
 const root=await fixture(),good=input(root,'replayed','Notes/Original.textpack');
 const saved=await writeVaultTextpack(good);
 // A case-sensitive volume can hold both; replay must not create or repair paths.
 try{await fs.mkdir(path.join(root,'workspace','notes'));}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 expect(await writeVaultTextpack(good)).toEqual(saved);
});

test('canonical-equivalent parent spelling refuses before creating a second subtree',async()=>{
 const root=await fixture();const decomposed='Cafe\u0301',composed='Caf\u00e9';
 await writeVaultTextpack(input(root,'nfc-seed',`${decomposed}/Existing.textpack`));
 await expect(writeVaultTextpack(input(root,'nfc-new',`${composed}/Child/New.textpack`))).rejects.toThrow(/portable folder spelling/i);
 expect(await fs.readdir(path.join(root,'workspace',decomposed))).toEqual(['Existing.textpack']);
});

async function treeBytes(root:string):Promise<Record<string,string>> {
 const result:Record<string,string>={};
 async function visit(folder:string){for(const name of (await fs.readdir(folder)).sort()){const target=path.join(folder,name),info=await fs.lstat(target),key=path.relative(root,target);result[key]=info.isDirectory()?'directory':(await fs.readFile(target)).toString('base64');if(info.isDirectory())await visit(target);}}
 await visit(root);return result;
}
test.each(['Feeds ','Feeds.','CON','aux.txt','Notes/LPT1','Notes/Bad /Child'])('new creation rejects nonportable parent %s without filesystem or audit mutation',async folder=>{
 const root=await fixture();await writeVaultTextpack(input(root,'seed','Notes/Existing.textpack'));const before=await treeBytes(root);let audits=0;
 await expect(writeVaultTextpack({...input(root,'invalid',folder+'/New.textpack'),audit:{actorUserId:'actor',actorType:'external_agent'},onReceipt:async()=>{audits++;}})).rejects.toThrow(/portable folder/);
 expect(audits).toBe(0);expect(await treeBytes(root)).toEqual(before);
});
test('template creation refuses an invalid requested parent without mutating the tree',async()=>{
 const root=await fixture();await writeVaultTextpack(input(root,'seed','Notes/Existing.textpack'));const before=await treeBytes(root);
 await expect(writeVaultTextpack({...input(root,'invalid-template','Feeds /New.textpack'),templateCreation:{id:'texttext.gallery',folderDefault:true,titleDefault:false,bodyDefault:false,fieldsDefault:false},beforeTemplateRead:async()=>{}})).rejects.toThrow(/portable folder/);
 expect(await treeBytes(root)).toEqual(before);
});

test("a prepared template creation pins its revision and rechecks source and destination grants on retry", async () => {
  const root = await fixture();
  const source = input(root, "template-example", "Library/Example.textpack");
  const savedSource = await writeVaultTextpack(source);
  const newItem = input(root, "from-template", "Research/Starter.textpack");
  let sourceAllowed = true;
  let checkedPath = "";
  const creation = { ...newItem, templateSnapshot: { itemId: source.itemId, revision: savedSource.revision! },
    beforeTemplateRead: async (id: string, relativePath: string) => {
      expect(id).toBe(source.itemId);
      if (!sourceAllowed) throw Error("Permission revoked");
      checkedPath = relativePath;
    } };
  await expect(writeVaultTextpack({ ...creation,
    templateSnapshot: { ...creation.templateSnapshot, revision: "0".repeat(64) } })).rejects.toThrow("Template source changed");
  expect(await readVaultTextpack(newItem)).toBeNull();
  const first = await writeVaultTextpack(creation);
  expect(first.relativePath).toBe(newItem.relativePath);
  expect(checkedPath).toBe(source.relativePath);
  expect(await writeVaultTextpack(creation)).toEqual(first);
  sourceAllowed = false;
  await expect(writeVaultTextpack(creation)).rejects.toThrow("Permission revoked");
  sourceAllowed = true;
  await expect(writeVaultTextpack({ ...creation,
    beforeCommit: async () => { throw Error("Destination revoked"); } })).rejects.toThrow("Destination revoked");
  expect(Buffer.from((await readVaultTextpack(newItem))!.bytes)).toEqual(Buffer.from(newItem.bytes));
});

test("initial generation survives creation retry and exact Trash, while a newer generation is retained", async () => {
  const root = await fixture();
  const legacy = input(root, "legacy", "Legacy.textpack");
  const oldReceipt = await writeVaultTextpack(legacy);
  expect(await writeVaultTextpack({ ...legacy, initialLifecycle: true })).toEqual(oldReceipt);
  expect((await readVaultTextpack(legacy))?.bytes).toEqual(Buffer.from(legacy.bytes));

  const paths = ["Root.textpack", "Notes/Child.textpack", "Notes/Moved.textpack"];
  for (const [index, relativePath] of paths.entries()) {
    const creation = input(root, `item-${index}`, relativePath, `create-${index}`);
    const original = { ...unzipSync(creation.bytes), "Document.textbundle/assets/preserved.txt": strToU8("fixture asset") };
    const request = { ...creation, bytes: zipSync(original), initialLifecycle: true as const };
    const first = await writeVaultTextpack(request);
    expect(first.status).toBe("written");
    const active = (await listVaultTextpacks(request)).items.find(item => item.itemId === request.itemId)!;
    expect(active).toEqual({ itemId: request.itemId, relativePath, revision: first.revision, lifecycle: request.operationId });
    const { ["texttext-lifecycle.json"]: marker, ...contents } = unzipSync((await readVaultTextpack(request))!.bytes);
    expect(JSON.parse(strFromU8(marker))).toEqual({ version: 1, generation: request.operationId });
    expect(contents).toEqual(original);
    expect(await writeVaultTextpack(request)).toEqual(first);

    const trash = { ...request, basePath: relativePath, baseRevision: active.revision, operationId: `trash-${index}` };
    await deleteVaultTextpack(trash);
    const tombstone = (await listVaultTextpacks(request)).tombstones.find(item => item.itemId === request.itemId)!;
    expect(tombstone).toEqual({ ...active, deleted: true });
    const observed = {
      remotePresent: true, remoteDeleted: true, remoteAuthoritative: true, editorOwned: false, recoveryBlocked: false,
      localPresent: true, localUnique: true, localIdentityVerified: true, localHash: active.revision, baselineHash: active.revision,
      localPath: relativePath, baselinePath: relativePath, remotePath: tombstone.relativePath, baselineRevision: active.revision,
      remoteRevision: tombstone.revision, localLifecycle: active.lifecycle!, remoteLifecycle: tombstone.lifecycle!,
    };
    expect(mirrorTombstone(observed).action).toBe("remove-local");
    if (index === 0) {
      const restoreId = "restore-generation";
      const restored = await restoreVaultTextpack({ ...trash, relativePath, operationId: restoreId });
      await deleteVaultTextpack({ ...trash, baseRevision: restored.revision!, operationId: "trash-restored-generation" });
      const newer = (await listVaultTextpacks(request)).tombstones.find(item => item.itemId === request.itemId)!;
      expect(newer).toMatchObject({ lifecycle: restoreId, restoreFromRevision: active.revision });
      expect(mirrorTombstone({ ...observed, remoteRevision: newer.revision, remoteLifecycle: newer.lifecycle! }).action).toBe("retain-conflict");
    }
  }
});
