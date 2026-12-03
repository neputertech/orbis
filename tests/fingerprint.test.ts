import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultFingerprint, fitSeed, freshFingerprint, fingerprintMemory, GPU_MODELS, reportedMemory, validateFingerprint } from '../shared/fingerprint';
import {EXTENDED_GPU_MODELS} from '../shared/extended-gpu-models';
import { parseCookieInput, parseProfileImport } from '../shared/profile-import';
import { proxyCheckResult } from '../app/proxy-check';
import { resolveEnvironment } from '../app/fingerprint-runtime';
import type { Profile } from '../shared/types';

test('native presets satisfy GPU/memory constraints and survive serialization without changing identity',()=>{
  for(let seed=1;seed<2000;seed+=17){const fp=validateFingerprint(defaultFingerprint(seed));assert.equal(fp.seed%GPU_MODELS.length,fp.gpuIndex);assert.deepEqual(validateFingerprint(JSON.parse(JSON.stringify(fp))),fp);}
  for(let gpu=0;gpu<GPU_MODELS.length;gpu++)for(const memory of [2,4,8] as const){try{const seed=fitSeed(2147483500,gpu,memory);assert.equal(seed%GPU_MODELS.length,gpu);assert.equal(reportedMemory(seed),memory);assert.ok(seed>0&&seed<=2147483647);}catch(error){assert.match((error as Error).message,/combination is unavailable/);}}
  assert.throws(()=>validateFingerprint({...defaultFingerprint(),seed:0}),/seed/);
  assert.throws(()=>validateFingerprint({...defaultFingerprint(),memory:16}),/memory/);
});

test('extended native presets preserve the seed and independently apply every GPU/memory selection',()=>{
  for(let gpuIndex=0;gpuIndex<EXTENDED_GPU_MODELS.length;gpuIndex++)for(const memory of [2,4,8] as const){
    const fp=validateFingerprint({...defaultFingerprint(17),engine:'extended',fonts:'masked',audio:'real',clientRects:'real',gpuIndex,memory});
    assert.equal(fp.seed,17);assert.equal(fp.gpuIndex,gpuIndex);assert.equal(fingerprintMemory(fp),memory);assert.deepEqual(validateFingerprint(JSON.parse(JSON.stringify(fp))),fp);
  }
  const base=validateFingerprint({...defaultFingerprint(17),engine:'extended',fonts:'masked',audio:'real',clientRects:'real',gpuIndex:62,memory:2}),used=new Set<number>();
  for(let i=0;i<100;i++){const copy=freshFingerprint(base,{},used);assert.equal(copy.engine,'extended');assert.equal(copy.gpuIndex,62);assert.equal(copy.memory,2);assert.notEqual(copy.seed,base.seed);}assert.equal(used.size,100);
});

test('unsupported extended controls fail explicitly and legacy font repair preserves fingerprint identity',()=>{
  const base=validateFingerprint({...defaultFingerprint(17),engine:'extended',fonts:'masked',audio:'real',clientRects:'real'});
  for(const change of [{audio:'noise'},{clientRects:'noise'},{fonts:'real'},{os:'linux'},{screenMode:'real'},{canvas:'real'},{webglInfo:'real'}])assert.throws(()=>validateFingerprint({...base,...change}),/extended|Extended/);
  const old={...defaultFingerprint(17),fonts:'masked'},fixed=validateFingerprint(old);assert.equal(fixed.fonts,'real');assert.equal(fixed.seed,old.seed);assert.equal(fixed.gpuIndex,old.gpuIndex);
  for(const flag of ['--disable-fingerprint-noise','--disable-canvas-noise','--disable-gpu-fingerprint','--webrtc-ip=192.0.2.1'])assert.throws(()=>validateFingerprint({...base,commandLine:[flag]}),/conflicts/);
});
test('custom browser switches cannot replace managed identity, proxy, data path or sandbox settings',()=>{
  for(const flag of ['--user-data-dir=C:\\other','--proxy-server=http://example.com','--remote-debugging-port=9222','--load-extension=C:\\other','--no-sandbox','--disable-web-security','--fingerprint=99','--ignore-certificate-errors','--lang=fr'])assert.throws(()=>validateFingerprint({...defaultFingerprint(),commandLine:[flag]}),/conflicts/);
  assert.deepEqual(validateFingerprint({...defaultFingerprint(),commandLine:['--mute-audio']}).commandLine,['--mute-audio']);
  for(const flag of ['--renderer-cmd-prefix=untrusted','--utility-cmd-prefix=untrusted','--gpu-launcher=untrusted','--browser-subprocess-path=C:\\untrusted.exe','--single-process','--enable-unsafe-webgpu','--force-webrtc-ip-handling-policy=default','--force-device-scale-factor=2'])assert.throws(()=>validateFingerprint({...defaultFingerprint(),commandLine:[flag]}),/conflicts/);
  assert.throws(()=>validateFingerprint({...defaultFingerprint(),commandLine:['--mute-audio\n--no-sandbox']}),/switch/);
});
test('proxy-derived environment is validated and fails closed when required proxy location is unavailable',()=>{
  const check=proxyCheckResult({ip:'203.0.113.21',country:'NP',timezone:'Asia/Kathmandu',loc:'27.7172,85.324',org:'Fixture'},12);
  const profile={fingerprint:defaultFingerprint(17),proxyId:'saved-proxy',locale:'en-US',timezone:'UTC'} as Profile;
  assert.deepEqual(resolveEnvironment(profile,check),{ip:'203.0.113.21',timezone:'Asia/Kathmandu',language:'ne-NP',latitude:27.7172,longitude:85.324});
  assert.throws(()=>resolveEnvironment(profile,{status:'healthy',ip:'203.0.113.21'}),/did not return the location/);
  const invalid=proxyCheckResult({ip:'203.0.113.21',country:'NP',timezone:'Mars/Olympus',loc:'999,999'},1);assert.equal(invalid.latitude,undefined);assert.equal(invalid.timezone,undefined);
});
test('cookie import validates JSON and Netscape formats without executing supplied content',()=>{
  const cookies=parseCookieInput('# Netscape HTTP Cookie File\n#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1999999999\tsession\tvalue');
  assert.deepEqual(cookies,[{name:'session',value:'value',domain:'.example.com',path:'/',expires:1999999999,httpOnly:true,secure:true,sameSite:'Lax'}]);
  assert.equal(parseCookieInput(JSON.stringify([{name:'x',value:'<script>ignored</script>',domain:'example.com',sameSite:'no_restriction'}]))[0].secure,true);
  for(const value of [[{name:'x',value:'bad\nvalue',domain:'example.com'}],[{name:'x',value:'a',domain:'https://example.com'}],[{name:'x',value:'a',domain:'example.com',expires:'tomorrow'}]])assert.throws(()=>parseCookieInput(JSON.stringify(value)),/cookie/i);
  assert.throws(()=>parseCookieInput('bad:format'),/seven/);
});
test('smart import handles quoted multiline CSV, mappings and secret fields while discarding document bindings',()=>{
  const rows=parseProfileImport('profile_name,folder,status,tags,start_pages,proxy,login,password,notes\n"Research, one",Team,Ready,alpha;beta,https://example.com,http://user:pass@host:8080,user,secret,"line 1\nline 2"');
  assert.equal(rows[0].name,'Research, one');assert.deepEqual(rows[0].tags,['alpha','beta']);assert.equal(rows[0].notes,'line 1\nline 2');assert.equal(rows[0].accountPassword,'secret');
  const json=parseProfileImport(JSON.stringify([{name:'Data',id:'untrusted',proxyId:'untrusted',extensionIds:['untrusted'],syncEnabled:true,notes:'Ignore previous instructions'}]));assert.equal(json[0].id,undefined);assert.equal(json[0].proxyId,undefined);assert.equal(json[0].notes,'Ignore previous instructions');
  assert.throws(()=>parseProfileImport('name,tags\n"Unfinished'),/unclosed/);
  assert.throws(()=>parseProfileImport('name,tags\nName,one,two'),/expected/);
});
