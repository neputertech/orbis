import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {encryptSync,decryptSync,makeBlob,FolderProvider,ServerProvider} from '../app/sync';
import {createService} from '../app/service';
import type {BrowserAdapter,PortableState,RuntimeInfo,Vault} from '../shared/types';

const passphrase='correct horse battery staple';
async function directory(){const root=path.resolve('.test-data');await fs.mkdir(root,{recursive:true});return fs.mkdtemp(path.join(root,'sync-'));}
const vault:Vault={encrypt:value=>Buffer.from(value).toString('base64'),decrypt:value=>Buffer.from(value,'base64').toString('utf8')};
class Browser implements BrowserAdapter{
  states=new Map<string,PortableState>();runtime:RuntimeInfo[]=[];
  async start(profile:any){const r:RuntimeInfo={id:profile.id,status:'running'};this.runtime.push(r);return r;}async stop(id:string){this.runtime=this.runtime.filter(r=>r.id!==id);}getRuntime(){return this.runtime;}isRunning(id:string){return this.runtime.some(r=>r.id===id);}async exportState(id:string){return this.states.get(id)??{cookies:[],origins:[]};}async importState(id:string,state:PortableState){this.states.set(id,state);}async checkProxy(){return{status:'healthy' as const};}getExecutablePath(){return'';}setExecutablePath(){}
}
test('AES-GCM encrypts portable state and rejects wrong keys or changed ciphertext',async()=>{
  const state={cookies:[{name:'session',value:'private-cookie'}],origins:[]};const envelope=await encryptSync(state,passphrase);assert.ok(!JSON.stringify(envelope).includes('private-cookie'));assert.deepEqual(await decryptSync(envelope,passphrase),state);
  await assert.rejects(decryptSync(envelope,'a different passphrase'),/Cannot decrypt/);const tampered={...envelope,ciphertext:Buffer.from('altered').toString('base64')};await assert.rejects(decryptSync(tampered,passphrase),/Cannot decrypt/);await assert.rejects(encryptSync(state,'short'),/12 characters/);
});
test('folder snapshots use conditional revisions and reject path traversal',async()=>{
  const provider=new FolderProvider(await directory()),id='profile-a';const one=makeBlob(id,'Profile A',new Date().toISOString(),await encryptSync({a:1},passphrase));await provider.put(one,null);assert.equal((await provider.list())[0].id,id);assert.equal((await provider.get(id))?.revision,one.revision);
  const two=makeBlob(id,'Profile A',new Date().toISOString(),await encryptSync({a:2},passphrase));await assert.rejects(provider.put(two,null),/cloud copy changed/i);await provider.put(two,one.revision);await assert.rejects(provider.put(one,one.revision),/cloud copy changed/i);await assert.rejects(provider.get('../secrets'),/Invalid profile/);
});
test('cloud profile roundtrip preserves cookies/localStorage and catches divergent changes',async()=>{
  const shared=await directory(),aBrowser=new Browser(),bBrowser=new Browser();
  const a=await createService({dataDir:await directory(),vault,browser:aBrowser,version:'test',onChange(){}}),b=await createService({dataDir:await directory(),vault,browser:bBrowser,version:'test',onChange(){}});
  try{
    await a.dispatch('sync.configure',{provider:'folder',folder:shared,passphrase});await b.dispatch('sync.configure',{provider:'folder',folder:shared,passphrase});const profile=await a.dispatch('profile.save',{name:'Shared profile',syncEnabled:true});const state={cookies:[{name:'session',value:'portable-cookie',domain:'example.com',path:'/'}],origins:[{origin:'https://example.com',localStorage:[{name:'theme',value:'green'}]}]};aBrowser.states.set(profile.id,state);
    await a.dispatch('sync.push',{id:profile.id});await b.dispatch('sync.pull',{id:profile.id});assert.deepEqual(bBrowser.states.get(profile.id),state);assert.equal(b.snapshot().profiles[0].name,'Shared profile');
    await a.dispatch('profile.save',{id:profile.id,name:'Changed on A'});await b.dispatch('profile.save',{id:profile.id,name:'Changed on B'});await a.dispatch('sync.push',{id:profile.id});await assert.rejects(b.dispatch('sync.push',{id:profile.id}),/cloud copy changed/i);await assert.rejects(b.dispatch('sync.pull',{id:profile.id}),/unsynced changes/i);assert.equal(b.snapshot().profiles[0].name,'Changed on B');
    const localState={cookies:[{name:'local',value:'saved-on-b',domain:'example.com',path:'/'}],origins:[]};bBrowser.states.set(profile.id,localState);await b.dispatch('sync.pull',{id:profile.id,preserveLocal:true});
    const original=b.snapshot().profiles.find(p=>p.id===profile.id)!,copy=b.snapshot().profiles.find(p=>p.id!==profile.id)!;assert.equal(original.name,'Changed on A');assert.equal(copy.name,'Changed on B (local copy)');assert.equal(copy.syncEnabled,false);assert.equal(copy.syncRevision,null);assert.equal(copy.syncedAt,null);assert.deepEqual(bBrowser.states.get(copy.id),localState);assert.deepEqual(bBrowser.states.get(profile.id),state);
  }finally{await a.close();await b.close();}
});
test('self-host server validates authentication and preserves optimistic revisions',async()=>{
  const module=await import(pathToFileURL(path.resolve('server/sync-server.mjs')).href);const token='test-server-token-with-at-least-32-characters';const server=await module.createSyncServer({directory:await directory(),token,port:0});
  try{
    const url='http://127.0.0.1:'+server.port;assert.equal((await fetch(url+'/v1/profiles')).status,401);const provider=new ServerProvider(url,token);const blob=makeBlob('server-profile','Encrypted profile',new Date().toISOString(),await encryptSync({hello:'private'},passphrase));await provider.put(blob,null);assert.equal((await provider.get(blob.id))?.revision,blob.revision);assert.equal((await provider.list()).length,1);await assert.rejects(provider.put(blob,null),/cloud copy changed/i);
  }finally{await server.close();}
});

test('folder and server leases reject simultaneous use and uploads from another device, then permit use after release',async()=>{
  const module=await import(pathToFileURL(path.resolve('server/sync-server.mjs')).href),token='lease-test-token-with-at-least-32-characters';const server=await module.createSyncServer({directory:await directory(),token,port:0});
  try{for(const provider of [new FolderProvider(await directory()),new ServerProvider('http://127.0.0.1:'+server.port,token)]){
    const id='leased-profile',a=randomUUID(),b=randomUUID();const blob=makeBlob(id,'Lease fixture',new Date().toISOString(),await encryptSync({hello:1},passphrase));
    await provider.lease(id,a);await provider.lease(id,a);await assert.rejects(provider.lease(id,b),/another device|cloud copy changed/i);await assert.rejects(provider.put(blob,null),/another device|cloud copy changed/i);
    await provider.put(blob,null,a);await assert.rejects(provider.lease(id,b,true),/another device|cloud copy changed/i);await provider.lease(id,a,true);await provider.lease(id,b);await provider.lease(id,b,true);
  }}finally{await server.close();}
});
test('profile sync carries assigned proxy credentials and unpacked extension source inside encryption',async()=>{
  const shared=await directory(),extensionSource=await directory();await fs.writeFile(path.join(extensionSource,'manifest.json'),JSON.stringify({manifest_version:3,name:'Orbis test extension',version:'1.0',permissions:['storage'],content_scripts:[{matches:['https://example.com/*'],js:['content.js']}]}));await fs.writeFile(path.join(extensionSource,'content.js'),'document.documentElement.dataset.orbisTest = "loaded";');
  const a=await createService({dataDir:await directory(),vault,browser:new Browser(),version:'test',onChange(){},chooseDirectory:async()=>extensionSource}),b=await createService({dataDir:await directory(),vault,browser:new Browser(),version:'test',onChange(){}});
  try{
    const extension=await a.dispatch('extension.import');const proxy=await a.dispatch('proxy.save',{host:'proxy.example',port:8080,username:'cloud-user',password:'cloud-password'});const profile=await a.dispatch('profile.save',{name:'Portable configuration',proxyId:proxy.id,extensionIds:[extension.id],syncEnabled:true});await a.dispatch('sync.configure',{provider:'folder',folder:shared,passphrase});await b.dispatch('sync.configure',{provider:'folder',folder:shared,passphrase});await a.dispatch('sync.push',{id:profile.id});
    const raw=await fs.readFile(path.join(shared,profile.id+'.orbis.json'),'utf8');assert.ok(!raw.includes('cloud-password'));assert.ok(!raw.includes('orbisTest'));await b.dispatch('sync.pull',{id:profile.id});const restored=b.snapshot();assert.equal(restored.proxies[0].hasPassword,true);assert.equal(restored.proxies[0].password,undefined);assert.equal(restored.extensions[0].name,'Orbis test extension');assert.match(await fs.readFile(path.join(restored.extensions[0].path,'content.js'),'utf8'),/orbisTest/);assert.equal(restored.profiles[0].extensionIds[0],extension.id);
    await a.dispatch('sync.configure',{provider:'none'});await a.dispatch('sync.configure',{provider:'folder',folder:shared});await a.dispatch('sync.push',{id:profile.id});
  }finally{await a.close();await b.close();}
});
