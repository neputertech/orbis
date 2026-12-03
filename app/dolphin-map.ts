// Translates between Dolphin{anty}-style API objects and Orbis records.
// Field names follow Dolphin{anty}'s public API reference (https://docs.dolphin-anty.com), for interoperability.
import { defaultFingerprint, fingerprintEngineVersion, fingerprintMemory, gpuModels, userAgentFor, validateFingerprint, type Fingerprint } from '../shared/fingerprint';
import { extendedGpu } from '../shared/extended-gpu-models';
import type { FolderRecord, LinkRecord, LinkScope, Platform, Profile, ProxyRecord, RuntimeInfo, StatusRecord } from '../shared/types';

export interface MapContext {
  ids: Record<string, number>;
  statuses: StatusRecord[]; folders: FolderRecord[]; proxies: ProxyRecord[]; runtime: RuntimeInfo[];
  homepages: LinkRecord[]; profiles: Profile[];
}
const TEAM = { teamId: 1, userId: 1 };
const ORBIS_PLATFORMS: Platform[] = ['general', 'facebook', 'google', 'tiktok', 'amazon', 'crypto', 'onlyfans'];
export function mainWebsite(platform: Platform): string | null { return platform === 'general' ? null : platform; }
export function platformFrom(value: unknown): Platform {
  return typeof value === 'string' && (ORBIS_PLATFORMS as string[]).includes(value) ? value as Platform : 'general';
}
export function scopesToDolphin(scopes: LinkScope[]): string[] { return scopes.map(s => s === 'general' ? 'none' : s); }
export function scopesFromDolphin(value: unknown): LinkScope[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? ['all'] : [value];
  const out = list.map(v => String(v)).map(v => v === 'none' ? 'general' : v).filter(v => v === 'all' || (ORBIS_PLATFORMS as string[]).includes(v));
  return out.length ? [...new Set(out)] as LinkScope[] : ['all'];
}

export function dolphinStatus(status: StatusRecord | undefined, ids: Record<string, number>) {
  return status ? { id: ids[status.id], ...TEAM, name: status.name, color: status.color, deleted: 0 } : null;
}
export function dolphinProxy(proxy: ProxyRecord, ctx: Pick<MapContext, 'ids' | 'profiles'>) {
  const check = proxy.lastCheck;
  return {
    id: ctx.ids[proxy.id], ...TEAM, name: proxy.name, type: proxy.protocol, host: proxy.host, port: proxy.port,
    login: proxy.username || null, password: null, changeIpUrl: proxy.hasRotationUrl ? '(stored securely)' : null, provider: null,
    ip: check.ip ?? null, savedByUser: true, browser_profiles_count: ctx.profiles.filter(p => p.proxyId === proxy.id && !p.deletedAt).length,
    lastCheck: check.status === 'unchecked' || check.status === 'queued' || check.status === 'checking' ? null : {
      createdAt: check.checkedAt ?? null, status: check.status === 'healthy', ip: check.ip ?? '', country: check.countryCode ?? check.country ?? '',
      region: check.region ?? '', city: check.city ?? '', timezone: check.timezone ?? '', latency: check.latency ?? null, error: check.error ?? null,
    },
    createdAt: proxy.createdAt, updatedAt: check.checkedAt ?? proxy.createdAt,
  };
}
export function dolphinFolder(folder: FolderRecord, ctx: Pick<MapContext, 'ids' | 'profiles'>) {
  return {
    id: ctx.ids[folder.id], createdBy: 1, teamId: 1, name: folder.name, emoji: folder.icon, order: folder.order, isPinned: folder.pinned,
    browserProfilesData: ctx.profiles.filter(p => p.group === folder.name && !p.deletedAt).map(p => ({ id: ctx.ids[p.id], access: { view: true, update: true, delete: true, share: false, usage: true }, recoveryCount: 0, cloudSyncDisabled: !p.syncEnabled })),
    created_at: folder.createdAt, updated_at: folder.updatedAt,
  };
}
export function dolphinLink(link: LinkRecord, ids: Record<string, number>) {
  return { id: ids[link.id], ...TEAM, name: link.name, url: link.url, favicon: null, sharedToEntireTeam: false, mainWebsite: scopesToDolphin(link.scopes), created_at: link.createdAt, updated_at: link.createdAt };
}

function gpuStrings(fp: Fingerprint): { vendor: string; renderer: string } {
  if (fp.engine === 'extended') { const gpu = extendedGpu(fp.gpuIndex); return { vendor: gpu.webglVendor, renderer: gpu.renderer }; }
  if (fp.os === 'macos') return { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)' };
  const gpu = gpuModels(fp)[fp.gpuIndex];
  return { vendor: 'Google Inc. (NVIDIA)', renderer: `ANGLE (NVIDIA, NVIDIA ${gpu?.name ?? 'GeForce'} (${gpu?.id ?? ''}) Direct3D11 vs_5_0 ps_5_0, D3D11)` };
}
const WEBRTC_OUT: Record<Fingerprint['webrtc'], string> = { real: 'real', off: 'off', disable_udp: 'udpDisabled', altered: 'altered', manual: 'manual' };

/** An Orbis profile in Dolphin's browser_profile_full shape. */
export function toDolphinProfile(p: Profile, ctx: MapContext) {
  const fp = p.fingerprint?.enabled ? p.fingerprint : null;
  const status = ctx.statuses.find(s => s.name === p.status), folder = ctx.folders.find(f => f.name === p.group);
  const proxy = p.proxyId ? ctx.proxies.find(x => x.id === p.proxyId) : undefined;
  const runtime = ctx.runtime.find(r => r.id === p.id);
  const gpu = fp && fp.webglInfo === 'manual' ? gpuStrings(fp) : { vendor: '', renderer: '' };
  const version = fp ? fingerprintEngineVersion(fp) : '';
  return {
    id: ctx.ids[p.id], uuid: p.id, ...TEAM, name: p.name, tags: p.tags,
    platform: fp?.os ?? (process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? 'linux' : 'windows'),
    platformVersion: fp?.osVersion ?? null, osVersion: fp?.os === 'windows' ? (fp.osVersion.startsWith('15') ? '11' : '10') : fp?.osVersion ?? null,
    browserType: 'anty', mainWebsite: mainWebsite(p.platform),
    status: dolphinStatus(status, ctx.ids), statusId: status ? ctx.ids[status.id] : null,
    proxy: proxy ? dolphinProxy(proxy, ctx) : null, proxyId: proxy ? ctx.ids[proxy.id] : null,
    access: { view: true, update: true, delete: true, share: false, usage: true },
    pinned: !!p.pinned, folder: folder ? ctx.ids[folder.id] : null, folderName: p.group || null,
    homepages: [], tabs: p.startupUrls, bookmarks: (p.bookmarks ?? []).map(b => ({ name: b.name, url: b.url, favicon: null })),
    extensions: [], fontsMode: 'auto', fonts: [],
    macAddress: p.macAddress ?? { mode: 'off', value: null }, deviceName: p.deviceName ?? { mode: 'off', value: null },
    audio: { mode: fp?.audio ?? 'real' }, isHiddenProfileName: !!fp?.hideProfileName, enableArgIsChromeIcon: !!fp?.substituteProfile,
    disableLoadWebCameraAndCookies: false, doNotTrack: !!fp?.doNotTrack,
    useragent: { mode: 'manual', value: p.userAgent || (fp ? userAgentFor(fp) : '') }, uaFullVersion: version || null,
    webrtc: { mode: fp ? WEBRTC_OUT[fp.webrtc] : 'real', ipAddress: fp?.webrtcIp || null },
    canvas: { mode: fp?.canvas ?? 'real' }, webgl: { mode: fp?.webgl ?? 'real' }, webgpu: { mode: !fp || fp.webgpu ? 'real' : 'off' },
    webglInfo: { mode: fp?.webglInfo ?? 'real', ...gpu }, webgl2Maximum: null,
    clientRect: { mode: fp?.clientRects === 'noise' ? 'noise' : 'real' },
    timezone: { mode: fp?.timezoneMode ?? 'manual', value: p.timezone || null },
    locale: { mode: fp?.languageMode ?? 'manual', value: p.locale || null },
    geolocation: { mode: fp?.geolocationMode ?? 'real', latitude: fp?.geolocationMode === 'manual' ? fp.latitude : null, longitude: fp?.geolocationMode === 'manual' ? fp.longitude : null, accuracy: fp?.accuracy ?? null },
    cpu: fp ? { mode: 'manual', value: fp.cpu } : { mode: 'real', value: null },
    memory: fp ? { mode: 'manual', value: fingerprintMemory(fp) } : { mode: 'real', value: null },
    screen: fp && fp.screenMode === 'manual' ? { mode: 'manual', resolution: `${fp.screenWidth}x${fp.screenHeight}`, width: fp.screenWidth, height: fp.screenHeight, dpr: fp.deviceScaleFactor, depth: 24 } : { mode: 'real', resolution: null, width: null, height: null, dpr: null, depth: null },
    mediaDevices: { mode: fp?.mediaDevices === 'masked' ? 'manual' : fp?.mediaDevices ?? 'real' },
    ports: { mode: fp?.ports === 'protect' ? 'protect' : 'real', blacklist: (fp?.protectedPorts ?? []).join(',') },
    args: fp?.commandLine ?? [],
    notes: p.notes ? { content: p.notes, color: p.noteColor ?? null, style: p.noteStyle ?? 'plain', icon: null } : null,
    requirePassword: !!p.hasPassword, cloudSyncDisabled: !p.syncEnabled,
    running: runtime?.status === 'running', runs: [],
    totalSessionDuration: p.totalSessionSeconds ?? 0, lastStartTime: p.lastOpenedAt, lastRunningTime: p.lastOpenedAt,
    storagePath: '', transferStatus: null, created_at: p.createdAt, updated_at: p.updatedAt, deleted_at: p.deletedAt,
  };
}

const field = (body: any, key: string) => body?.[key] && typeof body[key] === 'object' ? body[key] : typeof body?.[key] === 'string' ? { mode: body[key] } : undefined;
function memoryValue(value: number): 2 | 4 | 8 { return value >= 8 ? 8 : value >= 4 ? 4 : 2; }

export interface DolphinInput {
  input: Record<string, any>;
  warnings: string[];
  /** A proxy to create before saving (when `proxy` describes a new proxy). */
  newProxy?: { protocol: string; host: string; port: number; username: string; password: string; name: string; rotationUrl?: string };
}
/** Builds an Orbis `profile.save` payload from a Dolphin create/update body. */
export function fromDolphinProfile(body: any, previous: Profile | undefined, ctx: MapContext & { resolve(id: unknown): string | null }): DolphinInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('JSON body must be an object');
  const warnings: string[] = []; const input: Record<string, any> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  if (has('name')) input.name = String(body.name ?? '');
  if (has('tags')) input.tags = Array.isArray(body.tags) ? body.tags.map(String) : [];
  if (has('mainWebsite')) input.platform = platformFrom(body.mainWebsite);
  if (has('notes')) { const n = body.notes; const note = Array.isArray(n) ? n[0] : n; input.notes = typeof note === 'string' ? note : typeof note?.content === 'string' ? note.content : ''; }
  if (has('statusId')) {
    if (!body.statusId) input.status = '';
    else { const id = ctx.resolve(body.statusId); const status = ctx.statuses.find(s => s.id === id); if (!status) throw new Error('Status not found'); input.status = status.name; }
  }
  const folderId = has('folderId') ? body.folderId : has('folder') ? body.folder : undefined;
  if (folderId !== undefined) {
    if (!folderId) input.group = '';
    else { const id = ctx.resolve(folderId); const folder = ctx.folders.find(f => f.id === id); if (!folder) throw new Error('Folder not found'); input.group = folder.name; }
  }
  let result: DolphinInput = { input, warnings };
  if (has('proxy')) {
    const proxy = body.proxy;
    if (proxy === null || proxy === '' || proxy === 0) input.proxyId = null;
    else if (typeof proxy === 'number' || typeof proxy === 'string' || (proxy && typeof proxy === 'object' && proxy.id !== undefined && !proxy.host)) {
      const id = ctx.resolve(typeof proxy === 'object' ? proxy.id : proxy); if (!ctx.proxies.some(x => x.id === id)) throw new Error('Proxy not found'); input.proxyId = id;
    } else if (proxy && typeof proxy === 'object') {
      const type = String(proxy.type ?? 'http').toLowerCase(); if (!['http', 'https', 'socks4', 'socks5', 'ssh'].includes(type)) throw new Error('Supported proxy types are http, https, socks4, socks5 and ssh');
      result.newProxy = { protocol: type, host: String(proxy.host ?? ''), port: Number(proxy.port), username: String(proxy.login ?? ''), password: String(proxy.password ?? ''), name: String(proxy.name ?? ''), ...(proxy.changeIpUrl ? { rotationUrl: String(proxy.changeIpUrl) } : {}) };
    }
  }
  // Start pages: tabs (URLs), existing global homepages by id, and new homepages.
  if (has('tabs') || has('homepages') || has('newHomepages')) {
    const urls: string[] = [];
    if (Array.isArray(body.tabs)) for (const tab of body.tabs) { const url = typeof tab === 'string' ? tab : tab?.url; if (url) urls.push(String(url)); }
    if (Array.isArray(body.homepages)) for (const item of body.homepages) { const id = ctx.resolve(item?.id ?? item); const link = ctx.homepages.find(h => h.id === id); if (link) urls.push(link.url); }
    if (Array.isArray(body.newHomepages)) for (const item of [...body.newHomepages].sort((a, b) => (a?.order ?? 0) - (b?.order ?? 0))) if (item?.url) urls.push(String(item.url));
    input.startupUrls = [...new Set(urls.map(u => /^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : 'https://' + u))].slice(0, 20);
  }
  if (has('login')) input.accountLogin = body.login ?? '';
  if (has('password')) input.accountPassword = body.password ?? '';
  if (has('macAddress')) { const m = field(body, 'macAddress'); input.macAddress = !m || m.mode === 'off' ? { mode: 'off', value: '' } : { mode: 'manual', value: m.mode === 'random' || !m.value ? randomMacLocal() : String(m.value) }; }
  if (has('deviceName')) { const d = field(body, 'deviceName'); input.deviceName = !d || d.mode === 'off' || d.mode === 'auto' ? { mode: 'off', value: '' } : { mode: 'manual', value: d.mode === 'random' || !d.value ? randomDeviceLocal() : String(d.value) }; }

  // Fingerprint: start from the saved identity (or a new native one) and apply provided fields only.
  const base: Fingerprint = previous?.fingerprint ? structuredClone(previous.fingerprint) : defaultFingerprint();
  const fp: Fingerprint = { ...base };
  const nested = body.fingerprint && typeof body.fingerprint === 'object' ? body.fingerprint : null;
  const os = has('platform') ? String(body.platform).toLowerCase() : nested?.os?.name ? String(nested.os.name).toLowerCase() : undefined;
  if (os) {
    const next = os.startsWith('mac') ? 'macos' : os.startsWith('lin') ? 'linux' : os.startsWith('win') ? 'windows' : null;
    if (!next) throw new Error('Platform must be windows, macos or linux');
    if (next !== fp.os) { if (fp.engine === 'extended' && next !== 'windows') throw new Error('The extended native engine supports Windows identities only'); fp.os = next; fp.architecture = next === 'macos' ? 'arm' : 'x86'; fp.osVersion = next === 'windows' ? '10.0.0' : next === 'macos' ? '14.0.0' : '6.8.0'; }
  }
  const platformVersion = has('platformVersion') ? body.platformVersion : nested?.platformVersion;
  if (platformVersion && /^\d{1,3}(\.\d{1,4}){0,2}$/.test(String(platformVersion))) fp.osVersion = String(platformVersion);
  if (has('osVersion') && fp.os === 'windows' && ['10', '11'].includes(String(body.osVersion))) fp.osVersion = String(body.osVersion) === '11' ? '15.0.0' : '10.0.0';
  const webrtc = field(body, 'webrtc');
  if (webrtc) { const map: Record<string, Fingerprint['webrtc']> = { real: 'real', off: 'off', udpDisabled: 'disable_udp', altered: 'altered', manual: 'manual' }; if (!map[webrtc.mode]) throw new Error('WebRTC mode must be off, real, altered, manual or udpDisabled'); fp.webrtc = map[webrtc.mode]; if (fp.webrtc === 'manual') fp.webrtcIp = String(webrtc.ipAddress ?? ''); }
  const surface = (value: any): 'real' | 'noise' | 'off' | undefined => !value ? undefined : value.mode === 'off' ? 'off' : value.mode === 'noise' || value.mode === 'manual' ? 'noise' : 'real';
  const canvas = surface(field(body, 'canvas')); if (canvas) fp.canvas = canvas;
  const webgl = surface(field(body, 'webgl')); if (webgl) fp.webgl = webgl;
  const webgpu = field(body, 'webgpu'); if (webgpu) fp.webgpu = webgpu.mode !== 'off';
  const info = field(body, 'webglInfo') ?? (nested?.webgl ? { mode: 'manual', renderer: nested.webgl.unmaskedRenderer } : undefined);
  if (info) {
    if (info.mode === 'real' || info.mode === 'software' || info.mode === 'auto') fp.webglInfo = 'real';
    else {
      fp.webglInfo = 'manual';
      const renderer = String(info.renderer ?? '').toLowerCase();
      const models = gpuModels(fp); const index = renderer ? models.findIndex(m => renderer.includes(m.name.toLowerCase())) : -1;
      if (index >= 0) fp.gpuIndex = index; else if (renderer) warnings.push('The requested WebGL renderer is not in the native GPU catalogue; a catalogue GPU was kept.');
    }
  }
  const rects = field(body, 'clientRect'); if (rects) fp.clientRects = rects.mode === 'noise' ? 'noise' : 'real';
  const audio = field(body, 'audio'); if (audio && ['real', 'noise', 'off'].includes(audio.mode)) fp.audio = audio.mode;
  const timezone = field(body, 'timezone'); if (timezone) { fp.timezoneMode = timezone.mode === 'manual' ? 'manual' : 'auto'; if (timezone.mode === 'manual' && timezone.value) input.timezone = String(timezone.value); }
  const locale = field(body, 'locale'); if (locale) { fp.languageMode = locale.mode === 'manual' ? 'manual' : 'auto'; if (locale.mode === 'manual' && locale.value) input.locale = String(locale.value).replace('_', '-'); }
  const geo = field(body, 'geolocation');
  if (geo) { fp.geolocationMode = geo.mode === 'manual' ? 'manual' : geo.mode === 'real' ? 'real' : 'auto'; if (geo.mode === 'manual') { fp.latitude = Number(geo.latitude ?? 0); fp.longitude = Number(geo.longitude ?? 0); if (geo.accuracy) fp.accuracy = Math.max(1, Math.min(100000, Number(geo.accuracy))); } }
  const cpu = has('cpu') ? (typeof body.cpu === 'number' ? { mode: 'manual', value: body.cpu } : body.cpu) : nested?.hardwareConcurrency ? { mode: 'manual', value: nested.hardwareConcurrency } : undefined;
  if (cpu?.mode === 'manual' && Number.isInteger(Number(cpu.value))) fp.cpu = Math.max(1, Math.min(64, Number(cpu.value)));
  const memory = has('memory') ? (typeof body.memory === 'number' ? { mode: 'manual', value: body.memory } : body.memory) : nested?.deviceMemory ? { mode: 'manual', value: nested.deviceMemory } : undefined;
  if (memory?.mode === 'manual' && Number(memory.value) > 0) { const value = memoryValue(Number(memory.value)); if (value !== Number(memory.value)) warnings.push(`Device memory is reported as ${value} GB; the web API maximum is 8 GB.`); fp.memory = value; }
  else if (memory?.mode === 'real' || memory?.mode === 'auto') fp.memory = 'auto';
  const screen = has('screen') ? body.screen : nested?.screen ? { mode: 'manual', resolution: `${nested.screen.width}x${nested.screen.height}`, dpr: nested.screenPixelRatio } : (has('screenWidth') && body.screenWidth ? { mode: 'manual', resolution: `${body.screenWidth}x${body.screenHeight}` } : undefined);
  if (screen && typeof screen === 'object') {
    const match = /^(\d{3,4})x(\d{3,4})$/.exec(String(screen.resolution ?? ''));
    if (screen.mode === 'real' || (!screen.mode && !match)) { if (fp.engine !== 'extended') fp.screenMode = 'real'; }
    else if (match) { fp.screenMode = 'manual'; fp.screenWidth = Number(match[1]); fp.screenHeight = Number(match[2]); if (screen.dpr) fp.deviceScaleFactor = Number(screen.dpr); }
  }
  const media = has('mediaDevices') && body.mediaDevices && !Array.isArray(body.mediaDevices) ? body.mediaDevices : undefined;
  if (media?.mode) fp.mediaDevices = media.mode === 'real' ? 'real' : media.mode === 'off' ? 'off' : 'masked';
  if (has('ports') && body.ports) {
    const ports = body.ports; const mode = typeof ports === 'string' || Array.isArray(ports) ? 'protect' : ports.mode;
    fp.ports = mode === 'protect' ? 'protect' : 'real';
    const list = Array.isArray(ports) ? ports : String(typeof ports === 'string' ? ports : ports.blacklist ?? '').split(',');
    const parsed = list.map((v: any) => Number(String(v).trim())).filter((n: number) => Number.isInteger(n) && n > 0 && n < 65536);
    if (fp.ports === 'protect' && parsed.length) fp.protectedPorts = [...new Set<number>(parsed)];
  }
  if (has('doNotTrack')) fp.doNotTrack = body.doNotTrack === true;
  if (has('isHiddenProfileName')) fp.hideProfileName = body.isHiddenProfileName === true;
  if (has('enableArgIsChromeIcon')) fp.substituteProfile = body.enableArgIsChromeIcon === true;
  if (has('args') && Array.isArray(body.args)) fp.commandLine = body.args.map(String).filter((a: string) => a.startsWith('--')).slice(0, 30);
  let fingerprint: Fingerprint;
  try { fingerprint = validateFingerprint(fp); }
  catch (error: any) {
    if (fp.memory !== 'auto') { warnings.push(`${error.message}. Device memory was set to Auto to keep the native identity consistent.`); fingerprint = validateFingerprint({ ...fp, memory: 'auto' }); }
    else throw error;
  }
  if (!previous || JSON.stringify(fingerprint) !== JSON.stringify(previous.fingerprint)) input.fingerprint = fingerprint;
  const ua = field(body, 'useragent');
  if (ua?.value) {
    const major = fingerprintEngineVersion(fingerprint).split('.')[0];
    const osToken = fingerprint.os === 'windows' ? 'Windows NT' : fingerprint.os === 'macos' ? 'Macintosh' : 'Linux';
    if (fingerprint.enabled && (!new RegExp(`Chrome/${major}\\.`).test(ua.value) || !ua.value.includes(osToken))) { warnings.push(`The user agent was replaced with the native Chromium ${major} identity so that it matches the browser engine.`); input.userAgent = ''; }
    else input.userAgent = String(ua.value);
  }
  return result;
}
function randomMacLocal(): string { const b = crypto.getRandomValues(new Uint8Array(6)); b[0] = (b[0] & 0xfc) | 0x02; return [...b].map(x => x.toString(16).padStart(2, '0')).join(':').toUpperCase(); }
function randomDeviceLocal(): string { return 'DESKTOP-' + [...crypto.getRandomValues(new Uint8Array(4))].map(x => x.toString(36).toUpperCase().padStart(2, '0')).join('').slice(0, 7); }

/** A random native fingerprint in the shape of Dolphin's /fingerprints/fingerprint. */
export function dolphinFingerprint(platform: string, screenWidth?: number, screenHeight?: number) {
  const os = platform.toLowerCase().startsWith('mac') ? 'macos' : platform.toLowerCase().startsWith('lin') ? 'linux' : 'windows';
  const fp = validateFingerprint({ ...defaultFingerprint(), os, architecture: os === 'macos' ? 'arm' : 'x86', osVersion: os === 'windows' ? '10.0.0' : os === 'macos' ? '14.0.0' : '6.8.0', ...(screenWidth && screenHeight ? { screenWidth, screenHeight } : {}) });
  const ua = userAgentFor(fp), version = fingerprintEngineVersion(fp), gpu = gpuStrings(fp);
  return {
    screen: { availWidth: fp.screenWidth, availHeight: fp.screenHeight - 40, width: fp.screenWidth, height: fp.screenHeight, colorDepth: 24, pixelDepth: 24 }, screenPixelRatio: fp.deviceScaleFactor,
    connection: { downlink: 10, rtt: 50, effectiveType: '4g', saveData: false }, deviceMemory: fingerprintMemory(fp), hardwareConcurrency: fp.cpu,
    donottrack: false, language: 'en-US', languages: 'en-US,en', productSub: '20030107', vendorSub: '', vendor: 'Google Inc.', appCodeName: 'Mozilla',
    appVersion: ua.replace(/^Mozilla\//, ''), platform: os === 'windows' ? 'Win32' : os === 'macos' ? 'MacIntel' : 'Linux x86_64', product: 'Gecko', userAgent: ua,
    cpu: { architecture: fp.architecture === 'arm' ? 'arm' : 'x86' }, os: { name: os === 'windows' ? 'Windows' : os === 'macos' ? 'Mac OS' : 'Linux', version: fp.osVersion },
    browser: { name: 'Chrome', version, shortVersion: Number(version.split('.')[0]) }, webgl: { unmaskedVendor: gpu.vendor, unmaskedRenderer: gpu.renderer },
    fonts: '[]', browserType: 'anty', platformVersion: fp.osVersion, uaFullVersion: version, webgpu: null, orbis: { seed: fp.seed, gpuIndex: fp.gpuIndex },
  };
}
export function dolphinWebglList(platform: string) {
  const os = platform.toLowerCase().startsWith('mac') ? 'macos' : 'windows';
  const fp = { ...defaultFingerprint(), os } as Fingerprint;
  return gpuModels(fp).map((_, index) => gpuStrings({ ...fp, gpuIndex: index }));
}
