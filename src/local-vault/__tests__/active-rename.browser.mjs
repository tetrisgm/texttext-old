import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const output = await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
import React from 'react';import{createRoot}from'react-dom/client';import*as Y from'yjs';
import{VaultApp}from'./src/local-vault/VaultApp';import{setVaultTransport,VaultError}from'./src/local-vault/bridge';
import{acquireVaultDocument,flushDocumentSessions}from'./src/local-vault/document-session';
import{emptyDocumentSnapshot}from'./src/lib/documents/model';import{applyDocumentSnapshot,documentText,documentSnapshotFromYDoc}from'./src/lib/collab/document';
const itemId='5076e549-e50a-4996-9fac-29dabf007929',root='/isolated-sibling';
const snapshot=emptyDocumentSnapshot({id:'texttext.note',version:1});snapshot.content.title='Owned item';snapshot.content.body='Original saved body';
const seed=new Y.Doc();applyDocumentSnapshot(seed,snapshot,'seed');const update=btoa(String.fromCharCode(...Y.encodeStateAsUpdate(seed)));seed.destroy();
let file={path:'Owned item.textpack',hash:'a'.repeat(64),markdown:'---\\ntextTextId: "'+itemId+'"\\n---\\nOriginal saved body',documentJSON:JSON.stringify(snapshot)};
let remotePath=file.path;
const config={namespace:'https://sibling.test',workspaceId:'workspace',itemId,accountId:'account-a',localFiles:true};
const siblingId='f7986642-962b-4f71-af59-e474e8a0832f';const siblingSnapshot=structuredClone(snapshot);siblingSnapshot.content.title='Sibling draft';siblingSnapshot.content.body='Sibling saved body';
const siblingSeed=new Y.Doc();applyDocumentSnapshot(siblingSeed,siblingSnapshot,'seed');const siblingUpdate=btoa(String.fromCharCode(...Y.encodeStateAsUpdate(siblingSeed)));siblingSeed.destroy();
const siblingFile={...file,path:'Sibling draft.textpack',markdown:file.markdown.replace(itemId,siblingId).replace('Original saved body','Sibling saved body'),documentJSON:JSON.stringify(siblingSnapshot)};
const siblingConfig={...config,itemId:siblingId};
window.reads=0;window.opens=0;window.closes=0;window.focused=0;window.elsewhere=false;window.renameCalls=[];window.events=[];
setVaultTransport(async(method,params,signal)=>{
 if(method==='list')return{root,name:'Fixture',folders:['Nested'],items:[{itemId,path:file.path,title:'Owned item',kind:'note'},...(window.fixtureMode==='dirty'?[{itemId:siblingId,path:siblingFile.path,title:'Sibling draft',kind:'note'}]:[])],fullAccess:true,canCreateContent:true};
 if(method==='connection')return{connected:true,available:true,workspaceId:'workspace',accountId:'account-a'};
 if(method==='workspaceAccess')return{fullAccess:true,isOwner:true,canEditContent:true,canComment:true,canManageShares:true,grants:[]};
 if(method==='read'){window.reads++;if(params.openIntent&&params.path===file.path&&['preflight','dirty'].includes(window.fixtureMode)&&window.elsewhere){window.focused++;return{focusedExisting:true,itemId};}if(params.path!==file.path&&params.path!==siblingFile.path)throw new VaultError('File is absent','not_found');return params.path===siblingFile.path?siblingFile:file;}
 if(method==='rename'){
  if(window.closes!==window.opens)throw Error('Rename reached native before its active owner closed');
  if(params.path!==file.path||params.hash!==file.hash)throw Error('Stale rename source');
  window.renameCalls.push({from:params.path,to:params.newPath});window.events.push(['rename',params.path,params.newPath]);
  file={...file,path:params.newPath};return file;
 }
 if(method==='collaborationConfig')return params.path===siblingFile.path?siblingConfig:config;
 if(method==='collaborationOpen'){window.opens++;window.events.push(['open',params.path]);if(params.itemId===itemId&&window.elsewhere){window.focused++;throw new VaultError('This document is open in another TextText window.','local_open_elsewhere');}const opened=params.itemId===siblingId?siblingFile:file;return{sessionToken:'session',path:opened.path,hash:opened.hash,acknowledgedRevision:opened.hash,journal:null,retiredReason:null};}
 if(method==='collaborationClose'){window.closes++;window.events.push(['close']);return{};}
 if(method==='collaborationRead'){if(params.waitMs)await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));return{epoch:1,seq:0,revision:file.hash,relativePath:params.itemId===siblingId?siblingFile.path:remotePath,update:params.itemId===siblingId?siblingUpdate:update,canEditContent:true,canComment:true};}
 if(method==='collaborationCheckpoint'){window.checkpoints=(window.checkpoints||0)+1;if(window.failCheckpoint)throw new VaultError('Injected unavailable checkpoint','checkpoint_failed');return{path:params.itemId===siblingId?siblingFile.path:file.path,hash:file.hash};}
 if(method==='collaborationPush')throw Object.assign(Error('Offline fixture'),{status:503});
 if(method==='templates'||method==='folderViews')return{files:[]};
 if(method.startsWith('presence'))throw Error('No fixture presence');
 return null;
});
window.reopen=async()=>{window.elsewhere=false;const h=acquireVaultDocument(config,file,root);await h.ready;return h.closeExclusive();};
window.flushAll=flushDocumentSessions;window.acknowledgeRename=()=>{remotePath=file.path;};
window.dirtySibling=async()=>{const h=acquireVaultDocument(siblingConfig,siblingFile,root);await h.ready;window.siblingSession=h.session;h.session.client.setActive(false,'offline');window.failCheckpoint=true;h.session.client.mutate(doc=>documentText(doc,'body').insert(documentText(doc,'body').length,' UNACKNOWLEDGED'));await h.release();};
window.siblingBody=()=>documentSnapshotFromYDoc(window.siblingSession.client.doc).content.body;
createRoot(document.getElementById('root')).render(<VaultApp/>);
`},bundle:true,write:false,outdir:'unused',jsx:'automatic',loader:{'.css':'empty','.jpg':'dataurl','.png':'dataurl','.svg':'dataurl'},define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'local-components',setup(b){for(const[name,file]of[['ParticipantsRow','LocalParticipants.tsx'],['WorkspaceTypeLibrary','LocalTemplateLibrary.tsx'],['CommandLayer','LocalKeyboard.ts']])b.onResolve({filter:new RegExp('(?:^|/)'+name+'$')},()=>({path:path.join(process.cwd(),'src/local-vault',file)}));}}]});
const browser=await chromium.launch();
try {
 const page=await browser.newPage();page.setDefaultTimeout(8000);
 await page.route('https://sibling.test/**',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
 await page.goto('https://sibling.test');await page.evaluate(()=>window.fixtureMode='rename');
 await page.addScriptTag({content:output.outputFiles.find(f=>f.path.endsWith('.js')).text});
 await page.getByRole('heading',{name:'Workspace home',exact:true}).waitFor();
 await page.getByRole('navigation',{name:'Folders',exact:true}).getByRole('button',{name:'Owned item',exact:true}).click();
 await page.getByRole('heading',{name:'Owned item',exact:true}).first().waitFor();
 await page.waitForFunction(()=>window.opens===1);
 for(const destination of ['Renamed item.textpack','Nested/Moved item.textpack']) {
  await page.locator('summary[aria-label="File actions"]').click();
  await page.getByRole('button',{name:'Rename or move',exact:true}).click();
  await page.getByRole('textbox',{name:'New file path',exact:true}).fill(destination);
  await page.getByRole('button',{name:'Save path',exact:true}).click();
  await page.waitForFunction(path=>window.renameCalls.at(-1)?.to===path,destination);
  await page.waitForFunction(()=>window.opens===window.closes+1);
  await page.getByRole('button',{name:'Save path',exact:true}).waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button',{name:'Reopen file',exact:true}).count(),0,'Successful rename must not leave the live editor in recovery');
  assert.equal((await page.evaluate(()=>window.texttextFlushForNativeClose())).ok,true,'Checked reopened owner must permit clean close');
  if(destination==='Renamed item.textpack'){
   await page.evaluate(()=>window.acknowledgeRename());
   await page.getByRole('button',{name:'Workspace home',exact:true}).click();
   await page.getByRole('heading',{name:'Workspace home',exact:true}).waitFor();
   await page.getByRole('navigation',{name:'Folders',exact:true}).getByRole('button',{name:'Owned item',exact:true}).click();
   await page.waitForFunction(()=>window.opens===3);
  }
 }
 const events=await page.evaluate(()=>window.events);
 assert.deepEqual(events.filter(x=>['open','close','rename'].includes(x[0])).map(x=>x[0]),['open','close','rename','open','close','open','close','rename','open']);
 assert.deepEqual(await page.evaluate(()=>window.renameCalls),[{from:'Owned item.textpack',to:'Renamed item.textpack'},{from:'Renamed item.textpack',to:'Nested/Moved item.textpack'}]);
 await page.getByRole('button',{name:'Workspace home',exact:true}).click();
 await page.getByRole('heading',{name:'Workspace home',exact:true}).waitFor();
 assert.equal((await page.evaluate(()=>window.texttextFlushForNativeClose())).ok,true);
 console.log('PASS active rename and move: exact owner close before filesystem CAS, same-item checked reopen, no recovery state, clean navigation/close');
} finally {await browser.close();}
