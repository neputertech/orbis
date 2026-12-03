import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright-core';

const root=path.resolve('.test-data/compatibility-probe');fs.mkdirSync(root,{recursive:true});
const fixture=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<!doctype html><title>Multilingual compatibility</title><style>body{font:24px Arial;background:white;color:black}p{margin:12px}</style><p id="latin">English text and symbols</p><p id="nepali">नेपाली भाषा परीक्षण नमस्ते संसार</p><p id="hindi">हिन्दी भाषा परीक्षण</p><p id="arabic">اللغة العربية</p><p id="cjk">日本語 中文 한국어</p><p id="emoji">😀 👍 🧑‍💻</p><p id="explicit" style="font-family:'Nirmala UI'">नेपाली भाषा परीक्षण</p>`)});
await new Promise(r=>fixture.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${fixture.address().port}`;
const clear=path.resolve('tools/engine-research/clearcote-win-pre25/chrome.exe');
const engines=[
 {name:'veil-masked',exe:'runtime/fingerprint/chrome.exe',args:['--fingerprint=1328173747','--fingerprint-platform=windows']},
 {name:'veil-system-fonts',exe:'runtime/fingerprint/chrome.exe',args:['--fingerprint=1328173747','--fingerprint-platform=windows','--disable-spoofing=font']},
 {name:'standard',exe:'runtime/browser/chromium-1254/chrome-win64/chrome.exe',args:[]},
 ...(fs.existsSync(clear)?[{name:'clearcote-amd',exe:clear,args:['--fingerprint=1328173747','--fingerprint-platform=windows','--fingerprint-gpu-vendor=Google Inc. (AMD)','--fingerprint-gpu-renderer=ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)']}]:[]),
];
const reports=[];
try{for(const e of engines){
 const context=await chromium.launchPersistentContext(path.join(root,e.name),{executablePath:path.resolve(e.exe),headless:!process.argv.includes('--headed'),viewport:{width:1050,height:650},args:[...e.args,'--lang=ne-NP','--accept-lang=ne-NP,ne','--no-first-run','--no-default-browser-check'],ignoreDefaultArgs:['--enable-automation']});
 try{const page=context.pages()[0];await page.goto(url);await page.evaluate(()=>document.fonts.ready);const cdp=await context.newCDPSession(page);await cdp.send('DOM.enable');await cdp.send('CSS.enable');const {root:doc}=await cdp.send('DOM.getDocument');const fonts={};for(const id of ['latin','nepali','hindi','arabic','cjk','emoji','explicit']){const {nodeId}=await cdp.send('DOM.querySelector',{nodeId:doc.nodeId,selector:'#'+id});fonts[id]=(await cdp.send('CSS.getPlatformFontsForNode',{nodeId})).fonts;}const gpu=await page.evaluate(()=>{const c=document.createElement('canvas'),g=c.getContext('webgl'),e=g?.getExtension('WEBGL_debug_renderer_info');return e?{vendor:g.getParameter(e.UNMASKED_VENDOR_WEBGL),renderer:g.getParameter(e.UNMASKED_RENDERER_WEBGL)}:null});await page.screenshot({path:path.join(root,e.name+'.png')});reports.push({name:e.name,fonts,gpu});console.log(JSON.stringify(reports.at(-1)));}finally{await context.close();}
}}finally{fs.writeFileSync(path.join(root,'results.json'),JSON.stringify(reports,null,2));fixture.closeAllConnections();fixture.close();}
