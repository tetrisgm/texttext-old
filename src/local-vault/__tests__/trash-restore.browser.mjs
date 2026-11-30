import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {buildLocalVault} from '../../../scripts/build-local-vault.mjs';
const dir=await mkdtemp(path.join(tmpdir(),'texttext-trash-'));
let browser;
try {
 const root=process.cwd();await symlink(path.join(root,'node_modules'),path.join(dir,'node_modules'));
 await writeFile(path.join(dir,'entry.tsx'),`
import React from '${root}/node_modules/react/index.js';import{createRoot}from'${root}/node_modules/react-dom/client.js';
import{VaultApp}from'${root}/src/local-vault/VaultApp';import{setVaultTransport}from'${root}/src/local-vault/bridge';import{emptyDocumentSnapshot}from'${root}/src/lib/documents/model';
import '${root}/src/local-vault/style.css';
window.restores=[];window.copies=[];window.folderCommands=[];
let restored=false;let folderTrashed=false;
const doc=emptyDocumentSnapshot({id:'texttext.note',version:1});doc.content.title='Kept';doc.content.body='Retained body';
const file={path:'Notes/Deleted.textpack',hash:'b'.repeat(64),markdown:'---\\ntextTextId: stable-id\\n---\\nRetained body',documentJSON:JSON.stringify(doc)};
const archivedFolder={relativePath:'Notes',folderId:'folder_notes',trashId:'c'.repeat(64),deletedAt:'2026-11-29T00:00:00Z',itemCount:1};
const preview={relativePath:'Notes',folderId:'folder_notes',baseManifestRevision:'d'.repeat(64),itemCount:1};
setVaultTransport(async(method,params)=>{
 if(method==='list')return{root:'vault:test',name:'Test',folders:folderTrashed?[]:['Notes'],items:restored&&!folderTrashed?[{path:file.path}]:[]};
 if(method==='workspaceAccess')return{fullAccess:true,isOwner:true,canEditContent:true,canComment:true,canManageShares:true,grants:[]};
 if(method==='folderViews')return{files:[]};
 if(method==='connection')return{connected:true,available:true};
 if(method==='collaborationConfig')return null;
 if(method==='read')return file;
 if(method==='preview')return{path:file.path,title:'Kept',document:doc};
 if(method==='trashList')return{folders:folderTrashed?[archivedFolder]:[],items:restored?[]:[{itemId:'stable-id',relativePath:file.path,revision:'a'.repeat(64)}],truncated:false};
 if(method==='recoveryList')return{entries:[{id:'revision',path:'Blog/Old.textpack',kind:'revision',savedAt:'2026-10-07',hash:'hash'}],truncated:false};
 if(method==='recoveryRead')return{...file,path:'Blog/Old.textpack',hash:'hash',data:'complete-pack'};
 if(method==='trashRestore'){
   window.restores.push(params);
   if(window.restores.length===1)throw Error('Response lost. Try again.');
   restored=true;
   return{status:'restored',relativePath:file.path,revision:file.hash};
 }
 if(method==='folderTrashPreview')return preview;
 if(method==='folderTrash'){
   window.folderCommands.push(params);folderTrashed=true;
   return{status:'folder_trashed',folderId:preview.folderId};
 }
 if(method==='folderTrashRestore'){
   window.folderCommands.push(params);
   if(window.folderCommands.length===2)throw Error('The original location is occupied.');
   folderTrashed=false;
   return{status:'folder_restored',folderId:preview.folderId};
 }
 if(method==='trashReconcile')return null;
 if(method==='importPack'){window.copies.push(params);throw Error('Must not copy');}
 throw Error(method);
});
createRoot(document.getElementById('root')).render(<VaultApp allowFolderPicker={false}/>);
`);
 await buildLocalVault({entry:path.join(dir,'entry.tsx'),output:dir});browser=await chromium.launch();const page=await browser.newPage();
 await page.route('https://trash.test/**',route=>route.request().url().endsWith('/access')?route.fulfill({json:{fullAccess:true,isOwner:true,canEditContent:true,canComment:true,canManageShares:true,grants:[]}}):route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));await page.goto('https://trash.test/');await page.addStyleTag({content:await readFile(path.join(dir,'app.css'),'utf8')});await page.addScriptTag({content:await readFile(path.join(dir,'app.js'),'utf8')});
 await page.getByText('More',{exact:true}).click();await page.getByRole('button',{name:'Trash and recovery',exact:true}).click();
 await page.getByRole('button',{name:/Blog\/Old.textpack/}).click();await page.getByLabel('Restore into folder').waitFor();assert.equal(await page.getByLabel('Restore into folder').inputValue(),'Blog');
 await page.getByRole('button',{name:/Notes\/Deleted.textpack/}).click();await page.getByRole('button',{name:'Restore item',exact:true}).click();await page.getByRole('alert').waitFor();
 assert.equal(await page.getByRole('button',{name:'Restore item',exact:true}).isEnabled(),true);await page.getByRole('button',{name:'Restore item',exact:true}).click();
 await page.getByRole('button',{name:'Edit card',exact:true}).waitFor();assert.equal(await page.getByRole('dialog').count(),0);assert.equal(await page.getByText('Retained body',{exact:true}).count(),1);const calls=await page.evaluate(()=>window.restores);assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].itemId,'stable-id');assert.equal(calls[0].baseRevision,'a'.repeat(64));assert.equal(await page.evaluate(()=>window.copies.length),0);
 const folderTree=page.getByRole('navigation',{name:'Folders'});
 await folderTree.locator('summary').filter({hasText:'Notes'}).click();
 await page.getByText('More',{exact:true}).click();
 await page.getByRole('button',{name:'Move folder to Trash',exact:true}).click();
 const confirmation=page.getByRole('group',{name:'Confirm folder deletion'});
 await confirmation.getByText('The folder contains 1 file.',{exact:false}).waitFor();
 await confirmation.getByRole('button',{name:'Move folder to Trash',exact:true}).click();
 await folderTree.locator('summary').filter({hasText:'Notes'}).waitFor({state:'detached'});
 await page.getByText('More',{exact:true}).click();
 await page.getByRole('button',{name:'Trash and recovery',exact:true}).click();
 await page.getByRole('button',{name:'Notes Deleted folder'}).click();
 const restoreFolder=page.getByRole('button',{name:'Restore folder',exact:true});
 await restoreFolder.click();
 await page.getByRole('alert').filter({hasText:'The original location is occupied.'}).waitFor();
 await restoreFolder.click();
 await page.getByRole('dialog').waitFor({state:'detached'});
 await folderTree.locator('summary').filter({hasText:'Notes'}).waitFor();
 const folderCommands=await page.evaluate(()=>window.folderCommands);
 assert.equal(folderCommands[0].baseManifestRevision,'d'.repeat(64));
 assert.equal(folderCommands[0].folderId,'folder_notes');
 assert.deepEqual(folderCommands[1],folderCommands[2]);
 assert.equal(folderCommands[1].trashId,'c'.repeat(64));
 console.log('PASS document and folder Trash: identity and retry keys, occupied original location, one recursive restore, no import copy.');
}finally{await browser?.close();await rm(dir,{recursive:true,force:true});}
