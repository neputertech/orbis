import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {BrowserManager} from '../app/browser';
import {defaultFingerprint,validateFingerprint} from '../shared/fingerprint';
import type {Profile} from '../shared/types';

test('closing the final browser window recovers its latest persistent cookies, localStorage and IndexedDB before sync',{timeout:90000},async()=>{
  const server=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.setHeader('Cache-Control','public, max-age=86400');res.end('<!doctype html><title>Close fixture</title><script>localStorage.pageLoads=String(Number(localStorage.pageLoads||0)+1)</script>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${(server.address() as any).port}`;
  const root=path.resolve('.test-data',`close-${randomUUID()}`);fs.mkdirSync(root,{recursive:true});let completed=false;
  const manager=new BrowserManager({dataDir:root,resourceDir:path.resolve('runtime'),vault:{encrypt:s=>Buffer.from(s).toString('base64'),decrypt:s=>Buffer.from(s,'base64').toString()},onChange(){},async onClosed(_id,complete){completed=complete;}});
  const profile:Profile={id:randomUUID(),name:'Normal close',group:'',tags:[],platform:'general',color:'#ed6868',notes:'',proxyId:null,extensionIds:[],startupUrls:[url],locale:'en-US',timezone:'UTC',userAgent:'',syncEnabled:false,createdAt:'',updatedAt:'',lastOpenedAt:null,deletedAt:null,revision:1,syncRevision:null,syncedAt:null,fingerprint:validateFingerprint({...defaultFingerprint(17),timezoneMode:'manual',languageMode:'manual',geolocationMode:'real',ports:'real'})};
  try{
    const runtime=await manager.start(profile,null,[],{headless:true}),client=await chromium.connectOverCDP(runtime.endpoint!,{noDefaults:true});const page=client.contexts()[0].pages().find(p=>p.url().startsWith(url))!;
    await page.evaluate(async()=>{document.cookie='last=persistent;max-age=86400;path=/';document.cookie='session=latest;path=/';localStorage.setItem('last','latest');await new Promise<void>((resolve,reject)=>{const open=indexedDB.open('last',1);open.onupgradeneeded=()=>open.result.createObjectStore('values');open.onerror=reject;open.onsuccess=()=>{const db=open.result,tx=db.transaction('values','readwrite');tx.objectStore('values').put('latest','key');tx.oncomplete=()=>{db.close();resolve();};};});});
    // Close via the page/window path, without BrowserManager.stop.
    const cdp=await client.newBrowserCDPSession();await cdp.send('Browser.close').catch(()=>{});
    for(let i=0;i<200&&!completed;i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(completed,true);const state=await manager.exportState(profile.id);
    assert.ok(state.cookies.some(c=>c.name==='last'&&c.value==='persistent'));
    assert.ok(state.cookies.some(c=>c.name==='session'&&c.value==='latest'),'session cookies survive normal close recovery');
    const origin=state.origins.find(o=>o.origin===url)!;assert.ok(origin.localStorage.some(v=>v.name==='last'&&v.value==='latest'));assert.ok(origin.indexedDB?.some((v:any)=>v.name==='last'));
    assert.equal(origin.localStorage.find(v=>v.name==='pageLoads')?.value,'1','Recovery executed a cached website page');
    await client.close();
    await manager.importLocalStorage(profile.id,[{origin:url,localStorage:[{name:'imported',value:'merged'}]}]);
    profile.bookmarks=[{name:'Local fixture',url:url+'/'}];
    const again=await manager.start(profile,null,[],{headless:true}),second=await chromium.connectOverCDP(again.endpoint!,{noDefaults:true});
    const restored=second.contexts()[0].pages().find(p=>p.url().startsWith(url))!;
    assert.deepEqual(await restored.evaluate(()=>[localStorage.getItem('last'),localStorage.getItem('imported')]),['latest','merged']);const restoredCookies=await restored.evaluate(()=>document.cookie);assert.ok(restoredCookies.includes('last=persistent'));assert.ok(restoredCookies.includes('session=latest'),'Session cookies survive local profile reopen');
    await restored.evaluate(()=>{document.cookie='session=;max-age=0;path=/';});
    await manager.stop(profile.id);await second.close();
    const thirdRun=await manager.start(profile,null,[],{headless:true}),third=await chromium.connectOverCDP(thirdRun.endpoint!,{noDefaults:true});const loggedOut=third.contexts()[0].pages().find(p=>p.url().startsWith(url))!;assert.ok(!(await loggedOut.evaluate(()=>document.cookie)).includes('session=latest'),'A cleared session cookie was resurrected');await manager.stop(profile.id);await third.close();
    const bookmarks=JSON.parse(fs.readFileSync(path.join(root,'browsers',profile.id,'Default','Bookmarks'),'utf8'));assert.ok(bookmarks.roots.bookmark_bar.children.some((folder:any)=>folder.name==='Orbis'&&folder.children.some((b:any)=>b.name==='Local fixture')));
  }finally{await manager.closeAll();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});

test('closing the final visible tab stops the profile and completes its snapshot',{timeout:90000},async()=>{
  const server=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Final window fixture</title>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${(server.address() as any).port}`;
  let completed=false;const manager=new BrowserManager({dataDir:path.resolve('.test-data/window-close-'+randomUUID()),resourceDir:path.resolve('runtime'),vault:{encrypt:s=>Buffer.from(s).toString('base64'),decrypt:s=>Buffer.from(s,'base64').toString()},onChange(){},onClosed:async(_id,complete)=>{completed=complete;}});
  const profile={id:randomUUID(),name:'Final window QA',group:'QA',tags:[],platform:'general',color:'#ed6868',notes:'',syncEnabled:false,createdAt:'',updatedAt:'',lastOpenedAt:null,deletedAt:null,revision:1,syncRevision:null,syncedAt:null,proxyId:null,extensionIds:[],startupUrls:[url],locale:'en-US',timezone:'UTC',userAgent:'',fingerprint:validateFingerprint({...defaultFingerprint(17),timezoneMode:'manual',languageMode:'manual',geolocationMode:'real'})} as Profile;
  try{const runtime=await manager.start(profile,null,[],{headless:false}),client=await chromium.connectOverCDP(runtime.endpoint!,{noDefaults:true});const page=client.contexts()[0].pages().find(p=>p.url().startsWith(url))!;await page.evaluate(()=>localStorage.setItem('finalWindow','saved'));await page.close({runBeforeUnload:true}).catch(()=>{});for(let i=0;i<200&&!completed;i++)await new Promise(r=>setTimeout(r,100));assert.equal(completed,true);assert.equal(manager.getRuntime().find(r=>r.id===profile.id)?.status,'stopped');assert.ok((await manager.exportState(profile.id)).origins.some(o=>o.localStorage.some(v=>v.name==='finalWindow'&&v.value==='saved')));await client.close();}
  finally{await manager.closeAll();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
