// One-way migration from Dolphin{anty} into a running Orbis workspace.
//
// Reads (never changes) Dolphin data:
//   - folders, statuses, proxies and profiles from Dolphin's account API;
//   - cookies, by starting each profile headless through Dolphin's local API
//     (Dolphin encrypts its cookie database with its own key);
//   - history, bookmarks, favicons, saved passwords, local storage and IndexedDB
//     from Dolphin's local profile archive (%APPDATA%\dolphin_anty\browser_profiles).
// Writes Orbis data through the Orbis local API, plus browser files into
// %APPDATA%\Orbis\browsers\<profile id> for profiles created by this script.
//
// Usage (Orbis and Dolphin both open):
//   npx tsx scripts/migrate-from-dolphin.ts --dolphin-token-file <file> --orbis-token-file <file>
//     [--orbis-port 38473] [--only <dolphinId,...>] [--state <file>] [--skip-cookies] [--folder <Orbis folder name>]
// --folder puts the migrated profiles in that Orbis folder (created when missing) instead of their Dolphin folder.
// A profile that is open in Dolphin is read from its running browser and is left open.
// The state file makes the run resumable; profiles already migrated are skipped.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { chromium } from 'playwright-core';
import { fromDolphinProfile, type MapContext } from '../app/dolphin-map';
import { fingerprintEngineVersion } from '../shared/fingerprint';
import type { FolderRecord, Profile, ProxyRecord, StatusRecord } from '../shared/types';

const args = process.argv.slice(2);
const arg = (name: string, fallback = '') => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] ?? '' : fallback; };
const flag = (name: string) => args.includes(`--${name}`);
const read = (file: string) => fs.readFileSync(file, 'utf8').trim();
const dolphinToken = read(arg('dolphin-token-file'));
const orbisToken = arg('orbis-token-file') ? read(arg('orbis-token-file')) : '';
const orbisBase = `http://127.0.0.1:${arg('orbis-port', '38473')}/v1`;
const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
const dolphinData = path.join(appData, 'dolphin_anty', 'browser_profiles');
const orbisData = arg('orbis-data', path.join(appData, 'Orbis'));
const statePath = arg('state', path.join(orbisData, 'dolphin-migration.json'));
const only = arg('only') ? new Set(arg('only').split(',').map(Number)) : null;
const folderOverride = arg('folder').trim();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-dolphin-'));

interface ProfileState { orbisId?: string; files?: string; cookies?: number; error?: string; warnings?: string[] }
interface State { proxies: Record<string, string>; folders: Record<string, string>; statuses: Record<string, string>; profiles: Record<string, ProfileState> }
const state: State = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { proxies: {}, folders: {}, statuses: {}, profiles: {} };
const saveState = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 1));
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function dolphin(pathname: string): Promise<any> {
  const response = await fetch('https://dolphin-anty-api.com' + pathname, { headers: { Authorization: `Bearer ${dolphinToken}` } });
  const text = await response.text(); if (!response.ok) throw new Error(`Dolphin ${pathname}: ${response.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}
async function dolphinLocal(pathname: string, timeout = 120000): Promise<any> {
  const response = await fetch('http://127.0.0.1:3001/v1.0' + pathname, { signal: AbortSignal.timeout(timeout) });
  const text = await response.text(); let body: any; try { body = JSON.parse(text); } catch { body = { message: text }; }
  if (!response.ok || body.success === false) throw new Error(`Dolphin local ${pathname.split('?')[0]}: ${body.message ?? body.error ?? response.status}`);
  return body;
}
async function orbis(method: string, pathname: string, body?: unknown): Promise<any> {
  const response = await fetch(orbisBase + pathname, { method, headers: { Authorization: `Bearer ${orbisToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json: any = await response.json().catch(() => ({}));
  if (!response.ok || json.success === false) throw new Error(`Orbis ${method} ${pathname}: ${json.error?.message ?? response.status}`);
  return json.data;
}

// ---------- helpers ----------
const EMOJI: Record<string, string> = { file_folder: '📁', open_file_folder: '📂', star: '⭐', fire: '🔥', rocket: '🚀', heart: '❤️', moneybag: '💰', briefcase: '💼', gem: '💎', zap: '⚡' };
function htmlToText(html: string): string {
  return html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map(l => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** Normalizes CDP cookies and Dolphin's export format (expirationDate, sameSite no_restriction|lax|strict). */
function cdpCookie(c: any) {
  const raw = String(c.sameSite ?? '').toLowerCase();
  const sameSite = raw === 'strict' ? 'Strict' : raw === 'none' || raw === 'no_restriction' ? 'None' : 'Lax';
  const expires = c.expires ?? c.expirationDate;
  return { name: c.name, value: c.value ?? '', domain: c.domain, path: c.path || '/', expires: c.session || !expires || expires < 0 ? -1 : expires, httpOnly: !!c.httpOnly, secure: !!c.secure || sameSite === 'None', sameSite };
}
/** Dolphin's cloud copy of the profile's cookies; works when the profile cannot start (for example, its proxy is offline). */
async function cloudCookies(id: number): Promise<any[]> {
  const response = await fetch('https://darkwing.dolphin-anty-api.com/api/v1/cookies/export', { method: 'POST', headers: { Authorization: `Bearer ${dolphinToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ browserProfileId: id }) });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error(`Dolphin cloud cookie export: ${body.message ?? body.error?.text ?? response.status}`);
  return body.cookies ?? [];
}
const validCookie = (c: any) => c.name && !/[\x00-\x1f\x7f;]/.test(c.name) && !/[\x00-\x1f\x7f]/.test(c.value) && c.value.length <= 16000 && c.domain && !/[\s/:?#@]/.test(c.domain);

// Browser files that are safe to move from Chromium 158 into Orbis's Chromium (151/153).
// Cookies use Dolphin's private encryption and Web Data's schema is newer than Orbis's engine, so both are excluded.
const FILES = ['History', 'History-journal', 'Favicons', 'Favicons-journal', 'Bookmarks', 'Login Data', 'Login Data-journal', 'Login Data For Account', 'Login Data For Account-journal', 'Top Sites', 'Top Sites-journal', 'Shortcuts', 'Shortcuts-journal', 'Visited Links', 'Network Action Predictor'];
const DIRS = ['Local Storage', 'Session Storage', 'IndexedDB'];

/** The remote-debugging port of a profile that is open in Dolphin right now, or null. */
function livePort(id: number): number | null {
  const dir = path.join(dolphinData, String(id));
  try {
    const port = Number(fs.readFileSync(path.join(dir, 'dp'), 'utf8').trim()), pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim());
    if (!port || !pid) return null; process.kill(pid, 0); return port;
  } catch { return null; }
}
/** Reads every cookie of an open Dolphin browser over raw CDP; the browser and its windows stay open. */
async function liveCookies(port: number): Promise<any[]> {
  const version: any = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(5000) })).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Could not connect to the open Dolphin browser')); });
  try {
    return await new Promise<any[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The open Dolphin browser did not answer')), 15000);
      socket.onmessage = event => { const message = JSON.parse(String(event.data)); if (message.id === 1) { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message.result.cookies); } };
      socket.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
    });
  } finally { socket.close(); }
}
function archivePath(id: number): string { return path.join(dolphinData, String(id), `${id}.datadir.zip`); }
function archiveTime(id: number): number { try { return fs.statSync(archivePath(id)).mtimeMs; } catch { return 0; } }

async function waitForArchive(id: number, before: number): Promise<void> {
  // Dolphin re-packs the profile after it stops; wait until the archive is new and stable.
  const deadline = Date.now() + 180000; let last = -1, stable = 0;
  while (Date.now() < deadline) {
    const time = archiveTime(id);
    if (time > before) { if (time === last) { if (++stable >= 3) return; } else stable = 0; last = time; }
    await sleep(1000);
  }
  if (!archiveTime(id)) throw new Error('Dolphin did not save a local copy of this profile');
  log(`  archive for ${id} did not change after stop; using the existing local copy`);
}

function copyBrowserFiles(dolphinId: number, orbisId: string, fingerprintEngine: string): string {
  // A profile open in Dolphin is read from its live folder; files the browser holds locked are skipped.
  const zipFile = archivePath(dolphinId); const liveDir = path.join(dolphinData, String(dolphinId), 'data_dir');
  const live = livePort(dolphinId) !== null && fs.existsSync(liveDir);
  if (!live && !fs.existsSync(zipFile)) return 'no local archive';
  const extract = live ? liveDir : path.join(work, String(dolphinId));
  if (!live) { fs.rmSync(extract, { recursive: true, force: true }); new AdmZip(zipFile).extractAllTo(extract, true); }
  const skipped: string[] = [];
  const copyFile = (from: string, to: string, name: string) => { try { fs.copyFileSync(from, to); return true; } catch { skipped.push(name); return false; } };
  const sourceDefault = path.join(extract, 'Default');
  const target = path.join(orbisData, 'browsers', orbisId), targetDefault = path.join(target, 'Default');
  if (!path.resolve(target).startsWith(path.resolve(orbisData, 'browsers') + path.sep)) throw new Error('Invalid Orbis profile path');
  fs.mkdirSync(targetDefault, { recursive: true });
  const copied: string[] = [];
  for (const name of FILES) { const from = path.join(sourceDefault, name); if (fs.existsSync(from) && copyFile(from, path.join(targetDefault, name), name)) copied.push(name); }
  for (const name of DIRS) {
    const from = path.join(sourceDefault, name); if (!fs.existsSync(from)) continue;
    try { fs.cpSync(from, path.join(targetDefault, name), { recursive: true, force: true, filter: src => !path.basename(src).startsWith('chrome-extension_') && !(live && path.basename(src) === 'LOCK') }); copied.push(name); }
    catch { skipped.push(name); }
  }
  // Saved passwords are encrypted with the Windows-protected key in "Local State"; carry that key over.
  const localState = path.join(extract, 'Local State');
  if (fs.existsSync(localState)) {
    const key = JSON.parse(fs.readFileSync(localState, 'utf8')).os_crypt?.encrypted_key;
    if (key) {
      const targetState = path.join(target, 'Local State');
      const current = fs.existsSync(targetState) ? JSON.parse(fs.readFileSync(targetState, 'utf8')) : {};
      fs.writeFileSync(targetState, JSON.stringify({ ...current, os_crypt: { ...current.os_crypt, encrypted_key: key } }));
    }
  }
  // Tell Orbis these files belong to the profile's own engine so it uses them directly.
  const stateDir = path.join(orbisData, 'portable-state'); fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, `${orbisId}.engine`), fingerprintEngine);
  if (!live) fs.rmSync(extract, { recursive: true, force: true });
  return copied.join(', ') + (live ? ' (from the open browser)' : '') + (skipped.length ? `; in use, not copied: ${skipped.join(', ')}` : '');
}

async function readCookies(id: number): Promise<any[]> {
  const started = await dolphinLocal(`/browser_profiles/${id}/start?automation=1&headless=1`, 180000);
  const port = started.automation?.port, endpoint = started.automation?.wsEndpoint;
  if (!port || !endpoint) throw new Error('Dolphin did not return an automation endpoint');
  const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, { timeout: 60000 });
  try {
    const session = await browser.newBrowserCDPSession();
    const { cookies } = await session.send('Storage.getCookies') as any;
    return cookies;
  } finally { await browser.close().catch(() => {}); }
}

// ---------- main ----------
async function main() {
  log('Reading Dolphin account data');
  const profiles: any[] = []; let next: string | null = '/browser_profiles/list-cursor?limit=50';
  while (next) { const page = await dolphin(next); profiles.push(...page.data); next = page.next_page_url ? String(page.next_page_url).replace('https://dolphin-anty-api.com', '') : null; }
  const folders: any[] = (await dolphin('/folders')).data;
  const folderOf = new Map<number, any>();
  for (const folder of folders) for (const id of (await dolphin(`/folders/${folder.id}/profile-ids`)).data?.profileIds ?? []) folderOf.set(id, folder);
  const statuses: any[] = (await dolphin('/browser_profiles/statuses')).data ?? [];
  const proxies: any[] = []; for (let page = 1; ; page++) { const r = await dolphin(`/proxy?limit=50&page=${page}`); proxies.push(...r.data); if (!r.next_page_url) break; }
  log(`Dolphin: ${profiles.length} profiles, ${folders.length} folders, ${statuses.length} statuses, ${proxies.length} proxies`);

  let ws = await orbis('GET', '/workspace');
  // Statuses (matched by name)
  for (const s of statuses) {
    const existing = (ws.statuses as StatusRecord[]).find(x => x.name.toLowerCase() === s.name.toLowerCase());
    const color = ['red', 'orange', 'purple', 'green', 'blue'].includes(s.color) ? s.color : 'blue';
    state.statuses[s.id] = existing ? existing.id : (await orbis('POST', '/statuses', { name: s.name, color })).id;
  }
  // Folders (matched by name), in Dolphin's order
  for (const f of [...folders].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
    const existing = (ws.folders as FolderRecord[]).find(x => x.name === f.name);
    state.folders[f.id] = existing ? existing.id : (await orbis('POST', '/folders', { name: f.name, icon: EMOJI[f.emoji] ?? '📁', pinned: !!f.isPinned })).id;
  }
  saveState();
  // Proxies, exactly as stored in Dolphin
  for (const p of proxies) {
    if (state.proxies[p.id] && (ws.proxies as ProxyRecord[]).some(x => x.id === state.proxies[p.id])) continue;
    const protocol = String(p.type).toLowerCase();
    const input: any = { name: p.name || `${p.host}:${p.port}`, protocol, host: p.host, port: Number(p.port), username: p.login ?? '' };
    if (protocol !== 'socks4') input.password = p.password ?? '';
    if (p.changeIpUrl) input.rotationUrl = p.changeIpUrl;
    state.proxies[p.id] = (await orbis('POST', '/proxies', input)).id; saveState();
  }
  log(`Orbis: ${Object.keys(state.statuses).length} statuses, ${Object.keys(state.folders).length} folders, ${Object.keys(state.proxies).length} proxies ready`);

  let overrideFolderId: string | null = null;
  if (folderOverride) {
    const existing = (ws.folders as FolderRecord[]).find(x => x.name === folderOverride);
    overrideFolderId = existing ? existing.id : (await orbis('POST', '/folders', { name: folderOverride, icon: '📁' })).id;
    log(`Orbis folder "${folderOverride}": ${existing ? 'exists' : 'created'}`);
  }
  ws = await orbis('GET', '/workspace');
  const ctx: MapContext & { resolve(id: unknown): string | null } = {
    ids: {}, statuses: ws.statuses, folders: ws.folders, proxies: ws.proxies, runtime: [], homepages: ws.homepages ?? [], profiles: ws.profiles,
    resolve: id => id === null || id === undefined ? null : String(id),
  };

  const todo = profiles.filter(p => !only || only.has(p.id));
  for (const [index, summary] of todo.entries()) {
    const id = summary.id; const entry = state.profiles[id] ??= {};
    log(`[${index + 1}/${todo.length}] ${summary.name} (${id})`);
    try {
      // 1. Profile configuration
      let profile: Profile | undefined = entry.orbisId ? (ws.profiles as Profile[]).find(p => p.id === entry.orbisId) ?? await orbis('GET', `/profiles/${entry.orbisId}`).catch(() => undefined) : undefined;
      if (!profile) {
        const full = (await dolphin(`/browser_profiles/${id}`)).data;
        const body: any = { ...full };
        if (typeof body.webgpu === 'string') { try { body.webgpu = JSON.parse(body.webgpu); } catch { body.webgpu = { mode: 'real' }; } }
        body.proxy = full.proxy?.id && state.proxies[full.proxy.id] ? state.proxies[full.proxy.id] : full.proxyId && state.proxies[full.proxyId] ? state.proxies[full.proxyId] : null;
        body.statusId = full.status?.id ? state.statuses[full.status.id] ?? null : null;
        const folder = folderOf.get(id); body.folderId = overrideFolderId ?? (folder ? state.folders[folder.id] : null);
        delete body.notes; delete body.homepages; delete body.newHomepages;
        const tabs = Array.isArray(full.tabs) ? full.tabs : []; body.tabs = tabs;
        const { input, warnings } = fromDolphinProfile(body, undefined, ctx);
        const note = full.notes?.content ? htmlToText(String(full.notes.content)) : '';
        const payload = { ...input, notes: note, notesFormat: 'plain', startupUrls: input.startupUrls ?? [], syncEnabled: false };
        profile = await orbis('POST', '/profiles', payload) as Profile;
        entry.orbisId = profile.id; entry.warnings = warnings; saveState();
        log(`  created Orbis profile ${profile.id}${warnings.length ? ` (${warnings.length} note${warnings.length > 1 ? 's' : ''})` : ''}`);
      }
      const engine = profile.fingerprint?.enabled ? `orbis-native-${fingerprintEngineVersion(profile.fingerprint)}` : 'standard-chromium';
      // 2. Cookies (Dolphin opens the profile headless; this also refreshes its local copy from Dolphin's cloud)
      let cookies: any[] | null = null; const before = archiveTime(id);
      if (entry.cookies === undefined && !flag('skip-cookies')) {
        let opened = false; const port = livePort(id);
        if (port) { cookies = (await liveCookies(port)).map(cdpCookie).filter(validCookie); log('  read cookies from the profile open in Dolphin (left open)'); }
        else try { cookies = (await readCookies(id)).map(cdpCookie).filter(validCookie); opened = true; }
        catch (error: any) { log(`  Dolphin could not open it (${error.message}); using Dolphin's cloud cookie copy`); cookies = (await cloudCookies(id)).map(cdpCookie).filter(validCookie); }
        finally { if (!port) await dolphinLocal(`/browser_profiles/${id}/stop`, 60000).catch(() => {}); }
        if (opened) await waitForArchive(id, before);
      }
      // 3. Browser files
      if (!entry.files) { entry.files = copyBrowserFiles(id, profile.id, engine); saveState(); log(`  copied: ${entry.files}`); }
      // 4. Cookies into Orbis (applied when the profile next opens)
      if (cookies) {
        if (cookies.length) {
          let text = JSON.stringify(cookies);
          if (text.length > 2 * 1024 * 1024 || cookies.length > 10000) { cookies = cookies.filter(c => c.expires === -1 || c.expires > Date.now() / 1000).slice(0, 10000); text = JSON.stringify(cookies); }
          await orbis('POST', `/profiles/${profile.id}/cookies`, { text });
        }
        entry.cookies = cookies.length; saveState(); log(`  cookies: ${cookies.length}`);
      }
      delete entry.error; saveState();
    } catch (error: any) {
      entry.error = error?.message ?? String(error); saveState(); log(`  FAILED: ${entry.error}`);
    }
  }
  fs.rmSync(work, { recursive: true, force: true });
  const failed = Object.entries(state.profiles).filter(([, v]) => v.error);
  log(`Done. ${todo.length - failed.length} profiles migrated${failed.length ? `, ${failed.length} failed` : ''}. State: ${statePath}`);
}
main().catch(error => { console.error(error); process.exit(1); });
