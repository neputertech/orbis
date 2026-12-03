import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import dgram from 'node:dgram';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { BrowserManager } from '../app/browser';
import { defaultFingerprint, validateFingerprint } from '../shared/fingerprint';
import { parseCookieInput } from '../shared/profile-import';
import type { Fingerprint } from '../shared/fingerprint';
import type { Profile } from '../shared/types';

test('native profiles enforce ports and UDP policy, preserve cookies across engine migration, and keep masked device selection usable', {timeout:120000},async()=>{
  const root=path.resolve('.test-data',`native-behavior-${Date.now()}`);fs.mkdirSync(root,{recursive:true});
  const vault={encrypt:(value:string)=>Buffer.from(value).toString('base64'),decrypt:(value:string)=>Buffer.from(value,'base64').toString()};
  let blockedHits=0;const blocked=http.createServer((_req,res)=>{blockedHits++;res.end('must not be reached');});
  const fixture=http.createServer((req,res)=>{if(req.url==='/headers'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.headers));return;}res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Orbis behavior QA</title><h1>Local fixture</h1>');});
  await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve));await new Promise<void>(resolve=>blocked.listen(0,'127.0.0.1',resolve));
  const port=(fixture.address() as any).port,blockedPort=(blocked.address() as any).port,url=`http://127.0.0.1:${port}`;
  const udp=dgram.createSocket('udp4');let packets=0;udp.on('message',()=>packets++);await new Promise<void>(resolve=>udp.bind(0,'127.0.0.1',resolve));const stunPort=udp.address().port;
  const manager=new BrowserManager({dataDir:root,resourceDir:path.resolve('runtime'),vault,onChange(){},onClosed:async()=>{}});
  const make=(changes:Partial<Fingerprint>):Profile=>({id:randomUUID(),name:'Native browser QA',group:'',status:'Ready',tags:[],platform:'general',color:'#ed6868',notes:'',proxyId:null,extensionIds:[],startupUrls:[url],locale:'en-GB',timezone:'Europe/London',userAgent:'',syncEnabled:false,createdAt:'',updatedAt:'',lastOpenedAt:null,deletedAt:null,revision:1,syncRevision:null,syncedAt:null,fingerprint:validateFingerprint({...defaultFingerprint(99),timezoneMode:'manual',languageMode:'manual',geolocationMode:'manual',latitude:27.7172,longitude:85.324,doNotTrack:true,...changes})});
  const open=async(p:Profile)=>{const runtime=await manager.start(p,null,[],{headless:true});const browser=await chromium.connectOverCDP(runtime.endpoint!,{noDefaults:true});const context=browser.contexts()[0],page=context.pages().find(page=>page.url().startsWith(url))||context.pages()[0];await page.goto(url,{waitUntil:'load'});return {runtime,browser,context,page};};
  const ice=async(page:any)=>page.evaluate((port:number)=>new Promise(resolve=>{const pc=new RTCPeerConnection({iceServers:[{urls:`stun:127.0.0.1:${port}`}]});pc.createDataChannel('qa');pc.createOffer().then(offer=>pc.setLocalDescription(offer));setTimeout(()=>{pc.close();resolve(true);},1800);}),stunPort);
  try {
    const real=make({webrtc:'real',ports:'real',mediaDevices:'real',webgpu:true});let a=await open(real);await ice(a.page);assert.ok(packets>0,'Real WebRTC must reach the local STUN fixture so the negative test is meaningful');await manager.stop(real.id);await a.browser.close();
    const p=make({webrtc:'disable_udp',ports:'protect',protectedPorts:[blockedPort],mediaDevices:'masked',deviceName:'Orbis QA',videoStream:'synthetic',geolocationPermission:'allow'});const cookies=parseCookieInput(JSON.stringify([{name:'imported',value:'fixture-cookie',domain:'127.0.0.1',path:'/',expires:Math.floor(Date.now()/1000)+86400}]));await manager.importCookies(p.id,cookies);a=await open(p);
    assert.ok((await a.page.evaluate(()=>document.cookie)).includes('imported=fixture-cookie'));
    await a.page.evaluate(()=>{localStorage.setItem('migration','kept');document.cookie='kept=yes;max-age=86400;path=/';});
    const before=packets;await ice(a.page);assert.equal(packets,before,'Disable UDP must not contact the STUN server');
    const refused=await a.page.goto(`http://127.0.0.1:${blockedPort}`,{timeout:6000});assert.equal(refused?.status(),403);assert.equal(blockedHits,0);await a.page.goto(url);
    const location=await a.page.evaluate(()=>new Promise<any>((resolve,reject)=>navigator.geolocation.getCurrentPosition(p=>resolve({lat:p.coords.latitude,lon:p.coords.longitude}),reject,{timeout:5000})));assert.equal(location.lat,27.7172);assert.equal(location.lon,85.324);
    await a.context.grantPermissions(['camera','microphone'],{origin:url});
    const media=await a.page.evaluate(async()=>{const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:true});const devices=await navigator.mediaDevices.enumerateDevices();const video=devices.find(d=>d.kind==='videoinput')!;const track=stream.getVideoTracks()[0];const settings=track.getSettings();const trackLabel=track.label;stream.getTracks().forEach(t=>t.stop());const selected=await navigator.mediaDevices.getUserMedia({video:{deviceId:{exact:video.deviceId}}});const chosen=selected.getVideoTracks()[0].getSettings();selected.getTracks().forEach(t=>t.stop());return {labels:devices.map(d=>d.label),trackLabel,videoId:video.deviceId,settingsId:settings.deviceId,chosenId:chosen.deviceId};});
    assert.ok(media.labels.filter(Boolean).every(label=>label.startsWith('Orbis QA')));assert.ok(media.trackLabel.startsWith('Orbis QA'));assert.equal(media.settingsId,media.videoId);assert.equal(media.chosenId,media.videoId);
    const state=await manager.exportState(p.id);assert.ok(state.cookies.some(c=>c.name==='kept'));await manager.stop(p.id);await a.browser.close();
    a=await open(p);assert.ok((await a.page.evaluate(()=>document.cookie)).includes('kept=yes'));assert.equal(await a.page.evaluate(()=>localStorage.getItem('migration')),'kept');await manager.stop(p.id);await a.browser.close();
    // Switching a stopped native identity to standard must not run Chromium over
    // another engine's directory. Its portable state is restored into a fresh one.
    p.fingerprint!.enabled=false;a=await open(p);assert.ok((await a.page.evaluate(()=>document.cookie)).includes('kept=yes'));assert.equal(await a.page.evaluate(()=>localStorage.getItem('migration')),'kept');assert.ok(fs.readdirSync(path.join(root,'restore-backups')).some(n=>n.startsWith(p.id)));await manager.stop(p.id);await a.browser.close();
    p.fingerprint!.enabled=true;a=await open(p);assert.equal(await a.page.evaluate(()=>localStorage.getItem('migration')),'kept');await manager.stop(p.id);await a.browser.close();
    const hidden=make({hideProfileName:true,webrtc:'manual',webrtcIp:'203.0.113.9'});hidden.startupUrls=[];
    const hiddenRuntime=await manager.start(hidden,null,[],{headless:true});const hiddenBrowser=await chromium.connectOverCDP(hiddenRuntime.endpoint!,{noDefaults:true});
    try{const page=hiddenBrowser.contexts()[0].pages()[0];assert.ok(!(await page.title()).includes(hidden.name));assert.ok(!(await page.locator('body').innerText()).includes(hidden.name));await page.goto(url);
      const observed=await page.evaluate(()=>{const pc=new RTCPeerConnection();const candidate=new RTCIceCandidate({candidate:'candidate:1 1 UDP 2122260223 192.0.2.25 54400 typ host',sdpMid:'0'});const remoteBefore=candidate.address;let exposed='';pc.addEventListener('icecandidate',event=>{exposed=event.candidate?.toJSON().candidate||'';});pc.dispatchEvent(new RTCPeerConnectionIceEvent('icecandidate',{candidate}));const remoteSdp='v=0\r\no=- 1 1 IN IP4 192.0.2.25\r\n';const remote=new RTCSessionDescription({type:'offer',sdp:remoteSdp});pc.close();return {remoteBefore,exposed,remoteSdp:remote.sdp,expectedSdp:remoteSdp};});
      assert.equal(observed.remoteBefore,'192.0.2.25');assert.ok(observed.exposed.includes('203.0.113.9'));assert.equal(observed.remoteSdp,observed.expectedSdp);
    }finally{await manager.stop(hidden.id);await hiddenBrowser.close();}
  }finally{await manager.closeAll();udp.close();fixture.closeAllConnections();blocked.closeAllConnections();fixture.close();blocked.close();}
});
