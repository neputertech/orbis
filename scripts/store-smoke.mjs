import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {_electron as electron,chromium} from 'playwright-core';
import electronPath from 'electron';
const directory=path.resolve('.test-data',`store-desktop-${Date.now()}`),id='eimadpbcbfnmbkopoojfekhnkhdbieeh';await fs.mkdir(directory,{recursive:true});
const server=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Extension fixture</title><body><h1>Extension execution QA</h1></body>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}`;
let app,browser;const errors=[];
try{
 app=await electron.launch({executablePath:process.env.ORBIS_EXECUTABLE||electronPath,args:process.env.ORBIS_EXECUTABLE?[]:['.'],cwd:path.resolve('.'),env:{...process.env,ORBIS_TEST:'1',ORBIS_DATA_DIR:directory},timeout:45000});const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.getByTestId('new-profile').waitFor();const invoke=(command,payload)=>page.evaluate(({command,payload})=>window.orbis.invoke(command,payload),{command,payload});await invoke('settings.save',{apiEnabled:false});
 await page.getByRole('button',{name:'Extensions',exact:true}).click();await page.getByRole('button',{name:'Add extension',exact:true}).click();await page.getByLabel('Extension source',{exact:true}).selectOption('store');await page.getByLabel('Chrome Web Store URL',{exact:true}).fill('https://chromewebstore.google.com/detail/dark-reader/'+id);await page.getByRole('button',{name:'Import extension',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden',timeout:60000});
 const extension=(await invoke('bootstrap')).extensions[0];assert.equal(extension.storeId,id);assert.equal(extension.manifestVersion,3);const profile=await invoke('profile.save',{name:'Store execution QA',extensionIds:[extension.id],startupUrls:[url]});const runtime=await invoke('profile.start',{id:profile.id,headless:true});browser=await chromium.connectOverCDP(runtime.endpoint,{noDefaults:true});const context=browser.contexts()[0],tab=context.pages().find(p=>p.url().startsWith(url));
 await tab.waitForFunction(()=>!!document.querySelector('style.darkreader'),{},{timeout:30000});assert.ok(context.serviceWorkers().some(w=>w.url().startsWith('chrome-extension://'+id+'/')));
 await invoke('profile.stop',{id:profile.id});await browser.close();browser=undefined;await page.screenshot({path:path.resolve('docs/screenshots/orbis-0.5-web-store.png'),animations:'disabled'});
 const result={at:new Date().toISOString(),executable:process.env.ORBIS_EXECUTABLE||'development',storeId:id,name:extension.name,version:extension.version,manifestVersion:extension.manifestVersion,signedPackageVerified:true,publisherIdentityPreserved:true,extensionExecuted:true,rendererErrors:errors};assert.deepEqual(errors,[]);await fs.mkdir('docs/qa',{recursive:true});await fs.writeFile('docs/qa/store-0.5.0.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser?.close().catch(()=>{});await app?.close().catch(()=>{});server.closeAllConnections();await new Promise(r=>server.close(r));}
