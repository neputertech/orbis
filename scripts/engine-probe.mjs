import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
const executable = path.resolve('tools/engine-research/veil-win-0.10.27/chrome.exe');
const server = http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/worker.js'?'application/javascript':'text/html');res.end(req.url==='/worker.js'?`onmessage=async()=>postMessage({cpu:navigator.hardwareConcurrency,memory:navigator.deviceMemory,ua:navigator.userAgent,platform:navigator.platform,language:navigator.language,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,ch:await navigator.userAgentData?.getHighEntropyValues(['platformVersion','architecture','bitness','fullVersionList'])})`:'<!doctype html><body><div id="shape" style="width:103.347px;height:31.552px;font:15.7px Arial">Profile fingerprint</div></body>');});
await new Promise(r=>server.listen(0,'127.0.0.1',r)); const url=`http://127.0.0.1:${server.address().port}`;
const reports=[];
try {
 for(const [name,extra] of [['real',[]],['seed17',['--fingerprint=17']],['seed18',['--fingerprint=18']],['real-surfaces',['--fingerprint=17','--disable-spoofing=font,audio,canvas,clientrects,gpu']],['blocked',['--fingerprint=17','--disable-reading-from-canvas','--disable-webgl','--disable-blink-features=WebGPU,WebRTC']]]){
  const dir=path.resolve('.test-data/engine-probe',`${Date.now()}-${name}`);await fs.mkdir(dir,{recursive:true});
  const context=await chromium.launchPersistentContext(dir,{executablePath:executable,headless:true,viewport:null,chromiumSandbox:true,ignoreDefaultArgs:['--enable-automation','--disable-extensions'],args:['--no-first-run','--fingerprint-platform=windows','--fingerprint-platform-version=10.0.0','--fingerprint-brand=Chrome','--fingerprint-hardware-concurrency=12','--fingerprint-screen-width=1536','--fingerprint-screen-height=864','--fingerprint-screen-avail-width=1536','--fingerprint-screen-avail-height=824','--timezone=Asia/Kathmandu','--lang=ne-NP','--accept-lang=ne-NP,ne',...extra]});
  try {const page=context.pages()[0];await page.goto(url);
   const observed=await page.evaluate(async()=>{
    const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(typeof value==='string'?value:JSON.stringify(value))))).map(n=>n.toString(16).padStart(2,'0')).join('');
    const c=document.createElement('canvas');c.width=230;c.height=50;const ctx=c.getContext('2d');ctx.fillStyle='#fc173a';ctx.fillRect(2,3,130,42);ctx.font='19px Arial';ctx.fillStyle='#245fa8';ctx.fillText('Orbis fingerprint',7,28);
    let canvas;try{canvas=await hash(c.toDataURL())}catch(e){canvas=e.name}
    const gl=document.createElement('canvas').getContext('webgl');let gpu=null;
    if(gl){const ext=gl.getExtension('WEBGL_debug_renderer_info');gpu=ext?{vendor:gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),renderer:gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)}:null}
    let audio;try{const ac=new OfflineAudioContext(1,5000,44100);const osc=ac.createOscillator();const comp=ac.createDynamicsCompressor();osc.type='triangle';osc.frequency.value=10000;osc.connect(comp);comp.connect(ac.destination);osc.start();const data=(await ac.startRendering()).getChannelData(0);audio=await hash(Array.from(data));}catch(e){audio=e.message}
    const worker=await new Promise((resolve,reject)=>{const w=new Worker('/worker.js');w.onmessage=e=>{resolve(e.data);w.terminate()};w.onerror=reject;w.postMessage(1)});
    return {cpu:navigator.hardwareConcurrency,memory:navigator.deviceMemory,ua:navigator.userAgent,platform:navigator.platform,language:navigator.language,languages:navigator.languages,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,webdriver:navigator.webdriver,ch:await navigator.userAgentData?.getHighEntropyValues(['platformVersion','architecture','bitness','fullVersionList']),screen:{w:screen.width,h:screen.height,aw:screen.availWidth,ah:screen.availHeight,dpr:devicePixelRatio},canvas,audio,rect:document.querySelector('#shape').getBoundingClientRect().toJSON(),gpu,webgpu:!!navigator.gpu,webrtc:typeof RTCPeerConnection,worker};
   });reports.push({name,observed});console.log(JSON.stringify({name,...observed}));
  }finally{await context.close()}
 }
 await fs.mkdir('docs/qa',{recursive:true});await fs.writeFile('docs/qa/engine-probe.json',JSON.stringify(reports,null,2));
} finally {server.closeAllConnections();server.close()}
