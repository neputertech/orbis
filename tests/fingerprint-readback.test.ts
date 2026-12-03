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

function probe(){
  const g=globalThis as any;
  const canvas=typeof document==='undefined'?new OffscreenCanvas(4,3):document.createElement('canvas');canvas.width=4;canvas.height=3;
  const gl=canvas.getContext('webgl2') as WebGL2RenderingContext;if(!gl)throw Error('WebGL2 unavailable');
  gl.clearColor(0.5,0.4,0.3,1);gl.clear(gl.COLOR_BUFFER_BIT);
  gl.pixelStorei(gl.PACK_ROW_LENGTH,7);gl.pixelStorei(gl.PACK_SKIP_ROWS,1);gl.pixelStorei(gl.PACK_SKIP_PIXELS,1);
  const direct=new Uint8Array(120).fill(77);gl.readPixels(0,0,4,3,gl.RGBA,gl.UNSIGNED_BYTE,direct,4);
  const buffer=gl.createBuffer()!;gl.bindBuffer(gl.PIXEL_PACK_BUFFER,buffer);gl.bufferData(gl.PIXEL_PACK_BUFFER,new Uint8Array(120).fill(77),gl.STREAM_READ);
  gl.readPixels(0,0,4,3,gl.RGBA,gl.UNSIGNED_BYTE,4);
  const packed=new Uint8Array(120);gl.getBufferSubData(gl.PIXEL_PACK_BUFFER,0,packed);
  const copy=gl.createBuffer()!;gl.bindBuffer(gl.COPY_READ_BUFFER,buffer);gl.bindBuffer(gl.COPY_WRITE_BUFFER,copy);gl.bufferData(gl.COPY_WRITE_BUFFER,120,gl.STREAM_READ);gl.copyBufferSubData(gl.COPY_READ_BUFFER,gl.COPY_WRITE_BUFFER,0,0,120);
  const copied=new Uint8Array(120);gl.getBufferSubData(gl.COPY_WRITE_BUFFER,0,copied);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);
  const invalid=new Uint8Array(120).fill(77);gl.readPixels(0,0,-1,1,gl.RGBA,gl.UNSIGNED_BYTE,invalid);
  return {marker:g[Symbol.for('Orbis.realmAdapter.v1')]===true,symbols:Object.getOwnPropertySymbols(g).map(s=>Symbol.keyFor(s)).filter(Boolean),direct:[...direct],packed:[...packed],copied:[...copied],invalid:[...invalid],invalidError:gl.getError()};
}

test('independent WebGL noise covers typed arrays, packed buffers, copied buffers, offsets and workers without a page marker',{timeout:90000},async(t)=>{
  const expression=`(()=>{const __name=(fn)=>fn;return (${probe.toString()})()})()`;
  const server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/worker.js'?'text/javascript':'text/html');res.end(req.url==='/worker.js'?`postMessage(${expression});`:'<!doctype html><title>Readback QA</title>');});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${(server.address() as any).port}`;
  const root=path.resolve('.test-data',`readback-${randomUUID()}`);fs.mkdirSync(root,{recursive:true});
  const manager=new BrowserManager({dataDir:root,resourceDir:path.resolve('runtime'),vault:{encrypt:s=>Buffer.from(s).toString('base64'),decrypt:s=>Buffer.from(s,'base64').toString()},onChange(){},async onClosed(){}});
  const results:any[]=[];
  try{for(const mode of ['real','noise'] as const){
    const p:Profile={id:randomUUID(),name:'Readback',group:'',tags:[],platform:'general',color:'#ed6868',notes:'',proxyId:null,extensionIds:[],startupUrls:[url],locale:'en-US',timezone:'UTC',userAgent:'',syncEnabled:false,createdAt:'',updatedAt:'',lastOpenedAt:null,deletedAt:null,revision:1,syncRevision:null,syncedAt:null,fingerprint:validateFingerprint({...defaultFingerprint(17),canvas:'real',webgl:mode,timezoneMode:'manual',languageMode:'manual',geolocationMode:'real',ports:'real'})};
    const runtime=await manager.start(p,null,[],{headless:true});const client=await chromium.connectOverCDP(runtime.endpoint!,{noDefaults:true});
    try{
      const page=client.contexts()[0].pages().find(p=>p.url().startsWith(url))!;
      // GPU-less CI machines may offer no WebGL2 at all; this test still runs in full on real hardware.
      const main:any=await page.evaluate(expression).catch(error=>{if(process.env.CI&&/WebGL2 unavailable/.test(String(error)))return null;throw error;});
      if(!main){t.skip('WebGL2 is not available on this CI machine (no GPU)');return;}
      const worker:any=await page.evaluate(()=>new Promise((resolve,reject)=>{const w=new Worker('/worker.js');w.onmessage=e=>{resolve(e.data);w.terminate();};w.onerror=reject;}));
      for(const value of [main,worker]){assert.equal(value.marker,false);assert.ok(!value.symbols.some((s:string)=>s.includes('Orbis')));assert.deepEqual(value.direct,value.packed);assert.deepEqual(value.packed,value.copied);assert.ok(value.invalid.every((v:number)=>v===77));assert.notEqual(value.invalidError,0);}
      assert.deepEqual(main.direct,worker.direct);results.push(main);
    }finally{await manager.stop(p.id);await client.close();}
  }
  assert.notDeepEqual(results[0].direct,results[1].direct);assert.notDeepEqual(results[0].packed,results[1].packed);
  }finally{await manager.closeAll();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
