import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {createService,parseProxyLine} from '../app/service';
import {createApiServer} from '../app/api';
import type {BrowserAdapter,PortableState,ProxyCheck,RuntimeInfo,Vault} from '../shared/types';
import {defaultFingerprint} from '../shared/fingerprint';
import http from 'node:http';
import AdmZip from 'adm-zip';

const key=randomBytes(32);
function makeVault():Vault{return{encrypt(value){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64');},decrypt(value){const b=Buffer.from(value,'base64'),cipher=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));cipher.setAuthTag(b.subarray(12,28));return Buffer.concat([cipher.update(b.subarray(28)),cipher.final()]).toString('utf8');}};}
class FakeBrowser implements BrowserAdapter{
  runtime:RuntimeInfo[]=[];states=new Map<string,PortableState>();executable='';lastProxy:any;
  async start(profile:any,proxy:any){this.lastProxy=proxy;const value:RuntimeInfo={id:profile.id,status:'running',debugPort:12345,endpoint:'http://127.0.0.1:12345'};this.runtime.push(value);return value;}
  async stop(id:string){this.runtime=this.runtime.filter(r=>r.id!==id);}
  getRuntime(){return this.runtime;}isRunning(id:string){return this.runtime.some(r=>r.id===id&&r.status==='running');}
  async exportState(id:string){return this.states.get(id)??{cookies:[],origins:[]};}
  async importState(id:string,state:PortableState){this.states.set(id,state);}
  async importLocalStorage(id:string,origins:PortableState['origins']){const previous=await this.exportState(id);this.states.set(id,{...previous,origins});}
  async importCookies(id:string,cookies:any[]){const previous=await this.exportState(id);this.states.set(id,{...previous,cookies:[...previous.cookies,...cookies]});}
  async checkProxy(_proxy?:any):Promise<ProxyCheck>{return{status:'healthy',latency:20,ip:'192.0.2.1'};}
  getExecutablePath(){return this.executable;}setExecutablePath(value:string){this.executable=value;}
}

test('profile vault, cookies, statuses and fingerprints persist while snapshots and configuration exports exclude secrets',async()=>{
  const f=await fixture();
  const profile=await f.service.dispatch('profile.save',{name:'Advanced identity',status:'Warming up',platform:'crypto',notes:'## Note\n**Private context**',notesFormat:'markdown',noteColor:'#ed6868',noteStyle:'tint',fingerprint:defaultFingerprint(12345),accountLogin:'test-account@example.com',accountPassword:'unique-vault-password',cookiesText:JSON.stringify([{name:'session',value:'unique-cookie-secret',domain:'example.com',path:'/'}])});
  assert.equal(profile.hasCredentials,true);assert.equal(profile.status,'Warming up');assert.equal((await f.browser.exportState(profile.id)).cookies.length,1);
  assert.ok(!JSON.stringify(f.service.snapshot()).includes('unique-vault-password'));assert.ok(!JSON.stringify(f.service.snapshot()).includes('test-account@example.com'));
  const disk=await fs.readFile(path.join(f.directory,'workspace.json'),'utf8');assert.ok(!disk.includes('unique-vault-password'));assert.ok(!disk.includes('test-account@example.com'));
  await f.service.dispatch('profile.save',{id:profile.id,accountPassword:'updated-secret'});assert.deepEqual(await f.service.dispatch('profile.credentials',{id:profile.id}),{login:'test-account@example.com',password:'updated-secret'});
  const copy=await f.service.dispatch('profile.duplicate',{id:profile.id});assert.equal(copy.hasCredentials,false);assert.deepEqual(await f.service.dispatch('profile.credentials',{id:copy.id}),{login:'',password:''});assert.deepEqual((await f.browser.exportState(copy.id)).cookies,[]);
  const exported=await f.service.dispatch('profile.export',{ids:[profile.id]});assert.ok(!exported.json.includes('updated-secret'));assert.equal(JSON.parse(exported.json).profiles[0].hasCredentials,false);
  const token=f.service.getApiToken();await f.service.close();const reopened=await createService({dataDir:f.directory,browser:f.browser,vault:f.vault,version:'test',onChange(){}});
  assert.equal(reopened.getApiToken(),token);assert.equal(reopened.snapshot().profiles.find(p=>p.id===profile.id)?.fingerprint?.seed,profile.fingerprint.seed);assert.equal((await reopened.dispatch('profile.credentials',{id:profile.id})).password,'updated-secret');await reopened.close();
});

test('mass creation uses independent seeds and smart import validates every row before saving profiles or proxies',async()=>{
  const f=await fixture();const mass=await f.service.dispatch('profile.mass',{count:4,profile:{name:'Team',status:'Ready',fingerprint:defaultFingerprint(33)}});assert.equal(mass.created,4);assert.equal(new Set(f.service.snapshot().profiles.map(p=>p.fingerprint?.seed)).size,4);
  const before=f.service.snapshot();await assert.rejects(f.service.dispatch('profile.import',{text:JSON.stringify([{name:'Good',proxyInput:'http://user:secret@host:8000'},{name:'Bad',startupUrls:['file:///C:/secret']}])}),/HTTP or HTTPS/);assert.equal(f.service.snapshot().profiles.length,before.profiles.length);assert.equal(f.service.snapshot().proxies.length,before.proxies.length);
  const imported=await f.service.dispatch('profile.import',{text:'name,folder,status,tags,proxy,login,password\nCSV One,Team,Ready,one;two,http://user:secret@proxy.example:8080,account,vault-secret\nCSV Two,Team,New,two,http://user:secret@proxy.example:8080,,',verifyProxies:false});assert.equal(imported.imported,2);assert.equal(imported.proxies,1);
  const profiles=f.service.snapshot().profiles;assert.equal(profiles[0].proxyId,profiles[1].proxyId);assert.deepEqual(profiles[0].tags,['one','two']);assert.equal((await f.service.dispatch('profile.credentials',{id:profiles[0].id})).password,'vault-secret');await f.service.close();
});

test('batch creation preserves manual hardware, copying offers explicit fingerprint choices, and bulk edits validate atomically',async()=>{
  const f=await fixture();
  try{
    const chosen={...defaultFingerprint(74),gpuIndex:17,memory:8 as const};
    const original=await f.service.dispatch('profile.save',{name:'Manual hardware',fingerprint:chosen});
    const batch=await f.service.dispatch('profile.mass',{count:10,profile:{name:'Fixed',fingerprint:chosen}});
    const created=f.service.snapshot().profiles.filter(p=>batch.ids.includes(p.id));
    assert.equal(new Set(created.map(p=>p.fingerprint!.seed)).size,10);
    assert.ok(created.every(p=>p.fingerprint!.gpuIndex===17&&p.fingerprint!.memory===8));
    const copy=await f.service.dispatch('profile.duplicate',{id:original.id});assert.notEqual(copy.fingerprint.seed,original.fingerprint.seed);
    const same=await f.service.dispatch('profile.duplicate',{id:original.id,randomizeFingerprint:false});assert.deepEqual(same.fingerprint,original.fingerprint);
    const before=f.service.snapshot().profiles;
    await assert.rejects(f.service.dispatch('profile.bulk',{ids:[original.id,copy.id],changes:{proxyId:'missing'}}),/does not exist/);
    assert.deepEqual(f.service.snapshot().profiles,before);
    await f.service.dispatch('profile.bulk',{ids:[original.id,copy.id],changes:{group:'Shared folder',status:'Review',tags:['work']}});
    assert.ok(f.service.snapshot().profiles.filter(p=>[original.id,copy.id].includes(p.id)).every(p=>p.group==='Shared folder'&&p.status==='Review'&&p.tags[0]==='work'));
    await f.service.dispatch('profile.start',{id:copy.id});await assert.rejects(f.service.dispatch('profile.bulk',{ids:[original.id,copy.id],changes:{status:'Blocked'}}),/Stop/);
    assert.equal(f.service.snapshot().profiles.find(p=>p.id===original.id)!.status,'Review');
  }finally{await f.service.close();}
});

test('extension ZIP install and replacement preserve assignments, validate before replacing files and support type rules',async()=>{
  const f=await fixture();const archive=(version:string)=>{const zip=new AdmZip();zip.addFile('manifest.json',Buffer.from(JSON.stringify({manifest_version:3,name:'Archive QA',version})));zip.addFile('script.js',Buffer.from('/* '+version+' */'));return zip.toBuffer().toString('base64');};
  try{
    const ext=await f.service.dispatch('extension.import',{archiveBase64:archive('1.0')});
    await f.service.dispatch('extension.update',{id:ext.id,platforms:['google']});
    const p=await f.service.dispatch('profile.save',{name:'Google type',platform:'google'});assert.ok(p.extensionIds.includes(ext.id));
    await f.service.dispatch('profile.start',{id:p.id});await assert.rejects(f.service.dispatch('extension.replace',{id:ext.id,archiveBase64:archive('2.0')}),/Stop/);await f.service.dispatch('profile.stop',{id:p.id});
    const updated=await f.service.dispatch('extension.replace',{id:ext.id,archiveBase64:archive('2.0')});assert.equal(updated.id,ext.id);assert.equal(updated.version,'2.0');assert.ok(f.service.snapshot().profiles[0].extensionIds.includes(ext.id));
    const invalid=new AdmZip();invalid.addFile('manifest.json',Buffer.from('{"manifest_version":2,"name":"bad","version":"3"}'));await assert.rejects(f.service.dispatch('extension.replace',{id:ext.id,archiveBase64:invalid.toBuffer().toString('base64')}),/Manifest V3/);
    assert.equal(JSON.parse(await fs.readFile(path.join(ext.path,'manifest.json'),'utf8')).version,'2.0');
  }finally{await f.service.close();}
});

test('rotation URLs are encrypted, omitted edits preserve them, and provider requests are blocked while a profile runs',async()=>{
  let hits=0;const server=http.createServer((_req,res)=>{hits++;res.end('ok');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${(server.address() as any).port}/rotate?secret=rotation-secret`;
  const f=await fixture();try{
    const proxy=await f.service.dispatch('proxy.save',{name:'Rotation',host:'127.0.0.1',port:8080,rotationUrl:url});assert.equal(proxy.hasRotationUrl,true);assert.ok(!JSON.stringify(f.service.snapshot()).includes('rotation-secret'));assert.ok(!(await fs.readFile(path.join(f.directory,'workspace.json'),'utf8')).includes('rotation-secret'));
    await f.service.dispatch('proxy.save',{id:proxy.id,name:'Renamed'});await f.service.dispatch('proxy.rotate',{id:proxy.id});assert.equal(hits,1);
    const p=await f.service.dispatch('profile.save',{name:'With rotation',proxyId:proxy.id});await f.service.dispatch('profile.start',{id:p.id});await assert.rejects(f.service.dispatch('proxy.rotate',{id:proxy.id}),/Stop/);assert.equal(hits,1);
    await f.service.dispatch('profile.stop',{id:p.id});await f.service.dispatch('proxy.save',{id:proxy.id,rotationUrl:''});await assert.rejects(f.service.dispatch('proxy.rotate',{id:proxy.id}),/rotation URL/);
  }finally{await f.service.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});

test('templates exclude credentials, bookmarks are validated, and local storage routes import only validated website data',async()=>{
  const f=await fixture();const server=await createApiServer(f.service,{port:0});
  try{
    const profile=await f.service.dispatch('profile.save',{name:'Template source',accountPassword:'template-secret',emailPassword:'email-secret',authToken:'token-secret',bookmarks:[{name:'Docs',url:'https://example.com/'}]});
    const template=await f.service.dispatch('template.save',{profileId:profile.id});assert.equal(template.profile.id,undefined);assert.equal(template.profile.hasCredentials,undefined);assert.ok(!JSON.stringify(template).includes('secret'));assert.equal(template.profile.bookmarks[0].name,'Docs');
    assert.equal((await f.service.dispatch('profile.credentials',{id:profile.id})).emailPassword,'email-secret');assert.ok(!JSON.stringify(f.service.snapshot()).includes('token-secret'));
    await assert.rejects(f.service.dispatch('profile.save',{name:'Bad bookmark',bookmarks:[{name:'Bad',url:'javascript:alert(1)'}]}),/HTTP/);
    const headers={Authorization:`Bearer ${f.service.getApiToken()}`,'Content-Type':'application/json'},base=`http://127.0.0.1:${server.port}/v1/profiles/${profile.id}/storage`;
    let response=await fetch(base,{method:'POST',headers,body:JSON.stringify({text:JSON.stringify({origins:[{origin:'https://example.com',localStorage:[{name:'test',value:'local-value'}]}]})})});assert.equal(response.status,200);
    response=await fetch(base,{headers});assert.equal(response.status,200);const result=await response.json();assert.ok(result.data.json.includes('local-value'));
    response=await fetch(base,{method:'POST',headers,body:JSON.stringify({text:JSON.stringify({origins:[{origin:'file:///secret',localStorage:[]}]})})});assert.equal(response.status,400);
    await f.service.dispatch('template.remove',{id:template.id});assert.equal(f.service.snapshot().templates!.length,0);
  }finally{await server.close();await f.service.close();}
});

test('new authenticated API routes expose explicit vault/cookie operations and validated batch/import workflows',async()=>{
  const f=await fixture(),server=await createApiServer(f.service,{port:0});
  const request=async(route:string,method='GET',body?:any,authorized=true)=>{const response=await fetch(`http://127.0.0.1:${server.port}/v1${route}`,{method,headers:{...(authorized?{Authorization:`Bearer ${f.service.getApiToken()}`}:{ }),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,value:await response.json()};};
  try{
    const created=await request('/profiles','POST',{name:'API vault',accountLogin:'api-account',accountPassword:'api-secret',status:'Ready'});assert.equal(created.status,201);const id=created.value.data.id;assert.ok(!JSON.stringify(created.value).includes('api-secret'));
    assert.equal((await request(`/profiles/${id}/credentials`,'GET',undefined,false)).status,401);assert.deepEqual((await request(`/profiles/${id}/credentials`)).value.data,{login:'api-account',password:'api-secret'});
    assert.equal((await request(`/profiles/${id}/cookies`,'POST',{text:JSON.stringify([{name:'session',value:'api-cookie',domain:'example.com'}])})).value.data.imported,1);assert.equal(JSON.parse((await request(`/profiles/${id}/cookies`)).value.data.json)[0].value,'api-cookie');
    assert.equal((await request('/profiles/batch','POST',{count:2,profile:{name:'API batch'}})).value.data.created,2);assert.equal((await request('/profiles/import','POST',{text:'name,status\nAPI imported,Ready'})).value.data.imported,1);
  }finally{await server.close();await f.service.close();}
});

test('encrypted sync restores advanced configuration and account credentials, preserving a dirty local vault copy',async()=>{
  const a=await fixture(),b=await fixture();const folder=path.join(a.directory,'advanced-cloud');
  for(const f of [a,b])await f.service.dispatch('sync.configure',{provider:'folder',folder,passphrase:'advanced-test-passphrase',autoSync:false});
  const original=await a.service.dispatch('profile.save',{name:'Cloud identity',status:'Ready',syncEnabled:true,fingerprint:defaultFingerprint(1337),accountLogin:'cloud-login',accountPassword:'cloud-password'});
  await a.service.dispatch('sync.push',{id:original.id});await b.service.dispatch('sync.pull',{id:original.id});assert.equal(b.service.snapshot().profiles[0].fingerprint?.seed,original.fingerprint.seed);assert.deepEqual(await b.service.dispatch('profile.credentials',{id:original.id}),{login:'cloud-login',password:'cloud-password'});
  await b.service.dispatch('profile.save',{id:original.id,name:'Local edited identity',accountPassword:'local-password'});await a.service.dispatch('profile.save',{id:original.id,status:'Updated remotely',accountPassword:'remote-password'});await a.service.dispatch('sync.push',{id:original.id});await b.service.dispatch('sync.pull',{id:original.id,preserveLocal:true});
  const copy=b.service.snapshot().profiles.find(p=>p.id!==original.id)!;assert.ok(copy.name.endsWith('(local copy)'));assert.equal(copy.hasCredentials,true);assert.equal((await b.service.dispatch('profile.credentials',{id:copy.id})).password,'local-password');assert.equal((await b.service.dispatch('profile.credentials',{id:original.id})).password,'remote-password');assert.equal(b.service.snapshot().profiles.find(p=>p.id===original.id)?.status,'Updated remotely');
  for(const name of await fs.readdir(folder)){const stat=await fs.stat(path.join(folder,name));if(stat.isFile())assert.ok(!(await fs.readFile(path.join(folder,name),'utf8')).includes('remote-password'));}
  await a.service.close();await b.service.close();
});
async function fixture(extra:any={}){const root=path.resolve('.test-data');await fs.mkdir(root,{recursive:true});const directory=await fs.mkdtemp(path.join(root,'service-'));const browser=new FakeBrowser(),vault=makeVault();const service=await createService({dataDir:directory,browser,vault,version:'test',onChange(){},checkSpam:async(ip:string)=>({checkedAt:new Date().toISOString(),listed:ip==='192.0.2.10'?['SpamCop']:[],clean:ip==='192.0.2.10'?7:8,unavailable:[],total:8}),...extra});return{directory,browser,vault,service};}

test('profile CRUD persists, validates, isolates duplicate identity and preserves recoverable trash',async()=>{
  const f=await fixture();const profile=await f.service.dispatch('profile.save',{name:'Research',group:'Work',tags:['research'],startupUrls:['https://example.com'],timezone:'Asia/Kathmandu'});
  await assert.rejects(f.service.dispatch('profile.save',{name:'Bad',startupUrls:['file:///C:/secrets']}),/HTTP or HTTPS/);
  await assert.rejects(f.service.dispatch('profile.save',{name:'Bad',timezone:'Mars/Olympus'}),/IANA/);
  const duplicate=await f.service.dispatch('profile.duplicate',{id:profile.id});assert.notEqual(duplicate.id,profile.id);assert.equal(duplicate.syncRevision,null);assert.equal(duplicate.lastOpenedAt,null);
  await f.service.dispatch('profile.start',{id:profile.id});await assert.rejects(f.service.dispatch('profile.save',{id:profile.id,name:'Cannot edit running'}),/Stop this profile/);
  await f.service.dispatch('profile.stop',{id:profile.id});await f.service.dispatch('profile.trash',{ids:[profile.id]});assert.ok(f.service.snapshot().profiles.find(p=>p.id===profile.id)?.deletedAt);
  await f.service.dispatch('profile.restore',{ids:[profile.id]});await f.service.close();
  const restored=await createService({dataDir:f.directory,browser:new FakeBrowser(),vault:f.vault,version:'test',onChange(){}});assert.equal(restored.snapshot().profiles.length,2);assert.equal(restored.snapshot().profiles.find(p=>p.id===profile.id)?.deletedAt,null);await restored.close();
});
test('proxy secrets stay encrypted and masked, blank passwords are explicit updates',async()=>{
  const f=await fixture();const proxy=await f.service.dispatch('proxy.save',{host:'127.0.0.1',port:8080,username:'alice',password:'  secret proxy password  '});
  assert.equal(proxy.password,undefined);assert.equal(proxy.hasPassword,true);const profile=await f.service.dispatch('profile.save',{name:'With proxy',proxyId:proxy.id});await f.service.dispatch('profile.start',{id:profile.id});assert.equal(f.browser.lastProxy.password,'  secret proxy password  ');
  const content=await fs.readFile(path.join(f.directory,'workspace.json'),'utf8');assert.ok(!content.includes('secret proxy password'));assert.ok(!content.includes(f.service.getApiToken()));
  await f.service.dispatch('profile.stop',{id:profile.id});await f.service.dispatch('proxy.save',{id:proxy.id,name:'Renamed'});assert.equal(f.service.snapshot().proxies[0].hasPassword,true);
  await f.service.dispatch('proxy.save',{id:proxy.id,password:''});assert.equal(f.service.snapshot().proxies[0].hasPassword,false);await f.service.close();
});
test('bulk proxies are parsed completely before mutating the workspace',async()=>{
  const f=await fixture();assert.equal(parseProxyLine('http://user:p%40ss@proxy.example:80').port,80);assert.equal(parseProxyLine('socks5://[::1]:1080').host,'::1');
  await assert.rejects(f.service.dispatch('proxy.import',{text:'127.0.0.1:8080\nnot-valid'}),/Line 2/);assert.equal(f.service.snapshot().proxies.length,0);
  await f.service.dispatch('proxy.import',{text:'127.0.0.1:8080\nsocks5://alice:pass@127.0.0.1:1080'});assert.equal(f.service.snapshot().proxies.length,2);await f.service.close();
});
test('metadata export excludes proxy credentials, imports get new identities',async()=>{
  const f=await fixture();const profile=await f.service.dispatch('profile.save',{name:'Export me'});const exported=await f.service.dispatch('profile.export',{ids:[profile.id]});assert.equal(JSON.parse(exported.json).profiles[0].proxyId,null);
  await f.service.dispatch('profile.import',{json:exported.json});const profiles=f.service.snapshot().profiles;assert.equal(profiles.length,2);assert.notEqual(profiles[0].id,profiles[1].id);await f.service.close();
});
test('failed settings validation does not leave partially applied changes',async()=>{
  const f=await fixture();const before=f.service.snapshot().settings;await assert.rejects(f.service.dispatch('settings.save',{apiEnabled:false,apiPort:-1}));assert.deepEqual(f.service.snapshot().settings,before);await f.service.close();
});

test('Raycast appearance migration preserves workspace data and respects later theme choices',async()=>{
  const f=await fixture();
  const profile=await f.service.dispatch('profile.save',{name:'Keep this profile'});
  await f.service.dispatch('proxy.save',{host:'127.0.0.1',port:8080,password:'private',verify:false});
  const token=f.service.getApiToken();
  await f.service.close();
  const file=path.join(f.directory,'workspace.json'),legacy=JSON.parse(await fs.readFile(file,'utf8'));
  delete legacy.appearanceVersion;legacy.settings.theme='light';
  await fs.writeFile(file,JSON.stringify(legacy));
  const reopen=()=>createService({dataDir:f.directory,browser:new FakeBrowser(),vault:f.vault,version:'test',onChange(){}});
  const migrated=await reopen();
  assert.equal(migrated.snapshot().settings.theme,'dark');
  assert.equal(migrated.snapshot().profiles[0].id,profile.id);
  assert.equal(migrated.snapshot().proxies[0].hasPassword,true);
  assert.equal(migrated.getApiToken(),token);
  assert.equal(JSON.parse(await fs.readFile(file,'utf8')).appearanceVersion,2);
  await migrated.dispatch('settings.save',{theme:'light'});await migrated.close();
  const again=await reopen();assert.equal(again.snapshot().settings.theme,'light');assert.equal(again.getApiToken(),token);await again.close();
});
test('loopback API requires token, rejects browser origins, and supports profile lifecycle',async()=>{
  const f=await fixture(),api=await createApiServer(f.service,{port:0});const url='http://127.0.0.1:'+api.port;
  try{
    assert.equal((await fetch(url+'/v1/health')).status,401);const headers={Authorization:'Bearer '+f.service.getApiToken(),'Content-Type':'application/json'};
    assert.equal((await fetch(url+'/v1/health',{headers:{...headers,Origin:'https://example.com'}})).status,403);
    const response=await fetch(url+'/v1/profiles',{method:'POST',headers,body:JSON.stringify({name:'API profile'})});assert.equal(response.status,201);const created=(await response.json()).data;
    const started=await fetch(url+'/v1/profiles/'+created.id+'/start',{method:'POST',headers,body:'{}'});assert.equal((await started.json()).data.debugPort,12345);
    assert.equal((await fetch(url+'/v1/profiles/'+created.id,{method:'PATCH',headers,body:JSON.stringify({name:'Running'})})).status,409);
    await fetch(url+'/v1/profiles/'+created.id+'/stop',{method:'POST',headers,body:'{}'});assert.equal((await fetch(url+'/v1/profiles/'+created.id,{method:'DELETE',headers})).status,200);
    assert.equal((await fetch(url+'/v1/profiles',{headers})).status,200);const old=f.service.getApiToken();await f.service.dispatch('api.rotate');assert.notEqual(f.service.getApiToken(),old);assert.equal((await fetch(url+'/v1/health',{headers})).status,401);
  }finally{await api.close();await f.service.close();}
});
test('settings callback failure rolls back persisted configuration',async()=>{
  const f=await fixture({onSettingsChanged:async()=>{throw new Error('Port unavailable');}});const before=f.service.snapshot().settings;await assert.rejects(f.service.dispatch('settings.save',{apiPort:40000}),/Port unavailable/);assert.deepEqual(f.service.snapshot().settings,before);await f.service.close();
});
test('a direct browser close keeps local changes dirty and does not auto-upload an incomplete snapshot',async()=>{
  const f=await fixture();const cloud=path.join(f.directory,'cloud');await f.service.dispatch('sync.configure',{provider:'folder',folder:cloud,passphrase:'a sufficiently long passphrase',autoSync:true});const profile=await f.service.dispatch('profile.save',{name:'Direct close',syncEnabled:true});await f.service.dispatch('profile.closed',{id:profile.id,snapshotComplete:false});assert.equal(f.service.snapshot().profiles[0].revision,2);assert.equal(f.service.snapshot().profiles[0].syncRevision,null);assert.match(f.service.snapshot().activity[0].message,/stop from Orbis/);await assert.rejects(fs.stat(path.join(cloud,profile.id+'.orbis.json')));await f.service.close();
});
test('a corrupted workspace recovers the last valid backup without deleting either artifact',async()=>{
  const f=await fixture();await f.service.dispatch('profile.save',{name:'Safe backup'});await f.service.dispatch('profile.save',{name:'Latest save'});await f.service.close();await fs.writeFile(path.join(f.directory,'workspace.json'),'incomplete JSON');
  const recovered=await createService({dataDir:f.directory,browser:new FakeBrowser(),vault:f.vault,version:'test',onChange(){}});assert.ok(recovered.snapshot().profiles.some(p=>p.name==='Safe backup'));assert.match(recovered.snapshot().activity[0].message,/Recovered workspace/);assert.ok(await fs.stat(path.join(f.directory,'workspace.json.backup')));await recovered.close();
});
test('a missing saved browser path falls back without preventing workspace startup',async()=>{
  const f=await fixture();await f.service.close();const file=path.join(f.directory,'workspace.json'),data=JSON.parse(await fs.readFile(file,'utf8'));data.settings.browserPath='C:\\missing-orbis-browser.exe';await fs.writeFile(file,JSON.stringify(data));
  class MissingBrowser extends FakeBrowser{setExecutablePath(value:string){if(value)throw new Error('Browser executable no longer exists');this.executable='';}}
  const service=await createService({dataDir:f.directory,browser:new MissingBrowser(),vault:f.vault,version:'test',onChange(){}});assert.match(service.snapshot().activity[0].message,/saved browser path is unavailable/);await service.close();
});

test('pasted proxies are created immediately, then automatically verified with bounded concurrency',async()=>{
  class QueuedBrowser extends FakeBrowser {
    active=0;maximum=0;checked:string[]=[];
    async checkProxy(proxy?:any){this.active++;this.maximum=Math.max(this.maximum,this.active);await new Promise(resolve=>setTimeout(resolve,15));this.checked.push(proxy.host);this.active--;return proxy.host==='failed.example'?{status:'error' as const,error:'Proxy refused the connection',checkedAt:new Date().toISOString()}:{status:'healthy' as const,ip:'192.0.2.1',latency:20};}
  }
  const browser=new QueuedBrowser(),f=await fixture({browser});
  const result=await f.service.dispatch('proxy.import',{text:'first.example:80:u:secret\nsecond.example:80\nfailed.example:80\nfourth.example:80\nfirst.example:80:u:secret',verify:true});
  assert.equal(result.imported,4);assert.equal(result.skipped,1);assert.equal(result.queued,4);assert.equal(new Set(result.ids).size,4);
  assert.ok(f.service.snapshot().proxies.some(proxy=>['queued','checking'].includes(proxy.lastCheck.status)));
  await Promise.all(result.ids.map((id:string)=>f.service.dispatch('proxy.check',{id})));
  assert.equal(browser.checked.length,4);assert.equal(browser.maximum,2);
  const proxies=f.service.snapshot().proxies;assert.equal(proxies.filter(proxy=>proxy.lastCheck.status==='healthy').length,3);assert.equal(proxies.find(proxy=>proxy.host==='failed.example')?.lastCheck.status,'error');
  assert.ok(proxies.every(proxy=>!('password' in proxy)));
  const duplicate=await f.service.dispatch('proxy.import',{text:'first.example:80:u:secret'});assert.equal(duplicate.imported,0);assert.equal(f.service.snapshot().proxies.length,4);
  await f.service.close();
});

test('single-proxy verification respects the toggle and validates flags',async()=>{
  const f=await fixture();const checked=await f.service.dispatch('proxy.save',{host:'proxy.example',port:8080,verify:true});
  await f.service.dispatch('proxy.check',{id:checked.id});assert.equal(f.service.snapshot().proxies[0].lastCheck.status,'healthy');
  const unchecked=await f.service.dispatch('proxy.save',{host:'manual.example',port:8080,verify:false});assert.equal(unchecked.lastCheck.status,'unchecked');
  await assert.rejects(f.service.dispatch('proxy.save',{host:'invalid.example',port:80,verify:'yes'}),/Verify/);assert.equal(f.service.snapshot().proxies.length,2);
  await f.service.close();
});

test('draft proxy checks are deduplicated, use saved credentials and never save or mutate a record',async()=>{
  class PreviewBrowser extends FakeBrowser {
    requests:any[]=[];
    async checkProxy(proxy:any){this.requests.push(proxy);await new Promise(resolve=>setTimeout(resolve,20));return{status:'healthy' as const,ip:'192.0.2.10',city:'Kathmandu',country:'Nepal',countryCode:'NP',timezone:'Asia/Kathmandu',latency:12,checkedAt:new Date().toISOString()};}
  }
  const browser=new PreviewBrowser(),f=await fixture({browser});
  try{
    const saved=await f.service.dispatch('proxy.save',{host:'proxy.example',port:8080,username:'alice',password:'stored-secret',verify:false});
    const before=f.service.snapshot(),raw=await fs.readFile(path.join(f.directory,'workspace.json'),'utf8');
    const [one,two]=await Promise.all([f.service.dispatch('proxy.preview',{id:saved.id}),f.service.dispatch('proxy.preview',{id:saved.id})]);
    assert.deepEqual(one,two);assert.equal(one.city,'Kathmandu');assert.equal(browser.requests.length,1);assert.equal(browser.requests[0].password,'stored-secret');
    assert.deepEqual(f.service.snapshot(),before);assert.equal(await fs.readFile(path.join(f.directory,'workspace.json'),'utf8'),raw);
    await f.service.dispatch('proxy.preview',{host:'unsaved.example',port:1080,protocol:'socks5',username:'new',password:'draft-secret'});
    assert.equal(f.service.snapshot().proxies.length,1);assert.ok(!(await fs.readFile(path.join(f.directory,'workspace.json'),'utf8')).includes('unsaved.example'));
    assert.ok(!JSON.stringify(one).includes('stored-secret'));
    await assert.rejects(f.service.dispatch('proxy.preview',{host:'invalid.example',port:0}),/port/i);
  }finally{await f.service.close();}
});

test('the authenticated API previews a proxy without adding it to the library',async()=>{
  const f=await fixture(),api=await createApiServer(f.service,{port:0});
  const url='http://127.0.0.1:'+api.port+'/v1/proxies/preview';
  try{
    const headers={'Content-Type':'application/json',Authorization:'Bearer '+f.service.getApiToken()};
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify({host:'proxy.example',port:8080})});
    assert.equal(response.status,200);assert.equal((await response.json()).data.status,'healthy');assert.equal(f.service.snapshot().proxies.length,0);
    assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
    assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin:'https://example.com'},body:'{}'})).status,403);
  }finally{await api.close();await f.service.close();}
});

test('extension import validates real Manifest V3 and blocks unsupported V2 without changing the library',async()=>{
  let selected='';const f=await fixture({chooseDirectory:async()=>selected});
  try{
    selected=path.join(f.directory,'extension-fixture');await fs.mkdir(selected);
    const manifest={manifest_version:2,name:'Legacy test extension',version:'1.0',permissions:['storage']};
    await fs.writeFile(path.join(selected,'manifest.json'),JSON.stringify(manifest));
    await assert.rejects(f.service.dispatch('extension.import'),/Manifest V2.*Manifest V3/);
    assert.equal(f.service.snapshot().extensions.length,0);
    await fs.writeFile(path.join(selected,'manifest.json'),JSON.stringify({...manifest,manifest_version:3,name:'Supported test extension'}));
    const extension=await f.service.dispatch('extension.import');assert.equal(extension.manifestVersion,3);
    await f.service.dispatch('extension.update',{id:extension.id,defaultEnabled:true});
    const profile=await f.service.dispatch('profile.save',{name:'Assigned'});
    assert.deepEqual(profile.extensionIds,[extension.id],'API-created profiles inherit extension defaults');
    await assert.rejects(f.service.dispatch('extension.remove',{id:extension.id}),/Unassign/);
    await f.service.dispatch('profile.trash',{ids:[profile.id]});
    await assert.rejects(f.service.dispatch('extension.remove',{id:extension.id}),/Unassign/);
    await f.service.dispatch('profile.restore',{ids:[profile.id]});
    await f.service.dispatch('profile.save',{id:profile.id,extensionIds:[]});
    await f.service.dispatch('extension.remove',{id:extension.id});
    assert.equal(f.service.snapshot().extensions.length,0);assert.ok(await fs.stat(path.join(selected,'manifest.json')));
  }finally{await f.service.close();}
});

test('a successful proxy check also records spam-list presence for its exit IP', async () => {
  const f = await fixture(); try {
    const proxy = await f.service.dispatch('proxy.save', { host: 'spam.example', port: 8080, protocol: 'http' });
    const result = await f.service.dispatch('proxy.check', { id: proxy.id });
    assert.equal(result.spam.total, 8); assert.deepEqual(result.spam.listed, []);
    assert.equal(f.service.snapshot().proxies[0].lastCheck.spam?.clean, 8);
  } finally { await f.service.close(); }
});

test('bulk fingerprint change gives every selected profile a new distinct seed and keeps its OS', async () => {
  const f = await fixture(); try {
    const { ids } = await f.service.dispatch('profile.mass', { count: 3, profile: { name: 'Bulk FP', startupUrls: [] } });
    const before = f.service.snapshot().profiles.filter((p: any) => ids.includes(p.id));
    await f.service.dispatch('profile.bulk', { ids, changes: { fingerprint: 'regenerate' }, randomize: { cpu: true } });
    const after = f.service.snapshot().profiles.filter((p: any) => ids.includes(p.id));
    const seeds = new Set(after.map((p: any) => p.fingerprint.seed));
    assert.equal(seeds.size, 3);
    for (const p of after as any[]) { const old: any = before.find((b: any) => b.id === p.id); assert.notEqual(p.fingerprint.seed, old.fingerprint.seed); assert.equal(p.fingerprint.os, old.fingerprint.os); }
    await assert.rejects(f.service.dispatch('profile.bulk', { ids, changes: { fingerprint: { seed: 1 } } }), /regenerate/);
  } finally { await f.service.close(); }
});

test('scenarios save, duplicate, export and import; files stay inside the scenario folder', async () => {
  const f = await fixture(); try {
    const saved = await f.service.dispatch('scenario.save', { name: 'Warm up', variables: { site: 'https://example.com' }, steps: [{ type: 'open_url', params: { url: '{{site}}' } }, { type: 'loop', params: { mode: 'count', count: 2 }, children: [{ type: 'wait', params: { min: 1, max: 2 } }] }] });
    assert.equal(saved.steps[1].children.length, 1);
    const copy = await f.service.dispatch('scenario.duplicate', { id: saved.id });
    assert.equal(copy.name, 'Warm up copy'); assert.notEqual(copy.id, saved.id);
    const { json } = await f.service.dispatch('scenario.export', { id: saved.id, save: false });
    const imported = await f.service.dispatch('scenario.import', { text: json });
    assert.equal(imported.name, 'Warm up'); assert.equal(imported.steps.length, 2);
    assert.equal(f.service.snapshot().scenarios?.length, 3);
    await f.service.dispatch('scenario.remove', { id: copy.id });
    assert.equal(f.service.snapshot().scenarios?.length, 2);
    await assert.rejects(f.service.dispatch('scenario.save', { name: 'Bad', steps: [{ type: 'set_variable', params: { variable: 'bad name!' } }] }), /not a valid variable/);
    await assert.rejects(f.service.dispatch('scenario.run', { id: saved.id, profileIds: [] }), /at least one profile/);
  } finally { await f.service.close(); }
  const { safeFile } = await import('../app/scenario-runner');
  assert.throws(() => safeFile('C:/data/files', '../secrets.txt'), /inside the scenario files folder/);
  assert.throws(() => safeFile('C:/data/files', 'C:/Windows/win.ini'), /inside the scenario files folder/);
  assert.match(safeFile('C:/data/files', 'sub/ok.txt'), /files[\\/]sub[\\/]ok\.txt$/);
});
