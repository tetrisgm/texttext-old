import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {buildLocalVault} from '../../../scripts/build-local-vault.mjs';
const dir=await mkdtemp(path.join(tmpdir(),'texttext-open-item-move-'));
let browser;
try {
 const root=process.cwd();
 await symlink(path.join(root,"node_modules"),path.join(dir,"node_modules"));
 await writeFile(path.join(dir,'entry.tsx'),`
import React from '${root}/node_modules/react/index.js';import{createRoot}from'${root}/node_modules/react-dom/client.js';
import{VaultApp}from'${root}/src/local-vault/VaultApp';import{setVaultTransport}from'${root}/src/local-vault/bridge';import{emptyDocumentSnapshot}from'${root}/src/lib/documents/model';
import {openPack,packIdentity,replacePackIdentity} from '${root}/src/local-vault/pack';
import {newItemPack} from '${root}/src/local-vault/new-item-pack';
import {readDocument} from '${root}/src/local-vault/model';
import {BUILTIN_TEMPLATES} from '${root}/src/lib/presentation/templates';
import '${root}/src/local-vault/style.css';
let files=new Map();let version=0;const createdFolders=[];const location=(folder,name)=>(folder?folder+"/":"")+name+".textpack";
const template=BUILTIN_TEMPLATES.find(t=>t.id==='texttext.note');const parentDocument=emptyDocumentSnapshot({id:template.id,version:template.version});parentDocument.content.title='Native listing parent';parentDocument.content.body='Preserve parent content';
for(const folder of ['Bookmarks','Research','Templates','Recovered']){
 const fixture=emptyDocumentSnapshot({id:template.id,version:template.version});
 fixture.content.title='Ordinary '+folder;
 const file=openPack(newItemPack(fixture,{template}),folder+'/Item.textpack','fixture-'+folder).file;
 files.set(file.path,file);
}
const custom={...template,id:'custom.research',name:'Research starter',starter:{title:'Source checklist',body:'## Evidence',fields:{}}};
const starterSource=emptyDocumentSnapshot({id:custom.id,version:custom.version});
starterSource.content.title='Template example';starterSource.content.body='Private sample writing';
const customFile=openPack(newItemPack(starterSource,{template:custom}),'Templates/Research look.textpack','a'.repeat(64)).file;
files.set(customFile.path,customFile);
const linkedDocument=emptyDocumentSnapshot({id:template.id,version:template.version});
linkedDocument.content.title='Save acknowledgement fixture';linkedDocument.content.body='Keep these words and [save this page](https://capture.example.test/page).';
const linkedFile=openPack(newItemPack(linkedDocument,{template}),'Archive/Save acknowledgement.textpack','linked').file;files.set(linkedFile.path,linkedFile);
const parentFile=openPack(newItemPack(parentDocument,{template}), 'Notes/Parent.textpack', 'parent').file;parentFile.markdown=replacePackIdentity(parentFile.markdown,'parent1193');files.set(parentFile.path,parentFile);
const savedRootDocument=emptyDocumentSnapshot({id:template.id,version:template.version});savedRootDocument.content.title='Saved root title at cold launch';
const savedRoot=openPack(newItemPack(savedRootDocument,{template}),'Untitled root filename.textpack','cold-hash').file; savedRoot.markdown=replacePackIdentity(savedRoot.markdown,'coldfixture'); files.set(savedRoot.path,savedRoot);
window.calls=[];window.intent=null;window.files=files;
setVaultTransport(async(method,params)=>{window.calls.push({method,params});if(method==='list')return{root:'vault:test',name:'Test',folders:[...(window.moved?['Archive']:['Notes']),...createdFolders],items:[...files.values()].map(f=>({path:f.path,itemId:packIdentity(f.markdown),metadataRevision:f.hash,canEditContent:true})),fullAccess:true,canCreateContent:true};if(method==='sidebarTitles')return {titles:params.paths.map(path=>({path,title:readDocument(files.get(path)).content.title}))};if(method==='search')return {items:[...files.values()].filter(f=>readDocument(f).content.title.toLowerCase().includes(params.query.toLowerCase())).map(f=>({path:f.path,title:readDocument(f).content.title}))};if(method==='resolveItemId'){const f=[...files.values()].find(f=>packIdentity(f.markdown)===params.itemId);if(!f)throw Error('Missing item');return {path:f.path};}if(method==='folderViews')return{files:[...files.values()].filter(f=>f.path===(params.folder?params.folder+'/':'')+'Folder view.textpack')};if(method==='workspaceAccess')return{fullAccess:true,isOwner:true,canEditContent:true,canComment:true,canManageShares:true,grants:[]};if(method==='connection')return{connected:true,available:true};if(method==='collaborationConfig')return null;if(method==='importPack'&&params.templateImport){
 const path=params.folder+'/'+params.title+' '+params.templateImport.itemId+'.textpack';
 if(files.has(path))return files.get(path);
 const file=openPack(Uint8Array.from(atob(params.data),c=>c.charCodeAt(0)),path,'b'.repeat(64)).file;
 file.markdown=replacePackIdentity(file.markdown,params.templateImport.itemId);files.set(path,file);
 throw Error('Response lost after server commit');
}if(method==='importPack'){const file=openPack(Uint8Array.from(atob(params.data),c=>c.charCodeAt(0)),params.exactPath||location(params.folder,params.title),String(++version)).file;files.set(file.path,file);return file;}if(method==='create'){const doc=emptyDocumentSnapshot();doc.content.title=params.title;const file={path:location(params.folder,params.title||'Untitled'),hash:String(++version),markdown:'---\\ntextTextId: '+crypto.randomUUID()+'\\n---\\n',documentJSON:JSON.stringify(doc)};files.set(file.path,file);return file;}if(method==='createFolder'){const parent=params.relativePath.split('/').slice(0,-1).join('/');if(parent&&!createdFolders.includes(parent))throw Error('Missing parent');createdFolders.push(params.relativePath);return {status:'folder_created',relativePath:params.relativePath};}if(method==='rename'){const f=files.get(params.path);if(!f||f.hash!==params.hash||files.has(params.newPath))throw Error('Guard rejected move');const next={...f,path:params.newPath};files.delete(f.path);files.set(next.path,next);return next;}if(method==='extractArticle')return{sourceURL:params.sourceURL,markdown:'Independent captured page.',capturedAt:'2026-11-29T12:00:00Z'};
if(method==='write'){if(JSON.parse(params.documentJSON)?.content.fields.capturedSourceBody)await window.acknowledgeCapturedWrite(params.documentJSON);const file={...files.get(params.path),...params,hash:String(++version)};files.set(file.path,file);return file;}if(method==='read'){const f=files.get(params.path);if(!f)throw Error('Missing file');return f;}if(method==='template'){const file=files.get(params.path);return{path:file.path,hash:file.hash,templateJSON:file.templateJSON}}if(method==='preview'){const file=files.get(params.path);return{path:file.path,title:JSON.parse(file.documentJSON).content.title,excerpt:JSON.parse(file.documentJSON).content.body,document:JSON.parse(file.documentJSON)}}throw Error(method);});
const app=createRoot(document.getElementById('root'));window.render=()=>app.render(<VaultApp allowFolderPicker={false} templateIntent={window.intent}/>);window.render();
`);
 await buildLocalVault({entry:path.join(dir,'entry.tsx'),output:dir});
 browser=await chromium.launch();const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 let permit;const permission=new Promise(resolve=>permit=resolve);
 await page.route('https://template.test/**',async route=>{const u=new URL(route.request().url());if(u.pathname.endsWith('/access')){await permission;return route.fulfill({json:{fullAccess:true,isOwner:true,canEditContent:true,canComment:true,canManageShares:true,grants:[]}});}if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'});return route.fulfill({status:404});});
 await page.goto('https://template.test/');await page.addStyleTag({content:await readFile(path.join(dir,'app.css'),'utf8')});await page.addScriptTag({content:await readFile(path.join(dir,'app.js'),'utf8')});

 permit();
 const sidebar=page.getByRole('navigation',{name:'Folders'});
 await sidebar.getByRole('button',{name:'Saved root title at cold launch',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.calls.some(c=>c.method==='read'&&c.params.path==='Untitled root filename.textpack')),false);
 assert.equal(await page.evaluate(()=>window.calls.some(c=>c.method==='sidebarTitles'&&c.params.paths.includes('Notes/Parent.textpack'))),false);
 const folders=page.getByRole('region',{name:'Child folders'});
 const documents=page.getByRole('region',{name:'Documents'});
 const rootFolder=folder=>sidebar.locator('summary[title="'+folder+'"]');
 const chooseDesign=async id=>{
  await page.getByLabel('More actions',{exact:true}).click();
  await page.getByRole('button',{name:'Choose folder design',exact:true}).click();
  await page.getByLabel('Folder design',{exact:true}).selectOption(id);
  await page.getByRole('button',{name:'Keep folder design'}).click();
  await page.getByRole('button',{name:'Done',exact:true}).click();
 };
 await folders.getByRole('button',{name:'Templates',exact:true}).waitFor();
 await folders.getByRole('button',{name:'Recovered',exact:true}).waitFor();
 assert.equal(await documents.getByText('Ordinary Research',{exact:true}).count(),0);
 for(const folder of ['Bookmarks','Research','Templates','Recovered']){
  await rootFolder(folder).click();
  await documents.getByText('Ordinary '+folder,{exact:true}).waitFor();
  await documents.getByRole('group',{name:'Document view'}).waitFor();
  assert.equal(await page.getByRole('searchbox',{name:'Search saved links'}).count(),0);
 }
 await rootFolder('Research').click();
 const dropLink=()=>page.locator('.vault-app').evaluate(el=>{
  const dataTransfer=new DataTransfer();
  dataTransfer.setData('text/uri-list','https://fixture.example.test/ordinary');
  return el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
 });
 assert.equal(await dropLink(),true);
 await chooseDesign('texttext.folder-bookmark-library');
 let bookmarkSearch=page.getByRole('searchbox',{name:'Search saved links'});
 await bookmarkSearch.waitFor();
 await page.getByRole("button",{name:"Open document",exact:true}).waitFor();
 assert.equal(await page.getByRole("region",{name:"Personal note"}).count(),0);
 await page.keyboard.press('/');
 assert.equal(await bookmarkSearch.evaluate(el=>el===document.activeElement),true);
 await bookmarkSearch.fill('ordinary');
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='search'&&c.params.folder==='Research'));
 assert.equal(await dropLink(),false);
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='create'&&c.params.folder==='Research'&&c.params.sourceURL==='https://fixture.example.test/ordinary'));
 await page.evaluate(()=>{
  for(const file of [...window.files.values()].filter(f=>f.path.startsWith('Research/'))){
   window.files.delete(file.path);
   const moved={...file,path:file.path.replace('Research/','Reading/'),hash:file.hash+'-moved'};
   window.files.set(moved.path,moved);
  }
  window.dispatchEvent(new Event('texttext:vault-changed'));
 });
 await rootFolder('Reading').click();
 await bookmarkSearch.waitFor();
 await bookmarkSearch.fill('ordinary');
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='search'&&c.params.folder==='Reading'));
 const ordinary=await page.evaluate(()=>window.files.get('Reading/Item.textpack').documentJSON);
 await chooseDesign('texttext.folder-plain-list');
 await bookmarkSearch.waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>window.files.get('Reading/Item.textpack').documentJSON),ordinary);
 await rootFolder('Notes').click();
 await documents.getByRole('group',{name:'Document view'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Start typing to create a new card'}).count(),0);
 await chooseDesign('texttext.folder-note-cards');
 await page.getByRole('button',{name:'Start typing to create a new card'}).waitFor();
 await sidebar.getByRole('button',{name:'Native listing parent',exact:true}).waitFor();
 await page.getByRole('button',{name:'Open Native listing parent',exact:true}).click();
 await page.getByRole('button',{name:'Edit card',exact:true}).click();
 const body=page.getByLabel('Document body');await body.waitFor();
 await body.fill('Unsaved writing survives the move');
 await page.evaluate(()=>{const old=window.files.get('Notes/Parent.textpack');window.files.delete(old.path);window.files.set('Archive/Parent.textpack',{...old,path:'Archive/Parent.textpack'});window.moved=true;window.dispatchEvent(new Event('texttext:vault-changed'));});
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='collaborationConfig'&&c.params.path==='Archive/Parent.textpack'),null,{timeout:5000}).catch(async e=>{console.log(await page.evaluate(()=>({calls:window.calls.slice(-12),text:document.body.innerText.slice(-1400)})));throw e;});
 assert.equal(await body.innerText(),'Unsaved writing survives the move');
 await page.getByRole('button',{name:'Finish',exact:true}).click();
 await page.waitForFunction(()=>JSON.parse(window.files.get('Archive/Parent.textpack').documentJSON).content.body==='Unsaved writing survives the move');
 assert.equal(await page.evaluate(()=>window.files.has('Notes/Parent.textpack')),false);
 const goRoot=async()=>{
  const showFolders=page.getByRole('button',{name:'Show folders',exact:true});
  if(await showFolders.isVisible())await showFolders.click();
  await page.locator('.vault-workspace-home').click();
 };
 await goRoot();
 await page.evaluate(()=>window.dispatchEvent(new Event('texttext:vault-new')));
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='create'&&c.params.folder===''));
 const rootFile=await page.evaluate(()=>window.files.get('Untitled.textpack'));
 assert.ok(rootFile && !rootFile.path.includes('/'));
 const title=page.getByRole('textbox',{name:'Title',exact:true});
 await title.fill('Title kept after selection');
 await page.getByRole('button',{name:'Back to Workspace',exact:true}).click();
 if(await page.getByRole('button',{name:'Show folders',exact:true}).isVisible())await page.getByRole('button',{name:'Show folders',exact:true}).click();
 await sidebar.getByRole('button',{name:'Title kept after selection',exact:true}).waitFor();
 const newFolder=async (name,location)=>{
  await page.getByLabel('More actions',{exact:true}).click();
  await page.getByRole('button',{name:'New folder',exact:true}).last().click();
  const form=page.getByRole('form',{name:'New folder',exact:true});
  await form.getByLabel('Folder name').fill(name);
  assert.equal(await form.getByLabel('Location').inputValue(),location);
  await form.getByRole('button',{name:'Create folder'}).click();
  await form.waitFor({state:'hidden'});
 };
 await newFolder('Projects','');
 await newFolder('Ideas','Projects');
 await page.getByRole('button',{name:'New note',exact:true}).last().click();
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='create'&&c.params.folder==='Projects/Ideas'));
 assert.equal(await page.evaluate(()=>window.files.has('Projects/Ideas/Untitled.textpack')),true);

 // Move the existing edited item into the deliberate child folder. The mock
 // requires the current guard and records the same pack bytes and identity.
 await page.evaluate(()=>window.texttextOpenFile('Archive/Parent.textpack'));
 await page.getByLabel('File actions',{exact:true}).click();
 await page.getByRole('button',{name:'Move to folder',exact:true}).click();
 await page.getByLabel('Destination folder').selectOption('Projects/Ideas');
 await page.getByRole('button',{name:'Move item',exact:true}).click();
 await page.waitForFunction(()=>window.files.has('Projects/Ideas/Parent.textpack'));
 const moved=await page.evaluate(()=>window.files.get('Projects/Ideas/Parent.textpack'));
 assert.match(moved.markdown,/parent1193/);
 assert.equal(JSON.parse(moved.documentJSON).content.body,'Unsaved writing survives the move');
 assert.equal(await page.evaluate(()=>window.files.has('Archive/Parent.textpack')),false);
 await page.locator('summary[title="Projects/Ideas"]').click();
 await page.getByLabel('More actions',{exact:true}).click();
 await page.getByRole('button',{name:'New from template',exact:true}).click();
 const customChoice=page.getByRole('button',{name:'Research starter',exact:true});
 await customChoice.click();
 await page.getByRole('alert').filter({hasText:'Response lost after server commit'}).waitFor();
 await customChoice.click();
 await customChoice.waitFor({state:'hidden'});
 const trace=await page.evaluate(()=>{
  const imports=window.calls.filter(c=>c.method==='importPack'&&c.params.templateImport).map(c=>c.params);
  const created=[...window.files.values()].filter(f=>f.path.startsWith('Projects/Ideas/Source checklist'));
  const writes=window.calls.filter(c=>c.method==='write'&&c.params.path.startsWith('Projects/Ideas/Source checklist'));
  return {imports,created,writes};
 });
 assert.equal(trace.imports.length,2);
 assert.deepEqual(trace.imports[0],trace.imports[1]);
 assert.equal(trace.imports[0].templateImport.sourceRevision,'a'.repeat(64));
 assert.equal(trace.created.length,1);
 assert.equal(trace.writes.length,0);
 assert.equal(JSON.parse(trace.created[0].documentJSON).content.body,'## Evidence');
 assert.ok(!trace.created[0].markdown.includes('Private sample writing'));
 console.log('PASS custom template picker retries one guarded filing with exact starter bytes and no clone or rewrite.');
 let pendingSave, durableCapture;
 await page.exposeFunction('acknowledgeCapturedWrite', json => new Promise(resolve => {
  pendingSave = () => { durableCapture = JSON.parse(json); resolve(); };
 }));
 await page.evaluate(()=>window.texttextOpenFile('Archive/Save acknowledgement.textpack'));
 await page.getByRole('button',{name:'Save linked page',exact:true}).click();
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='write'&&c.params.path==='Archive/Save acknowledgement.textpack'));
 const success=page.getByText('Source captured separately. Your writing is unchanged.');
 assert.equal(await success.count(),0);
 assert.equal(durableCapture,undefined);
 assert.ok(pendingSave);
 pendingSave();
 await success.waitFor();
 await page.close();
 assert.equal(durableCapture.content.body,'Keep these words and [save this page](https://capture.example.test/page).');
 assert.equal(durableCapture.content.fields.capturedSourceBody,'Independent captured page.');
 console.log('PASS local editor waits for a durable file write before reporting capture success.');
 assert.deepEqual(errors,[]);
 console.log('PASS ordinary folder names and root membership, saved views and scoped search after a move, and mixed files in a bookmark collection.');
 console.log('PASS batched titles at cold launch and after leaving an edited note.');
 console.log('PASS root and nested folder creation, scoped creation, and guarded filing with stable identity and content.');
 console.log('PASS open item relocation: pending local typing survives stable-identity folder move and saves at its new path.');

}finally{await browser?.close();await rm(dir,{recursive:true,force:true});}
