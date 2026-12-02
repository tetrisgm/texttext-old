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
const file={path:'Owned item.textpack',hash:'a'.repeat(64),markdown:'---\\ntextTextId: "'+itemId+'"\\n---\\nOriginal saved body',documentJSON:JSON.stringify(snapshot)};
const config={namespace:'https://sibling.test',workspaceId:'workspace',itemId,accountId:'account-a',localFiles:true};
const siblingId='f7986642-962b-4f71-af59-e474e8a0832f';const siblingSnapshot=structuredClone(snapshot);siblingSnapshot.content.title='Sibling draft';siblingSnapshot.content.body='Sibling saved body';
const siblingSeed=new Y.Doc();applyDocumentSnapshot(siblingSeed,siblingSnapshot,'seed');const siblingUpdate=btoa(String.fromCharCode(...Y.encodeStateAsUpdate(siblingSeed)));siblingSeed.destroy();
const siblingFile={...file,path:'Sibling draft.textpack',markdown:file.markdown.replace(itemId,siblingId).replace('Original saved body','Sibling saved body'),documentJSON:JSON.stringify(siblingSnapshot)};
const siblingConfig={...config,itemId:siblingId};
window.reads=0;window.opens=0;window.closes=0;window.focused=0;window.elsewhere=true;
setVaultTransport(async(method,params,signal)=>{
 if(method==='list')return{root,name:'Fixture',folders:[],items:[{itemId,path:file.path,title:'Owned item',kind:'note'},...(window.fixtureMode==='dirty'?[{itemId:siblingId,path:siblingFile.path,title:'Sibling draft',kind:'note'}]:[])],fullAccess:true,canCreateContent:true};
 if(method==='connection')return{connected:true,available:true,workspaceId:'workspace',accountId:'account-a'};
 if(method==='workspaceAccess')return{fullAccess:true,isOwner:true,canEditContent:true,canComment:true,canManageShares:true,grants:[]};
 if(method==='read'){window.reads++;if(params.openIntent&&params.path===file.path&&['preflight','dirty'].includes(window.fixtureMode)&&window.elsewhere){window.focused++;return{focusedExisting:true,itemId};}return params.path===siblingFile.path?siblingFile:file;}
 if(method==='collaborationConfig')return params.path===siblingFile.path?siblingConfig:config;
 if(method==='collaborationOpen'){window.opens++;if(params.itemId===itemId&&window.elsewhere){window.focused++;throw new VaultError('This document is open in another TextText window.','local_open_elsewhere');}const opened=params.itemId===siblingId?siblingFile:file;return{sessionToken:'session',path:opened.path,hash:opened.hash,acknowledgedRevision:opened.hash,journal:null,retiredReason:null};}
 if(method==='collaborationClose'){window.closes++;return{};}
 if(method==='collaborationRead'){if(params.waitMs)await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));return{epoch:1,seq:0,revision:file.hash,relativePath:params.itemId===siblingId?siblingFile.path:file.path,update:params.itemId===siblingId?siblingUpdate:update,canEditContent:true,canComment:true};}
 if(method==='collaborationCheckpoint'){window.checkpoints=(window.checkpoints||0)+1;if(window.failCheckpoint)throw new VaultError('Injected unavailable checkpoint','checkpoint_failed');return{path:siblingFile.path,hash:siblingFile.hash};}
 if(method==='collaborationPush')throw Object.assign(Error('Offline fixture'),{status:503});
 if(method==='templates'||method==='folderViews')return{files:[]};
 if(method.startsWith('presence'))throw Error('No fixture presence');
 return null;
});
window.reopen=async()=>{window.elsewhere=false;const h=acquireVaultDocument(config,file,root);await h.ready;return h.closeExclusive();};
window.flushAll=flushDocumentSessions;
window.dirtySibling=async()=>{const h=acquireVaultDocument(siblingConfig,siblingFile,root);await h.ready;window.siblingSession=h.session;h.session.client.setActive(false,'offline');window.failCheckpoint=true;h.session.client.mutate(doc=>documentText(doc,'body').insert(documentText(doc,'body').length,' UNACKNOWLEDGED'));await h.release();};
window.siblingBody=()=>documentSnapshotFromYDoc(window.siblingSession.client.doc).content.body;
createRoot(document.getElementById('root')).render(<VaultApp/>);
`},bundle:true,write:false,outdir:'unused',jsx:'automatic',loader:{'.css':'empty','.jpg':'dataurl','.png':'dataurl','.svg':'dataurl'},define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'local-components',setup(b){for(const[name,file]of[['ParticipantsRow','LocalParticipants.tsx'],['WorkspaceTypeLibrary','LocalTemplateLibrary.tsx'],['CommandLayer','LocalKeyboard.ts']])b.onResolve({filter:new RegExp('(?:^|/)'+name+'$')},()=>({path:path.join(process.cwd(),'src/local-vault',file)}));}}]});
const browser=await chromium.launch();
try { for (const mode of ['preflight','race','dirty']) {
 const page=await browser.newPage();page.setDefaultTimeout(7000);
 await page.route('https://sibling.test/**',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
 await page.goto('https://sibling.test');await page.evaluate(mode=>window.fixtureMode=mode,mode);
 await page.addScriptTag({content:output.outputFiles.find(f=>f.path.endsWith('.js')).text});
 await page.getByRole('heading',{name:'Workspace home',exact:true}).waitFor();
 if(mode==='dirty'){
  await page.getByRole('navigation',{name:'Folders',exact:true}).getByRole('button',{name:'Sibling draft',exact:true}).click();
  await page.getByRole('heading',{name:'Sibling draft',exact:true}).first().waitFor();
  await page.evaluate(()=>window.dirtySibling());
  await page.getByRole('navigation',{name:'Folders',exact:true}).getByRole('button',{name:'Owned item',exact:true}).click();
  await page.getByRole('heading',{name:'Sibling draft',exact:true}).first().waitFor();
  assert.equal(await page.evaluate(()=>window.focused),0,'Unsaved sibling must block before asking native to focus another owner');
  assert.equal((await page.evaluate(()=>window.texttextFlushForNativeClose())).ok,false,'Real unacknowledged input must still block native close');
  assert.equal(await page.evaluate(()=>window.siblingBody()),'Sibling saved body UNACKNOWLEDGED');
  assert.ok(await page.evaluate(()=>window.checkpoints)>0,'The refusal is a real rejected native checkpoint');
  console.log('PASS sibling owner dirty: failed checkpoint retains exact input, blocks navigation before focus, and refuses close');await page.close();continue;
 }
 await page.getByRole('navigation',{name:'Folders',exact:true}).getByRole('button',{name:'Owned item',exact:true}).click();
 await page.waitForFunction(()=>window.focused===1);
 await page.getByRole('heading',{name:'Workspace home',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Download recovery',exact:true}).count(),0);
 assert.equal(await page.getByText('This document is open in another TextText window.',{exact:true}).count(),0);
 await page.waitForFunction(async()=>Boolean((await window.texttextFlushForNativeClose()).ok));
 assert.equal(await page.evaluate(()=>window.flushAll()),true,'Routed sibling must not retain an imaginary dirty owner');
 if(mode==='preflight')assert.equal(await page.evaluate(()=>window.opens),0,'Preflight must not initialize a shared editor');
 else {assert.equal(await page.evaluate(()=>window.opens),1);assert.equal(await page.evaluate(()=>window.reopen()),true,'Retired failed open must not poison subsequent same-item acquisition');assert.equal(await page.evaluate(()=>window.opens),2);assert.equal(await page.evaluate(()=>window.closes),1);}
 await page.getByRole('button',{name:'Workspace home',exact:true}).click();
 await page.getByRole('heading',{name:'Workspace home',exact:true}).waitFor();
 console.log('PASS sibling owner '+mode+': unchanged library, no recovery error, clean close, reusable session');await page.close();
}} finally {await browser.close();}
