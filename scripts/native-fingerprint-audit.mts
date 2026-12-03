import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { BrowserManager } from '../app/browser';
import { defaultFingerprint, validateFingerprint, reportedMemory } from '../shared/fingerprint';
import type { Fingerprint } from '../shared/fingerprint';
import type { Profile } from '../shared/types';
const read = async () => {
 const g=globalThis as any,n=g.navigator; const initial={webgpu:!!n.gpu,ua:n.userAgent,platform:n.platform,language:n.language,languages:n.languages,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,cpu:n.hardwareConcurrency,memory:n.deviceMemory};
 const hash=async(value:any)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(n=>n.toString(16).padStart(2,'0')).join('');
 const canvas=typeof document!=='undefined'?document.createElement('canvas'):new OffscreenCanvas(240,60);canvas.width=240;canvas.height=60;const ctx=canvas.getContext('2d') as any;ctx.fillStyle='#fc173a';ctx.fillRect(2,3,130,42);ctx.font='19px Arial';ctx.fillStyle='#245fa8';ctx.fillText('Orbis fingerprint',7,28);
 let pixels;try{pixels=await hash(Array.from(ctx.getImageData(0,0,240,60).data));}catch(e:any){pixels=e.name;}
 const gc=typeof document!=='undefined'?document.createElement('canvas'):new OffscreenCanvas(100,100);const gl=gc.getContext('webgl') as WebGLRenderingContext|null;let gpu=null,webgl=null;
 if(gl){const ext=gl.getExtension('WEBGL_debug_renderer_info');gpu=ext?{vendor:gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),renderer:gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)}:null;gl.clearColor(.23,.34,.56,1);gl.clear(gl.COLOR_BUFFER_BIT);const bytes=new Uint8Array(400);gl.readPixels(0,0,10,10,gl.RGBA,gl.UNSIGNED_BYTE,bytes);webgl=await hash(Array.from(bytes));}
 let audio=null;if(g.OfflineAudioContext){const ac=new g.OfflineAudioContext(1,5000,44100);const osc=ac.createOscillator();const comp=ac.createDynamicsCompressor();osc.type='triangle';osc.frequency.value=10000;osc.connect(comp);comp.connect(ac.destination);osc.start();audio=await hash(Array.from((await ac.startRendering()).getChannelData(0)));}
 return {...initial,productMarker:Object.getOwnPropertySymbols(g).some(s=>String(s).includes('Orbis.realmAdapter')),webdriver:n.webdriver,webrtc:typeof g.RTCPeerConnection,dnt:n.doNotTrack,ch:await n.userAgentData?.getHighEntropyValues(['platformVersion','architecture','bitness','fullVersionList']),pixels,webgl,gpu,audio,screen:typeof screen!=='undefined'?{w:screen.width,h:screen.height,aw:screen.availWidth,ah:screen.availHeight,dpr:devicePixelRatio}:null};
};
const source=`const __name=(fn)=>fn;const read=${read.toString()};`;
const fixture=http.createServer((req,res)=>{
 if(req.url?.startsWith('/worker.js')){res.setHeader('Content-Type','application/javascript');res.end(source+`const initial=read();onmessage=async()=>postMessage(await initial);`);return;}
 if(req.url?.startsWith('/shared.js')){res.setHeader('Content-Type','application/javascript');res.end(source+`const initial=read();onconnect=e=>{e.ports[0].onmessage=async()=>e.ports[0].postMessage(await initial)};`);return;}
 if(req.url?.startsWith('/sw.js')){res.setHeader('Content-Type','application/javascript');res.end(source+`const initial=read();self.addEventListener('install',e=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('message',async e=>e.ports[0].postMessage(await initial));`);return;}
 if(req.url==='/headers'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.headers));return;}
 res.setHeader('Accept-CH','Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch');res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Native Orbis QA</title><div id="shape" style="width:103.347px;height:31.552px;font:15.7px Arial">Profile fingerprint</div>');
});
await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve));const port=(fixture.address() as any).port,url=`http://127.0.0.1:${port}`;
const root=path.resolve('.test-data',`native-fingerprint-${Date.now()}`);fs.mkdirSync(root,{recursive:true});
const vault={encrypt:(s:string)=>Buffer.from(s).toString('base64'),decrypt:(s:string)=>Buffer.from(s,'base64').toString()};
const manager=new BrowserManager({dataDir:root,resourceDir:path.resolve('runtime'),vault,onChange(){},onClosed:async()=>{}});
const reports:any[]=[];
function profile(name:string,changes:Partial<Fingerprint>={}):Profile{return {id:randomUUID(),name,group:'QA',tags:[],platform:'general',color:'#ed6868',notes:'',proxyId:null,extensionIds:[],startupUrls:[url],locale:'ne-NP',timezone:'Asia/Kathmandu',userAgent:'',syncEnabled:false,createdAt:'',updatedAt:'',lastOpenedAt:null,deletedAt:null,revision:1,syncRevision:null,syncedAt:null,fingerprint:validateFingerprint({...defaultFingerprint(17),timezoneMode:'manual',languageMode:'manual',geolocationMode:'manual',latitude:27.7172,longitude:85.324,doNotTrack:true,...changes})};}
async function inspect(p:Profile){
 const info=await manager.start(p,null,[],{headless:!process.argv.includes('--headed')});const browser=await chromium.connectOverCDP(info.endpoint!,{noDefaults:true});
 try{const page=browser.contexts()[0].pages().find(page=>page.url().startsWith(url))||browser.contexts()[0].pages()[0];await page.goto(url,{waitUntil:'load'});const main=await page.evaluate(`(()=>{const __name=(fn)=>fn;return (${read.toString()})()})()`);
  const worker=await page.evaluate(()=>new Promise((resolve,reject)=>{const w=new Worker('/worker.js');w.onmessage=e=>{resolve(e.data);w.terminate();};w.onerror=reject;w.postMessage(1);setTimeout(()=>reject(Error('Worker timed out')),15000);}));
  const shared=await page.evaluate(()=>new Promise((resolve,reject)=>{const w=new SharedWorker('/shared.js');w.port.onmessage=e=>{resolve(e.data);w.port.close();};w.onerror=reject;w.port.start();w.port.postMessage(1);setTimeout(()=>reject(Error('Shared worker timed out')),15000);}));
  const service=await page.evaluate(async()=>{const reg=await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;const worker=reg.active||reg.waiting||reg.installing!;return new Promise((resolve,reject)=>{const channel=new MessageChannel();channel.port1.onmessage=e=>resolve(e.data);worker.postMessage(1,[channel.port2]);setTimeout(()=>reject(Error('Service worker timed out')),15000);});});
  const crossFrame=await page.evaluate(async(url)=>{const frame=document.createElement('iframe');frame.src=url;document.body.append(frame);await new Promise<void>(resolve=>frame.onload=()=>resolve());},`http://localhost:${port}`);
  const child=page.frames().find(f=>f.url().startsWith('http://localhost:'))!;const frame=await child.evaluate(`(()=>{const __name=(fn)=>fn;return (${read.toString()})()})()`);
  const headers=await page.evaluate(async()=>fetch('/headers').then(r=>r.json()));
  const shape=await page.locator('#shape').evaluate(node=>node.getBoundingClientRect().toJSON());
  const record={name:p.name,id:p.id,fingerprint:p.fingerprint,engine:info.engine,main,worker,shared,service,frame,shape,headers};reports.push(record);
  console.log(JSON.stringify({name:p.name,main:{cpu:main.cpu,memory:main.memory,pixels:main.pixels,webgl:main.webgl,webgpu:main.webgpu,webrtc:main.webrtc,dnt:main.dnt,gpu:main.gpu},workers:[worker,shared,service].map((v:any)=>({pixels:v.pixels,webgl:v.webgl,webgpu:v.webgpu}))}));
  return record;
 }finally{await manager.stop(p.id);await browser.close();}
}
try{
 if(process.argv.includes('--probe')){await inspect(profile('Probe mixed modes',{canvas:'noise',webgl:'real'}));}else{
 const first=await inspect(profile('Native seed 17'));const second=await inspect(profile('Native seed 18',{seed:18,gpuIndex:18}));
 const real=await inspect(profile('Real surfaces',{canvas:'real',webgl:'real',webglInfo:'real',audio:'real',clientRects:'real',fonts:'real',webgpu:true,webrtc:'real'}));
 const mixed=await inspect(profile('Mixed modes',{canvas:'noise',webgl:'real',audio:'off',webrtc:'off'}));
 await inspect(profile('WebGL noise with real Canvas',{canvas:'real',webgl:'noise'}));
 const off=await inspect(profile('Blocked surfaces',{canvas:'off',webgl:'off',audio:'off',webrtc:'off'}));
 await inspect(profile('Native 4 GB',{seed:3,gpuIndex:3}));
 await inspect(profile('Windows 11 identity',{osVersion:'15.0.0'}));
 await inspect(profile('macOS identity',{os:'macos',osVersion:'14.0.0',architecture:'arm'}));
 await inspect(profile('Linux identity',{os:'linux',osVersion:'6.8.0',architecture:'x86'}));
 const custom=profile('Custom user agent');custom.userAgent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Orbis-QA/0.5.0';await inspect(custom);
 for(const record of reports){for(const [realm,value] of Object.entries(record).filter(([k])=>['main','worker','shared','service','frame'].includes(k)) as [string,any][]){assert.equal(value.productMarker,false,`${record.name}/${realm}: page marker`);assert.equal(value.cpu,record.fingerprint.cpu,`${record.name}/${realm}: CPU`);assert.equal(value.memory,reportedMemory(record.fingerprint.seed),`${record.name}/${realm}: memory`);assert.equal(value.language,'ne-NP',`${record.name}/${realm}: language`);assert.equal(value.timezone,'Asia/Katmandu',`${record.name}/${realm}: timezone`);assert.equal(value.webgpu,record.fingerprint.webgpu,`${record.name}/${realm}: WebGPU`);assert.equal(value.ua,record.main.ua,`${record.name}/${realm}: UA`);assert.equal(value.ch.architecture,record.fingerprint.architecture,`${record.name}/${realm}: architecture`);assert.equal(value.ch.platform,record.fingerprint.os==='windows'?'Windows':record.fingerprint.os==='macos'?'macOS':'Linux',`${record.name}/${realm}: OS`);assert.equal(value.ch.platformVersion,record.fingerprint.osVersion,`${record.name}/${realm}: Client Hints`);if(record.fingerprint.webgl==='off')assert.equal(value.gpu,null,`${record.name}/${realm}: WebGL off`);if(record.fingerprint.canvas==='off')assert.equal(value.pixels,'SecurityError',`${record.name}/${realm}: Canvas off`);}}
 assert.notEqual(first.main.pixels,second.main.pixels);assert.notEqual(first.main.audio,second.main.audio);assert.notEqual(first.main.gpu.renderer,second.main.gpu.renderer);assert.notDeepEqual(first.shape,real.shape);assert.equal(mixed.main.webgl,real.main.webgl);assert.notEqual(mixed.main.pixels,real.main.pixels);assert.equal(mixed.main.audio,null);assert.equal(mixed.main.webrtc,'undefined');assert.equal(off.main.pixels,'SecurityError');assert.equal(off.main.gpu,null);assert.equal(first.headers.dnt,'1');
 console.log('Native fingerprint cross-realm assertions passed');}
}finally{fs.mkdirSync('docs/qa',{recursive:true});fs.writeFileSync('docs/qa/native-fingerprint-0.5.0.json',JSON.stringify({at:new Date().toISOString(),reports},null,2));await manager.closeAll();fixture.closeAllConnections();fixture.close();}
