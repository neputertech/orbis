import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { Server as ProxyServer, RequestError } from 'proxy-chain';
import { proxyCheckResult } from './proxy-check';
import { openSshTunnel } from './ssh-tunnel';
import { hiddenStorage } from './browser-storage';
import { configureDefaultSearch } from './browser-search';
import { recoverWithoutTabs } from './browser-recovery';
import { brandedExecutable } from './browser-brand';
import { fingerprintEngineVersion, validateFingerprint } from '../shared/fingerprint';
import { resolveEnvironment, nativeArguments, installRealmAdapter, type Environment } from './fingerprint-runtime';
import type { BrowserAdapter, ExtensionRecord, LaunchOptions, PortableState, Profile, ProxyCheck, ProxyRecord, RuntimeInfo, Vault } from '../shared/types';

interface Entry { runtime: RuntimeInfo; context?: BrowserContext; proxy?: ProxyServer; timer?: NodeJS.Timeout; closeAdapter?:()=>void; recover?:()=>Promise<PortableState>; closing: boolean; managedStop?: boolean; stopping?: Promise<void>; finalizing?: Promise<void>; saving?: Promise<void>; origins: Set<string> }
interface Options { dataDir: string; resourceDir: string; vault: Vault; onChange(): void; onClosed(id: string, snapshotComplete: boolean): Promise<void>; proxyCheckUrls?: string[]; iconPath?: string; snapshot?: typeof hiddenStorage }
const emptyState = (): PortableState => ({ cookies: [], origins: [] });
export function validProfileId(id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid profile identifier.');
  return id;
}
export async function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer(); server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = (server.address() as net.AddressInfo).port; server.close(() => resolve(port)); });
  });
}
function findChromium(root: string, depth = 0): string {
  if (!fs.existsSync(root) || depth > 4) return '';
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && (process.platform === 'win32' ? entry.name === 'chrome.exe' : ['chrome', 'Chromium'].includes(entry.name))) return path.join(root, entry.name);
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) { const found = findChromium(path.join(root, entry.name), depth + 1); if (found) return found; }
  }
  return '';
}
function proxyUrl(proxy: ProxyRecord): string {
  const credentials = proxy.username || proxy.password ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password || '')}@` : '';
  const host = proxy.host.includes(':') && !proxy.host.startsWith('[') ? `[${proxy.host}]` : proxy.host;
  return `${proxy.protocol}://${credentials}${host}:${proxy.port}`;
}
async function bridgeProxy(proxy: ProxyRecord | null, protectedPorts: number[] = []): Promise<ProxyServer> {
  // SSH proxies become a loopback SOCKS5 tunnel that closes with the bridge.
  const tunnel = proxy?.protocol === 'ssh' ? await openSshTunnel(proxy) : null;
  const upstreamProxyUrl = tunnel ? tunnel.url : proxy ? proxyUrl(proxy) : undefined;
  const blocked=new Set(protectedPorts);
  const server = new ProxyServer({ host: '127.0.0.1', port: 0, prepareRequestFunction: ({request,isHttp}) => {
    let port:number;try{const target=new URL(isHttp?request.url!:`https://${request.url}`);port=Number(target.port||(target.protocol==='https:'?443:80));}catch{throw new RequestError('Invalid connection target',400);}
    if(blocked.has(port))throw new RequestError('This port is protected by Orbis',403);
    return { upstreamProxyUrl };
  } });
  server.on('requestFailed', () => {});
  if (tunnel) { const close = server.close.bind(server); server.close = (async (force: boolean) => { try { return await close(force); } finally { await tunnel.close(); } }) as typeof server.close; }
  try { await server.listen(); } catch (error) { await tunnel?.close(); throw error; }
  return server;
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function setStartContent(context:BrowserContext,page:Page,html:string){
  // The extended kernel suppresses console events used by Playwright's
  // setContent handshake. CDP's document command keeps about:blank and works
  // without a console hook or an extra visible tab.
  const session=await context.newCDPSession(page);
  try{const {frameTree}=await session.send('Page.getFrameTree');await session.send('Page.setDocumentContent',{frameId:frameTree.frame.id,html});}finally{await session.detach().catch(()=>{});}
}
function safeError(error: unknown, proxy?: ProxyRecord | null): string {
  let message = error instanceof Error ? error.message : String(error);
  message = message.replace(/\b(?:https?|socks[45]|ssh):\/\/[^\s]+/g, '[connection endpoint]');
  if (proxy?.password) message = message.split(proxy.password).join('[redacted]');
  if (proxy?.privateKey) message = message.split(proxy.privateKey).join('[redacted]');
  return message;
}
/**
 * Writes Orbis's managed bookmarks. `label` (the profile name) becomes the first item of the
 * bookmarks bar so every window shows which profile it is; websites cannot see bookmarks.
 */
function writeBookmarks(directory:string,bookmarks:NonNullable<Profile['bookmarks']>,label:{name:string}|null=null){
  const file=path.join(directory,'Default','Bookmarks');fs.mkdirSync(path.dirname(file),{recursive:true});
  const roots:any={bookmark_bar:{children:[],id:'1',name:'Bookmarks bar',type:'folder'},other:{children:[],id:'2',name:'Other bookmarks',type:'folder'},synced:{children:[],id:'3',name:'Mobile bookmarks',type:'folder'}};
  const data=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{roots,version:1};let max=3;
  const scan=(node:any)=>{const id=Number(node?.id);if(Number.isSafeInteger(id))max=Math.max(max,id);for(const child of node?.children??[])scan(child);};for(const root of Object.values(data.roots??{}))scan(root);
  const bar=data.roots?.bookmark_bar;if(!bar||!Array.isArray(bar.children))throw new Error('The profile bookmarks file is invalid');
  const existing=bar.children.find((n:any)=>n.meta_info?.orbis_managed==='true');
  bar.children=bar.children.filter((n:any)=>n!==existing);
  const date=(BigInt(Date.now())*1000n+11644473600000000n).toString();
  if(bookmarks.length){bar.children.push({id:existing?.id??String(++max),name:'Orbis',type:'folder',date_added:date,date_modified:date,meta_info:{orbis_managed:'true'},children:bookmarks.map(b=>({id:String(++max),name:b.name,url:b.url,type:'url',date_added:date}))});}
  const previousLabel=bar.children.find((n:any)=>n.meta_info?.orbis_label==='true');
  bar.children=bar.children.filter((n:any)=>n!==previousLabel);
  if(label)bar.children.unshift({id:previousLabel?.id??String(++max),name:label.name,type:'folder',date_added:previousLabel?.date_added??date,date_modified:date,meta_info:{orbis_label:'true'},children:[]});
  delete data.checksum;fs.writeFileSync(file,JSON.stringify(data));
}

export class BrowserManager implements BrowserAdapter {
  private entries = new Map<string, Entry>();
  private starting = new Map<string, Promise<RuntimeInfo>>();
  private executable = '';
  private defaultExecutable = '';
  private legacyExecutable = '';
  private extendedExecutable = '';
  private stateDir: string;
  private profileDir: string;
  constructor(private options: Options) {
    this.stateDir = path.join(options.dataDir, 'portable-state'); this.profileDir = path.join(options.dataDir, 'browsers');
    fs.mkdirSync(this.stateDir, { recursive: true }); fs.mkdirSync(this.profileDir, { recursive: true });
    this.legacyExecutable = findChromium(path.join(options.resourceDir, 'browser')) || findChromium(path.resolve('runtime/browser'));
    this.executable = findChromium(path.join(options.resourceDir, 'fingerprint')) || findChromium(path.resolve('runtime/fingerprint')) || this.legacyExecutable;
    if (!this.executable) { try { const exe = chromium.executablePath(); if (fs.existsSync(exe)) this.executable = exe; } catch {} }
    this.defaultExecutable = this.executable;
    this.extendedExecutable=findChromium(path.join(options.resourceDir,'fingerprint-extended'))||findChromium(path.resolve('runtime/fingerprint-extended'));
  }
  getExecutablePath() { return this.executable; }
  setExecutablePath(executable: string) {
    if (executable && !fs.existsSync(executable)) throw new Error('The selected Chromium executable does not exist.');
    this.executable = executable || this.defaultExecutable;
  }
  getRuntime() { return [...this.entries.values()].map(e => ({ ...e.runtime })); }
  getContext(id: string) { const entry = this.entries.get(id); return entry?.runtime.status === 'running' && !entry.closing ? entry.context : undefined; }
  isRunning(id: string) { const entry = this.entries.get(id); return !!entry && ['starting', 'running', 'stopping'].includes(entry.runtime.status); }
  private statePath(id: string) { return path.join(this.stateDir, `${validProfileId(id)}.enc`); }
  private readState(id: string): PortableState {
    const file = this.statePath(id); if (!fs.existsSync(file)) return emptyState();
    const state = JSON.parse(this.options.vault.decrypt(fs.readFileSync(file, 'utf8')));
    if (!Array.isArray(state.cookies) || !Array.isArray(state.origins)) throw new Error('The saved browser snapshot is invalid.');
    return state;
  }
  private writeState(id: string, state: PortableState) {
    const file = this.statePath(id); const temp = `${file}.tmp`;
    fs.writeFileSync(temp, this.options.vault.encrypt(JSON.stringify(state)), { mode: 0o600 }); fs.renameSync(temp, file);
  }
  private async capture(id: string, entry: Entry, final = false): Promise<void> {
    if (!entry.context || entry.runtime.status === 'stopped') return;
    if (entry.saving) { await entry.saving; if (!final) return; }
    entry.saving = (async () => {
      const previous = this.readState(id);
      const state = await (this.options.snapshot??hiddenStorage)(entry.context!,new Set([...previous.origins.map(o=>o.origin),...entry.origins]));
      // Every previously saved and observed origin was examined. Empty origins
      // are omitted, so a logout/clear cannot resurrect an older saved token.
      this.writeState(id,state);
    })();
    try { await entry.saving; } finally { entry.saving = undefined; }
  }
  private watchPage(id: string, entry: Entry, page: Page) {
    page.on('download', download => {
      void (async () => {
        const directory = path.join(this.options.dataDir, 'downloads', id); fs.mkdirSync(directory, { recursive: true });
        const name = path.basename(download.suggestedFilename()).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'download';
        let destination = path.join(directory, name);
        if (fs.existsSync(destination)) destination = path.join(directory, `${Date.now()}-${name}`);
        await download.saveAs(destination);
      })().catch(error => { entry.runtime.error = `A download could not be saved: ${safeError(error)}`; this.options.onChange(); });
    });
    page.on('framenavigated', frame => {
      try { const url = new URL(frame.url()); if (['http:', 'https:'].includes(url.protocol)) entry.origins.add(url.origin); } catch {}
      if (frame !== page.mainFrame()) return;
      void this.capture(id, entry).catch(() => {});
    });
    page.on('domcontentloaded', () => { void this.capture(id, entry).catch(() => {}); });
    page.on('close', () => { void this.capture(id, entry).catch(() => {}); });
  }
  async start(profile: Profile, proxy: ProxyRecord | null, extensions: ExtensionRecord[], options?: LaunchOptions): Promise<RuntimeInfo> {
    validProfileId(profile.id);
    const pending = this.starting.get(profile.id); if (pending) return pending;
    const current = this.entries.get(profile.id); if (current?.runtime.status === 'running') return { ...current.runtime };
    if (current?.runtime.status === 'stopping') throw new Error('This profile is still stopping.');
    const promise = this.launch(profile, proxy, extensions, options);
    this.starting.set(profile.id, promise); try { return await promise; } finally { this.starting.delete(profile.id); }
  }
  private async launch(profile: Profile, proxy: ProxyRecord | null, extensions: ExtensionRecord[], options?: LaunchOptions): Promise<RuntimeInfo> {
    const id = profile.id;
    const entry: Entry = { runtime: { id, status: 'starting' }, closing: false, origins: new Set() };
    this.entries.set(id, entry); this.options.onChange();
    try {
      if (!this.executable || !fs.existsSync(this.executable)) throw new Error('Chromium is not installed. Choose a browser executable in Settings or install the bundled browser.');
      for (const extension of extensions) {
        if (!fs.existsSync(path.join(extension.path, 'manifest.json'))) throw new Error(`Extension “${extension.name}” is missing. Reimport it before launching.`);
        if (extension.manifestVersion !== 3) throw new Error(`Extension “${extension.name}” requires a Manifest V3 version for the bundled Chromium.`);
      }
      const fp=profile.fingerprint?.enabled?validateFingerprint(profile.fingerprint):null;
      let executable=fp?this.executable:(this.executable===this.defaultExecutable?this.legacyExecutable||this.executable:this.executable);
      let environment:Environment|undefined;
      if(fp){
        if(fp.engine==='extended'){
          if(this.executable!==this.defaultExecutable)throw new Error('Clear the custom browser path to use the extended native engine');
          if(!this.extendedExecutable)throw new Error('The extended native engine is not installed');
          executable=this.extendedExecutable;
        }
        const metadata=path.join(path.dirname(executable),'orbis-engine.json');
        if(!fs.existsSync(metadata)||JSON.parse(fs.readFileSync(metadata,'utf8')).version!==fingerprintEngineVersion(fp))throw new Error('Advanced fingerprints require the bundled Orbis native engine. Clear the custom browser path in Settings, or choose Standard Chromium in the profile.');
        let check=proxy?.lastCheck;
        if(proxy&&(fp.timezoneMode==='auto'||fp.languageMode==='auto'||fp.geolocationMode==='auto'||fp.webrtc==='altered')){
          check=await this.checkProxy(proxy);if(check.status!=='healthy')throw new Error(`Could not verify the profile’s proxy: ${check.error||'connection failed'}`);
        }
        environment=resolveEnvironment({...profile,fingerprint:fp},check);
        if(fp.webrtc==='altered'&&!environment.ip)throw new Error('Altered WebRTC needs a verified proxy IP. Choose a saved proxy or Disable UDP.');
        executable=brandedExecutable(executable,this.options.dataDir,profile,this.options.iconPath||path.resolve('build/icon.ico'));
      }
      if(proxy||fp?.ports==='protect')entry.proxy=await bridgeProxy(proxy,fp?.ports==='protect'?fp.protectedPorts:[]);
      const debugPort = await availablePort();
      const args = [`--remote-debugging-port=${debugPort}`, '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check', '--disable-session-crashed-bubble'];
      if(fp)args.push(...nativeArguments(fp,environment!));
      if(fp&&profile.userAgent)args.push(`--user-agent=${profile.userAgent}`);
      // Workspace-wide browser behavior (Settings → Browser profiles).
      if(options?.disableImages)args.push('--blink-settings=imagesEnabled=false');
      if(options?.disableGpu)args.push('--disable-gpu');
      // Test runs only: extra switches, e.g. software WebGL on GPU-less CI machines.
      if(process.env.ORBIS_TEST==='1'&&process.env.ORBIS_TEST_BROWSER_ARGS)args.push(...process.env.ORBIS_TEST_BROWSER_ARGS.split(/\s+/).filter(Boolean));
      // Keeps the browser process alive with no windows so a new tab can replace the last one.
      if(options?.keepOpenOnLastTab&&!options.headless)args.push('--keep-alive-for-test');
      if (extensions.length) {
        const paths = extensions.map(e => e.path).join(',');
        args.push(`--disable-extensions-except=${paths}`, `--load-extension=${paths}`);
      }
      const directory=path.join(this.profileDir,id),engineMarker=path.join(this.stateDir,`${id}.engine`),engine=fp?`orbis-native-${fingerprintEngineVersion(fp)}`:'standard-chromium';
      const previousEngine=fs.existsSync(engineMarker)?fs.readFileSync(engineMarker,'utf8'):'standard-chromium';
      if(fs.existsSync(directory)&&previousEngine!==engine){
        if(fs.existsSync(`${this.statePath(id)}.incomplete`)||!fs.existsSync(this.statePath(id)))throw new Error('Reopen this profile in its previous browser mode and stop it from Orbis before changing engines. Your browser files have been preserved.');
        await this.restoreState(id,this.readState(id),true);
      }
      if(fp){
        const preferencesPath=path.join(directory,'Default','Preferences');fs.mkdirSync(path.dirname(preferencesPath),{recursive:true});
        const preferences=fs.existsSync(preferencesPath)?JSON.parse(fs.readFileSync(preferencesPath,'utf8')):{};
        preferences.profile={...preferences.profile,name:fp.hideProfileName?'Person':profile.name};
        preferences.webrtc={...preferences.webrtc,ip_handling_policy:fp.webrtc==='real'?'default':'disable_non_proxied_udp',multiple_routes_enabled:fp.webrtc==='real',nonproxied_udp_enabled:fp.webrtc==='real'};
        preferences.enable_do_not_track=fp.doNotTrack;
        preferences.profile.default_content_setting_values={...preferences.profile.default_content_setting_values,geolocation:fp.geolocationPermission==='block'?2:fp.geolocationPermission==='allow'?1:0,media_stream_camera:fp.videoStream==='off'||fp.mediaDevices==='off'?2:0,media_stream_mic:fp.videoStream==='off'||fp.mediaDevices==='off'?2:0};
        fs.writeFileSync(preferencesPath,JSON.stringify(preferences));
      }
      {
        // The profile name is shown at the start of the bookmarks bar (hidden with "Hide profile name").
        const seen=new Set<string>();const label=fp?.hideProfileName?null:{name:profile.name};
        writeBookmarks(directory,[...(profile.bookmarks??[]),...(options?.extraBookmarks??[])].filter(b=>!seen.has(b.url)&&!!seen.add(b.url)),label);
        const preferencesPath=path.join(directory,'Default','Preferences');fs.mkdirSync(path.dirname(preferencesPath),{recursive:true});
        const preferences=fs.existsSync(preferencesPath)?JSON.parse(fs.readFileSync(preferencesPath,'utf8')):{};
        if(label&&preferences.bookmark_bar?.show_on_all_tabs!==true){preferences.bookmark_bar={...preferences.bookmark_bar,show_on_all_tabs:true};fs.writeFileSync(preferencesPath,JSON.stringify(preferences));}
      }
      const searchMarker=path.join(directory,'Default','.orbis-search-configured');
      const interrupted=fs.existsSync(`${this.statePath(id)}.incomplete`);
      const sessionCookies=interrupted?[]:this.readState(id).cookies.filter(c=>c.expires===-1);
      if(fp&&!fs.existsSync(searchMarker)&&!interrupted){
        // Chrome protects its search preferences. Configure them once through
        // its settings API in an offline headless browser before opening a window.
        // Session-only cookies from the completed checkpoint are restored below.
        const setup=await chromium.launchPersistentContext(directory,{executablePath:executable,headless:true,chromiumSandbox:true,viewport:null,serviceWorkers:'block',proxy:{server:'http://127.0.0.1:9',bypass:'<-loopback>'},args:['--disable-extensions','--disable-background-networking','--disable-component-update','--disable-sync','--disable-quic','--no-first-run','--disable-session-crashed-bubble'],timeout:20000});
        try{await configureDefaultSearch(setup);}finally{await setup.close();}
        fs.writeFileSync(searchMarker,'1');
      }
      const context = await chromium.launchPersistentContext(directory, {
        executablePath: executable, headless: options?.headless ?? false, viewport: null, chromiumSandbox: true,
        locale: fp ? undefined : profile.locale || 'en-US', timezoneId: fp ? undefined : profile.timezone || undefined,
        userAgent: fp ? undefined : profile.userAgent || undefined,
        geolocation:fp&&environment?.latitude!==undefined&&environment.longitude!==undefined?{latitude:environment.latitude,longitude:environment.longitude,accuracy:fp.accuracy}:undefined,
        proxy: entry.proxy ? { server: `http://127.0.0.1:${entry.proxy.port}`, bypass: '<-loopback>' } : undefined,
        args, ignoreDefaultArgs: fp?['--disable-extensions','--enable-automation']:['--disable-extensions'], timeout: 35000,
      });
      entry.context = context;
      if(sessionCookies.length)await context.addCookies(sessionCookies);
      entry.recover=async()=>{
        for(let attempt=0;attempt<5;attempt++){
          try{return await recoverWithoutTabs(executable,directory,await availablePort(),new Set([...this.readState(id).origins.map(o=>o.origin),...entry.origins]));}
          catch(error){if(attempt===4)throw error;await delay(300);}
        }
        throw new Error('Could not recover the closed session');
      };
      if(fp?.geolocationPermission==='allow')await context.grantPermissions(['geolocation']);
      if(options?.disableVideo)await context.route('**/*',route=>route.request().resourceType()==='media'?route.abort('blockedbyclient'):route.fallback());
      if(options?.keepOpenOnLastTab&&!options.headless){
        // Closing the last tab opens a blank one; the session ends with Stop.
        context.on('page',page=>page.on('close',()=>{if(!entry.closing&&entry.context&&context.pages().length===0)void context.newPage().catch(()=>{});}));
        for(const page of context.pages())page.on('close',()=>{if(!entry.closing&&entry.context&&context.pages().length===0)void context.newPage().catch(()=>{});});
      }
      context.on('page', page => this.watchPage(id, entry, page));
      context.on('close', () => { void this.finalize(id, entry); });
      for (const page of context.pages()) this.watchPage(id, entry, page);
      const state = this.readState(id);
      const pendingRestore = `${this.statePath(id)}.restore`;
      if (fs.existsSync(pendingRestore)) {
        // The one-shot marker prevents stale snapshots from replacing newer local sessions.
        await context.clearCookies();await context.addCookies(state.cookies);
        await hiddenStorage(context,state.origins.map(o=>o.origin),state.origins);
        fs.unlinkSync(pendingRestore);
      }
      let endpoint = '';
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, { signal: AbortSignal.timeout(1000) });
          const version = await response.json() as { webSocketDebuggerUrl?: string }; endpoint = version.webSocketDebuggerUrl || ''; if (endpoint) break;
        } catch {} await delay(100);
      }
      if (!endpoint) throw new Error('Chromium started but its local automation endpoint could not be reached.');
      if(fp){
        entry.closeAdapter=await installRealmAdapter(context,endpoint,{...profile,fingerprint:fp},environment!);
      }
      const pendingCookies=`${this.statePath(id)}.cookies`;
      if(fs.existsSync(pendingCookies)){const cookies=JSON.parse(this.options.vault.decrypt(fs.readFileSync(pendingCookies,'utf8')));await context.addCookies(cookies);fs.unlinkSync(pendingCookies);}
      const pendingStorage=`${this.statePath(id)}.storage`;
      if(fs.existsSync(pendingStorage)){
        const origins=JSON.parse(this.options.vault.decrypt(fs.readFileSync(pendingStorage,'utf8'))) as PortableState['origins'];
        // The serializer's restore merges localStorage without navigating a user tab.
        await hiddenStorage(context,origins.map(o=>o.origin),origins,true);fs.unlinkSync(pendingStorage);
      }
      fs.writeFileSync(engineMarker,engine);
      entry.runtime = { id, status: 'running', debugPort, endpoint, startedAt: new Date().toISOString(),engine,...(environment?{environment}:{}) };
      // A crash or closing the browser directly leaves only a recovery checkpoint.
      // A successful managed Stop removes this marker after taking a final snapshot.
      fs.writeFileSync(`${this.statePath(id)}.incomplete`, '1');
      entry.timer = setInterval(() => { void this.capture(id, entry).catch(() => {}); }, 12000); entry.timer.unref();
      const urls = options?.startUrls ?? (profile.startupUrls.length ? profile.startupUrls : []);
      const pages = context.pages();
      if (urls.length) {
        await Promise.all(urls.map(async (url, index) => { const page = index === 0 && pages[0] ? pages[0] : await context.newPage(); await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}); }));
      } else if (pages[0] && pages[0].url() === 'about:blank' && !options?.startUrls) {
        const displayName=(fp?.hideProfileName?'Your workspace':profile.name).replace(/[&<>"']/g,'');
        await setStartContent(context,pages[0],`<!doctype html><html><head><title>${displayName} · Orbis</title><meta name="color-scheme" content="dark"/></head><body style="margin:0;background:#09090c;color:#f4f4f6;font:14px 'Segoe UI',system-ui;display:grid;place-items:center;height:100vh"><main style="text-align:center;max-width:600px;padding:40px"><svg width="64" height="64" viewBox="0 0 64 64" fill="none" aria-label="Orbis"><circle cx="32" cy="32" r="18" stroke="#ff6868" stroke-width="4"/><ellipse cx="32" cy="32" rx="29" ry="11" transform="rotate(-38 32 32)" stroke="#ff6868" stroke-width="3"/><circle cx="53" cy="15" r="4" fill="#f4f4f6"/></svg><p style="letter-spacing:.22em;font-size:11px;color:#97979f;margin:20px 0 12px">ORBIS</p><h1 style="font-size:32px;letter-spacing:-1px;font-weight:500;margin:0 0 15px">${displayName}</h1><p style="color:#97979f;line-height:1.8">Your profile is ready. Use the address bar to start browsing.</p><div style="display:inline-flex;gap:18px;border:1px solid #29292f;border-radius:7px;padding:11px 16px;margin-top:20px;color:#cdcdd3;font-size:11px"><span style="color:#69cfa1">● Independent session</span><span style="color:#97979f">${proxy?'Proxy assigned':'Direct connection'}</span></div></main></body></html>`);
      }
      // Finish the hidden startup checkpoint before exposing the runtime.
      await entry.saving?.catch(()=>{});
      this.options.onChange(); return { ...entry.runtime };
    } catch (error) {
      entry.closing = true; clearInterval(entry.timer); entry.closeAdapter?.(); await entry.context?.close().catch(() => {}); await entry.proxy?.close(true).catch(() => {});
      const message = safeError(error, proxy);
      entry.runtime = { id, status: 'error', error: message }; this.options.onChange(); throw new Error(message);
    }
  }
  private async finalize(id: string, entry: Entry): Promise<void> {
    if (entry.finalizing) return entry.finalizing;
    if (entry.closing) { await entry.finalizing; return; }
    entry.closing = true; clearInterval(entry.timer);
    entry.finalizing = (async () => {
      entry.closeAdapter?.(); await entry.saving?.catch(() => {}); await entry.proxy?.close(true).catch(() => {});
      let complete=entry.managedStop===true;
      if(entry.recover){
        complete=false;
        entry.runtime={id,status:'stopping'};entry.context=undefined;this.options.onChange();
        try{this.writeState(id,await entry.recover());const marker=`${this.statePath(id)}.incomplete`;if(fs.existsSync(marker))fs.unlinkSync(marker);complete=true;}catch(error){if(process.env.ORBIS_FINGERPRINT_DEBUG)console.error('Session recovery',safeError(error));}
      }
      entry.runtime = { id, status: 'stopped', ...(!complete ? { error: 'Session recovery could not finish. Reopen and stop from Orbis before syncing the latest session.' } : {}) }; entry.context = undefined; this.options.onChange();
      await this.options.onClosed(id, complete).catch(() => {});
    })();
    return entry.finalizing;
  }
  async stop(id: string): Promise<void> {
    const pending = this.starting.get(id); if (pending) await pending.catch(() => {});
    const entry = this.entries.get(id); if (!entry) return;
    if (entry.stopping) return entry.stopping;
    if (entry.finalizing) return entry.finalizing;
    if (!entry.context || entry.runtime.status === 'stopped' || entry.closing) return;
    entry.stopping = this.stopEntry(id, entry);
    try { await entry.stopping; } finally { entry.stopping = undefined; }
  }
  private async stopEntry(id: string, entry: Entry): Promise<void> {
    entry.runtime.status = 'stopping'; this.options.onChange();
    try {
      await this.capture(id, entry, true); entry.managedStop = true;
    } catch (error) { entry.runtime.status = 'running'; this.options.onChange(); throw new Error(`Could not save the profile before closing: ${error instanceof Error ? error.message : error}`); }
    await entry.context!.close(); await this.finalize(id, entry);
  }
  async exportState(id: string): Promise<PortableState> {
    validProfileId(id); const entry = this.entries.get(id);
    if(entry?.finalizing&&entry.runtime.status!=='stopped')await entry.finalizing;
    if (entry?.context && !entry.closing) await this.capture(id, entry, true);
    else if (fs.existsSync(`${this.statePath(id)}.incomplete`)) throw new Error('This browser was closed directly or interrupted. Reopen the profile and stop it from Orbis before syncing its latest session.');
    return this.readState(id);
  }
  private async restoreState(id: string, state: PortableState, initializing=false): Promise<void> {
    validProfileId(id);const entry=this.entries.get(id);
    if(this.isRunning(id)&&!(initializing&&entry?.runtime.status==='starting'&&!entry.context))throw new Error('Close the profile before restoring its browser state.');
    if (!Array.isArray(state.cookies) || !Array.isArray(state.origins)) throw new Error('Invalid browser state.');
    // A fresh Chromium directory ensures storage absent from the incoming snapshot
    // cannot survive a restore. Keep the previous directory as a recoverable backup.
    const directory = path.join(this.profileDir, id);
    const backupRoot = path.join(this.options.dataDir, 'restore-backups');
    const backup = path.join(backupRoot, `${id}-${Date.now()}`);
    if (!path.resolve(directory).startsWith(path.resolve(this.profileDir) + path.sep)) throw new Error('Invalid browser data path.');
    let moved = false;
    try {
      if (fs.existsSync(directory)) { fs.mkdirSync(backupRoot, { recursive: true }); fs.renameSync(directory, backup); moved = true; }
      this.writeState(id, state); fs.writeFileSync(`${this.statePath(id)}.restore`, '1');
      const marker = `${this.statePath(id)}.incomplete`; if (fs.existsSync(marker)) fs.unlinkSync(marker);
    } catch (error) { if (moved && !fs.existsSync(directory)) fs.renameSync(backup, directory); throw error; }
  }
  async importState(id:string,state:PortableState):Promise<void>{await this.restoreState(id,state);}
  async deleteData(id:string):Promise<void>{
    validProfileId(id);if(this.isRunning(id))throw new Error('Stop this profile before deleting it');
    const directory=path.join(this.profileDir,id);
    if(!path.resolve(directory).startsWith(path.resolve(this.profileDir)+path.sep))throw new Error('Invalid browser data path.');
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:3});
    for(const name of fs.readdirSync(this.stateDir))if(name.startsWith(`${id}.`))await fs.promises.rm(path.join(this.stateDir,name),{force:true});
    this.entries.delete(id);this.options.onChange();
  }
  async importCookies(id:string,cookies:any[]):Promise<void>{
    validProfileId(id);if(this.isRunning(id))throw new Error('Stop this profile before importing cookies');
    if(fs.existsSync(`${this.statePath(id)}.incomplete`))throw new Error('Reopen this profile and stop it from Orbis before importing cookies');
    const state=this.readState(id);const key=(c:any)=>JSON.stringify([c.name,c.domain,c.path]);
    const merged=new Map(state.cookies.map(c=>[key(c),c]));for(const cookie of cookies)merged.set(key(cookie),cookie);
    this.writeState(id,{...state,cookies:[...merged.values()]});
    fs.writeFileSync(`${this.statePath(id)}.cookies`,this.options.vault.encrypt(JSON.stringify(cookies)),{mode:0o600});
  }
  async importLocalStorage(id:string,origins:PortableState['origins']):Promise<void>{
    validProfileId(id);if(this.isRunning(id)||fs.existsSync(`${this.statePath(id)}.incomplete`))throw new Error('Stop this profile before importing local storage');
    const state=this.readState(id),merged=new Map(state.origins.map(o=>[o.origin,o]));
    for(const origin of origins){const previous=merged.get(origin.origin),values=new Map(previous?.localStorage.map(v=>[v.name,v.value])??[]);for(const value of origin.localStorage)values.set(value.name,value.value);merged.set(origin.origin,{...previous,origin:origin.origin,localStorage:[...values].map(([name,value])=>({name,value}))});}
    this.writeState(id,{...state,origins:[...merged.values()]});
    const pending=`${this.statePath(id)}.storage`,old=fs.existsSync(pending)?JSON.parse(this.options.vault.decrypt(fs.readFileSync(pending,'utf8'))) as PortableState['origins']:[];
    const patches=new Map(old.map(o=>[o.origin,o]));for(const origin of origins){const values=new Map(patches.get(origin.origin)?.localStorage.map(v=>[v.name,v.value])??[]);for(const v of origin.localStorage)values.set(v.name,v.value);patches.set(origin.origin,{origin:origin.origin,localStorage:[...values].map(([name,value])=>({name,value}))});}
    fs.writeFileSync(pending,this.options.vault.encrypt(JSON.stringify([...patches.values()])),{mode:0o600});
  }
  async checkProxy(proxy: ProxyRecord): Promise<ProxyCheck> {
    let server: ProxyServer | undefined; let context: BrowserContext | undefined;
    const checkedAt = new Date().toISOString();
    try {
      if (!this.executable) throw new Error('Install or select Chromium in Settings before checking proxies.');
      server = await bridgeProxy(proxy);
      const browser = await chromium.launch({ executablePath: this.executable, headless: true, chromiumSandbox: true, timeout: 15000, proxy: { server: `http://127.0.0.1:${server.port}`, bypass: '<-loopback>' } });
      try {
        context = await browser.newContext(); const page = await context.newPage();
        let failure: unknown = new Error('Proxy verification could not finish.');
        for (const endpoint of this.options.proxyCheckUrls ?? ['https://ipinfo.io/json', 'https://api.ipify.org?format=json']) {
          const started = Date.now();
          try {
            const response = await page.goto(endpoint, { timeout: 12000, waitUntil: 'domcontentloaded' });
            if (!response?.ok()) throw new Error(`Proxy check returned HTTP ${response?.status() || 'no response'}.`);
            return proxyCheckResult(await response.json(), Date.now() - started);
          } catch (error) { failure = error; }
        }
        throw failure;
      } finally { await browser.close(); }
    } catch (error) {
      return { status: 'error', error: safeError(error, proxy).slice(0, 1000), checkedAt };
    } finally { await server?.close(true).catch(() => {}); }
  }
  async closeAll() {
    const results = await Promise.allSettled([...this.entries.keys()].map(id => this.stop(id)));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}
