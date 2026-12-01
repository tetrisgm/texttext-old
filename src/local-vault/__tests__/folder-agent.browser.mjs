import assert from 'node:assert/strict';
import {buildLocalVault} from '../../../scripts/build-local-vault.mjs';
import {mkdtemp,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const dir=await mkdtemp(path.join(tmpdir(),'folder-agent-'));await symlink(path.join(process.cwd(),'node_modules'),path.join(dir,'node_modules'));
import {chromium} from 'playwright';
const webFixture=process.env.TEXTTEXT_WEB_FOLDER_AGENT==='1';
const ask = 'Create a **note** in this folder';
const reply = [
  'Created **one note**.',
  '',
  '- [Disposable walkthrough note](</Users/example/My Notes/Disposable walkthrough note.textpack>)',
  '- [Workspace guide](https://example.com/guide)',
  '- [Unsafe destination](javascript:alert%281%29)',
  '- [Network path](//example.com/guide)',
  '',
  '<iframe src="https://untrusted.test/embed"></iframe>',
  '',
  '![Preview image](https://untrusted.test/image.png)',
].join('\n');
const contents=`import React from 'react';import{createRoot}from'react-dom/client';import{VaultApp}from'./src/local-vault/VaultApp';import{setVaultTransport}from'./src/local-vault/bridge';import{createFolderViewPack}from'./src/local-vault/folder-view';import{openPack}from'./src/local-vault/pack';import{requireBuiltinTemplate}from'./src/lib/presentation/templates';
window.webFixture=${webFixture};window.workspace='vault:one';window.calls=[];let file=openPack(createFolderViewPack('Notes',requireBuiltinTemplate('texttext.note')).bytes,'Notes/Folder view.textpack','hash').file;
setVaultTransport(async(method,params)=>{window.calls.push({method,params});if(method==='workspaceAccess')return fetch('/fixture/access').then(response=>response.json());if(method==='list')return{root:window.workspace,name:'Test',folders:['Notes','Other'],items:[{path:file.path}],fullAccess:true,canCreateContent:true};if(method==='folderViews')return{files:params.folder==='Notes'?[file]:[]};if(method==='connection')return{connected:true,available:true,root:window.workspace};if(method==='collaborationConfig')return null;if(method==='read')return file;if(method==='preview')return{title:'Folder view'};if(method==='templates')return{files:[]};if(method==='agentStatus')return{state:'ready',message:'Ready'};if(method==='agentSend'){if(params.prompt===${JSON.stringify(ask)})window.dispatchEvent(new CustomEvent('texttext:vault-agent',{detail:{type:'final-text',taskId:params.taskId,text:${JSON.stringify(reply)}}}));if(window.webFixture&&!window.holdTurn)window.dispatchEvent(new CustomEvent('texttext:vault-agent',{detail:{type:'write-proposals',taskId:params.taskId,proposals:[{id:'00000000-0000-4000-8000-000000000001',kind:'workspace',tool:'create_item',title:'Create in folder',summary:'Create the requested note',arguments:{folder_path:params.folderPath,title:'New note'}}]}}));if(!window.holdTurn)window.dispatchEvent(new CustomEvent('texttext:vault-agent',{detail:{type:'turn-completed',taskId:params.taskId}}));return{}};return{}});
createRoot(document.getElementById('root')).render(<VaultApp allowFolderPicker={${!webFixture}} webAssistant={${webFixture}}/>);`;
await writeFile(path.join(dir,'entry.tsx'),contents.replaceAll("'./src/", "'"+process.cwd()+"/src/"));
await buildLocalVault({entry:path.join(dir,'entry.tsx'),output:dir});
const browser=await chromium.launch();
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://folder.test/**',r=>r.request().url().includes('/api/ai/proposals/')?r.fulfill({json:r.request().method()==='GET'?{proposal:{id:'00000000-0000-4000-8000-000000000001',kind:'workspace',tool:'create_item',title:'Create in folder',summary:'Create note',arguments:{title:'New note'},status:'pending'}}:{receipt:{text:'Created in folder'}}}):r.request().url().includes('/access')?r.fulfill({json:{fullAccess:true,isOwner:true,canEditContent:true,canCreateContent:true,canComment:true,canManageShares:true,grants:[]}}):r.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}));await page.goto('https://folder.test');await page.addStyleTag({content:await readFile(path.join(dir,'app.css'),'utf8')});await page.addScriptTag({content:await readFile(path.join(dir,'app.js'),'utf8')});
 await page.locator('summary').filter({hasText:'Notes'}).first().click();
 await page.getByText('More',{exact:true}).click();await page.getByRole('button',{name:'Add agent',exact:true}).click();
 const composer=page.getByRole('textbox',{name:'Message assistant'});await composer.waitFor();
 await composer.fill(ask);await page.getByRole('button',{name:'Start task',exact:true}).click();
 await page.waitForFunction(()=>window.calls.some(c=>c.method==='agentSend'));
 const sent=await page.evaluate(()=>window.calls.find(c=>c.method==='agentSend').params);
 assert.equal(sent.scope,'folder');assert.equal(sent.folderPath,'Notes');assert.equal(sent.path,undefined);
 const assistantReply = page.locator('.vault-assistant-message.is-assistant');
 await assistantReply.getByText('one note', { exact: true }).waitFor({ timeout: 5000 });
 assert.equal(await assistantReply.locator('p strong').textContent(), 'one note');
 assert.equal(await assistantReply.getByRole('listitem').count(), 4);
 assert.equal(await assistantReply.getByRole('link').count(), 1);
 assert.equal(await assistantReply.getByRole('link', {name:'Workspace guide'}).getAttribute('href'), 'https://example.com/guide');
 assert.equal(await assistantReply.getByText('Disposable walkthrough note', {exact:true}).isVisible(), true);
 assert.doesNotMatch(await assistantReply.textContent(), /\/Users\/|iframe/);
 assert.equal(await assistantReply.locator('img, iframe').count(), 0);
 assert.equal(await page.locator('.vault-assistant-message.is-user p').textContent(), ask);
 assert.equal(await assistantReply.evaluate(el => el.querySelector('p').getBoundingClientRect().left === el.getBoundingClientRect().left), true);
 for(const colorScheme of ['light','dark']){await page.emulateMedia({colorScheme});await page.screenshot({path:'/tmp/texttext-folder-agent-'+colorScheme+'.png'});}
 // Folder drafts must follow navigation without carrying the previous prompt.
 await composer.fill('Notes draft stays in Notes');
 await page.locator('summary').filter({hasText:'Other'}).first().click();
 await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Message assistant"]')?.value==='');
 await composer.fill('Other draft stays in Other');
 await page.locator('summary').filter({hasText:'Notes'}).first().click();
 await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Message assistant"]')?.value==='Notes draft stays in Notes');
 // An in-flight Notes task stays fenced there while the selection changes.
 await page.evaluate(()=>window.holdTurn=true);
 await page.getByRole('button',{name:'Start task',exact:true}).click();
 await page.waitForFunction(()=>window.calls.filter(c=>c.method==='agentSend').length===2);
 await page.locator('summary').filter({hasText:'Other'}).first().click();
 await page.getByRole('button',{name:'Stop',exact:true}).waitFor();
 const running=await page.evaluate(()=>window.calls.filter(c=>c.method==='agentSend').at(-1).params);
 assert.equal(running.folderPath,'Notes');
 await page.evaluate(taskId=>{window.holdTurn=false;window.dispatchEvent(new CustomEvent('texttext:vault-agent',{detail:{type:'turn-completed',taskId}}));},running.taskId);
 await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Message assistant"]')?.value==='Other draft stays in Other');
 await page.getByRole('button',{name:'Start task',exact:true}).click();
 await page.waitForFunction(()=>window.calls.filter(c=>c.method==='agentSend').length===3);
 assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.method==='agentSend').at(-1).params.folderPath),'Other');
 // Empty root is a valid explicit folder target, not a missing item target.
 await page.getByRole('button',{name:'TextText',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Message assistant"]')?.value==='');
 await composer.fill('Create in workspace root');await page.getByRole('button',{name:'Start task',exact:true}).click();
 await page.waitForFunction(()=>window.calls.filter(c=>c.method==='agentSend').length===4);
 const rootSend=await page.evaluate(()=>window.calls.filter(c=>c.method==='agentSend').at(-1).params);
 assert.equal(rootSend.scope,'folder');assert.equal(rootSend.folderPath,'');assert.equal(rootSend.path,undefined);
 if(webFixture){await page.getByRole('button',{name:'Approve change',exact:true}).waitFor();await page.getByRole('button',{name:'Approve change',exact:true}).click();await page.getByText('Created in folder',{exact:true}).waitFor();}
 assert.deepEqual(errors,[]);
 console.log('PASS native folder agent: explicit dispatch, safe Markdown replies, isolated drafts, active-turn navigation fence, root scope.');

}finally{await browser.close();await rm(dir,{recursive:true,force:true});}
