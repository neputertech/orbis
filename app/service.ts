import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import AdmZip from 'adm-zip';
import type { ExtensionRecord, FolderRecord, IdentityValue, LinkRecord, LinkScope, OrbisService, PortableState, Profile, ProxyCheck, ProxyRecord, ServiceOptions, Settings, Snapshot, StatusColor, StatusRecord } from '../shared/types';
import { parseProxyInput, PROXY_PROTOCOLS, type ProxyProtocol } from '../shared/proxy-input';
import { Store, type StoredProxy } from './store';
import { defaultFingerprint, freshFingerprint, fingerprintEngineVersion, validateFingerprint, type FingerprintRandomization } from '../shared/fingerprint';
import { parseCookieInput, parseProfileImport } from '../shared/profile-import';
import {workbookToCsv} from './import-workbook';
import { checkSpamLists } from './ip-reputation';
import { JobManager, runCookieRobot } from './automation';
import { Synchronizer } from './synchronizer';
import { runScenario } from './scenario-runner';
import { validateScenario } from './scenario-validate';
import {decodeExtensionPackage,downloadExtension,webStoreId} from './extension-package';
import { checkId, decryptSync, encryptSync, FolderProvider, makeBlob, ServerProvider, SyncConflict, type SyncProvider } from './sync';

function text(value: unknown, label: string, max: number, allowEmpty = true): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || /\0/.test(value)) throw new Error(`${label} must be ${allowEmpty ? 'text' : 'non-empty text'} with at most ${max} characters`);
  return value.trim();
}
function array(value: unknown, label: string, max = 100): string[] { if (!Array.isArray(value) || value.length > max) throw new Error(`${label} must be a list of at most ${max} items`); return [...new Set(value.map(v => text(v,label,500,false)))]; }
function secret(value: unknown,label:string,max:number):string { if(typeof value!=='string'||value.length>max||value.includes('\0'))throw new Error(`${label} must be text with at most ${max} characters`);return value; }
function readWorkbook(value:unknown):string {if(typeof value!=='string'||value.length>2800000||!/^[-A-Za-z0-9+/=\r\n]*$/.test(value))throw new Error('Use a valid XLSX file smaller than 2 MB');return workbookToCsv(Buffer.from(value,'base64'));}
function httpUrl(value: unknown): string { const url = new URL(text(value,'Start page',2048,false)); if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error('Start pages must be HTTP or HTTPS URLs without credentials'); return url.href; }
function now(): string { return new Date().toISOString(); }
const PLATFORMS = ['general','facebook','google','tiktok','amazon','crypto','onlyfans'] as const;
const STATUS_COLOR_NAMES: StatusColor[] = ['red','orange','purple','green','blue'];
function scopes(value: unknown): LinkScope[] {
  const list = value === undefined ? ['all'] : array(value, 'Profile types', 8);
  if (!list.length || list.some(v => v !== 'all' && !(PLATFORMS as readonly string[]).includes(v))) throw new Error('Choose “all” or valid profile types');
  return list.includes('all') ? ['all'] : list as LinkScope[];
}
function looseUrl(value: unknown, label: string): string {
  let raw = text(value, label, 2048, false); if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'https://' + raw;
  const url = new URL(raw); if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error(`${label} must be an HTTP or HTTPS URL without credentials`);
  return url.href;
}
/** Parses Dolphin-style `NAME::LINK` lines (a bare link uses its host as the name). */
export function parseLinkLines(value: unknown): Array<{ name: string; url: string }> {
  const lines = text(value, 'Links', 200000, false).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length > 500) throw new Error('Add at most 500 links at a time');
  return lines.map((line, index) => {
    const separator = line.indexOf('::');
    try {
      const url = looseUrl(separator > 0 ? line.slice(separator + 2).trim() : line, 'Link');
      return { name: separator > 0 ? text(line.slice(0, separator), 'Link name', 100, false) : new URL(url).hostname, url };
    } catch (error: any) { throw new Error(`Line ${index + 1}: ${error.message}`); }
  });
}
function identityValue(value: unknown, kind: 'mac' | 'device'): IdentityValue | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${kind === 'mac' ? 'MAC address' : 'device name'} setting`);
  const input = value as any; const mode = input.mode === 'manual' ? 'manual' : input.mode === 'off' ? 'off' : null;
  if (!mode) throw new Error(`Choose Off or Manual for the ${kind === 'mac' ? 'MAC address' : 'device name'}`);
  const raw = text(input.value ?? '', kind === 'mac' ? 'MAC address' : 'Device name', 64);
  if (mode === 'manual' && kind === 'mac' && !/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(raw)) throw new Error('Enter a MAC address such as 3C:52:82:1A:9F:04');
  if (mode === 'manual' && kind === 'device' && !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(raw)) throw new Error('Use letters, numbers and hyphens for the device name');
  return { mode, value: kind === 'mac' ? raw.toUpperCase().replaceAll('-', ':') : raw };
}
export function randomMac(): string { const bytes = randomBytes(6); bytes[0] = (bytes[0] & 0xfc) | 0x02; return [...bytes].map(b => b.toString(16).padStart(2, '0')).join(':').toUpperCase(); }
export function randomDeviceName(): string { return 'DESKTOP-' + randomBytes(5).toString('hex').toUpperCase().slice(0, 7); }
function hashPassword(password: string, salt: string): string { return scryptSync(password, Buffer.from(salt, 'base64'), 32).toString('base64'); }
function validatePortableState(value: any): PortableState {
  if (!value || !Array.isArray(value.cookies) || !Array.isArray(value.origins) || value.cookies.length > 100000 || value.origins.length > 10000) throw new Error('Invalid portable browser state');
  for (const origin of value.origins) { const url = new URL(origin.origin); if (!['https:','http:'].includes(url.protocol) || !Array.isArray(origin.localStorage)) throw new Error('Invalid portable browser origin'); }
  return value;
}
export function parseProxyLine(line: string): Partial<ProxyRecord> & {password?:string} {
  return parseProxyInput(line);
}
async function inspectExtensionDirectory(directory: string): Promise<void> {
  let count = 0, bytes = 0;
  async function visit(dir: string): Promise<void> {
    for (const entry of await fsp.readdir(dir, {withFileTypes:true})) {
      if (++count > 15000) throw new Error('Extension contains too many files');
      const full = path.join(dir,entry.name); const stat = await fsp.lstat(full);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw new Error('Extensions cannot contain links or special files');
      if (stat.isDirectory()) await visit(full); else { bytes += stat.size; if (bytes > 30 * 1024 * 1024) throw new Error('Extension must be smaller than 30 MB'); }
    }
  }
  await visit(directory);
}
function readManifest(directory: string): Pick<ExtensionRecord,'name'|'version'|'description'|'permissions'|'manifestVersion'> {
  const manifestPath = path.join(directory,'manifest.json'); if (fs.statSync(manifestPath).size > 1024 * 1024) throw new Error('Extension manifest is too large');
  const manifest = JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  if (manifest.manifest_version === 2) throw new Error('Manifest V2 extensions do not run in the bundled Chromium. Import a Manifest V3 version of this extension.');
  if (manifest.manifest_version !== 3) throw new Error('Choose a Chromium Manifest V3 extension.');
  let name = text(manifest.name,'Extension name',150,false);
  if (name.startsWith('__MSG_') && manifest.default_locale && /^[a-zA-Z_-]+$/.test(manifest.default_locale)) {
    try { const messages = JSON.parse(fs.readFileSync(path.join(directory,'_locales',manifest.default_locale,'messages.json'),'utf8')); const resolved = messages[name.slice(6,-2)]?.message; if (resolved) name = text(resolved,'Extension name',150,false); } catch { /* Preserve literal when translation is unavailable. */ }
  }
  return { name,version:text(manifest.version,'Extension version',60,false),description:text(manifest.description ?? '','Extension description',2000),permissions:array([...(manifest.permissions ?? []),...(manifest.host_permissions ?? [])],'Extension permissions',1000),manifestVersion:manifest.manifest_version };
}

export async function createService(options: ServiceOptions): Promise<OrbisService> {
  const store = new Store(options.dataDir), browser = options.browser, vault = options.vault;
  store.data.credentials ??= {};
  store.data.templates ??= [];
  // Existing identities stay in their original engine until explicitly edited.
  // No silent browser downgrade or identity regeneration during an upgrade.
  let migrated=false;
  for(const profile of store.data.profiles)if(!profile.fingerprint){profile.fingerprint={...defaultFingerprint(),enabled:false,timezoneMode:'manual',languageMode:'manual',geolocationMode:'real',canvas:'real',webgl:'real',webglInfo:'real',audio:'real',clientRects:'real',fonts:'real',webrtc:'real',webgpu:true,mediaDevices:'real',ports:'real',screenMode:'real',substituteProfile:false};profile.status??='';migrated=true;}
  // Folders and statuses became first-class records; keep profile.group/status as their names.
  const folders=store.data.folders!,statuses=store.data.statuses!;
  for(const profile of store.data.profiles){
    if(profile.group&&!folders.some(f=>f.name===profile.group)){folders.push({id:randomUUID(),name:profile.group,icon:'📁',pinned:false,order:folders.length,createdAt:now(),updatedAt:now()});migrated=true;}
    if(profile.status&&!statuses.some(s=>s.name===profile.status)){statuses.push({id:randomUUID(),name:profile.status,color:STATUS_COLOR_NAMES[statuses.length%5]});migrated=true;}
  }
  if(!statuses.length&&!store.data.profiles.length){statuses.push({id:randomUUID(),name:'New',color:'blue'},{id:randomUUID(),name:'Ready',color:'green'},{id:randomUUID(),name:'Ban',color:'red'});migrated=true;}
  if(migrated)store.save();
  const unlocked=new Set<string>(),sessionStarts=new Map<string,number>();
  function history(profileId:string,action:string,message:string){store.data.history!.unshift({id:randomUUID(),profileId,action,message,createdAt:now()});if(store.data.history!.length>5000)store.data.history!.length=5000;}
  function ensureFolder(name:string,icon='📁'){if(name&&!folders.some(f=>f.name===name))folders.push({id:randomUUID(),name,icon,pinned:false,order:folders.length,createdAt:now(),updatedAt:now()});}
  function ensureStatus(name:string,color:StatusColor='blue'){if(name&&!statuses.some(s=>s.name===name))statuses.push({id:randomUUID(),name,color});}
  function findFolder(id:string):FolderRecord{const folder=folders.find(f=>f.id===id);if(!folder)throw new Error('Folder not found');return folder;}
  function findStatus(id:string):StatusRecord{const status=statuses.find(s=>s.id===id);if(!status)throw new Error('Status not found');return status;}
  function linkList(kind:'homepages'|'globalBookmarks'):LinkRecord[]{return store.data[kind]!;}
  function linksFor(kind:'homepages'|'globalBookmarks',platform:string){return linkList(kind).filter(l=>l.scopes.includes('all')||l.scopes.includes(platform as LinkScope));}
  function lockedError(message:string){const error:any=new Error(message);error.code='PROFILE_LOCKED';return error;}
  /** Password-protected profiles need an unlock (this session) or the password in the request. */
  function guard(id:string,password?:unknown){
    const lock=store.data.profileLocks![id];if(!lock||unlocked.has(id))return;
    if(password===undefined||password===null||password==='')throw lockedError('This profile is protected by a password. Unlock it first.');
    verifyPassword(id,secret(password,'Profile password',200));
  }
  function verifyPassword(id:string,password:string){
    const lock=store.data.profileLocks![id];if(!lock)return;
    if(lock.lockedUntil>Date.now())throw lockedError(`Too many incorrect attempts. Try again in ${Math.ceil((lock.lockedUntil-Date.now())/60000)} minutes.`);
    const expected=Buffer.from(lock.hash,'base64'),actual=Buffer.from(hashPassword(password,lock.salt),'base64');
    if(expected.length!==actual.length||!timingSafeEqual(expected,actual)){lock.failed++;if(lock.failed>=3){lock.failed=0;lock.lockedUntil=Date.now()+3600000;}store.save();throw lockedError(lock.lockedUntil>Date.now()?'Incorrect password. The profile is blocked for 1 hour.':'Incorrect profile password');}
    lock.failed=0;unlocked.add(id);
  }
  function numericId(id:string):number{const ids=store.data.numericIds!;if(!ids.map[id]){ids.map[id]=ids.next++;}return ids.map[id];}
  function fromNumeric(value:string|number):string{const n=Number(value);if(!Number.isInteger(n)||String(value).includes('-'))return String(value);const found=Object.entries(store.data.numericIds!.map).find(([,v])=>v===n);if(!found)throw new Error('Not found');return found[0];}
  const locks = new Set<string>(); let closed = false; let closing = false; let settingsBusy=false;
  const leaseOwner=randomUUID(),leases=new Map<string,{provider:SyncProvider;timer:NodeJS.Timeout;busy:boolean}>();
  async function releaseLease(id:string){const lease=leases.get(id);if(!lease)return;leases.delete(id);clearInterval(lease.timer);await lease.provider.lease(id,leaseOwner,true).catch(()=>{});}
  async function acquireLease(profile:Profile){
    if(!profile.syncEnabled||store.data.settings.sync.provider==='none'||leases.has(profile.id))return;
    const provider=syncProvider();await provider.lease(profile.id,leaseOwner);
    try{const remote=await provider.get(profile.id);if(remote&&remote.revision!==profile.syncRevision)throw new SyncConflict('Download the latest cloud copy before opening this profile');}
    catch(error){await provider.lease(profile.id,leaseOwner,true).catch(()=>{});throw error;}
    const lease={provider,timer:undefined as unknown as NodeJS.Timeout,busy:false};
    lease.timer=setInterval(()=>{if(lease.busy)return;lease.busy=true;void provider.lease(profile.id,leaseOwner).catch(async()=>{activity('sync',`The device lease for “${profile.name}” could not be renewed; closing the profile to protect its session.`,'error');save();await browser.stop(profile.id).catch(()=>{});await releaseLease(profile.id);}).finally(()=>{lease.busy=false;});},30000);lease.timer.unref();leases.set(profile.id,lease);
  }
  const spamCheck = options.checkSpam ?? (process.env.ORBIS_TEST === '1' ? undefined : checkSpamLists);
  let activeChecks = 0;
  const rotatingProxies=new Set<string>();
  const proxyChecks = new Map<string, Promise<ProxyCheck>>();
  const proxyQueue: Array<{ proxy: StoredProxy; key: string; persist: boolean; resolve(result: ProxyCheck): void }> = [];
  const interruptedChecks = store.data.proxies.filter(proxy => ['queued', 'checking'].includes(proxy.lastCheck.status));
  for (const proxy of interruptedChecks) proxy.lastCheck = { status: 'unchecked', error: 'The previous check was interrupted. Check this proxy again.' };
  if (!store.data.apiTokenEncrypted) { store.data.apiTokenEncrypted = vault.encrypt('orbis_' + randomBytes(32).toString('hex')); store.save(); }
  let browserConfigurationError='';
  try{browser.setExecutablePath(store.data.settings.browserPath);}catch(error:any){browserConfigurationError=error.message;browser.setExecutablePath('');}
  const notify = () => options.onChange();
  function activity(type: 'profile'|'proxy'|'extension'|'sync'|'system', message: string, level: 'info'|'success'|'error'='info'): void {
    store.data.activity.unshift({id:randomUUID(),type,message,level,createdAt:now()}); store.data.activity=store.data.activity.slice(0,250);
  }
  function save(): void { store.save(); notify(); }
  function scheduleProxyCheck(proxy: StoredProxy, persist = true): Promise<ProxyCheck> {
    const key = persist ? proxy.id : 'preview:' + proxyIdentity(proxy);
    const existing = proxyChecks.get(key); if (existing) return existing;
    if (closing || closed) throw new Error('Orbis is shutting down');
    if (!persist && proxyChecks.size >= 20) throw new Error('Several proxies are being checked. Wait for a check to finish and try again.');
    let resolve!: (result: ProxyCheck) => void;
    const job = new Promise<ProxyCheck>(done => { resolve = done; });
    proxyChecks.set(key, job); proxy.lastCheck = { status: 'queued' }; proxyQueue.push({ proxy, key, persist, resolve });
    if (persist) notify(); queueMicrotask(pumpProxyChecks); return job;
  }
  function pumpProxyChecks(): void {
    while (!closing && activeChecks < 2 && proxyQueue.length) {
      const job = proxyQueue.shift()!; activeChecks++; job.proxy.lastCheck = { status: 'checking' }; if (job.persist) notify();
      void (async () => {
        let result: ProxyCheck;
        try {
          result = await browser.checkProxy(unmaskProxy(job.proxy));
          // Spam-list lookups use DNS from this device; a failure leaves the connection result intact.
          if (result.status === 'healthy' && result.ip && spamCheck) { try { result.spam = await spamCheck(result.ip); } catch {} }
        }
        catch (error: any) { result = { status: 'error', error: String(error?.message || 'Connection verification failed').replace(/\b(?:https?|socks[45]|ssh):\/\/[^\s]+/g, '[proxy endpoint]'), checkedAt: now() }; }
        if (job.persist) {
          job.proxy.lastCheck = result;
          activity('proxy', `Proxy “${job.proxy.name}” ${result.status === 'healthy' ? 'is reachable' : 'check failed'}`, result.status === 'healthy' ? 'success' : 'error');
          try { save(); } catch { notify(); }
        }
        activeChecks--; proxyChecks.delete(job.key); job.resolve(structuredClone(result)); pumpProxyChecks();
      })();
    }
  }
  function proxyIdentity(proxy: StoredProxy): string {
    return createHash('sha256').update(JSON.stringify([proxy.protocol, proxy.host.toLowerCase(), proxy.port, proxy.username, proxy.passwordEncrypted ? vault.decrypt(proxy.passwordEncrypted) : ''])).digest('hex');
  }
  function findProfile(id: string, includeDeleted=false): Profile { checkId(id); const profile=store.data.profiles.find(p=>p.id===id && (includeDeleted || !p.deletedAt)); if(!profile) throw new Error('Profile not found'); return profile; }
  function stopped(id: string): void { if(browser.isRunning(id)) throw new Error('Stop this profile before changing its configuration or syncing'); }
  function unmaskProxy(proxy: StoredProxy): ProxyRecord { const {passwordEncrypted,rotationUrlEncrypted,privateKeyEncrypted,...record}=proxy; return {...record,hasRotationUrl:!!rotationUrlEncrypted,rotationUrl:rotationUrlEncrypted?vault.decrypt(rotationUrlEncrypted):'',hasPassword:!!passwordEncrypted,password:passwordEncrypted ? vault.decrypt(passwordEncrypted) : '',...(privateKeyEncrypted?{hasPrivateKey:true,privateKey:vault.decrypt(privateKeyEncrypted)}:{})}; }
  function publicProxy(proxy: StoredProxy): ProxyRecord { const {passwordEncrypted,rotationUrlEncrypted,privateKeyEncrypted,...record}=proxy; return {...record,hasPassword:!!passwordEncrypted,hasRotationUrl:!!rotationUrlEncrypted,...(privateKeyEncrypted?{hasPrivateKey:true}:{})}; }
  function publicSettings(): Settings { const {syncTokenEncrypted,syncPassphraseEncrypted,...settings}=store.data.settings; return structuredClone({...settings,sync:{...settings.sync,hasToken:!!syncTokenEncrypted,hasPassphrase:!!syncPassphraseEncrypted}}); }
  function credentials(id:string):{login:string;password:string}{const encrypted=store.data.credentials![id];return encrypted?JSON.parse(vault.decrypt(encrypted)):{login:'',password:''};}
  function credentialValue(input:any,id?:string){const previous:any=id?credentials(id):{login:'',password:''};const out:any={login:input.accountLogin===undefined?previous.login:secret(input.accountLogin,'Account login',1000),password:input.accountPassword===undefined?previous.password:secret(input.accountPassword,'Account password',4000)};
    for(const key of ['emailLogin','emailPassword','authToken']){const value=input[key]===undefined?previous[key]??'':secret(input[key],key,8000);if(value)out[key]=value;}return out;}
  function storeCredentials(id:string,value:{login:string;password:string}){if(Object.values(value).some(Boolean))store.data.credentials![id]=vault.encrypt(JSON.stringify(value));else delete store.data.credentials![id];}
  function snapshot(): Snapshot {
    const executable=browser.getExecutablePath();
    const profiles=store.data.profiles.map(p=>{const hasPassword=!!store.data.profileLocks![p.id];return {...p,hasPassword,locked:hasPassword&&!unlocked.has(p.id)};});
    return structuredClone({ jobs:jobs.list(),synchronizer:synchronizer.status(),scenarios:store.data.scenarios,profiles,templates:store.data.templates,proxies:store.data.proxies.map(publicProxy),extensions:store.data.extensions,runtime:browser.getRuntime(),activity:store.data.activity,settings:publicSettings(),
      folders:[...folders].sort((a,b)=>Number(b.pinned)-Number(a.pinned)||a.order-b.order),statuses,homepages:store.data.homepages,globalBookmarks:store.data.globalBookmarks,app:{version:options.version,dataDir:options.dataDir,browserPath:executable,browserAvailable:!!executable && fs.existsSync(executable),apiPort:store.data.settings.apiPort,apiRunning:store.data.settings.apiEnabled,platform:process.platform} });
  }
  function profileValue(input: any, previous?: Profile, availableProxies=store.data.proxies,availableExtensions=store.data.extensions): Profile {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Profile must be an object');
    const value = {...previous,...input};
    const locale=text(value.locale ?? 'en-US','Language',80,false); try { Intl.getCanonicalLocales(locale); } catch { throw new Error('Enter a valid browser language, such as en-US'); }
    const timezone=text(value.timezone ?? 'UTC','Time zone',100,false); try { new Intl.DateTimeFormat('en-US',{timeZone:timezone}); } catch { throw new Error('Enter a valid IANA time zone, such as Asia/Kathmandu'); }
    const platform=value.platform ?? 'general'; if (!['general','facebook','google','tiktok','amazon','crypto','onlyfans'].includes(platform)) throw new Error('Unsupported profile platform');
    const proxyId=value.proxyId || null; if(proxyId && !availableProxies.some(p=>p.id===proxyId)) throw new Error('Selected proxy does not exist');
    const extensionIds=array(value.extensionIds ?? availableExtensions.filter(e=>(e.defaultEnabled||e.platforms?.includes(platform))&&e.manifestVersion===3).map(e=>e.id),'Extensions');
    if(extensionIds.some(id=>!availableExtensions.some(e=>e.id===id))) throw new Error('Selected extension does not exist on this device');
    const color=value.color ?? '#10b981'; if(typeof color!=='string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Profile color must be a six-digit hex color');
    if(value.syncEnabled!==undefined&&typeof value.syncEnabled!=='boolean')throw new Error('Profile cloud sync must be enabled or disabled');
    const fingerprint=validateFingerprint(value.fingerprint??{...defaultFingerprint(),timezoneMode:value.timezone?'manual':'auto',languageMode:value.locale?'manual':'auto'});
    if(fingerprint.enabled&&value.userAgent){const ua=String(value.userAgent),major=fingerprintEngineVersion(fingerprint).split('.')[0];if(!new RegExp(`Chrome/${major}\\.`).test(ua)||!ua.includes(fingerprint.os==='windows'?'Windows NT':fingerprint.os==='macos'?'Macintosh':'Linux'))throw new Error(`A custom user agent must match the selected OS and Chromium ${major}. Leave it blank for the coherent native identity.`);}
    const status=text(value.status??'','Profile status',60);
    const notesFormat=value.notesFormat??'plain';if(!['plain','markdown'].includes(notesFormat))throw new Error('Unsupported note format');
    const noteStyle=value.noteStyle??'plain';if(!['plain','tint','solid'].includes(noteStyle))throw new Error('Unsupported note style');
    const noteColor=value.noteColor??color;if(typeof noteColor!=='string'||!/^#[0-9a-f]{6}$/i.test(noteColor))throw new Error('Invalid note color');
    if(value.bookmarks!==undefined&&(!Array.isArray(value.bookmarks)||value.bookmarks.length>100))throw new Error('Use at most 100 profile bookmarks');
    const bookmarks=(value.bookmarks??[]).map((b:any)=>({name:text(b.name,'Bookmark name',100,false),url:httpUrl(b.url)}));
    const created=now();
    // New profiles without explicit start pages receive the global start pages for their type.
    const defaultPages=linksFor('homepages',platform).map(l=>l.url);
    const startupUrls=(array(value.startupUrls ?? (defaultPages.length?defaultPages:['https://example.com']),'Start pages',20)).map(httpUrl);
    if(value.pinned!==undefined&&typeof value.pinned!=='boolean')throw new Error('Pinned must be true or false');
    const macAddress=identityValue(value.macAddress,'mac'),deviceName=identityValue(value.deviceName,'device');
    const out:Profile={id:previous?.id ?? randomUUID(),name:text(value.name ?? '','Profile name',150,false),group:text(value.group ?? '','Group',100),tags:array(value.tags ?? [],'Tags',30),platform,color,notes:text(value.notes ?? '','Notes',10000),proxyId,extensionIds,startupUrls,locale,timezone,userAgent:text(value.userAgent ?? '','User agent',1000),syncEnabled:value.syncEnabled === true,fingerprint,status,notesFormat,noteStyle,noteColor,bookmarks,hasCredentials:previous?.hasCredentials??false,createdAt:previous?.createdAt ?? created,updatedAt:created,lastOpenedAt:previous?.lastOpenedAt ?? null,deletedAt:previous?.deletedAt ?? null,revision:(previous?.revision ?? 0)+1,syncRevision:previous?.syncRevision ?? null,syncedAt:previous?.syncedAt ?? null};
    if(value.pinned)out.pinned=true;
    if(macAddress)out.macAddress=macAddress;
    if(deviceName)out.deviceName=deviceName;
    if(previous?.totalSessionSeconds)out.totalSessionSeconds=previous.totalSessionSeconds;
    delete (out as any).hasPassword;delete (out as any).locked;
    return out;
  }
  /** Records folder/status names referenced by a saved profile so the lists stay complete. */
  function adopt(profile:Profile){ensureFolder(profile.group);ensureStatus(profile.status??'');}
  const FIELD_LABELS:Record<string,string>={name:'name',group:'folder',status:'status',tags:'tags',proxyId:'proxy',notes:'notes',platform:'profile type',startupUrls:'start pages',extensionIds:'extensions',fingerprint:'fingerprint',bookmarks:'bookmarks',syncEnabled:'cloud sync',userAgent:'user agent',macAddress:'MAC address',deviceName:'device name'};
  function describeChanges(before:Profile,after:Profile):string{
    const changed=Object.keys(FIELD_LABELS).filter(key=>JSON.stringify((before as any)[key]??null)!==JSON.stringify((after as any)[key]??null));
    const detail=changed.map(key=>{if(key==='status')return `status “${before.status||'none'}” → “${after.status||'none'}”`;if(key==='group')return `folder “${before.group||'none'}” → “${after.group||'none'}”`;if(key==='proxyId'){const name=(id:string|null)=>id?store.data.proxies.find(p=>p.id===id)?.name??'removed proxy':'direct';return `proxy ${name(before.proxyId)} → ${name(after.proxyId)}`;}return FIELD_LABELS[key];});
    return detail.length?`Changed ${detail.join(', ')}`:'Saved without changes';
  }
  function proxyValue(input: any, previous?: StoredProxy): StoredProxy {
    const value={...previous,...input}; if(!PROXY_PROTOCOLS.includes(value.protocol ?? 'http')) throw new Error('Proxy type must be HTTP, HTTPS, SOCKS4, SOCKS5, or SSH');
    let privateKeyEncrypted=value.protocol==='ssh'?previous?.privateKeyEncrypted??'':'';
    if(value.protocol==='ssh'&&input.privateKey!==undefined){const key=secret(input.privateKey??'','SSH private key',16000).trim();if(key&&!/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]+-----END [A-Z0-9 ]*PRIVATE KEY-----$/.test(key))throw new Error('Paste the SSH private key in OpenSSH or PEM format, including its BEGIN and END lines');privateKeyEncrypted=key?vault.encrypt(key):'';}
    const host=text(value.host,'Proxy host',255,false); if (/[\s\/@?#]/.test(host)) throw new Error('Enter only the proxy hostname or IP address');
    const port=Number(value.port); if(!Number.isInteger(port)||port<1||port>65535) throw new Error('Proxy port must be between 1 and 65535');
    const password=Object.prototype.hasOwnProperty.call(input,'password') ? secret(input.password ?? '','Proxy password',2000) : undefined;
    if(value.protocol==='socks4'&&(password||previous?.passwordEncrypted&&password===undefined))throw new Error('SOCKS4 supports a user ID, not password authentication');
    let rotationUrlEncrypted=previous?.rotationUrlEncrypted??'';
    if(input.rotationUrl!==undefined){const raw=secret(input.rotationUrl,'Rotation URL',4000).trim();if(raw){let url:URL;try{url=new URL(raw);}catch{throw new Error('Enter an HTTP or HTTPS rotation URL');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash)throw new Error('Enter an HTTP or HTTPS rotation URL without embedded credentials or a fragment');rotationUrlEncrypted=vault.encrypt(url.href);}else rotationUrlEncrypted='';}
    const out:StoredProxy={id:previous?.id ?? randomUUID(),name:text(value.name || host+':'+port,'Proxy name',150,false),protocol:value.protocol ?? 'http',host,port,username:text(value.username ?? '','Proxy username',1000),passwordEncrypted:password===undefined ? previous?.passwordEncrypted ?? '' : password ? vault.encrypt(password) : '',rotationUrlEncrypted,createdAt:previous?.createdAt ?? now(),lastCheck:{status:'unchecked'}};
    if(privateKeyEncrypted)out.privateKeyEncrypted=privateKeyEncrypted;
    return out;
  }
  function syncProvider(): SyncProvider {
    const config=store.data.settings.sync; if(!store.data.settings.syncPassphraseEncrypted) throw new Error('Set a sync passphrase before synchronizing');
    if(config.provider==='folder') return new FolderProvider(config.folder);
    if(config.provider==='server') return new ServerProvider(config.url,store.data.settings.syncTokenEncrypted ? vault.decrypt(store.data.settings.syncTokenEncrypted) : '');
    throw new Error('Connect a sync folder or cloud server in Cloud sync first');
  }
  let startQueue:Promise<unknown>=Promise.resolve();
  const temporary=new Map<string,string|null>();
  async function cleanupTemporary(id:string):Promise<void>{
    const proxyId=temporary.get(id);temporary.delete(id);await releaseLease(id);
    const profile=store.data.profiles.find(p=>p.id===id);if(profile)await purgeProfile(profile);
    if(proxyId&&!store.data.profiles.some(p=>p.proxyId===proxyId)){const index=store.data.proxies.findIndex(p=>p.id===proxyId);if(index>=0)store.data.proxies.splice(index,1);}
    save();
  }
  async function purgeProfile(profile:Profile):Promise<void>{
    await browser.deleteData?.(profile.id);
    store.data.profiles.splice(store.data.profiles.indexOf(profile),1);
    delete store.data.credentials![profile.id];delete store.data.syncBases[profile.id];delete store.data.profileLocks![profile.id];unlocked.delete(profile.id);
    store.data.history=store.data.history!.filter(h=>h.profileId!==profile.id);
    if(profile.syncRevision&&!store.data.purged!.includes(profile.id))store.data.purged!.push(profile.id);
  }
  /** Deletes profiles that stayed in Trash longer than the configured retention. */
  async function purgeExpired():Promise<number>{
    const hours=store.data.settings.trashRetentionHours??0;if(!hours||closing||closed)return 0;
    const cutoff=Date.now()-hours*3600000;let count=0;
    for(const p of store.data.profiles.filter(p=>p.deletedAt&&Date.parse(p.deletedAt)<cutoff&&!browser.isRunning(p.id)&&!locks.has(p.id))){try{await purgeProfile(p);count++;}catch{}}
    if(count){activity('profile',`Deleted ${count} profile${count===1?'':'s'} after ${hours} hours in Trash`);save();}
    return count;
  }
  let backgroundBusy=false,lastBackgroundError='';
  /** With automatic sync on, download profiles that are new or changed on other devices. */
  async function backgroundSync():Promise<void>{
    const config=store.data.settings.sync;
    if(backgroundBusy||closing||closed||!config.autoSync||config.provider==='none'||!store.data.settings.syncPassphraseEncrypted)return;
    backgroundBusy=true;
    try{
      const remote=await syncProvider().list();let downloaded=0;
      for(const item of remote){
        if(store.data.purged!.includes(item.id)||locks.has(item.id)||browser.isRunning(item.id))continue;
        const local=store.data.profiles.find(p=>p.id===item.id);const base=store.data.syncBases[item.id];
        if(local&&(!local.syncEnabled||local.deletedAt||local.syncRevision===item.revision||!base||base.localRevision!==local.revision))continue;
        try{await pull(item.id);downloaded++;}catch(error:any){if(error.message!==lastBackgroundError){lastBackgroundError=error.message;activity('sync',`Background sync skipped “${item.name}”: ${error.message}`,'error');save();}}
      }
      if(downloaded)lastBackgroundError='';
    }catch(error:any){if(error.message!==lastBackgroundError){lastBackgroundError=error.message;activity('sync',`Background sync failed: ${error.message}`,'error');save();}}
    finally{backgroundBusy=false;}
  }
  const maintenance=setInterval(()=>{void purgeExpired();void backgroundSync();},process.env.ORBIS_TEST==='1'?3600000:300000);maintenance.unref();
  const firstMaintenance=setTimeout(()=>{void purgeExpired();void backgroundSync();},process.env.ORBIS_TEST==='1'?3600000:15000);firstMaintenance.unref();
  const jobs=new JobManager(notify);
  const synchronizer=new Synchronizer(id=>browser.getContext?.(id),notify);
  const scenarioFiles=path.join(options.dataDir,'scenario-files');
  // Scenario runs share a pool of slots; waiting runs show it in their log.
  let activeRuns=0;const runWaiters:Array<()=>void>=[];
  async function scenarioSlot(limit:number,handle:{signal:AbortSignal;log(m:string):void}):Promise<()=>void>{
    if(activeRuns>=limit){handle.log('Waiting for a free slot…');while(activeRuns>=limit){await new Promise<void>(resolve=>{runWaiters.push(resolve);handle.signal.addEventListener('abort',()=>resolve(),{once:true});});if(handle.signal.aborted)throw new Error('Stopped before it started');}}
    activeRuns++;let released=false;return ()=>{if(released)return;released=true;activeRuns--;for(const wake of runWaiters.splice(0))wake();};
  }
  function urlList(value:unknown,label='URLs',max=500):string[]{
    const lines=Array.isArray(value)?value.map(v=>String(v)):text(value,label,400000,false).split(/\r?\n/);
    const urls=lines.map(line=>line.trim()).filter(Boolean);if(!urls.length)throw new Error(`Add at least one URL`);if(urls.length>max)throw new Error(`Use at most ${max} URLs`);
    return urls.map((line,index)=>{try{return looseUrl(line,'URL');}catch(error:any){throw new Error(`Line ${index+1}: ${error.message}`);}});
  }
  /** Returns the running profile's browser context, starting the profile first when needed. */
  async function automationContext(id:string,options:{headless?:boolean;imageless?:boolean;profilePassword?:unknown}={}){
    if(!browser.getContext)throw new Error('Automation is unavailable in this browser adapter');
    let startedHere=false;
    if(!browser.isRunning(id)){await dispatch('profile.start',{id,headless:options.headless===true,imageless:options.imageless===true,noTabs:true,profilePassword:options.profilePassword});startedHere=true;}
    const context=browser.getContext(id);if(!context){if(startedHere)await dispatch('profile.stop',{id}).catch(()=>{});throw new Error('The profile is still starting or stopping. Try again in a moment.');}
    return {context,startedHere};
  }
  async function withLock<T>(id:string, fn:()=>Promise<T>):Promise<T> { checkId(id); if(locks.has(id)) throw new Error('Another operation is already using this profile'); locks.add(id); try{return await fn();}finally{locks.delete(id);} }
  async function packageExtension(extension: ExtensionRecord): Promise<any> {
    await inspectExtensionDirectory(extension.path);
    const zip=new AdmZip(); zip.addLocalFolder(extension.path);
    return {id:extension.id,name:extension.name,storeId:extension.storeId,platforms:extension.platforms,defaultEnabled:extension.defaultEnabled,zip:zip.toBuffer().toString('base64')};
  }
  const extensionJobs=new Set<string>();
  async function installExtension(payload:any,replace=false):Promise<ExtensionRecord|null>{
    const existing=replace?store.data.extensions.find(e=>e.id===payload.id):undefined;
    if(replace&&!existing)throw new Error('Extension not found');
    const job=existing?.id??'import';if(extensionJobs.has(job))throw new Error('Wait for the extension operation to finish');
    if(existing&&store.data.profiles.some(p=>p.extensionIds.includes(existing.id)&&(browser.isRunning(p.id)||locks.has(p.id))))throw new Error('Stop profiles using this extension before updating it');
    extensionJobs.add(job);const id=existing?.id??randomUUID(),root=path.resolve(options.dataDir,'extensions'),staging=path.join(root,`stage-${randomUUID()}`),destination=path.join(root,id);let moved='';
    checkId(id);if(existing&&path.resolve(existing.path)!==destination)throw new Error('The extension path is outside the Orbis library');
    try{
      await fsp.mkdir(staging,{recursive:true});let storeId:string|undefined;
      const storeInput=payload.storeUrl??(payload.source==='store'?existing?.storeId:undefined);
      if(storeInput){storeId=webStoreId(text(storeInput,'Web Store URL',2000,false));const decoded=decodeExtensionPackage(await downloadExtension(storeId),storeId);decoded.zip.extractAllTo(staging,false);const manifest=JSON.parse(await fsp.readFile(path.join(staging,'manifest.json'),'utf8'));manifest.key=decoded.publicKey;await fsp.writeFile(path.join(staging,'manifest.json'),JSON.stringify(manifest,null,2));}
      else if(payload.source==='archive'||payload.archiveBase64){
        let bytes:Buffer;if(payload.archiveBase64){if(typeof payload.archiveBase64!=='string'||payload.archiveBase64.length>42*1024*1024)throw new Error('Extension package is too large');bytes=Buffer.from(payload.archiveBase64,'base64');}
        else {const file=await options.chooseFile?.('Choose an extension archive',['zip','crx']);if(!file)return null;if((await fsp.stat(file)).size>30*1024*1024)throw new Error('Extension package is too large');bytes=await fsp.readFile(file);}
        const decoded=decodeExtensionPackage(bytes);decoded.zip.extractAllTo(staging,false);storeId=decoded.storeId;if(decoded.publicKey){const manifest=JSON.parse(await fsp.readFile(path.join(staging,'manifest.json'),'utf8'));manifest.key=decoded.publicKey;await fsp.writeFile(path.join(staging,'manifest.json'),JSON.stringify(manifest,null,2));}
      }else{const selected=await options.chooseDirectory?.('Choose an unpacked Chromium extension');if(!selected)return null;await inspectExtensionDirectory(selected);await fsp.cp(selected,staging,{recursive:true,force:false});}
      await inspectExtensionDirectory(staging);const info=readManifest(staging);
      if(existing){
        const previous=JSON.parse(await fsp.readFile(path.join(destination,'manifest.json'),'utf8')),incoming=JSON.parse(await fsp.readFile(path.join(staging,'manifest.json'),'utf8'));
        if(existing.storeId&&storeId!==existing.storeId)throw new Error('Choose a package with the same extension identity');
        if(previous.key&&incoming.key&&previous.key!==incoming.key)throw new Error('The extension publisher key changed');
        if(previous.key&&!incoming.key){incoming.key=previous.key;await fsp.writeFile(path.join(staging,'manifest.json'),JSON.stringify(incoming,null,2));}
        const backup=path.join(options.dataDir,'extension-backups',`${id}-${Date.now()}`);await fsp.mkdir(path.dirname(backup),{recursive:true});await fsp.rename(destination,backup);moved=backup;
      }
      await fsp.rename(staging,destination);
      const record:ExtensionRecord={id,...info,path:destination,storeId,defaultEnabled:existing?.defaultEnabled??false,platforms:existing?.platforms??[],createdAt:existing?.createdAt??now(),updatedAt:now()};
      if(existing)store.data.extensions.splice(store.data.extensions.indexOf(existing),1,record);else store.data.extensions.unshift(record);
      activity('extension',`${existing?'Updated':'Imported'} extension “${record.name}”`,'success');save();return record;
    }catch(error){if(moved&&!fs.existsSync(destination))await fsp.rename(moved,destination);throw error;}
    finally{extensionJobs.delete(job);if(path.dirname(path.resolve(staging))!==root)throw new Error('Invalid extension staging path');await fsp.rm(staging,{recursive:true,force:true});}
  }
  async function push(id: string): Promise<void> { return withLock(id,async()=>{
    const profile=findProfile(id); stopped(id); if(!profile.syncEnabled) throw new Error('Enable cloud sync in this profile’s settings first');
    const provider=syncProvider();
    const proxy=profile.proxyId ? store.data.proxies.find(p=>p.id===profile.proxyId) : null;
    const folder=folders.find(f=>f.name===profile.group),status=statuses.find(s=>s.name===profile.status),lock=store.data.profileLocks![id];
    const bundle={format:'orbis-profile',version:1,profile:structuredClone(profile),folder:folder?{name:folder.name,icon:folder.icon}:null,status:status?{name:status.name,color:status.color}:null,lock:lock?{hash:lock.hash,salt:lock.salt}:null,credentials:credentials(id),state:await browser.exportState(id),proxy:proxy ? unmaskProxy(proxy) : null,extensions:await Promise.all(profile.extensionIds.map(extensionId=>packageExtension(store.data.extensions.find(e=>e.id===extensionId)!)))};
    const envelope=await encryptSync(bundle,vault.decrypt(store.data.settings.syncPassphraseEncrypted));
    const blob=makeBlob(id,profile.name,profile.updatedAt,envelope);
    const own=leases.has(id);if(!own)await provider.lease(id,leaseOwner);
    try{await provider.put(blob,profile.syncRevision,leaseOwner);}finally{if(!own)await provider.lease(id,leaseOwner,true).catch(()=>{});}
    profile.syncRevision=blob.revision; profile.syncedAt=now(); store.data.syncBases[id]={revision:blob.revision,localRevision:profile.revision}; store.data.settings.sync.lastSyncAt=now();
    history(id,'sync','Uploaded to cloud sync');activity('sync',`Uploaded “${profile.name}”`,'success'); save();
  }); }
  async function unpackExtension(input: any): Promise<ExtensionRecord> {
    checkId(input.id); if(typeof input.zip!=='string'||input.zip.length>45*1024*1024) throw new Error('Invalid extension in cloud snapshot');
    const existing=store.data.extensions.find(e=>e.id===input.id);
    const zip=new AdmZip(Buffer.from(input.zip,'base64')); const entries=zip.getEntries(); if(entries.length>15000) throw new Error('Extension archive has too many files');
    let size=0;
    for(const entry of entries){ const name=entry.entryName.replace(/\\/g,'/'); size+=entry.header.size; if(size>30*1024*1024 || name.startsWith('/')||name.split('/').includes('..')||name.includes(':')||name.includes('\0') || ((entry.header.attr>>>16)&0xf000)===0xa000) throw new Error('Unsafe extension archive'); }
    const digest=(archive:AdmZip)=>{const hash=createHash('sha256');for(const e of archive.getEntries().filter(e=>!e.isDirectory).sort((a,b)=>a.entryName.localeCompare(b.entryName))){hash.update(e.entryName);hash.update(createHash('sha256').update(e.getData()).digest());}return hash.digest('hex');};
    if(existing){const local=new AdmZip();local.addLocalFolder(existing.path);if(digest(local)===digest(zip))return existing;if(store.data.profiles.some(p=>p.extensionIds.includes(existing.id)&&browser.isRunning(p.id)))throw new Error('Stop profiles using the updated extension before downloading this snapshot');}
    const directory=path.resolve(options.dataDir,'extensions',input.id),staging=path.resolve(options.dataDir,'extensions','restore-'+randomUUID());
    if(!existing&&fs.existsSync(directory)) throw new Error('Extension directory already exists; import it separately before pulling this profile');
    await fsp.mkdir(staging,{recursive:true});let backup='';
    try {zip.extractAllTo(staging,false);await inspectExtensionDirectory(staging);const info=readManifest(staging);if(existing){backup=path.resolve(options.dataDir,'extension-backups',input.id+'-'+Date.now());await fsp.mkdir(path.dirname(backup),{recursive:true});await fsp.rename(directory,backup);}await fsp.rename(staging,directory);return {id:input.id,...info,path:directory,storeId:typeof input.storeId==='string'&&/^[a-p]{32}$/.test(input.storeId)?input.storeId:undefined,defaultEnabled:existing?.defaultEnabled??false,platforms:existing?.platforms??[],createdAt:existing?.createdAt??now(),updatedAt:now()};}
    catch(error){if(backup&&!fs.existsSync(directory))await fsp.rename(backup,directory);throw new Error('Could not restore the extension from this snapshot',{cause:error});}
    finally{const expectedRoot=path.resolve(options.dataDir,'extensions');if(path.dirname(staging)!==expectedRoot)throw new Error('Invalid extension restore staging path');await fsp.rm(staging,{recursive:true,force:true});} 
  }
  async function pull(id: string,preserveLocal=false): Promise<void> { return withLock(id,()=>pullInner(id,preserveLocal)); }
  /** Before launch: download a newer cloud copy when this device has no unsynced changes. */
  async function refreshFromCloud(profile:Profile):Promise<void>{
    if(!profile.syncEnabled||store.data.settings.sync.provider==='none'||!store.data.settings.syncPassphraseEncrypted||leases.has(profile.id))return;
    const base=store.data.syncBases[profile.id];if(!base||base.localRevision!==profile.revision)return;
    let remote;try{remote=await syncProvider().get(profile.id);}catch{return;}
    if(!remote||remote.revision===profile.syncRevision)return;
    await pullInner(profile.id);history(profile.id,'sync','Downloaded the newer cloud copy before launch');
  }
  async function pullInner(id: string,preserveLocal=false): Promise<void> {
    stopped(id); const existing=store.data.profiles.find(p=>p.id===id); const baseline=store.data.syncBases[id];
    const dirty=!!existing && (!!existing.deletedAt || !baseline || existing.revision!==baseline.localRevision);
    if(dirty&&!preserveLocal) throw new SyncConflict('This device has unsynced changes to the profile. Use “Keep local copy & download” to preserve them before pulling.');
    const blob=await syncProvider().get(id); if(!blob) throw new Error('Cloud profile not found');
    if(existing?.syncRevision===blob.revision&&!dirty) return;
    const bundle=await decryptSync(blob.envelope,vault.decrypt(store.data.settings.syncPassphraseEncrypted));
    if(bundle?.format!=='orbis-profile'||bundle.version!==1||bundle.profile?.id!==id) throw new Error('Invalid Orbis profile snapshot');
    const state=validatePortableState(bundle.state);
    const localBackup=dirty&&existing?{profile:profileValue({...existing,name:existing.name.slice(0,137)+' (local copy)',syncEnabled:false},undefined),state:validatePortableState(await browser.exportState(id))}:null;
    let proxyId:string|null=null;const addedProxies:StoredProxy[]=[];
    if(bundle.proxy){ const candidate=proxyValue(bundle.proxy); const match=store.data.proxies.find(p=>p.protocol===candidate.protocol&&p.host===candidate.host&&p.port===candidate.port&&p.username===candidate.username&&unmaskProxy(p).password===bundle.proxy.password); if(match)proxyId=match.id;else{addedProxies.push(candidate);proxyId=candidate.id;} }
    if(!Array.isArray(bundle.extensions)||bundle.extensions.length>100)throw new Error('Invalid extension list in cloud snapshot');
    const restoredExtensions:ExtensionRecord[]=[];for(const extension of bundle.extensions)restoredExtensions.push(await unpackExtension(extension));
    const extensionIds=restoredExtensions.map(e=>e.id);
    const validated=profileValue({...bundle.profile,proxyId,extensionIds},existing,[...store.data.proxies,...addedProxies],[...store.data.extensions,...restoredExtensions]);
    const incomingCredentials=credentialValue({accountLogin:bundle.credentials?.login??'',accountPassword:bundle.credentials?.password??'',emailLogin:bundle.credentials?.emailLogin??'',emailPassword:bundle.credentials?.emailPassword??'',authToken:bundle.credentials?.authToken??''});
    validated.id=id;validated.createdAt=typeof bundle.profile.createdAt==='string'?bundle.profile.createdAt:now();validated.updatedAt=blob.updatedAt;validated.revision=existing ? existing.revision+1 : 1;validated.deletedAt=null;validated.syncEnabled=true;validated.syncRevision=blob.revision;validated.syncedAt=now();
    if(localBackup){await browser.importState(localBackup.profile.id,localBackup.state);storeCredentials(localBackup.profile.id,credentials(id));localBackup.profile.hasCredentials=!!store.data.credentials![localBackup.profile.id];store.data.profiles.unshift(localBackup.profile);activity('sync',`Kept “${existing!.name}” and its browser session as “${localBackup.profile.name}”`,'success');save();}
    await browser.importState(id,state);
    store.data.proxies.push(...addedProxies);for(const extension of restoredExtensions){const index=store.data.extensions.findIndex(e=>e.id===extension.id);if(index<0)store.data.extensions.push(extension);else store.data.extensions.splice(index,1,extension);}
    storeCredentials(id,incomingCredentials);validated.hasCredentials=Object.values(incomingCredentials).some(Boolean);
    if(existing)store.data.profiles.splice(store.data.profiles.indexOf(existing),1,validated);else store.data.profiles.unshift(validated);
    if(bundle.folder&&typeof bundle.folder.name==='string')ensureFolder(text(bundle.folder.name,'Folder',100),typeof bundle.folder.icon==='string'?bundle.folder.icon.slice(0,8):'📁');
    if(bundle.status&&typeof bundle.status.name==='string')ensureStatus(text(bundle.status.name,'Status',60),STATUS_COLOR_NAMES.includes(bundle.status.color)?bundle.status.color:'blue');
    adopt(validated);
    if(bundle.lock&&typeof bundle.lock.hash==='string'&&typeof bundle.lock.salt==='string'){const previousLock=store.data.profileLocks![id];if(!previousLock||previousLock.hash!==bundle.lock.hash)unlocked.delete(id);store.data.profileLocks![id]={hash:bundle.lock.hash,salt:bundle.lock.salt,failed:0,lockedUntil:0};}else delete store.data.profileLocks![id];
    history(id,'sync','Downloaded from cloud sync');
    store.data.syncBases[id]={revision:blob.revision,localRevision:validated.revision};store.data.settings.sync.lastSyncAt=now();activity('sync',`Downloaded “${validated.name}”`,'success');save();
  }
  async function dispatch(command: string,payload: any={}): Promise<any> {
    if(closed || closing)throw new Error('Orbis is shutting down');
    switch(command){
      case 'bootstrap':return snapshot();
      case 'template.save':{
        const source=findProfile(payload.profileId),name=text(payload.name??source.name,'Template name',100,false);
        if(store.data.templates!.length>=100)throw new Error('Use at most 100 profile templates');
        const {id,createdAt,updatedAt,lastOpenedAt,deletedAt,revision,syncRevision,syncedAt,hasCredentials,syncEnabled,...configuration}=structuredClone(source);
        const template={id:randomUUID(),name,profile:configuration,createdAt:now()};store.data.templates!.push(template);activity('profile',`Saved template “${name}”`,'success');save();return template;
      }
      case 'template.remove':{const index=store.data.templates!.findIndex(t=>t.id===payload.id);if(index<0)throw new Error('Template not found');store.data.templates!.splice(index,1);save();return;}
      case 'profile.save':{
        const previous=payload.id ? findProfile(payload.id) : undefined;if(previous){guard(previous.id,payload.profilePassword);stopped(previous.id);if(locks.has(previous.id))throw new Error('Wait for the current profile operation to finish');}
        const {profilePassword:_password,...input}=payload;
        const profile=profileValue(input,previous),account=credentialValue(input,previous?.id),cookies=parseCookieInput(input.cookiesText??'');
        if(cookies.length){if(!browser.importCookies)throw new Error('Cookie import is unavailable in this browser adapter');await browser.importCookies(profile.id,cookies);}
        storeCredentials(profile.id,account);profile.hasCredentials=Object.values(account).some(Boolean);if(previous)store.data.profiles.splice(store.data.profiles.indexOf(previous),1,profile);else store.data.profiles.unshift(profile);
        adopt(profile);history(profile.id,previous?'update':'create',previous?describeChanges(previous,profile):'Profile created');if(cookies.length)history(profile.id,'cookies',`Imported ${cookies.length} cookies`);
        activity('profile',`${previous?'Updated':'Created'} “${profile.name}”`,'success');save();return profile;
      }
      case 'profile.credentials':{const profile=findProfile(payload.id);guard(profile.id,payload.profilePassword);return credentials(profile.id);}
      case 'profile.mass':{
        const count=payload.count;if(!Number.isInteger(count)||count<1||count>100)throw new Error('Create between 1 and 100 profiles at once');
        const source=payload.profile;if(!source||typeof source!=='object')throw new Error('Mass creation needs a profile configuration');
        const base=profileValue(source),account=credentialValue(source),cookies=parseCookieInput(source.cookiesText??'');
        if(cookies.length&&!browser.importCookies)throw new Error('Cookie import is unavailable');
        const randomize:FingerprintRandomization=payload.randomize??{};
        if(!randomize||typeof randomize!=='object'||Array.isArray(randomize)||Object.entries(randomize).some(([key,value])=>!['gpu','memory','cpu','screen'].includes(key)||typeof value!=='boolean'))throw new Error('Choose which hardware settings to randomize');
        const used=new Set<number>();
        const profiles=Array.from({length:count},(_,i)=>profileValue({...base,name:`${base.name.slice(0,140)} ${i+1}`,fingerprint:freshFingerprint(base.fingerprint!,randomize,used)}));
        for(const profile of profiles){if(cookies.length)await browser.importCookies!(profile.id,cookies);storeCredentials(profile.id,account);profile.hasCredentials=Object.values(account).some(Boolean);}
        store.data.profiles.unshift(...profiles);for(const p of profiles){adopt(p);history(p.id,'create','Profile created by mass creation');}activity('profile',`Created ${profiles.length} profiles with independent fingerprints`,'success');save();return {created:profiles.length,ids:profiles.map(p=>p.id)};
      }
      case 'profile.cookies.import':{const profile=findProfile(payload.id);guard(profile.id,payload.profilePassword);stopped(profile.id);const cookies=parseCookieInput(payload.text);if(!cookies.length)throw new Error('Add at least one cookie');if(!browser.importCookies)throw new Error('Cookie import is unavailable');await browser.importCookies(profile.id,cookies);profile.revision++;profile.updatedAt=now();history(profile.id,'cookies',`Imported ${cookies.length} cookies`);activity('profile',`Imported ${cookies.length} cookies into “${profile.name}”`,'success');save();return {imported:cookies.length};}
      case 'profile.cookies.export':{const profile=findProfile(payload.id);guard(profile.id,payload.profilePassword);const state=await browser.exportState(profile.id);history(profile.id,'cookies',`Exported ${state.cookies.length} cookies`);save();return {json:JSON.stringify(state.cookies,null,2),count:state.cookies.length,cookies:state.cookies};}
      case 'profile.storage.export':{const profile=findProfile(payload.id);guard(profile.id,payload.profilePassword);const state=await browser.exportState(payload.id);history(profile.id,'storage','Exported local storage');save();return {json:JSON.stringify({origins:state.origins.map(o=>({origin:o.origin,localStorage:o.localStorage}))},null,2),count:state.origins.length,origins:state.origins.map(o=>({origin:o.origin,localStorage:o.localStorage}))};}
      case 'profile.storage.import':{
        const profile=findProfile(payload.id);guard(profile.id,payload.profilePassword);stopped(profile.id);if(locks.has(profile.id))throw new Error('Wait for profile operations to finish');
        const raw=JSON.parse(text(payload.text,'Local storage import',2*1024*1024,false)),origins=validatePortableState({cookies:[],origins:raw.origins}).origins;
        for(const origin of origins){const url=new URL(origin.origin);if(url.origin!==origin.origin||url.username||url.password||origin.localStorage.length>10000||origin.localStorage.some((v:any)=>typeof v.name!=='string'||typeof v.value!=='string'))throw new Error('Invalid local storage import');}
        if(!browser.importLocalStorage)throw new Error('Local storage import is unavailable');await browser.importLocalStorage(profile.id,origins);profile.revision++;profile.updatedAt=now();history(profile.id,'storage',`Imported local storage for ${origins.length} sites`);activity('profile',`Imported local storage into “${profile.name}”`,'success');save();return {imported:origins.length};
      }
      case 'profile.duplicate':{
        const source=findProfile(payload.id),count=payload.count??1,randomize=payload.randomizeFingerprint??true;
        if(!Number.isInteger(count)||count<1||count>100||typeof randomize!=='boolean')throw new Error('Choose 1–100 copies and whether to generate new fingerprints');
        const used=new Set<number>();
        const baseName=payload.name===undefined?source.name.slice(0,135)+' copy':text(payload.name,'Copy name',140,false);
        const copies=Array.from({length:count},(_,i)=>profileValue({...source,pinned:false,name:baseName+(count>1||payload.name!==undefined?' '+(i+1):''),fingerprint:randomize?freshFingerprint(source.fingerprint!,{},used):source.fingerprint,hasCredentials:false},undefined));
        store.data.profiles.unshift(...copies);for(const copy of copies)history(copy.id,'create',`Created as a copy of “${source.name}”`);activity('profile',`Created ${count} ${randomize?'new-fingerprint':'same-fingerprint'} ${count===1?'copy':'copies'} of “${source.name}” without cookies or account credentials`,'success');save();return count===1?copies[0]:{created:count,ids:copies.map(p=>p.id)};
      }
      case 'profile.bulk':{
        const ids=array(payload.ids,'Profile identifiers',1000);if(!ids.length)throw new Error('Select at least one profile');
        const changes=payload.changes;if(!changes||typeof changes!=='object'||Array.isArray(changes))throw new Error('Choose the profile fields to change');
        if(Object.keys(changes).some(key=>!['group','status','tags','proxyId','extensionIds','syncEnabled','fingerprint'].includes(key)))throw new Error('Unsupported bulk profile field');
        // "fingerprint: 'regenerate'" gives every profile a new distinct fingerprint seed; the OS and engine stay.
        if(changes.fingerprint!==undefined&&changes.fingerprint!=='regenerate')throw new Error('Bulk fingerprint changes must regenerate the fingerprint');
        const randomize:FingerprintRandomization=payload.randomize??{};
        if(!randomize||typeof randomize!=='object'||Array.isArray(randomize)||Object.entries(randomize).some(([key,value])=>!['gpu','memory','cpu','screen'].includes(key)||typeof value!=='boolean'))throw new Error('Choose which hardware settings to randomize');
        const usedSeeds=new Set<number>(store.data.profiles.map(p=>p.fingerprint?.seed).filter((s):s is number=>typeof s==='number'));
        const profiles=ids.map(id=>findProfile(id));for(const p of profiles){guard(p.id,payload.profilePassword);stopped(p.id);if(locks.has(p.id))throw new Error('Wait for profile operations to finish');}
        // "proxyId: 'random'" assigns a random saved proxy (working ones, or also unchecked with includeUnknown).
        let pool:string[]=[];
        if(changes.proxyId==='random'){pool=store.data.proxies.filter(p=>p.lastCheck.status==='healthy'||(payload.includeUnknown===true&&['unchecked','queued','checking'].includes(p.lastCheck.status))).map(p=>p.id);if(!pool.length)throw new Error('No matching saved proxies are available for random assignment');}
        const prepared=profiles.map(p=>{
          const {fingerprint:regenerate,...rest}=changes;const next:any={...rest};
          if(changes.proxyId==='random')next.proxyId=pool[randomBytes(4).readUInt32BE()%pool.length];
          if(regenerate)next.fingerprint=freshFingerprint(p.fingerprint??defaultFingerprint(),randomize,usedSeeds);
          return profileValue(next,p);
        });
        for(let i=0;i<profiles.length;i++){store.data.profiles.splice(store.data.profiles.indexOf(profiles[i]),1,prepared[i]);adopt(prepared[i]);history(prepared[i].id,'update',describeChanges(profiles[i],prepared[i])+' (bulk edit)');}
        activity('profile',`Updated ${prepared.length} profiles`,'success');save();return {updated:prepared.length};
      }
      case 'profile.trash':case 'profile.restore':{
        const ids=array(payload.ids,'Profile identifiers',1000);const profiles=ids.map(id=>findProfile(id,true));for(const profile of profiles){if(command==='profile.trash')guard(profile.id,payload.profilePassword);stopped(profile.id);if(locks.has(profile.id))throw new Error('Wait for profile synchronization to finish');}
        for(const profile of profiles){profile.deletedAt=command==='profile.trash'?now():null;profile.updatedAt=now();profile.revision++;history(profile.id,command==='profile.trash'?'trash':'restore',command==='profile.trash'?'Moved to Trash':'Restored from Trash');}
        activity('profile',`${command==='profile.trash'?'Moved to trash':'Restored'} ${ids.length} profile${ids.length===1?'':'s'}`,'success');save();return snapshot();
      }
      case 'profile.start':{
        const behavior=store.data.settings.browserBehavior!;
        const run=()=>withLock(payload.id,async()=>{
          guard(findProfile(payload.id).id,payload.profilePassword);
          await refreshFromCloud(findProfile(payload.id));
          const profile=findProfile(payload.id);const proxy=profile.proxyId?store.data.proxies.find(p=>p.id===profile.proxyId):null;
          if(profile.proxyId&&rotatingProxies.has(profile.proxyId))throw new Error('Wait for proxy IP rotation to finish');if(profile.proxyId&&!proxy)throw new Error('The assigned proxy is missing. Choose another proxy before launching.');
          const extensions=profile.extensionIds.map(id=>store.data.extensions.find(e=>e.id===id));if(profile.extensionIds.some(id=>extensionJobs.has(id)))throw new Error('Wait for the extension update to finish');if(extensions.some(e=>!e))throw new Error('An assigned extension is missing. Update the profile before launching.');
          let launchProfile=profile;
          if(payload.screen!==undefined&&profile.fingerprint?.enabled){const width=Number(payload.screen.width),height=Number(payload.screen.height),dpr=payload.screen.dpr===undefined?profile.fingerprint.deviceScaleFactor:Number(payload.screen.dpr);launchProfile={...profile,fingerprint:validateFingerprint({...profile.fingerprint,screenMode:'manual',screenWidth:width,screenHeight:height,deviceScaleFactor:dpr})};}
          await acquireLease(profile);
          try{
            const runtime=await browser.start(launchProfile,proxy?unmaskProxy(proxy):null,extensions as ExtensionRecord[],{headless:payload.headless===true,disableImages:behavior.disableImages||payload.imageless===true,disableVideo:behavior.disableVideo,keepOpenOnLastTab:behavior.keepOpenOnLastTab,disableGpu:!behavior.hardwareAcceleration,extraBookmarks:linksFor('globalBookmarks',profile.platform).map(({name,url})=>({name,url})),...(payload.noTabs===true?{startUrls:[]}:{})});
            profile.lastOpenedAt=now();sessionStarts.set(profile.id,Date.now());history(profile.id,'start',payload.headless===true?'Started in headless mode':'Started');activity('profile',`Opened “${profile.name}”`,'success');save();return runtime;
          }catch(error){await releaseLease(profile.id);throw error;}
        });
        if(!behavior.launchOneByOne)return run();
        const queued=startQueue.then(run,run);startQueue=queued.catch(()=>{});return queued;
      }
      case 'profile.stop':{findProfile(payload.id);const job=jobs.activeFor(payload.id);if(job)jobs.stop(job.id);await browser.stop(payload.id);await releaseLease(payload.id);notify();return browser.getRuntime().find(r=>r.id===payload.id) ?? {id:payload.id,status:'stopped'};}
      case 'profile.closed':{
        if(temporary.has(payload.id)){await cleanupTemporary(payload.id);return;}
        const profile=store.data.profiles.find(p=>p.id===payload.id);if(!profile||profile.deletedAt)return;
        profile.revision++;profile.updatedAt=now();activity('profile',`Closed “${profile.name}”`);
        const started=sessionStarts.get(profile.id);sessionStarts.delete(profile.id);const seconds=started?Math.max(0,Math.round((Date.now()-started)/1000)):0;
        if(seconds)profile.totalSessionSeconds=(profile.totalSessionSeconds??0)+seconds;
        history(profile.id,'stop',seconds?`Session ended after ${seconds<120?seconds+' s':Math.round(seconds/60)+' min'}`:'Session ended');
        if(payload.snapshotComplete===false){activity('sync',`“${profile.name}” needs session recovery. Reopen it and stop from Orbis before syncing its latest session.`,'error');save();await releaseLease(profile.id);return;}
        save();
        try{if(profile.syncEnabled&&store.data.settings.sync.autoSync&&store.data.settings.sync.provider!=='none'){try{await push(profile.id);}catch(error:any){activity('sync',`Sync failed for “${profile.name}”: ${error.message}`,'error');save();}}}finally{await releaseLease(profile.id);}return;
      }
      case 'profile.export':{
        const ids=payload.ids?array(payload.ids,'Profile identifiers',1000):store.data.profiles.filter(p=>!p.deletedAt).map(p=>p.id);
        const profiles=ids.map(id=>findProfile(id)).map(({proxyId,extensionIds,syncRevision,syncedAt,...profile})=>({...profile,proxyId:null,extensionIds:[],syncRevision:null,syncedAt:null,hasCredentials:false}));
        const json=JSON.stringify({format:'orbis-profiles',version:1,exportedAt:now(),profiles},null,2);const file=await options.saveFile?.('Export profile configurations','orbis-profiles.json',json);return {path:file??null,json};
      }
      case 'profile.import':{
        let json=payload.json??payload.text;if(payload.workbookBase64!==undefined)json=readWorkbook(payload.workbookBase64);
        if(json===undefined){const file=await options.chooseFile?.('Import profiles',['json','csv','tsv','txt','xlsx']);if(!file)return {imported:0};if((await fsp.stat(file)).size>2*1024*1024)throw new Error('Import file is too large');json=file.toLowerCase().endsWith('.xlsx')?workbookToCsv(await fsp.readFile(file)):await fsp.readFile(file,'utf8');}
        const records=parseProfileImport(typeof json==='string'?json:JSON.stringify(json),payload.options);
        const addedProxies:StoredProxy[]=[];
        const prepared=records.map(input=>{
          let proxyId:null|string=null;
          if(input.proxyInput){const parsed=parseProxyLine(input.proxyInput);const candidate=proxyValue({...parsed,name:`${input.name} proxy`});const match=[...store.data.proxies,...addedProxies].find(p=>proxyIdentity(p)===proxyIdentity(candidate));if(match)proxyId=match.id;else{addedProxies.push(candidate);proxyId=candidate.id;}}
          const fingerprint=input.fingerprint??{...defaultFingerprint(),...(input.timezone?{timezoneMode:'manual'}:{}),...(input.locale?{languageMode:'manual'}:{})};
          const profile=profileValue({...input,fingerprint,proxyId,extensionIds:[],syncEnabled:false},undefined,[...store.data.proxies,...addedProxies]);
          const account=credentialValue(input),cookies=parseCookieInput(input.cookiesText??'');profile.hasCredentials=Object.values(account).some(Boolean);return {profile,account,cookies};
        });
        if(prepared.some(p=>p.cookies.length)&&!browser.importCookies)throw new Error('Cookie import is unavailable');
        for(const p of prepared)if(p.cookies.length)await browser.importCookies!(p.profile.id,p.cookies);
        for(const p of prepared)storeCredentials(p.profile.id,p.account);
        store.data.proxies.push(...addedProxies);store.data.profiles.unshift(...prepared.map(p=>p.profile));activity('profile',`Imported ${prepared.length} profiles`,'success');save();
        if(payload.verifyProxies!==false)for(const proxy of addedProxies)void scheduleProxyCheck(proxy);
        return {imported:prepared.length,proxies:addedProxies.length};
      }
      case 'profile.import.read':return {text:readWorkbook(payload.base64)};
      case 'proxy.save':{
        if(payload.verify!==undefined && typeof payload.verify!=='boolean')throw new Error('Verify must be enabled or disabled');
        const previous=payload.id?store.data.proxies.find(p=>p.id===payload.id):undefined;if(payload.id&&!previous)throw new Error('Proxy not found');
        if(previous && (proxyChecks.has(previous.id)||rotatingProxies.has(previous.id)))throw new Error('Wait for this proxy’s connection check to finish before editing it');
        if(previous&&store.data.profiles.some(p=>p.proxyId===previous.id&&browser.isRunning(p.id)))throw new Error('Stop profiles using this proxy before editing it');
        const proxy=proxyValue(payload,previous);if(previous)store.data.proxies.splice(store.data.proxies.indexOf(previous),1,proxy);else store.data.proxies.unshift(proxy);
        if(payload.verify===true)void scheduleProxyCheck(proxy);
        activity('proxy',`${previous?'Updated':'Added'} proxy “${proxy.name}”`,'success');save();return publicProxy(proxy);
      }
      case 'proxy.import':{
        if(payload.verify!==undefined && typeof payload.verify!=='boolean')throw new Error('Verify must be enabled or disabled');
        const protocol: ProxyProtocol=payload.protocol??'http';
        const lines=text(payload.text,'Proxy list',1024*1024,false).split(/\r?\n/).map(line=>line.trim()).filter(Boolean);if(lines.length>1000)throw new Error('Import at most 1000 proxies at a time');
        const candidates=lines.map((line,index)=>{try{return proxyValue(parseProxyInput(line,protocol));}catch(error:any){throw new Error(`Line ${index+1}: ${error.message}`);}});
        const identities=new Map(store.data.proxies.map(proxy=>[proxyIdentity(proxy),proxy]));const proxies:StoredProxy[]=[];const reused=new Map<string,StoredProxy>();
        for(const proxy of candidates){const identity=proxyIdentity(proxy),existing=identities.get(identity);if(existing){reused.set(existing.id,existing);continue;}identities.set(identity,proxy);proxies.push(proxy);}
        store.data.proxies.unshift(...proxies);const checked=[...new Map([...proxies,...reused.values()].map(proxy=>[proxy.id,proxy])).values()];
        if(payload.verify===true)for(const proxy of checked)void scheduleProxyCheck(proxy);
        activity('proxy',`Imported ${proxies.length} proxies${candidates.length-proxies.length?`; skipped ${candidates.length-proxies.length} duplicates`:''}`,'success');save();
        return {imported:proxies.length,skipped:candidates.length-proxies.length,queued:payload.verify===true?checked.length:0,ids:checked.map(proxy=>proxy.id)};
      }
      case 'proxy.preview':{
        const previous=payload.id?store.data.proxies.find(p=>p.id===payload.id):undefined;
        if(payload.id&&!previous)throw new Error('Proxy not found');
        return scheduleProxyCheck(proxyValue(payload,previous),false);
      }
      case 'proxy.check':{
        const proxy=store.data.proxies.find(p=>p.id===payload.id);if(!proxy)throw new Error('Proxy not found');return scheduleProxyCheck(proxy);
      }
      case 'proxy.rotate':{
        const proxy=store.data.proxies.find(p=>p.id===payload.id);if(!proxy)throw new Error('Proxy not found');
        if(!proxy.rotationUrlEncrypted)throw new Error('Add an IP rotation URL to this proxy first');
        if(rotatingProxies.has(proxy.id)||proxyChecks.has(proxy.id)||store.data.profiles.some(p=>p.proxyId===proxy.id&&(browser.isRunning(p.id)||locks.has(p.id))))throw new Error('Stop profiles using this proxy and wait for connection checks before rotating its IP');
        rotatingProxies.add(proxy.id);
        try{const response=await fetch(vault.decrypt(proxy.rotationUrlEncrypted),{redirect:'error',signal:AbortSignal.timeout(20000)});await response.body?.cancel();if(!response.ok)throw new Error();}catch{throw new Error('The proxy provider did not confirm the IP rotation request. Check the saved rotation URL.');}finally{rotatingProxies.delete(proxy.id);}
        proxy.lastCheck={status:'unchecked'};activity('proxy',`Requested a new IP for “${proxy.name}”`,'success');save();return scheduleProxyCheck(proxy);
      }
      case 'proxy.remove':{const index=store.data.proxies.findIndex(p=>p.id===payload.id);if(index<0)throw new Error('Proxy not found');if(proxyChecks.has(payload.id)||rotatingProxies.has(payload.id))throw new Error('Wait for this proxy’s connection check to finish before removing it');if(store.data.profiles.some(p=>p.proxyId===payload.id))throw new Error('Unassign this proxy from all profiles, including trash, before removing it');store.data.proxies.splice(index,1);activity('proxy','Removed a proxy');save();return;}
      case 'extension.import':return installExtension(payload);
      case 'extension.replace':return installExtension(payload,true);
      case 'extension.update':{
        const extension=store.data.extensions.find(e=>e.id===payload.id);if(!extension)throw new Error('Extension not found');
        if(extensionJobs.has(extension.id))throw new Error('Wait for the extension operation to finish');
        if(payload.defaultEnabled!==undefined&&typeof payload.defaultEnabled!=='boolean')throw new Error('Set whether this extension is enabled for new profiles');
        const platforms=payload.platforms===undefined?extension.platforms??[]:array(payload.platforms,'Profile types',7);
        if(platforms.some(v=>!['general','facebook','google','tiktok','amazon','crypto','onlyfans'].includes(v)))throw new Error('Invalid extension profile type');
        const targets=payload.applyExisting===true?store.data.profiles.filter(p=>!p.deletedAt&&(payload.defaultEnabled===true||platforms.includes(p.platform))):[];
        if(targets.some(p=>browser.isRunning(p.id)||locks.has(p.id)))throw new Error('Stop the matching profiles before applying the extension');
        if(payload.defaultEnabled!==undefined)extension.defaultEnabled=payload.defaultEnabled;extension.platforms=platforms as any;
        for(const p of targets)if(!p.extensionIds.includes(extension.id)){p.extensionIds.push(extension.id);p.revision++;p.updatedAt=now();}
        save();return extension;
      }
      case 'extension.remove':{const index=store.data.extensions.findIndex(e=>e.id===payload.id);if(index<0)throw new Error('Extension not found');if(store.data.profiles.some(p=>p.extensionIds.includes(payload.id)))throw new Error('Unassign this extension from all profiles, including trash, before removing it');const extension=store.data.extensions[index],expected=path.resolve(options.dataDir,'extensions',checkId(extension.id));if(path.resolve(extension.path)!==expected)throw new Error('The extension directory is outside the Orbis library; its files were preserved');await fsp.rm(expected,{recursive:true,force:true});store.data.extensions.splice(index,1);activity('extension','Removed an extension from the library');save();return;}
      case 'sync.choose-folder':{return await options.chooseDirectory?.('Choose a sync folder') ?? null;}
      case 'sync.configure':{
        if(settingsBusy)throw new Error('Wait for the current settings change to finish');
        if(locks.size||leases.size||store.data.profiles.some(p=>p.syncEnabled&&browser.isRunning(p.id)))throw new Error('Stop cloud profiles and wait for profile operations before changing sync settings');
        const settings=store.data.settings;const config={...settings.sync};if(payload.provider!==undefined){if(!['none','folder','server'].includes(payload.provider))throw new Error('Unsupported sync provider');config.provider=payload.provider;}
        if(payload.folder!==undefined)config.folder=text(payload.folder,'Sync folder',2000);if(payload.url!==undefined)config.url=text(payload.url,'Sync server URL',2000);if(payload.autoSync!==undefined){if(typeof payload.autoSync!=='boolean')throw new Error('Auto-sync must be enabled or disabled');config.autoSync=payload.autoSync;}
        let token=settings.syncTokenEncrypted,passphrase=settings.syncPassphraseEncrypted;
        if(payload.token!==undefined&&payload.token!==''){token=vault.encrypt(text(payload.token,'Sync access token',4000,false));}
        if(payload.passphrase!==undefined&&payload.passphrase!==''){const value=secret(payload.passphrase,'Sync passphrase',4000);if(value.length<12)throw new Error('Use a sync passphrase with at least 12 characters');passphrase=vault.encrypt(value);}
        if(config.provider==='folder')new FolderProvider(config.folder);if(config.provider==='server')new ServerProvider(config.url,token?vault.decrypt(token):'');if(config.provider!=='none'&&!passphrase)throw new Error('Enter a sync passphrase');
        const connectionKey=config.provider==='folder'?'folder:'+path.resolve(config.folder):config.provider==='server'?'server:'+config.url.replace(/\/$/,''):store.data.syncConnectionKey??'';
        const previousConnection=store.data.syncConnectionKey??(settings.sync.provider==='folder'?'folder:'+path.resolve(settings.sync.folder):settings.sync.provider==='server'?'server:'+settings.sync.url.replace(/\/$/,''):'');
        const providerChanged=config.provider!=='none'&&connectionKey!==previousConnection;
        if(providerChanged){for(const profile of store.data.profiles){profile.syncRevision=null;profile.syncedAt=null;}store.data.syncBases={};}
        if(config.provider!=='none')store.data.syncConnectionKey=connectionKey;
        settings.sync={...config,hasToken:!!token,hasPassphrase:!!passphrase};settings.syncTokenEncrypted=token;settings.syncPassphraseEncrypted=passphrase;activity('sync',config.provider==='none'?'Disconnected cloud sync':'Updated cloud sync connection','success');save();return publicSettings().sync;
      }
      case 'sync.list':return syncProvider().list();
      case 'sync.background':{lastBackgroundError='';await backgroundSync();if(lastBackgroundError)throw new Error(lastBackgroundError);return snapshot();}
      case 'sync.push':await push(payload.id);return snapshot();
      case 'sync.pull':await pull(payload.id,payload.preserveLocal===true);return snapshot();
      case 'sync.all':{
        const failures:string[]=[];let synced=0;
        for(const profile of [...store.data.profiles].filter(p=>!p.deletedAt&&p.syncEnabled)){const base=store.data.syncBases[profile.id];if(!base||base.localRevision!==profile.revision){try{await push(profile.id);synced++;}catch(error:any){failures.push(`${profile.name}: ${error.message}`);}}}
        for(const remote of await syncProvider().list()){const local=store.data.profiles.find(p=>p.id===remote.id);if(store.data.purged!.includes(remote.id))continue;if(!local||(local.syncEnabled&&local.syncRevision!==remote.revision)){try{await pull(remote.id);synced++;}catch(error:any){failures.push(`${remote.name}: ${error.message}`);}}}
        if(failures.length){activity('sync',`${synced} synced; ${failures.length} need attention`,'error');save();throw new Error(failures.slice(0,3).join('\n'));}return {synced};
      }
      case 'settings.save':{
        if(settingsBusy)throw new Error('Wait for the current settings change to finish');
        const previous=store.data.settings,settings=structuredClone(previous);if(payload.sync!==undefined)throw new Error('Use Cloud sync to change sync settings');
        if(payload.browserPath!==undefined){settings.browserPath=text(payload.browserPath,'Browser path',2000);if(settings.browserPath&&(!path.isAbsolute(settings.browserPath)||!fs.existsSync(settings.browserPath)||!fs.statSync(settings.browserPath).isFile()))throw new Error('Choose an existing browser executable using its absolute path');}
        if(payload.apiEnabled!==undefined){if(typeof payload.apiEnabled!=='boolean')throw new Error('API enabled must be true or false');settings.apiEnabled=payload.apiEnabled;}
        if(payload.apiPort!==undefined){if(!Number.isInteger(payload.apiPort)||payload.apiPort<1024||payload.apiPort>65535)throw new Error('API port must be between 1024 and 65535');settings.apiPort=payload.apiPort;}
        if(payload.launchOnStartup!==undefined){if(typeof payload.launchOnStartup!=='boolean')throw new Error('Launch on startup must be true or false');settings.launchOnStartup=payload.launchOnStartup;}
        if(payload.theme!==undefined){if(!['light','dark'].includes(payload.theme))throw new Error('Choose light or dark appearance');settings.theme=payload.theme;}
        if(payload.dolphinApiEnabled!==undefined){if(typeof payload.dolphinApiEnabled!=='boolean')throw new Error('Dolphin-compatible API must be enabled or disabled');settings.dolphinApiEnabled=payload.dolphinApiEnabled;}
        if(payload.dolphinApiPort!==undefined){if(!Number.isInteger(payload.dolphinApiPort)||payload.dolphinApiPort<1024||payload.dolphinApiPort>65535)throw new Error('Dolphin-compatible API port must be between 1024 and 65535');settings.dolphinApiPort=payload.dolphinApiPort;}
        if(settings.apiEnabled&&settings.dolphinApiEnabled&&settings.apiPort===settings.dolphinApiPort)throw new Error('Use different ports for the Orbis API and the Dolphin-compatible API');
        if(payload.mcpEnabled!==undefined){if(typeof payload.mcpEnabled!=='boolean')throw new Error('The MCP server must be enabled or disabled');settings.mcpEnabled=payload.mcpEnabled;}
        if(payload.mcpPort!==undefined){if(!Number.isInteger(payload.mcpPort)||payload.mcpPort<1024||payload.mcpPort>65535)throw new Error('MCP port must be between 1024 and 65535');settings.mcpPort=payload.mcpPort;}
        if(payload.mcpAccess!==undefined){if(!['read','write','full'].includes(payload.mcpAccess))throw new Error('Choose read only, read and write, or full control');settings.mcpAccess=payload.mcpAccess;}
        if(settings.mcpEnabled&&[settings.apiEnabled?settings.apiPort:-1,settings.dolphinApiEnabled?settings.dolphinApiPort:-1].includes(settings.mcpPort!))throw new Error('Use a port for the MCP server that the other APIs do not use');
        if(payload.browserBehavior!==undefined){const input=payload.browserBehavior;if(!input||typeof input!=='object'||Array.isArray(input)||Object.entries(input).some(([key,value])=>!['disableImages','disableVideo','keepOpenOnLastTab','launchOneByOne','hardwareAcceleration'].includes(key)||typeof value!=='boolean'))throw new Error('Invalid browser behavior settings');settings.browserBehavior={...settings.browserBehavior!,...input};}
        if(payload.trashRetentionHours!==undefined){if(![0,48,168,720].includes(payload.trashRetentionHours))throw new Error('Choose to keep Trash forever, or for 48 hours, 7 days or 30 days');settings.trashRetentionHours=payload.trashRetentionHours;}
        if(payload.quickProfileOs!==undefined){if(!['windows','macos','linux'].includes(payload.quickProfileOs))throw new Error('Choose Windows, macOS or Linux');settings.quickProfileOs=payload.quickProfileOs;}
        if(payload.uiZoom!==undefined){if(!Number.isInteger(payload.uiZoom)||payload.uiZoom<50||payload.uiZoom>200)throw new Error('Interface zoom must be between 50% and 200%');settings.uiZoom=payload.uiZoom;}
        if(payload.textScale!==undefined){if(![90,100,110,120,135].includes(payload.textScale))throw new Error('Choose a text size of 90%, 100%, 110%, 120% or 135%');settings.textScale=payload.textScale;}
        if(payload.listDensity!==undefined){if(!['compact','comfortable'].includes(payload.listDensity))throw new Error('Choose a compact or comfortable list');settings.listDensity=payload.listDensity;}
        store.data.settings=settings;settingsBusy=true;try{await options.onSettingsChanged?.(publicSettings());browser.setExecutablePath(settings.browserPath);save();}catch(error){store.data.settings=previous;try{browser.setExecutablePath(previous.browserPath);}catch{browser.setExecutablePath('');}throw error;}finally{settingsBusy=false;}return publicSettings();
      }
      case 'settings.choose-browser':{const chosen=await options.chooseFile?.('Choose Chromium, Chrome, or Brave executable',process.platform==='win32'?['exe']:[]);if(!chosen)return null;return dispatch('settings.save',{browserPath:chosen});}
      case 'settings.open-data':await options.openPath?.(options.dataDir);return;
      case 'api.token':return vault.decrypt(store.data.apiTokenEncrypted);
      case 'api.rotate':store.data.apiTokenEncrypted=vault.encrypt('orbis_'+randomBytes(32).toString('hex'));activity('system','Rotated the local API access token');save();return vault.decrypt(store.data.apiTokenEncrypted);
      // ---- Folders ----
      case 'folder.save':{
        const previous=payload.id?findFolder(payload.id):undefined;
        const name=text(payload.name??previous?.name,'Folder name',100,false);
        if(folders.some(f=>f.name===name&&f.id!==previous?.id))throw new Error('A folder with this name already exists');
        const icon=payload.icon===undefined?previous?.icon??'📁':text(payload.icon,'Folder icon',16);
        if(payload.pinned!==undefined&&typeof payload.pinned!=='boolean')throw new Error('Pinned must be true or false');
        if(previous){
          if(previous.name!==name)for(const p of store.data.profiles.filter(p=>p.group===previous.name)){p.group=name;p.revision++;p.updatedAt=now();history(p.id,'update',`Folder renamed “${previous.name}” → “${name}”`);}
          Object.assign(previous,{name,icon,pinned:payload.pinned??previous.pinned,updatedAt:now()});activity('profile',`Updated folder “${name}”`,'success');save();return previous;
        }
        const folder:FolderRecord={id:randomUUID(),name,icon:icon||'📁',pinned:payload.pinned===true,order:folders.length,createdAt:now(),updatedAt:now()};
        folders.push(folder);activity('profile',`Created folder “${name}”`,'success');save();return folder;
      }
      case 'folder.remove':{
        const folder=findFolder(payload.id),members=store.data.profiles.filter(p=>p.group===folder.name);
        if(payload.withProfiles===true){for(const p of members.filter(p=>!p.deletedAt)){guard(p.id,payload.profilePassword);stopped(p.id);if(locks.has(p.id))throw new Error('Wait for profile operations to finish');}}
        let moved=0;
        for(const p of members){if(payload.withProfiles===true&&!p.deletedAt){p.deletedAt=now();moved++;history(p.id,'trash',`Moved to Trash with folder “${folder.name}”`);}else history(p.id,'update',`Removed from deleted folder “${folder.name}”`);p.group='';p.revision++;p.updatedAt=now();}
        folders.splice(folders.indexOf(folder),1);folders.forEach((f,i)=>f.order=i);
        activity('profile',`Deleted folder “${folder.name}”${moved?` and moved ${moved} profiles to Trash`:''}`,'success');save();return {movedToTrash:moved};
      }
      case 'folder.order':{
        const ids=array(payload.ids,'Folder order',1000);if(ids.length!==folders.length||ids.some(id=>!folders.some(f=>f.id===id)))throw new Error('Provide every folder once');
        ids.forEach((id,index)=>{findFolder(id).order=index;});save();return snapshot().folders;
      }
      case 'folder.attach':case 'folder.detach':{
        const ids=array(payload.profileIds,'Profile identifiers',1000);const folder=command==='folder.attach'?findFolder(payload.id):null;
        const profiles=ids.map(id=>findProfile(id));for(const p of profiles)guard(p.id,payload.profilePassword);
        for(const p of profiles){const before=p.group,after=folder?.name??'';if(before===after)continue;p.group=after;p.revision++;p.updatedAt=now();history(p.id,'update',after?`Moved to folder “${after}”`:`Removed from folder “${before}”`);}
        save();return {updated:profiles.length};
      }
      // ---- Statuses ----
      case 'status.save':{
        const previous=payload.id?findStatus(payload.id):undefined;
        const name=text(payload.name??previous?.name,'Status name',60,false);if(statuses.some(s=>s.name===name&&s.id!==previous?.id))throw new Error('A status with this name already exists');
        const color=payload.color??previous?.color??'blue';if(!STATUS_COLOR_NAMES.includes(color))throw new Error('Choose red, orange, purple, green or blue');
        if(previous){if(previous.name!==name)for(const p of store.data.profiles.filter(p=>p.status===previous.name)){p.status=name;p.revision++;p.updatedAt=now();}Object.assign(previous,{name,color});save();return previous;}
        if(statuses.length>=200)throw new Error('Use at most 200 statuses');
        const status:StatusRecord={id:randomUUID(),name,color};statuses.push(status);save();return status;
      }
      case 'status.remove':{
        const ids=payload.ids?array(payload.ids,'Status identifiers',200):[payload.id];const removed=ids.map(id=>findStatus(id));
        for(const status of removed){for(const p of store.data.profiles.filter(p=>p.status===status.name)){p.status='';p.revision++;p.updatedAt=now();history(p.id,'update',`Status “${status.name}” was deleted`);}statuses.splice(statuses.indexOf(status),1);}
        save();return {removed:removed.length};
      }
      // ---- Global start pages and bookmarks ----
      case 'homepage.save':case 'bookmark.save':{
        const list=linkList(command==='homepage.save'?'homepages':'globalBookmarks');
        const previous=payload.id?list.find(l=>l.id===payload.id):undefined;if(payload.id&&!previous)throw new Error('Link not found');
        const entries=payload.text!==undefined?parseLinkLines(payload.text):[{name:text(payload.name,'Link name',100,false),url:looseUrl(payload.url,'Link')}];
        const linkScopes=payload.scopes===undefined&&previous?previous.scopes:scopes(payload.scopes);
        if(previous){if(entries.length!==1)throw new Error('Edit one link at a time');Object.assign(previous,entries[0],{scopes:linkScopes});save();return previous;}
        if(list.length+entries.length>2000)throw new Error('Use at most 2000 links');
        const created=entries.map(e=>({id:randomUUID(),...e,scopes:linkScopes,createdAt:now()}));list.push(...created);save();return created.length===1&&payload.text===undefined?created[0]:{created:created.length,ids:created.map(l=>l.id)};
      }
      case 'homepage.remove':case 'bookmark.remove':{
        const list=linkList(command==='homepage.remove'?'homepages':'globalBookmarks');const ids=array(payload.ids??[payload.id],'Link identifiers',2000);
        const before=list.length;for(const id of ids){const index=list.findIndex(l=>l.id===id);if(index>=0)list.splice(index,1);}save();return {removed:before-list.length};
      }
      // ---- Profile organization ----
      case 'profile.pin':{
        const ids=array(payload.ids??[payload.id],'Profile identifiers',1000);if(typeof payload.pinned!=='boolean')throw new Error('Pinned must be true or false');
        for(const id of ids){const p=findProfile(id);if(payload.pinned)p.pinned=true;else delete p.pinned;}save();return {updated:ids.length};
      }
      case 'profile.meta':{
        // Inline list edits. Status, notes and tags are workspace metadata, so they can change while the browser runs; a proxy change needs a stopped profile.
        const profile=findProfile(payload.id);guard(profile.id,payload.profilePassword);if(locks.has(profile.id))throw new Error('Wait for the current profile operation to finish');
        const allowed=['status','notes','tags','proxyId'];const keys=Object.keys(payload).filter(k=>allowed.includes(k));if(!keys.length)throw new Error('Choose a field to change');
        if(keys.includes('proxyId'))stopped(profile.id);
        const before=structuredClone(profile);
        if(keys.includes('status'))profile.status=text(payload.status??'','Profile status',60);
        if(keys.includes('notes'))profile.notes=text(payload.notes??'','Notes',10000);
        if(keys.includes('tags'))profile.tags=[...new Set(array(payload.tags??[],'Tags',30).map((t:string)=>text(t,'Tag',60,false)))];
        if(keys.includes('proxyId')){const proxyId=payload.proxyId||null;if(proxyId&&!store.data.proxies.some(p=>p.id===proxyId))throw new Error('Selected proxy does not exist');profile.proxyId=proxyId;}
        profile.revision++;profile.updatedAt=now();adopt(profile);history(profile.id,'update',describeChanges(before,profile));save();return profile;
      }
      case 'profile.history':{
        const profile=findProfile(payload.id,true);const entries=store.data.history!.filter(h=>h.profileId===profile.id);
        return {entries,totalSessionSeconds:profile.totalSessionSeconds??0,launches:entries.filter(h=>h.action==='start').length,createdAt:profile.createdAt,lastOpenedAt:profile.lastOpenedAt};
      }
      case 'profile.quick':{
        const os=payload.os??store.data.settings.quickProfileOs??'windows';if(!['windows','macos','linux'].includes(os))throw new Error('Choose Windows, macOS or Linux');
        const windows11=payload.windows11===true;
        const fp=defaultFingerprint();const fingerprint=validateFingerprint({...fp,os,architecture:os==='macos'?'arm':'x86',osVersion:os==='windows'?(windows11?'15.0.0':'10.0.0'):os==='macos'?'14.0.0':'6.8.0'});
        const count=store.data.profiles.filter(p=>!p.deletedAt).length+1;
        const profile=profileValue({name:text(payload.name??`Profile ${count}`,'Profile name',150,false),fingerprint,platform:payload.platform??'general',syncEnabled:payload.syncEnabled===true});
        store.data.settings.quickProfileOs=os;store.data.profiles.unshift(profile);history(profile.id,'create','Quick profile created');activity('profile',`Created quick profile “${profile.name}”`,'success');save();return profile;
      }
      case 'profile.password.set':{
        const profile=findProfile(payload.id),existing=store.data.profileLocks![profile.id];
        if(existing)verifyPassword(profile.id,secret(payload.current??'','Current password',200));
        const password=secret(payload.password,'Profile password',200);if(password.length<6)throw new Error('Use a profile password with at least 6 characters');
        const salt=randomBytes(16).toString('base64');store.data.profileLocks![profile.id]={hash:hashPassword(password,salt),salt,failed:0,lockedUntil:0};unlocked.add(profile.id);
        profile.revision++;profile.updatedAt=now();history(profile.id,'security',existing?'Profile password changed':'Profile password set');save();return {locked:true};
      }
      case 'profile.password.remove':{
        const profile=findProfile(payload.id);if(!store.data.profileLocks![profile.id])return {locked:false};
        verifyPassword(profile.id,secret(payload.current??'','Current password',200));delete store.data.profileLocks![profile.id];unlocked.delete(profile.id);
        profile.revision++;profile.updatedAt=now();history(profile.id,'security','Profile password removed');save();return {locked:false};
      }
      case 'profile.unlock':{const profile=findProfile(payload.id,true);verifyPassword(profile.id,secret(payload.password??'','Profile password',200));save();return {locked:false};}
      case 'profile.lock':{const profile=findProfile(payload.id,true);unlocked.delete(profile.id);notify();return {locked:!!store.data.profileLocks![profile.id]};}
      case 'profile.purge':{
        const ids=array(payload.ids,'Profile identifiers',1000);const profiles=ids.map(id=>findProfile(id,true));
        for(const p of profiles){if(!p.deletedAt&&payload.force!==true)throw new Error('Move profiles to Trash before deleting them permanently');guard(p.id,payload.profilePassword);stopped(p.id);if(locks.has(p.id))throw new Error('Wait for profile operations to finish');}
        for(const p of profiles)await purgeProfile(p);
        activity('profile',`Permanently deleted ${profiles.length} profile${profiles.length===1?'':'s'}`,'success');save();return {deleted:profiles.length};
      }
      case 'trash.empty':{
        const profiles=store.data.profiles.filter(p=>p.deletedAt);for(const p of profiles){stopped(p.id);if(store.data.profileLocks![p.id]&&!unlocked.has(p.id))throw lockedError(`Unlock “${p.name}” before emptying Trash`);}
        for(const p of profiles)await purgeProfile(p);activity('profile',`Emptied Trash (${profiles.length} profiles)`,'success');save();return {deleted:profiles.length};
      }
      case 'profile.temporary':{
        // A throwaway profile (Dolphin "temporary profile"); deleted with its proxy when the browser closes.
        let proxyId:string|null=null;const input=payload.proxy;
        if(input&&typeof input==='object'&&input.type&&input.type!=='none'){const proxy=proxyValue({protocol:String(input.type).toLowerCase(),host:input.host,port:Number(input.port),username:input.login??'',password:input.password??'',name:'Temporary proxy'});store.data.proxies.push(proxy);proxyId=proxy.id;}
        const profile=profileValue({name:'Temporary profile',proxyId,startupUrls:[],syncEnabled:false,tags:['temporary']});
        store.data.profiles.unshift(profile);temporary.set(profile.id,proxyId);save();
        try{const runtime=await dispatch('profile.start',{id:profile.id,headless:payload.headless===true,screen:payload.screen,noTabs:true});return {profile,runtime};}
        catch(error){await cleanupTemporary(profile.id).catch(()=>{});throw error;}
      }
      case 'dolphin.ids':{
        // Stable integer IDs for Dolphin-compatible clients, assigned on first use.
        if(!Array.isArray(payload.ids)||payload.ids.length>20000)throw new Error('Invalid identifiers');
        const before=store.data.numericIds!.next,out:Record<string,number>={};for(const id of payload.ids)out[id]=numericId(text(id,'Identifier',80,false));
        if(store.data.numericIds!.next!==before)store.save();return out;
      }
      case 'dolphin.resolve':return fromNumeric(payload.id);
      // ---- Automation: Cookie Robot and jobs ----
      case 'robot.start':{
        const profile=findProfile(payload.id);guard(profile.id,payload.profilePassword);
        const urls=urlList(payload.urls);
        const minSeconds=payload.minSeconds??3,maxSeconds=payload.maxSeconds??8;
        if(!Number.isInteger(minSeconds)||!Number.isInteger(maxSeconds)||minSeconds<0||maxSeconds<minSeconds||maxSeconds>300)throw new Error('Choose a stay of 0–300 seconds per site, with the minimum not above the maximum');
        if(jobs.activeFor(profile.id))throw new Error('An automation is already running in this profile');
        const {context,startedHere}=await automationContext(profile.id,{headless:payload.headless,imageless:payload.imageless,profilePassword:payload.profilePassword});
        history(profile.id,'automation',`Cookie Robot started for ${urls.length} sites`);save();
        return jobs.start({kind:'cookie-robot',profileId:profile.id,name:`Cookie Robot · ${profile.name}`,total:urls.length},
          handle=>runCookieRobot(context,urls,{imageless:payload.imageless===true,minSeconds,maxSeconds},handle),
          async job=>{
            if(startedHere&&browser.isRunning(profile.id))await dispatch('profile.stop',{id:profile.id}).catch(()=>{});
            const p=store.data.profiles.find(x=>x.id===profile.id);if(!p)return;
            history(p.id,'cookies',job.status==='done'?`Cookie Robot visited ${job.done} of ${job.total} sites`:job.status==='stopped'?`Cookie Robot stopped after ${job.done} of ${job.total} sites`:`Cookie Robot failed: ${job.error}`);
            activity('profile',`Cookie Robot ${job.status==='done'?'finished':job.status} in “${p.name}”`,job.status==='error'?'error':'success');save();
          });
      }
      case 'robot.stop':{const job=jobs.activeFor(payload.id);if(job&&job.kind==='cookie-robot')jobs.stop(job.id);return {stopped:!!job};}
      case 'job.list':return jobs.list();
      case 'job.stop':{if(!jobs.stop(text(payload.id,'Job',80,false)))throw new Error('This job is not running');return {stopped:true};}
      case 'job.clear':jobs.clear();return jobs.list();
      // ---- Scenarios ----
      case 'scenario.save':{
        const previous=payload.id?store.data.scenarios!.find(s=>s.id===payload.id):undefined;if(payload.id&&!previous)throw new Error('Scenario not found');
        if(!previous&&store.data.scenarios!.length>=500)throw new Error('Use at most 500 scenarios');
        const scenario=validateScenario(payload,previous);
        if(previous)store.data.scenarios!.splice(store.data.scenarios!.indexOf(previous),1,scenario);else store.data.scenarios!.unshift(scenario);
        if(!previous)activity('system',`Created scenario “${scenario.name}”`,'success');save();return scenario;
      }
      case 'scenario.remove':{const index=store.data.scenarios!.findIndex(s=>s.id===payload.id);if(index<0)throw new Error('Scenario not found');if((jobs.list()).some(j=>j.scenarioId===payload.id&&j.status==='running'))throw new Error('Stop the runs of this scenario first');const [removed]=store.data.scenarios!.splice(index,1);activity('system',`Deleted scenario “${removed.name}”`);save();return {removed:1};}
      case 'scenario.duplicate':{const source=store.data.scenarios!.find(s=>s.id===payload.id);if(!source)throw new Error('Scenario not found');const copy=validateScenario({...structuredClone(source),name:`${source.name.slice(0,112)} copy`});store.data.scenarios!.unshift(copy);save();return copy;}
      case 'scenario.export':{
        const source=store.data.scenarios!.find(s=>s.id===payload.id);if(!source)throw new Error('Scenario not found');
        const json=JSON.stringify({format:'orbis-scenario',version:1,scenario:{name:source.name,description:source.description,variables:source.variables,steps:source.steps}},null,2);
        if(payload.save===false)return {json};const file=await options.saveFile?.('Export scenario',`${source.name.replace(/[^\w -]/g,'_')}.orbis-scenario.json`,json);return {path:file??null,json};
      }
      case 'scenario.import':{
        let raw=payload.text;if(raw===undefined){const file=await options.chooseFile?.('Import a scenario',['json']);if(!file)return null;if((await fsp.stat(file)).size>5*1024*1024)throw new Error('The scenario file is too large');raw=await fsp.readFile(file,'utf8');}
        const parsed=JSON.parse(text(raw,'Scenario',5*1024*1024,false));const input=parsed?.format==='orbis-scenario'?parsed.scenario:parsed;
        const scenario=validateScenario({...input,id:undefined});store.data.scenarios!.unshift(scenario);activity('system',`Imported scenario “${scenario.name}”`,'success');save();return scenario;
      }
      case 'scenario.files':{await fsp.mkdir(scenarioFiles,{recursive:true});await options.openPath?.(scenarioFiles);return {path:scenarioFiles};}
      case 'scenario.run':{
        const scenario=store.data.scenarios!.find(s=>s.id===payload.id);if(!scenario)throw new Error('Scenario not found');
        const ids=array(payload.profileIds,'Profiles',500);if(!ids.length)throw new Error('Choose at least one profile');
        const profiles=ids.map(id=>findProfile(id));for(const p of profiles){guard(p.id,payload.profilePassword);if(jobs.activeFor(p.id))throw new Error(`An automation is already running in “${p.name}”`);}
        const concurrency=payload.concurrency??3;if(!Number.isInteger(concurrency)||concurrency<1||concurrency>20)throw new Error('Run 1–20 profiles at the same time');
        const overrides:Record<string,string>={};for(const [key,value] of Object.entries(payload.variables??{}))overrides[key]=text(String(value??''),`Variable ${key}`,20000,true);
        await fsp.mkdir(scenarioFiles,{recursive:true});
        const snapshotScenario=structuredClone(scenario);const started=[];
        for(const p of profiles){
          started.push(jobs.start({kind:'scenario',profileId:p.id,name:`${scenario.name} · ${p.name}`,total:snapshotScenario.steps.filter(s=>!s.disabled).length,scenarioId:scenario.id},async handle=>{
            const release=await scenarioSlot(concurrency,handle);let startedHere=false;
            try{
              const opened=await automationContext(p.id,{headless:payload.headless,imageless:payload.imageless,profilePassword:payload.profilePassword});startedHere=opened.startedHere;
              history(p.id,'automation',`Scenario “${scenario.name}” started`);save();
              await runScenario(snapshotScenario,{context:opened.context,profile:{id:p.id,name:p.name},filesDir:scenarioFiles,handle,variables:overrides,updateProfile:async change=>{
                const current=findProfile(p.id);const meta:any={id:p.id};
                if(change.status!==undefined){ensureStatus(change.status);meta.status=change.status;}
                if(change.notes!==undefined)meta.notes=change.notesMode==='replace'?change.notes:[current.notes,change.notes].filter(Boolean).join('\n').slice(-10000);
                if(change.tags)meta.tags=[...new Set([...current.tags,...change.tags])].slice(0,30);
                await dispatch('profile.meta',meta);
              }});
            }finally{release();if(startedHere&&payload.keepOpen!==true&&browser.isRunning(p.id))await dispatch('profile.stop',{id:p.id}).catch(()=>{});}
          },job=>{const q=store.data.profiles.find(x=>x.id===p.id);if(!q)return;history(q.id,'automation',`Scenario “${scenario.name}” ${job.status==='done'?'finished':job.status==='stopped'?'was stopped':`failed: ${job.error}`}`);save();}));
        }
        activity('system',`Started scenario “${scenario.name}” in ${profiles.length} profile${profiles.length===1?'':'s'}`,'success');save();return started;
      }
      // ---- Synchronizer ----
      case 'synchronizer.start':{
        if(!browser.getContext)throw new Error('The synchronizer is unavailable in this browser adapter');
        const masterId=findProfile(payload.masterId).id;const followerIds=array(payload.followerIds,'Follower profiles',50).filter(id=>id!==masterId).map(id=>findProfile(id).id);
        if(!followerIds.length)throw new Error('Choose at least one follower profile');
        const ids=[masterId,...followerIds];
        for(const id of ids)if(!browser.isRunning(id)){if(payload.launch===false)throw new Error('Open every selected profile first');await dispatch('profile.start',{id});}
        if(payload.arrange!==false&&options.workArea)await synchronizer.arrange(ids,options.workArea()).catch(()=>{});
        const state=await synchronizer.start(masterId,followerIds);
        activity('profile',`Synchronizer started: ${findProfile(masterId).name} → ${followerIds.length} profiles`,'success');save();return state;
      }
      case 'synchronizer.stop':await synchronizer.stop();return synchronizer.status();
      case 'synchronizer.arrange':{
        const state=synchronizer.status();const ids=payload.ids?array(payload.ids,'Profiles',50):state.masterId?[state.masterId,...state.followerIds]:[];
        if(!ids.length)throw new Error('Choose profiles to arrange');if(!options.workArea)throw new Error('Window arrangement is unavailable');
        await synchronizer.arrange(ids,options.workArea());return {arranged:ids.length};
      }
      default:throw new Error('Unknown Orbis command: '+command);
    }
  }
  if(store.recovered){activity('system','Recovered workspace from its backup','error');save();}
  if(browserConfigurationError){activity('system',`The saved browser path is unavailable; using the bundled browser. ${browserConfigurationError}`,'error');save();}
  if(interruptedChecks.length)save();
  return {dispatch,snapshot,getApiToken:()=>vault.decrypt(store.data.apiTokenEncrypted),close:async()=>{
    if(closed)return;clearInterval(maintenance);clearTimeout(firstMaintenance);jobs.stopAll();await synchronizer.stop();
    for(const runtime of browser.getRuntime().filter(r=>r.status==='running'))await browser.stop(runtime.id);
    for(const id of [...leases.keys()])await releaseLease(id);
    closing=true;
    for(const job of proxyQueue.splice(0)){job.proxy.lastCheck={status:'unchecked'};proxyChecks.delete(job.key);job.resolve(job.proxy.lastCheck);}
    await Promise.all(proxyChecks.values());store.save();closed=true;
  }};
}
